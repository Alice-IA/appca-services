import type { InsForgeClient } from "@insforge/sdk";
import { z } from "zod";
import type { ApnsTransportFn } from "@/lib/features/wallet/apple-apns";
import {
  addGoogleLoyaltyObjectMessage,
  getGoogleWalletConfig,
  isGoogleWalletConfigured,
} from "@/lib/features/wallet/google-wallet";
import { sendAppleWalletCampaignPush } from "@/lib/features/wallet/wallet-sync-service";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import type {
  CampaignAudienceType,
  CommunicationChannel,
  ConsentStatus,
} from "@/lib/types/domain";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  PROMOTIONAL_FREQUENCY_WINDOW_DAYS,
  buildNotificationDeduplicationKey,
  evaluateNotificationEligibility,
  getChannelProviderReadiness,
  resolveConsentPurpose,
  type PulsoNotificationType,
} from "./notification-guards";
import {
  buildPulsoEmailHtml,
  getResendConfig,
  sendEmailViaResend,
} from "./resend-provider";

export const campaignRecipientSchema = z.object({
  customerId: uuidSchema,
  loyaltyAccountId: uuidSchema.nullable().optional(),
});

export const campaignDispatchSchema = z.object({
  businessId: uuidSchema,
  name: z.string().trim().min(1).max(120).optional(),
  audienceType: z.enum(["INACTIVE", "NEAR_REWARD", "MANUAL"]),
  channel: z.enum(["APPLE_WALLET", "GOOGLE_WALLET", "EMAIL"]),
  title: z.string().trim().min(1, "El título es obligatorio.").max(120),
  message: z.string().trim().min(3, "El mensaje es obligatorio.").max(1000),
  recipients: z
    .array(campaignRecipientSchema)
    .min(1, "Selecciona al menos un destinatario.")
    .max(500, "Máximo 500 destinatarios por campaña manual."),
});

export interface CampaignPreviewResult {
  providerConfigured: boolean;
  providerReason?: string;
  totalRequested: number;
  eligibleCount: number;
  skippedNoConsentCount: number;
  skippedRateLimitCount: number;
}

export interface CampaignDispatchResult extends CampaignPreviewResult {
  campaignId: string;
  status: "DRAFT" | "DISPATCHING" | "COMPLETED";
  queuedCount: number;
  skippedCount: number;
}

function mapAudienceToNotificationType(
  audienceType: CampaignAudienceType
): PulsoNotificationType {
  if (audienceType === "INACTIVE") return "INACTIVE_REMINDER";
  if (audienceType === "NEAR_REWARD") return "NEAR_REWARD_REMINDER";
  return "MANUAL_PROMOTION";
}

interface EvaluatedRecipient {
  customerId: string;
  loyaltyAccountId: string | null;
  eligible: boolean;
  skipStatus?: "SKIPPED_NO_CONSENT" | "SKIPPED_RATE_LIMIT";
  reason?: string;
}

async function evaluateRecipientsForBusiness(params: {
  adminClient: InsForgeClient;
  businessId: string;
  channel: CommunicationChannel;
  notificationType: PulsoNotificationType;
  recipients: Array<{ customerId: string; loyaltyAccountId?: string | null }>;
  correlationId: string;
  now?: Date;
}): Promise<EvaluatedRecipient[]> {
  const { adminClient, businessId, channel, notificationType, correlationId } = params;
  const now = params.now ?? new Date();
  const purpose = resolveConsentPurpose(notificationType);

  // Deduplicate input recipient customerIds
  const uniqueMap = new Map<string, string | null>();
  for (const r of params.recipients) {
    if (!uniqueMap.has(r.customerId)) {
      uniqueMap.set(r.customerId, r.loyaltyAccountId ?? null);
    }
  }
  const requestedIds = Array.from(uniqueMap.keys());

  // 1. Strict multi-tenant check: verify ALL requested customers belong to `businessId`
  const custRes = await adminClient.database
    .from("customers")
    .select("id, email, status")
    .eq("business_id", businessId)
    .eq("status", "ACTIVE")
    .in("id", requestedIds);

  if (custRes.error) {
    throw normalizeInsForgeError(
      custRes.error,
      "No se pudieron verificar los destinatarios del negocio.",
      correlationId
    );
  }

  const validCustomers = new Map(
    (custRes.data ?? []).map((row) => [
      String(row.id),
      { email: (row.email as string | null) ?? null },
    ])
  );

  // Reject outright if any cross-tenant / invalid customerId was injected
  const foreignIds = requestedIds.filter((id) => !validCustomers.has(id));
  if (foreignIds.length > 0) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message:
        "Uno o más destinatarios no pertenecen a este negocio o no están activos.",
      details: { invalidCustomerCount: foreignIds.length },
      correlationId,
    });
  }

  // 2. Load EXPLICIT customer consents strictly for (channel, purpose).
  // No cross-channel fallback: Wallet promotional campaigns require explicit
  // `(APPLE_WALLET, PROMOTIONAL) = GRANTED` or `(GOOGLE_WALLET, PROMOTIONAL) = GRANTED`.
  const consentRes = await adminClient.database
    .from("customer_consents")
    .select("customer_id, consent_status")
    .eq("business_id", businessId)
    .eq("channel", channel)
    .eq("purpose", purpose)
    .in("customer_id", requestedIds);

  const consentByCustomer = new Map<string, ConsentStatus>(
    (consentRes.data ?? []).map((row) => [
      String(row.customer_id),
      row.consent_status as ConsentStatus,
    ])
  );

  // 3. Load recent promotional sends within rolling frequency window
  const windowStartIso = new Date(
    now.getTime() - PROMOTIONAL_FREQUENCY_WINDOW_DAYS * 86_400_000
  ).toISOString();

  const recentRes = await adminClient.database
    .from("notifications")
    .select("customer_id, status, created_at")
    .eq("business_id", businessId)
    .eq("channel", channel)
    .in("customer_id", requestedIds)
    .in("status", ["PENDING", "SENT", "ACCEPTED"])
    .gte("created_at", windowStartIso);

  const recentCountByCustomer = new Map<string, number>();
  for (const row of recentRes.data ?? []) {
    const cId = String(row.customer_id);
    recentCountByCustomer.set(cId, (recentCountByCustomer.get(cId) ?? 0) + 1);
  }

  // 4. Evaluate each recipient cleanly
  const evaluated: EvaluatedRecipient[] = [];
  for (const [customerId, loyaltyAccountId] of uniqueMap.entries()) {
    const cust = validCustomers.get(customerId)!;
    const hasValidDestination =
      channel === "EMAIL"
        ? Boolean(cust.email && cust.email.includes("@"))
        : Boolean(loyaltyAccountId);

    const check = evaluateNotificationEligibility({
      channel,
      purpose,
      consentStatus: consentByCustomer.get(customerId) ?? null,
      hasValidDestination,
      recentPromotionalCount: recentCountByCustomer.get(customerId) ?? 0,
    });

    if (check.eligible) {
      evaluated.push({ customerId, loyaltyAccountId, eligible: true });
    } else {
      evaluated.push({
        customerId,
        loyaltyAccountId,
        eligible: false,
        skipStatus: check.skipStatus,
        reason: check.reason,
      });
    }
  }

  return evaluated;
}

export async function previewCampaignAudience(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  env?: Record<string, string | undefined>;
  correlationId?: string;
}): Promise<CampaignPreviewResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = campaignDispatchSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const readiness = getChannelProviderReadiness(parsed.channel, params.env);
  const notificationType = mapAudienceToNotificationType(parsed.audienceType);

  const evaluated = await evaluateRecipientsForBusiness({
    adminClient: params.adminClient,
    businessId: parsed.businessId,
    channel: parsed.channel,
    notificationType,
    recipients: parsed.recipients,
    correlationId,
  });

  return {
    providerConfigured: readiness.configured,
    providerReason: readiness.reason,
    totalRequested: evaluated.length,
    eligibleCount: evaluated.filter((e) => e.eligible).length,
    skippedNoConsentCount: evaluated.filter(
      (e) => e.skipStatus === "SKIPPED_NO_CONSENT"
    ).length,
    skippedRateLimitCount: evaluated.filter(
      (e) => e.skipStatus === "SKIPPED_RATE_LIMIT"
    ).length,
  };
}

/**
 * Creates a manual recovery campaign and queues eligible notifications into Transactional Outbox.
 * Never simulates delivery when a channel provider is not configured.
 */
export async function createAndDispatchCampaign(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  env?: Record<string, string | undefined>;
  correlationId?: string;
  now?: Date;
}): Promise<CampaignDispatchResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = campaignDispatchSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const readiness = getChannelProviderReadiness(parsed.channel, params.env);
  const notificationType = mapAudienceToNotificationType(parsed.audienceType);

  const evaluated = await evaluateRecipientsForBusiness({
    adminClient: params.adminClient,
    businessId: parsed.businessId,
    channel: parsed.channel,
    notificationType,
    recipients: parsed.recipients,
    correlationId,
    now: params.now,
  });

  const eligible = evaluated.filter((e) => e.eligible);
  const skippedNoConsent = evaluated.filter(
    (e) => e.skipStatus === "SKIPPED_NO_CONSENT"
  );
  const skippedRateLimit = evaluated.filter(
    (e) => e.skipStatus === "SKIPPED_RATE_LIMIT"
  );

  const campaignName =
    parsed.name?.trim() ||
    (parsed.audienceType === "INACTIVE"
      ? "Recuperación de clientes inactivos"
      : parsed.audienceType === "NEAR_REWARD"
        ? "Aviso clientes cerca del premio"
        : "Campaña manual");

  const campaignStatus = !readiness.configured
    ? "DRAFT"
    : eligible.length > 0
      ? "DISPATCHING"
      : "COMPLETED";

  const campResp = await params.adminClient.database
    .from("campaigns")
    .insert([
      {
        business_id: parsed.businessId,
        name: campaignName,
        audience_type: parsed.audienceType,
        channel: parsed.channel,
        title: parsed.title,
        message: parsed.message,
        audience_snapshot: {
          totalRequested: evaluated.length,
          eligibleCount: eligible.length,
          skippedNoConsentCount: skippedNoConsent.length,
          skippedRateLimitCount: skippedRateLimit.length,
        },
        status: campaignStatus,
        created_by: params.actorUserId,
        completed_at: campaignStatus === "COMPLETED" ? new Date().toISOString() : null,
      },
    ])
    .select("id")
    .single();

  const campaignRow = unwrapSdkResponse<{ id: string }>(
    campResp,
    "No se pudo registrar la campaña.",
    correlationId
  );

  if (!readiness.configured) {
    return {
      campaignId: campaignRow.id,
      status: "DRAFT",
      providerConfigured: false,
      providerReason: readiness.reason,
      totalRequested: evaluated.length,
      eligibleCount: eligible.length,
      skippedNoConsentCount: skippedNoConsent.length,
      skippedRateLimitCount: skippedRateLimit.length,
      queuedCount: 0,
      skippedCount: evaluated.length - eligible.length,
    };
  }

  // Persist audit rows for ALL evaluated recipients (PENDING vs SKIPPED_*)
  const notificationRows = evaluated.map((item) => ({
    business_id: parsed.businessId,
    customer_id: item.customerId,
    loyalty_account_id: item.loyaltyAccountId,
    campaign_id: campaignRow.id,
    channel: parsed.channel,
    notification_type: notificationType,
    deduplication_key: buildNotificationDeduplicationKey({
      scope: `campaign:${campaignRow.id}`,
      customerId: item.customerId,
      channel: parsed.channel,
    }),
    title: parsed.title,
    message: parsed.message,
    status: item.eligible ? "PENDING" : item.skipStatus ?? "SKIPPED_NO_CONSENT",
    error_message: item.eligible ? null : item.reason ?? null,
    created_by: params.actorUserId,
  }));

  const notifResp = await params.adminClient.database
    .from("notifications")
    .insert(notificationRows)
    .select("id, customer_id, status");

  if (notifResp.error) {
    throw normalizeInsForgeError(
      notifResp.error,
      "No se pudieron registrar las notificaciones de la campaña.",
      correlationId
    );
  }

  const insertedPending = (notifResp.data ?? []).filter(
    (n) => n.status === "PENDING"
  );

  if (insertedPending.length > 0) {
    const outboxRows = insertedPending.map((n) => ({
      business_id: parsed.businessId,
      event_type: "notification.requested",
      aggregate_type: "notification",
      aggregate_id: String(n.id),
      aggregate_version: 1,
      correlation_id: correlationId,
      payload: {
        notification_id: String(n.id),
        campaign_id: campaignRow.id,
        customer_id: String(n.customer_id),
        channel: parsed.channel,
      },
    }));

    const outboxResp = await params.adminClient.database
      .from("outbox_events")
      .insert(outboxRows);

    if (outboxResp.error) {
      throw normalizeInsForgeError(
        outboxResp.error,
        "No se pudieron encolar los envíos en Outbox.",
        correlationId
      );
    }
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "campaign.dispatched",
      resource_type: "campaign",
      resource_id: campaignRow.id,
      correlation_id: correlationId,
      metadata: {
        audience_type: parsed.audienceType,
        channel: parsed.channel,
        queued_count: insertedPending.length,
        skipped_count: evaluated.length - insertedPending.length,
      },
    },
  ]);

  return {
    campaignId: campaignRow.id,
    status: campaignStatus,
    providerConfigured: true,
    totalRequested: evaluated.length,
    eligibleCount: eligible.length,
    skippedNoConsentCount: skippedNoConsent.length,
    skippedRateLimitCount: skippedRateLimit.length,
    queuedCount: insertedPending.length,
    skippedCount: evaluated.length - insertedPending.length,
  };
}

async function finalizeCampaignStatusIfComplete(params: {
  adminClient: InsForgeClient;
  businessId: string;
  campaignId: string | null | undefined;
  nowIso: string;
}): Promise<void> {
  if (!params.campaignId) return;
  try {
    const resp = await params.adminClient.database
      .from("notifications")
      .select("status")
      .eq("business_id", params.businessId)
      .eq("campaign_id", params.campaignId);

    if (resp.error || !Array.isArray(resp.data) || resp.data.length === 0) return;

    const statuses = (resp.data as Array<{ status?: string }>).map((r) =>
      String(r.status ?? "")
    );
    if (statuses.some((s) => s === "PENDING")) return;

    const acceptedCount = statuses.filter(
      (s) => s === "ACCEPTED" || s === "SENT"
    ).length;
    const failedCount = statuses.filter((s) => s === "FAILED").length;
    const finalStatus =
      acceptedCount === 0 && failedCount > 0 ? "FAILED" : "COMPLETED";

    await params.adminClient.database
      .from("campaigns")
      .update({
        status: finalStatus,
        completed_at: params.nowIso,
      })
      .eq("business_id", params.businessId)
      .eq("id", params.campaignId);
  } catch {
    // Non-fatal campaign status roll-up
  }
}

/**
 * Processes a claimed `notification.requested` Outbox event against real external providers.
 */
export async function processNotificationOutboxEvent(params: {
  adminClient: InsForgeClient;
  businessId: string;
  notificationId: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  apnsCaPem?: string;
  apnsMaxAttempts?: number;
  apnsRetryBaseDelayMs?: number;
  apnsTimeoutMs?: number;
  now?: () => number;
}): Promise<{ status: "ACCEPTED" | "SKIPPED" }> {
  const { adminClient, businessId, notificationId } = params;
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now;

  const { data: notif, error } = await adminClient.database
    .from("notifications")
    .select(
      "id, business_id, campaign_id, customer_id, loyalty_account_id, channel, notification_type, title, message, status, deduplication_key, customers(full_name, email, status), businesses(name), campaigns(status)"
    )
    .eq("business_id", businessId)
    .eq("id", notificationId)
    .maybeSingle();

  if (error || !notif) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Notificación no encontrada para despacho.",
    });
  }

  // Idempotent guard: already dispatched or skipped
  if (notif.status !== "PENDING") {
    return { status: "SKIPPED" };
  }

  const campaignId =
    typeof notif.campaign_id === "string" ? notif.campaign_id : null;
  const rawCampaign = Array.isArray(notif.campaigns)
    ? (notif.campaigns[0] as { status?: string } | undefined)
    : (notif.campaigns as { status?: string } | null | undefined);

  // Never dispatch notifications belonging to a cancelled campaign
  if (rawCampaign?.status === "CANCELLED") {
    await adminClient.database
      .from("notifications")
      .update({
        status: "FAILED",
        error_message: "Campaña cancelada antes del despacho.",
      })
      .eq("id", notificationId);
    return { status: "SKIPPED" };
  }

  const channel = notif.channel as CommunicationChannel;
  const notifType = (
    typeof notif.notification_type === "string"
      ? notif.notification_type
      : "MANUAL_PROMOTION"
  ) as PulsoNotificationType;
  const requiredPurpose = resolveConsentPurpose(notifType);

  const cust = (Array.isArray(notif.customers)
    ? notif.customers[0]
    : notif.customers) as unknown as {
    full_name?: string;
    email?: string | null;
    status?: string | null;
  } | null;

  if (cust?.status && cust.status !== "ACTIVE") {
    const nowIso = new Date(now()).toISOString();
    await adminClient.database
      .from("notifications")
      .update({
        status: "SKIPPED_NO_CONSENT",
        error_message: "Cliente inactivo o bloqueado al momento del despacho.",
      })
      .eq("id", notificationId);
    await finalizeCampaignStatusIfComplete({
      adminClient,
      businessId,
      campaignId,
      nowIso,
    });
    return { status: "SKIPPED" };
  }

  // Live pre-dispatch consent re-verification strictly for (channel, requiredPurpose)
  const liveConsentRes = await adminClient.database
    .from("customer_consents")
    .select("consent_status")
    .eq("business_id", businessId)
    .eq("customer_id", String(notif.customer_id))
    .eq("channel", channel)
    .eq("purpose", requiredPurpose)
    .maybeSingle();

  const liveConsentStatus =
    !liveConsentRes.error && liveConsentRes.data
      ? ((liveConsentRes.data as { consent_status?: ConsentStatus }).consent_status ??
        null)
      : null;

  let walletOperationalRevoked = false;
  if (
    liveConsentStatus === "GRANTED" &&
    requiredPurpose === "PROMOTIONAL" &&
    (channel === "GOOGLE_WALLET" || channel === "APPLE_WALLET")
  ) {
    const opRes = await adminClient.database
      .from("customer_consents")
      .select("consent_status")
      .eq("business_id", businessId)
      .eq("customer_id", String(notif.customer_id))
      .eq("channel", channel)
      .eq("purpose", "OPERATIONAL")
      .maybeSingle();
    if (
      !opRes.error &&
      opRes.data &&
      (opRes.data as { consent_status?: ConsentStatus }).consent_status ===
        "REVOKED"
    ) {
      walletOperationalRevoked = true;
    }
  }

  if (liveConsentStatus !== "GRANTED" || walletOperationalRevoked) {
    const nowIso = new Date(now()).toISOString();
    await adminClient.database
      .from("notifications")
      .update({
        status: "SKIPPED_NO_CONSENT",
        error_message: walletOperationalRevoked
          ? `El cliente revocó el permiso operativo en ${channel} al momento del despacho.`
          : `El cliente no cuenta con consentimiento ${requiredPurpose} explícito y vigente en ${channel} al momento del despacho.`,
      })
      .eq("id", notificationId);
    await finalizeCampaignStatusIfComplete({
      adminClient,
      businessId,
      campaignId,
      nowIso,
    });
    return { status: "SKIPPED" };
  }
  const biz = (Array.isArray(notif.businesses)
    ? notif.businesses[0]
    : notif.businesses) as unknown as { name?: string } | null;

  try {
    if (channel === "EMAIL") {
      if (!cust?.email) {
        const nowIso = new Date(now()).toISOString();
        await adminClient.database
          .from("notifications")
          .update({
            status: "FAILED",
            error_message: "El cliente no cuenta con correo electrónico.",
          })
          .eq("id", notificationId);
        await finalizeCampaignStatusIfComplete({
          adminClient,
          businessId,
          campaignId,
          nowIso,
        });
        return { status: "SKIPPED" };
      }

      const config = getResendConfig(env);
      const title = String(notif.title ?? biz?.name ?? "Aviso de Appca");
      const message = String(notif.message ?? "");

      const sent = await sendEmailViaResend({
        config,
        to: cust.email,
        subject: title,
        text: message,
        html: buildPulsoEmailHtml({
          businessName: biz?.name ?? "Appca",
          recipientName: cust.full_name ?? "Cliente",
          title,
          message,
        }),
        idempotencyKey:
          (notif.deduplication_key as string | null) ?? `notif:${notificationId}`,
        fetchImpl: params.fetchImpl,
      });

      const nowIso = new Date(now()).toISOString();
      await adminClient.database
        .from("notifications")
        .update({
          status: "ACCEPTED",
          provider_reference: sent.providerReference,
          sent_at: nowIso,
          error_message: null,
        })
        .eq("id", notificationId);

      await finalizeCampaignStatusIfComplete({
        adminClient,
        businessId,
        campaignId,
        nowIso,
      });

      return { status: "ACCEPTED" };
    }

    if (channel === "GOOGLE_WALLET") {
      if (!notif.loyalty_account_id) {
        throw new PulsoBackendError({
          code: "VALIDATION_ERROR",
          message: "Falta loyalty_account_id para enviar el mensaje en Google Wallet.",
        });
      }

      if (!isGoogleWalletConfigured(env)) {
        throw new PulsoBackendError({
          code: "CONFIGURATION_ERROR",
          message: "Google Wallet no está configurado en el servidor.",
        });
      }

      const googlePassResp = await adminClient.database
        .from("wallet_passes")
        .select("id, status")
        .eq("business_id", businessId)
        .eq("loyalty_account_id", String(notif.loyalty_account_id))
        .eq("platform", "GOOGLE")
        .eq("status", "ACTIVE")
        .maybeSingle();

      if (!googlePassResp.error && !googlePassResp.data) {
        const nowIso = new Date(now()).toISOString();
        await adminClient.database
          .from("notifications")
          .update({
            status: "FAILED",
            error_message: "Cliente sin pase de Google Wallet emitido.",
          })
          .eq("id", notificationId);
        await finalizeCampaignStatusIfComplete({
          adminClient,
          businessId,
          campaignId,
          nowIso,
        });
        return { status: "SKIPPED" };
      }

      const title = String(notif.title ?? biz?.name ?? "Aviso de Appca");
      const message = String(notif.message ?? "");
      const gw = await addGoogleLoyaltyObjectMessage({
        config: getGoogleWalletConfig(env),
        loyaltyAccountId: String(notif.loyalty_account_id),
        messageId: `notif_${notificationId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 24)}`,
        header: title,
        body: message,
        fetchImpl: params.fetchImpl,
      });

      const nowIso = new Date(now()).toISOString();
      await adminClient.database
        .from("notifications")
        .update({
          status: "ACCEPTED",
          provider_reference: gw.messageId,
          sent_at: nowIso,
          error_message: null,
        })
        .eq("id", notificationId);

      await finalizeCampaignStatusIfComplete({
        adminClient,
        businessId,
        campaignId,
        nowIso,
      });

      return { status: "ACCEPTED" };
    }

    // APPLE_WALLET: PassKit campaign message + APNs empty `{}` update push
    const pushRes = await sendAppleWalletCampaignPush({
      adminClient,
      businessId,
      customerId: String(notif.customer_id),
      loyaltyAccountId: notif.loyalty_account_id
        ? String(notif.loyalty_account_id)
        : null,
      env,
      apnsTransport: params.apnsTransport,
      apnsCaPem: params.apnsCaPem,
      apnsMaxAttempts: params.apnsMaxAttempts,
      apnsRetryBaseDelayMs: params.apnsRetryBaseDelayMs,
      apnsTimeoutMs: params.apnsTimeoutMs,
      now,
    });

    const nowIso = new Date(now()).toISOString();

    if (pushRes.outcome === "APNS_ACCEPTED") {
      await adminClient.database
        .from("notifications")
        .update({
          status: "ACCEPTED",
          provider_reference: `apns:${pushRes.passTypeId ?? "pass"}:${pushRes.apnsAcceptedCount}dev`,
          sent_at: nowIso,
          error_message: null,
        })
        .eq("id", notificationId);

      await finalizeCampaignStatusIfComplete({
        adminClient,
        businessId,
        campaignId,
        nowIso,
      });

      return { status: "ACCEPTED" };
    }

    if (
      pushRes.outcome === "NO_REGISTERED_DEVICES" ||
      pushRes.outcome === "INVALID_TOKENS_REMOVED" ||
      pushRes.outcome === "DISABLED"
    ) {
      await adminClient.database
        .from("notifications")
        .update({
          status: "FAILED",
          error_message: pushRes.reason.slice(0, 500),
        })
        .eq("id", notificationId);

      await finalizeCampaignStatusIfComplete({
        adminClient,
        businessId,
        campaignId,
        nowIso,
      });

      return { status: "SKIPPED" };
    }

    if (pushRes.outcome === "FAILED" && pushRes.retryableFailure) {
      // Keep status PENDING so Outbox exponential backoff retries can re-attempt APNs
      await adminClient.database
        .from("notifications")
        .update({
          error_message: pushRes.reason.slice(0, 500),
        })
        .eq("id", notificationId);
      throw new PulsoBackendError({
        code: "EXTERNAL_PROVIDER_ERROR",
        status: 502,
        message: pushRes.reason,
      });
    }

    await adminClient.database
      .from("notifications")
      .update({
        status: "FAILED",
        error_message: pushRes.reason.slice(0, 500),
      })
      .eq("id", notificationId);

    await finalizeCampaignStatusIfComplete({
      adminClient,
      businessId,
      campaignId,
      nowIso,
    });

    throw new PulsoBackendError({
      code:
        pushRes.outcome === "INVALID_CONFIGURATION"
          ? "CONFIGURATION_ERROR"
          : "EXTERNAL_PROVIDER_ERROR",
      status: pushRes.outcome === "INVALID_CONFIGURATION" ? 503 : 502,
      message: pushRes.reason,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Error enviando notificación.";
    // Only flip to FAILED if not intentionally preserved as PENDING for retryable APNs backoff
    const isRetryableExternal =
      err instanceof PulsoBackendError &&
      err.code === "EXTERNAL_PROVIDER_ERROR" &&
      channel === "APPLE_WALLET";
    if (!isRetryableExternal) {
      const nowIso = new Date(now()).toISOString();
      await adminClient.database
        .from("notifications")
        .update({
          status: "FAILED",
          error_message: msg.slice(0, 500),
        })
        .eq("id", notificationId);
      await finalizeCampaignStatusIfComplete({
        adminClient,
        businessId,
        campaignId,
        nowIso,
      });
    }
    throw err;
  }
}
