import type { InsForgeClient } from "@insforge/sdk";
import {
  buildCampaignPromotionEmail,
  getResendConfig,
  isResendConfigured,
  sendEmailViaResend,
} from "@/lib/features/notifications/resend-provider";
import { isAppleWalletSigningConfigured } from "@/lib/features/wallet/apple-wallet";
import {
  addGoogleLoyaltyObjectMessage,
  getGoogleWalletConfig,
  isGoogleWalletConfigured,
} from "@/lib/features/wallet/google-wallet";
import { getPulsoAppEnv } from "@/lib/insforge/env";

export interface BatchCampaignDispatchResult {
  campaignId: string;
  cancelled: boolean;
  processedRecipients: number;
  accepted: number;
  failed: number;
  skipped: number;
  completedCampaign: boolean;
}

/**
 * Processes a scheduled or immediate campaign in bounded batches inside the Outbox worker.
 * - Checks cancellation before dispatching.
 * - Revalidates live promotional consent before every send.
 * - Deduplicates deliveries by (campaign_id, customer_id, channel).
 * - Degrades gracefully per channel: unconfigured Apple/Google Wallet NEVER blocks Resend Email.
 */
export async function processCampaignDispatchOutboxEvent(params: {
  adminClient: InsForgeClient;
  businessId: string;
  campaignId: string;
  batchSize?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<BatchCampaignDispatchResult> {
  const env = params.env ?? process.env;
  const batchSize = Math.min(100, Math.max(1, params.batchSize ?? 50));

  const campResp = await params.adminClient.database
    .from("campaigns")
    .select("id, business_id, name, title, message, status, channel_config, businesses(name)")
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

  const businessName =
    (camp.businesses as { name?: string } | null)?.name ?? "Pulso";
  const channelConfig = (camp.channel_config as {
    email?: boolean;
    googleWallet?: boolean;
    appleWallet?: boolean;
  } | null) ?? { email: true, googleWallet: false, appleWallet: false };

  const requestedChannels: Array<"EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"> = [];
  if (channelConfig.email) requestedChannels.push("EMAIL");
  if (channelConfig.googleWallet) requestedChannels.push("GOOGLE_WALLET");
  if (channelConfig.appleWallet) requestedChannels.push("APPLE_WALLET");
  if (requestedChannels.length === 0) requestedChannels.push("EMAIL");

  const [recipientsResp, existingDeliveriesResp, consentsResp, accountsResp] =
    await Promise.all([
      params.adminClient.database
        .from("campaign_recipients")
        .select("customer_id, customers(id, full_name, email, status)")
        .eq("business_id", params.businessId)
        .eq("campaign_id", params.campaignId)
        .eq("eligibility_status", "ELIGIBLE"),
      params.adminClient.database
        .from("notification_deliveries")
        .select("customer_id, channel")
        .eq("business_id", params.businessId)
        .eq("campaign_id", params.campaignId),
      params.adminClient.database
        .from("customer_consents")
        .select("customer_id, consent_status")
        .eq("business_id", params.businessId)
        .eq("purpose", "PROMOTIONAL"),
      params.adminClient.database
        .from("loyalty_accounts")
        .select("id, customer_id")
        .eq("business_id", params.businessId)
        .eq("status", "ACTIVE"),
    ]);

  const alreadySent = new Set<string>(
    ((existingDeliveriesResp.data ?? []) as Array<{ customer_id: string; channel: string }>).map(
      (d) => `${d.customer_id}:${d.channel}`
    )
  );

  // Live pre-send promotional consent revocation check
  const revokedSet = new Set<string>();
  for (const c of (consentsResp.data ?? []) as Array<{
    customer_id: string;
    consent_status: string;
  }>) {
    if (c.consent_status === "REVOKED") revokedSet.add(c.customer_id);
  }

  const accountByCustomer = new Map<string, string>();
  for (const acc of (accountsResp.data ?? []) as Array<{
    id: string;
    customer_id: string;
  }>) {
    if (!accountByCustomer.has(acc.customer_id)) {
      accountByCustomer.set(acc.customer_id, acc.id);
    }
  }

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
  const appleReady = isAppleWalletSigningConfigured(env);

  let accepted = 0;
  let failed = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();
  const title = String(camp.title ?? camp.name ?? "Promoción");
  const message = String(camp.message ?? "");

  for (const rec of currentBatch) {
    const customer = rec.customers;
    const customerId = rec.customer_id;
    const consentRevoked = revokedSet.has(customerId);
    const customerInactive = customer && customer.status !== "ACTIVE";

    for (const channel of requestedChannels) {
      if (alreadySent.has(`${customerId}:${channel}`)) continue;

      if (consentRevoked || customerInactive) {
        skipped += 1;
        await params.adminClient.database.from("notification_deliveries").insert([
          {
            business_id: params.businessId,
            campaign_id: params.campaignId,
            customer_id: customerId,
            channel,
            status: "SKIPPED",
            attempts: 0,
            last_error: consentRevoked
              ? "Consentimiento promocional revocado antes del envío."
              : "Cliente inactivo o bloqueado.",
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
            ctaLabel: "Abrir Pulso",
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
        const loyaltyAccountId = accountByCustomer.get(customerId);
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
                : "Cliente sin cuenta de fidelización activa.",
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
        skipped += 1;
        await params.adminClient.database.from("notification_deliveries").insert([
          {
            business_id: params.businessId,
            campaign_id: params.campaignId,
            customer_id: customerId,
            channel,
            status: "SKIPPED",
            attempts: 0,
            last_error: appleReady
              ? "Actualización Apple PassKit en espera de dispositivos registrados (APNs)."
              : "Apple Wallet PassKit pendiente de certificado Apple Developer (.p12 / WWDR).",
          },
        ]);
      }
    }
  }

  const remainingRecipients = pendingRecipients.length - currentBatch.length;
  let completedCampaign = false;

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
    await params.adminClient.database
      .from("campaigns")
      .update({
        status: "COMPLETED",
        completed_at: nowIso,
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
  };
}
