import type { InsForgeClient } from "@insforge/sdk";
import {
  buildCampaignPromotionEmail,
  getResendConfig,
  isResendConfigured,
  sendEmailViaResend,
} from "@/lib/features/notifications/resend-provider";
import {
  getAppleApnsReadiness,
  type ApnsTransportFn,
} from "@/lib/features/wallet/apple-apns";
import { isAppleWalletSigningConfigured } from "@/lib/features/wallet/apple-wallet";
import {
  addGoogleLoyaltyObjectMessage,
  getGoogleWalletConfig,
  isGoogleWalletConfigured,
} from "@/lib/features/wallet/google-wallet";
import { sendAppleWalletCampaignPush } from "@/lib/features/wallet/wallet-sync-service";
import { getPulsoAppEnv } from "@/lib/insforge/env";

export interface BatchCampaignDispatchResult {
  campaignId: string;
  cancelled: boolean;
  processedRecipients: number;
  accepted: number;
  failed: number;
  skipped: number;
  completedCampaign: boolean;
  finalCampaignStatus?: "DISPATCHING" | "COMPLETED" | "FAILED";
}

/**
 * Processes a scheduled or immediate campaign in bounded batches inside the Outbox worker.
 * - Checks cancellation before dispatching.
 * - Revalidates live promotional consent before every send.
 * - Deduplicates deliveries by (campaign_id, customer_id, channel).
 * - Dispatches real provider messages per channel:
 *   - EMAIL via Resend
 *   - GOOGLE_WALLET via `loyaltyObject/{id}/addMessage` (`TEXT_AND_NOTIFY`)
 *   - APPLE_WALLET via PassKit campaign message + APNs empty `{}` push (independent of balance version)
 * - Degrades gracefully per channel: unconfigured/disabled channels NEVER block other channels
 *   and NEVER falsely report `ACCEPTED` or `COMPLETED` when all attempts failed.
 */
export async function processCampaignDispatchOutboxEvent(params: {
  adminClient: InsForgeClient;
  businessId: string;
  campaignId: string;
  batchSize?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  apnsCaPem?: string;
  apnsMaxAttempts?: number;
  apnsRetryBaseDelayMs?: number;
  apnsTimeoutMs?: number;
  now?: () => number;
}): Promise<BatchCampaignDispatchResult> {
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now;
  const batchSize = Math.min(100, Math.max(1, params.batchSize ?? 50));

  const campResp = await params.adminClient.database
    .from("campaigns")
    .select(
      "id, business_id, name, title, message, status, channel_config, audience_config, audience_snapshot, businesses(name)"
    )
    .eq("business_id", params.businessId)
    .eq("id", params.campaignId)
    .maybeSingle();

  if (campResp.error || !campResp.data) {
    return {
      campaignId: params.campaignId,
      cancelled: true,
      processedRecipients: 0,
      accepted: 0,
      failed: 0,
      skipped: 0,
      completedCampaign: false,
    };
  }

  const camp = campResp.data as Record<string, unknown>;
  if (camp.status === "CANCELLED") {
    return {
      campaignId: params.campaignId,
      cancelled: true,
      processedRecipients: 0,
      accepted: 0,
      failed: 0,
      skipped: 0,
      completedCampaign: false,
    };
  }

  // Hard guard: neither the general Outbox worker nor targeted single-campaign dispatch
  // may send deliveries while the campaign's quota deduction has not been confirmed.
  // Legacy campaigns created before `quota_consumed` tracking have `undefined` (allowed);
  // any unconfirmed campaign explicitly holds `quota_consumed === false` (blocked).
  const audienceSnapshot =
    (camp.audience_snapshot as Record<string, unknown> | null) ?? null;
  if (audienceSnapshot?.quota_consumed === false) {
    throw new Error(
      "QUOTA_NOT_CONFIRMED: La cuota mensual de la campaña no está confirmada; el despacho está bloqueado."
    );
  }

  const businessName =
    (camp.businesses as { name?: string } | null)?.name ?? "Appca";
  const channelConfig = (camp.channel_config as {
    email?: boolean;
    googleWallet?: boolean;
    appleWallet?: boolean;
  } | null) ?? { email: true, googleWallet: false, appleWallet: false };
  const audienceConfig = (camp.audience_config as {
    programId?: string | null;
  } | null) ?? null;
  const targetProgramId =
    typeof audienceConfig?.programId === "string" &&
    audienceConfig.programId.trim()
      ? audienceConfig.programId.trim()
      : null;

  const requestedChannels: Array<"EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"> = [];
  if (channelConfig.email) requestedChannels.push("EMAIL");
  if (channelConfig.googleWallet) requestedChannels.push("GOOGLE_WALLET");
  if (channelConfig.appleWallet) requestedChannels.push("APPLE_WALLET");
  if (requestedChannels.length === 0) requestedChannels.push("EMAIL");

  const [
    recipientsResp,
    existingDeliveriesResp,
    consentsResp,
    accountsResp,
    googlePassesResp,
  ] = await Promise.all([
    params.adminClient.database
      .from("campaign_recipients")
      .select("customer_id, customers(id, full_name, email, status)")
      .eq("business_id", params.businessId)
      .eq("campaign_id", params.campaignId)
      .eq("eligibility_status", "ELIGIBLE"),
    params.adminClient.database
      .from("notification_deliveries")
      .select("customer_id, channel, status")
      .eq("business_id", params.businessId)
      .eq("campaign_id", params.campaignId),
    params.adminClient.database
      .from("customer_consents")
      .select("customer_id, channel, purpose, consent_status")
      .eq("business_id", params.businessId),
    params.adminClient.database
      .from("loyalty_accounts")
      .select("id, customer_id, program_id")
      .eq("business_id", params.businessId)
      .eq("status", "ACTIVE"),
    params.adminClient.database
      .from("wallet_passes")
      .select("loyalty_account_id, platform, status")
      .eq("business_id", params.businessId)
      .eq("platform", "GOOGLE")
      .eq("status", "ACTIVE"),
  ]);

  const alreadySent = new Set<string>(
    ((existingDeliveriesResp.data ?? []) as Array<{ customer_id: string; channel: string }>).map(
      (d) => `${d.customer_id}:${d.channel}`
    )
  );

  // Live pre-send explicit per-channel promotional consent check (no cross-channel fallback)
  const channelPromoConsent = new Map<string, string>();
  const channelOperationalConsent = new Map<string, string>();
  for (const c of (consentsResp.data ?? []) as Array<{
    customer_id: string;
    channel?: string;
    purpose?: string;
    consent_status: string;
  }>) {
    if (!c.channel) continue;
    const purpose = c.purpose ?? "PROMOTIONAL";
    if (purpose === "PROMOTIONAL") {
      channelPromoConsent.set(`${c.customer_id}:${c.channel}`, c.consent_status);
    } else if (purpose === "OPERATIONAL") {
      channelOperationalConsent.set(`${c.customer_id}:${c.channel}`, c.consent_status);
    }
  }

  const hasChannelPromotionalConsent = (
    customerId: string,
    channel: "EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"
  ): boolean => {
    const explicit = channelPromoConsent.get(`${customerId}:${channel}`);
    if (explicit !== "GRANTED") {
      return false;
    }

    if (channel === "GOOGLE_WALLET" || channel === "APPLE_WALLET") {
      const operational = channelOperationalConsent.get(`${customerId}:${channel}`);
      if (operational === "REVOKED") return false;
    }
    return true;
  };

  const activeGooglePassAccountIds = new Set<string>(
    ((googlePassesResp.data ?? []) as Array<{ loyalty_account_id?: string }>)
      .map((p) => String(p.loyalty_account_id ?? ""))
      .filter(Boolean)
  );
  const googlePassesChecked = !googlePassesResp.error;

  const accountsByCustomer = new Map<
    string,
    Array<{ id: string; programId: string | null }>
  >();
  for (const acc of (accountsResp.data ?? []) as Array<{
    id: string;
    customer_id: string;
    program_id?: string | null;
  }>) {
    const list = accountsByCustomer.get(acc.customer_id) ?? [];
    list.push({ id: acc.id, programId: acc.program_id ?? null });
    accountsByCustomer.set(acc.customer_id, list);
  }

  const resolveGoogleAccountIdForCustomer = (customerId: string): string | null => {
    const list = (accountsByCustomer.get(customerId) ?? []).filter((acc) =>
      targetProgramId ? acc.programId === targetProgramId : true
    );
    if (list.length === 0) return null;
    if (googlePassesChecked) {
      const withGooglePass = list.find((acc) =>
        activeGooglePassAccountIds.has(acc.id)
      );
      return withGooglePass?.id ?? null;
    }
    return list[0]?.id ?? null;
  };

  const allRecipients = ((recipientsResp.data ?? []) as unknown as Array<{
    customer_id: string;
    customers?:
      | {
          id: string;
          full_name: string;
          email: string | null;
          status: string;
        }
      | Array<{
          id: string;
          full_name: string;
          email: string | null;
          status: string;
        }>
      | null;
  }>).map((rec) => ({
    customer_id: rec.customer_id,
    customers: Array.isArray(rec.customers)
      ? (rec.customers[0] ?? null)
      : (rec.customers ?? null),
  }));

  // Select up to `batchSize` recipients that still have at least one pending channel
  const pendingRecipients = allRecipients.filter((rec) =>
    requestedChannels.some((ch) => !alreadySent.has(`${rec.customer_id}:${ch}`))
  );
  const currentBatch = pendingRecipients.slice(0, batchSize);

  const emailReady = isResendConfigured(env);
  const googleReady = isGoogleWalletConfigured(env);
  const appleSigningReady = isAppleWalletSigningConfigured(env);
  const appleApnsReadiness = getAppleApnsReadiness(env);

  let accepted = 0;
  let failed = 0;
  let skipped = 0;
  const nowIso = new Date(now()).toISOString();
  const title = String(camp.title ?? camp.name ?? "Promoción");
  const message = String(camp.message ?? "");

  for (const rec of currentBatch) {
    const customer = rec.customers;
    const customerId = rec.customer_id;
    const customerInactive = customer && customer.status !== "ACTIVE";

    for (const channel of requestedChannels) {
      if (alreadySent.has(`${customerId}:${channel}`)) continue;

      const consentAllowed = hasChannelPromotionalConsent(customerId, channel);
      if (!consentAllowed || customerInactive) {
        skipped += 1;
        await params.adminClient.database.from("notification_deliveries").insert([
          {
            business_id: params.businessId,
            campaign_id: params.campaignId,
            customer_id: customerId,
            channel,
            status: "SKIPPED",
            attempts: 0,
            last_error: customerInactive
              ? "Cliente inactivo o bloqueado."
              : `El cliente no ha otorgado consentimiento PROMOTIONAL explícito en ${channel}.`,
          },
        ]);
        continue;
      }

      if (channel === "EMAIL") {
        const email = customer?.email?.trim();
        if (!emailReady || !email) {
          skipped += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "SKIPPED",
              attempts: 0,
              last_error: !emailReady
                ? "Resend no está configurado en el servidor."
                : "El cliente no tiene correo registrado.",
            },
          ]);
          continue;
        }

        try {
          const emailContent = buildCampaignPromotionEmail({
            businessName,
            recipientName: customer?.full_name ?? "Cliente",
            title,
            message,
            ctaUrl: `${getPulsoAppEnv(env).appUrl}`,
            ctaLabel: "Abrir Appca",
          });
          const res = await sendEmailViaResend({
            config: getResendConfig(env),
            to: email,
            subject: `${businessName}: ${title}`,
            html: emailContent.html,
            text: emailContent.text,
            idempotencyKey: `camp-${params.campaignId}-${customerId}-email`,
            fetchImpl: params.fetchImpl,
          });
          accepted += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "ACCEPTED",
              attempts: 1,
              provider_reference: res.providerReference,
              accepted_at: nowIso,
            },
          ]);
        } catch (err) {
          failed += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "FAILED",
              attempts: 1,
              last_error:
                err instanceof Error ? err.message.slice(0, 300) : "Error Resend",
            },
          ]);
        }
      } else if (channel === "GOOGLE_WALLET") {
        const loyaltyAccountId = resolveGoogleAccountIdForCustomer(customerId);
        if (!googleReady || !loyaltyAccountId) {
          skipped += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "SKIPPED",
              attempts: 0,
              last_error: !googleReady
                ? "Google Wallet no está configurado en el servidor."
                : "Cliente sin pase de Google Wallet emitido.",
            },
          ]);
          continue;
        }

        try {
          const gw = await addGoogleLoyaltyObjectMessage({
            config: getGoogleWalletConfig(env),
            loyaltyAccountId,
            messageId: `camp_${params.campaignId.slice(0, 8)}_${customerId.slice(0, 8)}`,
            header: title,
            body: message,
            fetchImpl: params.fetchImpl,
          });
          accepted += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "ACCEPTED",
              attempts: 1,
              provider_reference: gw.messageId,
              accepted_at: nowIso,
            },
          ]);
        } catch (err) {
          failed += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "FAILED",
              attempts: 1,
              last_error:
                err instanceof Error
                  ? err.message.slice(0, 300)
                  : "Error Google Wallet",
            },
          ]);
        }
      } else if (channel === "APPLE_WALLET") {
        if (!appleSigningReady) {
          skipped += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "SKIPPED",
              attempts: 0,
              last_error:
                "Apple Wallet PassKit pendiente de certificado Apple Developer (.p12 / WWDR).",
            },
          ]);
          continue;
        }

        if (appleApnsReadiness.status === "DISABLED") {
          skipped += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "SKIPPED",
              attempts: 0,
              last_error:
                appleApnsReadiness.reason ??
                "APNs de Apple Wallet está deshabilitado en este entorno.",
            },
          ]);
          continue;
        }

        if (appleApnsReadiness.status === "INVALID_CONFIGURATION") {
          failed += 1;
          await params.adminClient.database.from("notification_deliveries").insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "FAILED",
              attempts: 1,
              last_error:
                appleApnsReadiness.reason ??
                "Configuración APNs de Apple Wallet inválida en este entorno.",
            },
          ]);
          continue;
        }

        // Persist delivery as PENDING BEFORE sending APNs so that if iPhone immediately
        // wakes up and fetches `/v1/passes/...`, the new campaign message is already readable.
        const pendingInsert = await params.adminClient.database
          .from("notification_deliveries")
          .insert([
            {
              business_id: params.businessId,
              campaign_id: params.campaignId,
              customer_id: customerId,
              channel,
              status: "PENDING",
              attempts: 1,
            },
          ])
          .select("id")
          .single();

        const deliveryId =
          pendingInsert.data &&
          typeof (pendingInsert.data as { id?: unknown }).id === "string"
            ? String((pendingInsert.data as { id: string }).id)
            : null;

        const pushRes = await sendAppleWalletCampaignPush({
          adminClient: params.adminClient,
          businessId: params.businessId,
          customerId,
          programId: targetProgramId,
          env,
          apnsTransport: params.apnsTransport,
          apnsCaPem: params.apnsCaPem,
          apnsMaxAttempts: params.apnsMaxAttempts,
          apnsRetryBaseDelayMs: params.apnsRetryBaseDelayMs,
          apnsTimeoutMs: params.apnsTimeoutMs,
          now,
        });

        const updateDelivery = async (patch: Record<string, unknown>) => {
          if (deliveryId) {
            await params.adminClient.database
              .from("notification_deliveries")
              .update(patch)
              .eq("id", deliveryId);
          } else {
            await params.adminClient.database.from("notification_deliveries").insert([
              {
                business_id: params.businessId,
                campaign_id: params.campaignId,
                customer_id: customerId,
                channel,
                ...patch,
              },
            ]);
          }
        };

        if (pushRes.outcome === "APNS_ACCEPTED") {
          accepted += 1;
          await updateDelivery({
            status: "ACCEPTED",
            attempts: 1,
            provider_reference: `apns:${pushRes.passTypeId ?? "pass"}:${pushRes.apnsAcceptedCount}dev`,
            accepted_at: new Date(now()).toISOString(),
            last_error: null,
          });
        } else if (
          pushRes.outcome === "NO_REGISTERED_DEVICES" ||
          pushRes.outcome === "INVALID_TOKENS_REMOVED" ||
          pushRes.outcome === "DISABLED"
        ) {
          skipped += 1;
          await updateDelivery({
            status: "SKIPPED",
            attempts: 0,
            last_error: pushRes.reason.slice(0, 300),
          });
        } else {
          failed += 1;
          await updateDelivery({
            status: "FAILED",
            attempts: 1,
            last_error: pushRes.reason.slice(0, 300),
          });
        }
      }
    }
  }

  const remainingRecipients = pendingRecipients.length - currentBatch.length;
  let completedCampaign = false;
  let finalCampaignStatus: "DISPATCHING" | "COMPLETED" | "FAILED" = "DISPATCHING";

  if (remainingRecipients > 0) {
    // Re-enqueue continuation batch so large campaigns never block a single HTTP request
    await params.adminClient.database.from("outbox_events").insert([
      {
        business_id: params.businessId,
        event_type: "campaign.dispatch.requested",
        aggregate_type: "campaign",
        aggregate_id: params.campaignId,
        aggregate_version: 2,
        payload: {
          campaign_id: params.campaignId,
          remaining_recipients: remainingRecipients,
        },
      },
    ]);
  } else {
    completedCampaign = true;
    const allDeliveriesResp = await params.adminClient.database
      .from("notification_deliveries")
      .select("status")
      .eq("business_id", params.businessId)
      .eq("campaign_id", params.campaignId);

    const statuses = ((allDeliveriesResp.data ?? []) as Array<{ status?: string }>).map(
      (r) => String(r.status ?? "")
    );
    const totalAccepted =
      statuses.length > 0
        ? statuses.filter((s) => s === "ACCEPTED" || s === "DELIVERED").length
        : accepted;
    const totalFailed =
      statuses.length > 0
        ? statuses.filter((s) => s === "FAILED").length
        : failed;

    finalCampaignStatus =
      totalAccepted === 0 && totalFailed > 0 ? "FAILED" : "COMPLETED";

    await params.adminClient.database
      .from("campaigns")
      .update({
        status: finalCampaignStatus,
        completed_at: new Date(now()).toISOString(),
      })
      .eq("business_id", params.businessId)
      .eq("id", params.campaignId);
  }

  return {
    campaignId: params.campaignId,
    cancelled: false,
    processedRecipients: currentBatch.length,
    accepted,
    failed,
    skipped,
    completedCampaign,
    finalCampaignStatus,
  };
}
