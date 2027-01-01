import type { InsForgeClient } from "@insforge/sdk";
import { z } from "zod";
import {
  getProductEntitlements,
  requireFeature,
} from "@/src/billing/entitlements";
import { requirePermission } from "@/src/core/permissions";
import { promotionConfigSchema } from "@/lib/features/coupons/coupon-engine-service";
import {
  PHASE1_AUTOMATION_TRIGGERS,
  isPhase1AutomationTrigger,
  normalizePhase1AutomationRow,
  sanitizeBusinessTimezone,
  savePhase1AutomationRule,
  type Phase1AutomationRule,
} from "@/lib/features/notifications/automation-rules";
import { getChannelProviderReadiness } from "@/lib/features/notifications/notification-guards";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import type { CampaignAudienceType } from "@/lib/types/domain";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  buildUnifiedNotificationHistory,
  extractCampaignAudienceMetrics,
  type UnifiedNotificationHistoryRow,
} from "./notification-history";

/**
 * Valid PostgreSQL values for `public.campaign_audience_type`.
 * Kept strictly separate from `audience_config.segment`, which holds the real
 * recipient filter used by `resolveEligibleAudienceCustomers`.
 */
export const LEGACY_CAMPAIGN_AUDIENCE_TYPES = [
  "INACTIVE",
  "NEAR_REWARD",
  "MANUAL",
] as const satisfies readonly CampaignAudienceType[];

const VALID_LEGACY_AUDIENCE_SET = new Set<string>(LEGACY_CAMPAIGN_AUDIENCE_TYPES);

export const CAMPAIGN_TYPES = [
  "ANNOUNCEMENT",
  "FLASH_PROMOTION",
  "LIMITED_COUPON",
  "DISCOUNT_COUPON",
  "FREE_PRODUCT",
  "REWARD_MULTIPLIER",
  "CUSTOMER_RECOVERY",
] as const;

export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

export const AUDIENCE_SEGMENTS = [
  "ALL",
  "PROGRAM",
  "BRANCH",
  "INACTIVE",
  "NEAR_REWARD",
  "NEW_CUSTOMERS",
  "RETURNING",
  "WITH_BALANCE",
  "TIER_SILVER",
  "TIER_GOLD",
  "MANUAL",
] as const;

export type AudienceSegment = (typeof AUDIENCE_SEGMENTS)[number];

export const AUTOMATION_TRIGGERS = [
  "REWARD_AVAILABLE",
  "BIRTHDAY",
  "INACTIVE_CUSTOMER",
  "NEAR_REWARD",
  "CASHBACK_AVAILABLE",
  "GOOGLE_REVIEW",
  "NEARBY_PROXIMITY",
] as const;

export type AutomationTriggerType = (typeof AUTOMATION_TRIGGERS)[number];

export const createCampaignBuilderSchema = z.object({
  businessId: uuidSchema,
  name: z.string().trim().min(2).max(120),
  campaignType: z.enum(CAMPAIGN_TYPES),
  title: z.string().trim().min(2).max(120),
  message: z.string().trim().min(5).max(1000),
  imageUrl: z.string().url().nullable().optional(),
  audience: z.object({
    segment: z.enum(AUDIENCE_SEGMENTS),
    programId: uuidSchema.nullable().optional(),
    branchId: uuidSchema.nullable().optional(),
    manualCustomerIds: z.array(uuidSchema).optional(),
  }),
  channels: z.object({
    email: z.boolean().default(true),
    googleWallet: z.boolean().default(true),
    appleWallet: z.boolean().default(false),
  }),
  dispatchMode: z.enum(["DRAFT", "SEND_NOW", "SCHEDULE"]).default("DRAFT"),
  scheduledAt: z.string().datetime().nullable().optional(),
  promotion: promotionConfigSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const patchCampaignActionSchema = z.object({
  businessId: uuidSchema,
  campaignId: uuidSchema,
  action: z.enum(["CANCEL", "DUPLICATE", "DEACTIVATE_PROMOTION", "LAUNCH_DRAFT"]),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const upsertAutomationSchema = z.object({
  businessId: uuidSchema,
  triggerType: z.enum(AUTOMATION_TRIGGERS),
  enabled: z.boolean(),
  conditions: z.record(z.string(), z.unknown()).default({}),
  templateConfig: z
    .object({
      title: z.string().trim().min(2).max(120),
      message: z.string().trim().min(5).max(800),
    })
    .default({ title: "Aviso Appca", message: "Tienes una novedad en tu tarjeta." }),
  channelConfig: z
    .object({
      email: z.boolean().default(true),
      googleWallet: z.boolean().default(true),
      appleWallet: z.boolean().default(false),
    })
    .default({ email: true, googleWallet: true, appleWallet: false }),
});

/**
 * Resolves eligible customers strictly requiring explicit PROMOTIONAL consent
 * for at least one requested campaign channel (no cross-channel fallback).
 */
export async function resolveEligibleAudienceCustomers(params: {
  adminClient: InsForgeClient;
  businessId: string;
  segment: AudienceSegment;
  programId?: string | null;
  manualCustomerIds?: string[];
  channels?: {
    email?: boolean;
    googleWallet?: boolean;
    appleWallet?: boolean;
  };
}): Promise<{
  totalMatched: number;
  eligibleCustomerIds: string[];
  excludedNoConsent: number;
}> {
  const targetChannels: Array<"EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"> = [];
  if (params.channels) {
    if (params.channels.email) targetChannels.push("EMAIL");
    if (params.channels.googleWallet) targetChannels.push("GOOGLE_WALLET");
    if (params.channels.appleWallet) targetChannels.push("APPLE_WALLET");
    if (targetChannels.length === 0) targetChannels.push("EMAIL");
  } else {
    targetChannels.push("EMAIL", "GOOGLE_WALLET", "APPLE_WALLET");
  }

  const [custResp, consentsResp, accountsResp] = await Promise.all([
    params.adminClient.database
      .from("customers")
      .select("id, created_at, status")
      .eq("business_id", params.businessId)
      .eq("status", "ACTIVE"),
    params.adminClient.database
      .from("customer_consents")
      .select("customer_id, channel, purpose, consent_status")
      .eq("business_id", params.businessId)
      .eq("purpose", "PROMOTIONAL"),
    params.adminClient.database
      .from("loyalty_accounts")
      .select("customer_id, program_id, balance, lifetime_earned, status")
      .eq("business_id", params.businessId)
      .eq("status", "ACTIVE"),
  ]);

  const activeCustomers = (custResp.data ?? []) as Array<{
    id: string;
    created_at: string;
  }>;
  const accounts = (accountsResp.data ?? []) as Array<{
    customer_id: string;
    program_id: string;
    balance: number;
    lifetime_earned: number;
  }>;

  // Build explicit per-channel promotional consent map (no cross-channel fallback)
  const promoStatusByCustomerChannel = new Map<string, string>();
  for (const row of (consentsResp.data ?? []) as Array<{
    customer_id: string;
    channel?: string;
    consent_status: string;
  }>) {
    if (!row.channel) continue;
    promoStatusByCustomerChannel.set(
      `${row.customer_id}:${row.channel}`,
      row.consent_status
    );
  }

  let matchedIds = activeCustomers.map((c) => c.id);

  if (params.segment === "MANUAL") {
    const allowed = new Set(params.manualCustomerIds ?? []);
    matchedIds = matchedIds.filter((id) => allowed.has(id));
  } else if (params.segment === "PROGRAM" && params.programId) {
    const inProgram = new Set(
      accounts
        .filter((a) => a.program_id === params.programId)
        .map((a) => a.customer_id)
    );
    matchedIds = matchedIds.filter((id) => inProgram.has(id));
  } else if (params.segment === "WITH_BALANCE") {
    const withBal = new Set(
      accounts.filter((a) => Number(a.balance) > 0).map((a) => a.customer_id)
    );
    matchedIds = matchedIds.filter((id) => withBal.has(id));
  } else if (params.segment === "NEW_CUSTOMERS") {
    const sinceMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
    matchedIds = activeCustomers
      .filter((c) => new Date(c.created_at).getTime() >= sinceMs)
      .map((c) => c.id);
  } else if (params.segment === "TIER_SILVER") {
    const silver = new Set(
      accounts
        .filter((a) => Number(a.lifetime_earned) >= 1000)
        .map((a) => a.customer_id)
    );
    matchedIds = matchedIds.filter((id) => silver.has(id));
  } else if (params.segment === "TIER_GOLD") {
    const gold = new Set(
      accounts
        .filter((a) => Number(a.lifetime_earned) >= 5000)
        .map((a) => a.customer_id)
    );
    matchedIds = matchedIds.filter((id) => gold.has(id));
  }

  // Strictly require explicit PROMOTIONAL = GRANTED for at least one requested channel
  const eligibleCustomerIds = matchedIds.filter((id) =>
    targetChannels.some(
      (ch) => promoStatusByCustomerChannel.get(`${id}:${ch}`) === "GRANTED"
    )
  );

  return {
    totalMatched: matchedIds.length,
    eligibleCustomerIds,
    excludedNoConsent: matchedIds.length - eligibleCustomerIds.length,
  };
}

/**
 * Maps the modern campaign builder segment (`audience_config.segment`) to a valid
 * value of the legacy PostgreSQL enum `public.campaign_audience_type`
 * (`INACTIVE` | `NEAR_REWARD` | `MANUAL`).
 *
 * IMPORTANT: This value is ONLY for satisfying the legacy DB column constraint;
 * actual recipient filtering MUST always read `audience_config` (never `audience_type`).
 */
export function mapSegmentToLegacyAudienceEnum(
  segment: AudienceSegment
): CampaignAudienceType {
  if (segment === "INACTIVE") return "INACTIVE";
  if (segment === "NEAR_REWARD") return "NEAR_REWARD";
  return "MANUAL";
}

/**
 * Normalizes any stored or missing `audience_type` value (e.g. during campaign
 * duplication) into a guaranteed valid `public.campaign_audience_type` enum value.
 */
export function normalizeLegacyCampaignAudienceType(
  rawAudienceType: unknown,
  fallbackSegment?: AudienceSegment | null
): CampaignAudienceType {
  if (typeof rawAudienceType === "string") {
    const normalized = rawAudienceType.trim().toUpperCase();
    if (VALID_LEGACY_AUDIENCE_SET.has(normalized)) {
      return normalized as CampaignAudienceType;
    }
    if (normalized === "INACTIVE_CUSTOMERS") return "INACTIVE";
    if (normalized === "MANUAL_SELECTION") return "MANUAL";
  }
  return mapSegmentToLegacyAudienceEnum(fallbackSegment ?? "MANUAL");
}

function isMissingCampaignRpcError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = String(e.code ?? "");
  if (code === "PGRST202" || code === "42883") return true;
  const msg = String(e.message ?? "").toLowerCase();
  return (
    msg.includes("could not find the function") ||
    msg.includes("rpc_create_and_enqueue_campaign") ||
    msg.includes("rpc_launch_draft_campaign") ||
    msg.includes("unexpected rpc") ||
    msg === "not found"
  );
}

function buildAtomicCampaignMigrationRequiredError(
  correlationId: string
): PulsoBackendError {
  return new PulsoBackendError({
    code: "CONFIGURATION_ERROR",
    status: 503,
    message:
      "El lanzamiento de campañas requiere la migración 0017 (lanzamiento atómico y control de cuota), que aún no está disponible en la base de datos. No se descontó cuota ni se encoló ningún envío.",
    correlationId,
  });
}

function mapCampaignRpcError(
  err: unknown,
  fallbackMessage: string,
  correlationId: string
): PulsoBackendError {
  const msg =
    err && typeof err === "object" && "message" in err
      ? String((err as { message?: unknown }).message ?? "")
      : "";

  if (
    msg.includes("QUOTA_EXCEEDED") ||
    msg.includes("PLAN_UPGRADE_REQUIRED") ||
    msg.includes("SUBSCRIPTION_REQUIRED")
  ) {
    return new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: msg.replace(/^[A-Z_]+:\s*/, ""),
      correlationId,
      cause: err,
    });
  }
  if (msg.includes("CONFLICT:")) {
    return new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message: msg.replace(/^CONFLICT:\s*/, ""),
      correlationId,
      cause: err,
    });
  }
  if (msg.includes("NOT_FOUND:")) {
    return new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: msg.replace(/^NOT_FOUND:\s*/, ""),
      correlationId,
      cause: err,
    });
  }
  if (msg.includes("VALIDATION_ERROR:")) {
    return new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message: msg.replace(/^VALIDATION_ERROR:\s*/, ""),
      correlationId,
      cause: err,
    });
  }

  return normalizeInsForgeError(err, fallbackMessage, correlationId);
}

async function cleanupFailedCampaignCreation(params: {
  adminClient: InsForgeClient;
  businessId: string;
  campaignId: string;
  promotionId?: string | null;
}): Promise<void> {
  // Best-effort compensating rollback in reverse dependency order so a failed
  // creation attempt never leaves an orphan promotion/coupon or a ready outbox event.
  try {
    await params.adminClient.database
      .from("outbox_events")
      .delete()
      .eq("business_id", params.businessId)
      .eq("aggregate_type", "campaign")
      .eq("aggregate_id", params.campaignId);
  } catch {
    // Continue cleanup
  }
  try {
    await params.adminClient.database
      .from("campaign_recipients")
      .delete()
      .eq("business_id", params.businessId)
      .eq("campaign_id", params.campaignId);
  } catch {
    // Continue cleanup
  }
  if (params.promotionId) {
    try {
      await params.adminClient.database
        .from("promotion_branches")
        .delete()
        .eq("business_id", params.businessId)
        .eq("promotion_id", params.promotionId);
    } catch {
      // Continue cleanup
    }
    try {
      await params.adminClient.database
        .from("promotions")
        .delete()
        .eq("business_id", params.businessId)
        .eq("id", params.promotionId);
    } catch {
      // Continue cleanup
    }
  }
  try {
    await params.adminClient.database
      .from("campaigns")
      .delete()
      .eq("business_id", params.businessId)
      .eq("id", params.campaignId);
  } catch {
    // Continue cleanup
  }
}

export async function createOrLaunchCampaign(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<{
  campaign: Record<string, unknown>;
  promotion: Record<string, unknown> | null;
  eligibleCount: number;
  excludedNoConsent: number;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = createCampaignBuilderSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  // If promotion/coupon attached, verify plan allows coupons via Entitlements Service
  if (parsed.promotion) {
    await requireFeature({
      adminClient: params.adminClient,
      organizationId: parsed.businessId,
      productCode: "loyalty",
      featureKey: "loyalty.coupons.enabled",
      correlationId,
    });
  }

  const isLiveDispatch = parsed.dispatchMode !== "DRAFT";
  if (isLiveDispatch) {
    await requirePermission({
      adminClient: params.adminClient,
      userId: params.actorUserId,
      organizationId: parsed.businessId,
      permissionKey: "loyalty.campaigns.manage",
      productCode: "loyalty",
      correlationId,
    });
  }

  const primaryChannel = parsed.channels.email
    ? "EMAIL"
    : parsed.channels.googleWallet
      ? "GOOGLE_WALLET"
      : "APPLE_WALLET";

  const audiencePreview = await resolveEligibleAudienceCustomers({
    adminClient: params.adminClient,
    businessId: parsed.businessId,
    segment: parsed.audience.segment,
    programId: parsed.audience.programId,
    manualCustomerIds: parsed.audience.manualCustomerIds,
    channels: parsed.channels,
  });

  // Preferred path: ONE single PostgreSQL transaction (migration 0017) that validates &
  // deducts quota, persists campaign + promotion + recipients, and publishes the outbox
  // event atomically so no worker can ever observe an event before quota is confirmed.
  if (typeof params.adminClient.database.rpc === "function") {
    let rpcResp: { data: unknown; error: unknown } | null = null;
    try {
      rpcResp = await params.adminClient.database.rpc(
        "rpc_create_and_enqueue_campaign",
        {
          p_business_id: parsed.businessId,
          p_actor_user_id: params.actorUserId,
          p_name: parsed.name,
          p_campaign_type: parsed.campaignType,
          p_audience_type: mapSegmentToLegacyAudienceEnum(parsed.audience.segment),
          p_channel: primaryChannel,
          p_title: parsed.title,
          p_message: parsed.message,
          p_image_url: parsed.imageUrl ?? null,
          p_audience_config: parsed.audience,
          p_channel_config: parsed.channels,
          p_dispatch_mode: parsed.dispatchMode,
          p_scheduled_at:
            parsed.dispatchMode === "SCHEDULE"
              ? parsed.scheduledAt ?? new Date().toISOString()
              : null,
          p_recipient_ids: audiencePreview.eligibleCustomerIds,
          p_excluded_no_consent: audiencePreview.excludedNoConsent,
          p_promotion: parsed.promotion
            ? {
                name: parsed.promotion.name,
                description: parsed.promotion.description ?? null,
                benefitType: parsed.promotion.benefitType,
                benefitConfig: parsed.promotion.benefitConfig,
                eligibilityConfig: parsed.promotion.eligibilityConfig,
                startsAt: parsed.promotion.startsAt,
                expiresAt: parsed.promotion.expiresAt,
                totalLimit: parsed.promotion.totalLimit ?? null,
                perCustomerLimit: parsed.promotion.perCustomerLimit,
                allocationMode: parsed.promotion.allocationMode,
                claimReservationMinutes:
                  parsed.promotion.claimReservationMinutes ?? null,
              }
            : null,
          p_promotion_branch_ids: parsed.promotion?.branchIds ?? [],
          p_idempotency_key: parsed.idempotencyKey ?? null,
          p_correlation_id: correlationId,
        }
      );
    } catch (rpcThrown) {
      if (!isMissingCampaignRpcError(rpcThrown)) {
        throw mapCampaignRpcError(
          rpcThrown,
          "No se pudo crear la campaña.",
          correlationId
        );
      }
      rpcResp = null;
    }

    if (rpcResp) {
      if (rpcResp.error) {
        if (!isMissingCampaignRpcError(rpcResp.error)) {
          throw mapCampaignRpcError(
            rpcResp.error,
            "No se pudo crear la campaña.",
            correlationId
          );
        }
      } else if (rpcResp.data && typeof rpcResp.data === "object") {
        const d = rpcResp.data as {
          campaign?: Record<string, unknown>;
          promotion?: Record<string, unknown> | null;
          eligibleCount?: number;
          excludedNoConsent?: number;
        };
        if (d.campaign) {
          return {
            campaign: d.campaign,
            promotion: d.promotion ?? null,
            eligibleCount: Number(
              d.eligibleCount ?? audiencePreview.eligibleCustomerIds.length
            ),
            excludedNoConsent: Number(
              d.excludedNoConsent ?? audiencePreview.excludedNoConsent
            ),
          };
        }
      }
    }
  }

  // Fail closed for ALL campaign launches (SEND_NOW / SCHEDULE) if migration 0017
  // is not available: NEVER launch through a non-atomic fallback, NEVER deduct quota,
  // and NEVER enqueue outbox events.
  if (isLiveDispatch) {
    throw buildAtomicCampaignMigrationRequiredError(correlationId);
  }

  // Safe DRAFT-only persistence when migration 0017 is not yet applied:
  // never deducts quota, never creates campaign_recipients, and never writes outbox_events.
  if (parsed.idempotencyKey) {
    const existingResp = await params.adminClient.database
      .from("campaigns")
      .select("*")
      .eq("business_id", parsed.businessId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (!existingResp.error && Array.isArray(existingResp.data)) {
      const matchedCampaign = (
        existingResp.data as Array<Record<string, unknown>>
      ).find((row) => {
        const snap = row.audience_snapshot as
          | Record<string, unknown>
          | null
          | undefined;
        return (
          row.idempotency_key === parsed.idempotencyKey ||
          snap?.idempotency_key === parsed.idempotencyKey
        );
      });

      if (matchedCampaign) {
        const promoResp = await params.adminClient.database
          .from("promotions")
          .select("*")
          .eq("business_id", parsed.businessId)
          .eq("campaign_id", String(matchedCampaign.id))
          .maybeSingle();
        const metrics = extractCampaignAudienceMetrics(
          matchedCampaign.audience_snapshot as
            | Record<string, unknown>
            | null
            | undefined
        );
        return {
          campaign: matchedCampaign,
          promotion:
            !promoResp.error && promoResp.data
              ? (promoResp.data as Record<string, unknown>)
              : null,
          eligibleCount: metrics.eligibleCount ?? 0,
          excludedNoConsent: metrics.excludedNoConsent,
        };
      }
    }
  }

  const initialAudienceSnapshot: Record<string, unknown> = {
    segment: parsed.audience.segment,
    eligible_count: audiencePreview.eligibleCustomerIds.length,
    excluded_no_consent: audiencePreview.excludedNoConsent,
    quota_consumed: false,
    ...(parsed.idempotencyKey ? { idempotency_key: parsed.idempotencyKey } : {}),
  };

  const campResp = await params.adminClient.database
    .from("campaigns")
    .insert([
      {
        business_id: parsed.businessId,
        name: parsed.name,
        campaign_type: parsed.campaignType,
        audience_type: mapSegmentToLegacyAudienceEnum(parsed.audience.segment),
        channel: primaryChannel,
        title: parsed.title,
        message: parsed.message,
        image_url: parsed.imageUrl ?? null,
        audience_config: parsed.audience,
        channel_config: parsed.channels,
        audience_snapshot: initialAudienceSnapshot,
        status: "DRAFT",
        created_by: params.actorUserId,
        scheduled_at: null,
        started_at: null,
        completed_at: null,
      },
    ])
    .select("*")
    .single();

  const campaign = unwrapSdkResponse<Record<string, unknown>>(
    campResp,
    "No se pudo crear la campaña.",
    correlationId
  );

  const campaignId = String(campaign.id);
  let promotion: Record<string, unknown> | null = null;
  let createdPromotionId: string | null = null;

  try {
    if (parsed.promotion) {
      const promoResp = await params.adminClient.database
        .from("promotions")
        .insert([
          {
            business_id: parsed.businessId,
            campaign_id: campaignId,
            name: parsed.promotion.name,
            description: parsed.promotion.description ?? null,
            benefit_type: parsed.promotion.benefitType,
            benefit_config: parsed.promotion.benefitConfig,
            eligibility_config: parsed.promotion.eligibilityConfig,
            starts_at: parsed.promotion.startsAt,
            expires_at: parsed.promotion.expiresAt,
            total_limit: parsed.promotion.totalLimit ?? null,
            per_customer_limit: parsed.promotion.perCustomerLimit,
            allocation_mode: parsed.promotion.allocationMode,
            claim_reservation_minutes:
              parsed.promotion.claimReservationMinutes ?? null,
            status: "DRAFT",
            created_by: params.actorUserId,
          },
        ])
        .select("*")
        .single();

      promotion = unwrapSdkResponse<Record<string, unknown>>(
        promoResp,
        "No se pudo crear la promoción asociada a la campaña.",
        correlationId
      );
      createdPromotionId = String(promotion.id);

      if (parsed.promotion.branchIds.length > 0) {
        const pbResp = await params.adminClient.database
          .from("promotion_branches")
          .insert(
            parsed.promotion.branchIds.map((branchId) => ({
              business_id: parsed.businessId,
              promotion_id: createdPromotionId!,
              branch_id: branchId,
            }))
          );
        if (pbResp.error) {
          throw normalizeInsForgeError(
            pbResp.error,
            "No se pudieron asociar las sucursales de la promoción.",
            correlationId
          );
        }
      }
    }
  } catch (err) {
    await cleanupFailedCampaignCreation({
      adminClient: params.adminClient,
      businessId: parsed.businessId,
      campaignId,
      promotionId: createdPromotionId,
    });
    throw err;
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "campaign.draft_created",
      resource_type: "campaign",
      resource_id: campaignId,
      correlation_id: correlationId,
      metadata: {
        campaign_type: parsed.campaignType,
        dispatch_mode: "DRAFT",
        eligible_count: audiencePreview.eligibleCustomerIds.length,
        has_promotion: Boolean(promotion),
        quota_consumed: false,
      },
    },
  ]);

  return {
    campaign,
    promotion,
    eligibleCount: audiencePreview.eligibleCustomerIds.length,
    excludedNoConsent: audiencePreview.excludedNoConsent,
  };
}

export async function handleCampaignAction(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = patchCampaignActionSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  if (parsed.action === "CANCEL") {
    const resp = await params.adminClient.database
      .from("campaigns")
      .update({ status: "CANCELLED" })
      .eq("business_id", parsed.businessId)
      .eq("id", parsed.campaignId)
      .in("status", ["DRAFT", "SCHEDULED"])
      .select("*")
      .single();
    return unwrapSdkResponse<Record<string, unknown>>(
      resp,
      "Solo pueden cancelarse campañas en borrador o programadas.",
      correlationId
    );
  }

  if (parsed.action === "DEACTIVATE_PROMOTION") {
    await params.adminClient.database
      .from("promotions")
      .update({ status: "PAUSED" })
      .eq("business_id", parsed.businessId)
      .eq("campaign_id", parsed.campaignId)
      .eq("status", "ACTIVE");
    return { deactivated: true, campaignId: parsed.campaignId };
  }

  if (parsed.action === "DUPLICATE") {
    const origResp = await params.adminClient.database
      .from("campaigns")
      .select("*")
      .eq("business_id", parsed.businessId)
      .eq("id", parsed.campaignId)
      .single();
    const orig = unwrapSdkResponse<Record<string, unknown>>(
      origResp,
      "Campaña origen no encontrada.",
      correlationId
    );
    const origAudienceCfg = (orig.audience_config as {
      segment?: AudienceSegment;
    } | null) ?? null;
    const copyResp = await params.adminClient.database
      .from("campaigns")
      .insert([
        {
          business_id: parsed.businessId,
          name: `${String(orig.name)} (Copia)`.slice(0, 120),
          campaign_type: orig.campaign_type ?? "ANNOUNCEMENT",
          audience_type: normalizeLegacyCampaignAudienceType(
            orig.audience_type,
            origAudienceCfg?.segment ?? null
          ),
          channel: orig.channel ?? "EMAIL",
          title: orig.title ?? orig.name,
          message: orig.message,
          image_url: orig.image_url ?? null,
          audience_config: orig.audience_config ?? {},
          channel_config: orig.channel_config ?? {},
          status: "DRAFT",
          created_by: params.actorUserId,
        },
      ])
      .select("*")
      .single();
    return unwrapSdkResponse<Record<string, unknown>>(
      copyResp,
      "No se pudo duplicar la campaña.",
      correlationId
    );
  }

  // LAUNCH_DRAFT
  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: parsed.businessId,
    permissionKey: "loyalty.campaigns.manage",
    productCode: "loyalty",
    correlationId,
  });

  // 1. Read campaign to determine audience/channels and detect idempotent retries
  const initialCampResp = await params.adminClient.database
    .from("campaigns")
    .select("*")
    .eq("business_id", parsed.businessId)
    .eq("id", parsed.campaignId)
    .maybeSingle();

  if (initialCampResp.error) {
    throw normalizeInsForgeError(
      initialCampResp.error,
      "No fue posible consultar la campaña en borrador.",
      correlationId
    );
  }

  if (!initialCampResp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: "Campaña no encontrada.",
      correlationId,
    });
  }

  const initialCampaign = initialCampResp.data as Record<string, unknown>;
  const initialSnap =
    (initialCampaign.audience_snapshot as Record<string, unknown> | null) ?? {};

  if (initialCampaign.status !== "DRAFT") {
    if (
      parsed.idempotencyKey &&
      (initialCampaign.launch_idempotency_key === parsed.idempotencyKey ||
        initialSnap.launch_idempotency_key === parsed.idempotencyKey)
    ) {
      return initialCampaign;
    }
    throw new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message: "Solo pueden enviarse campañas en estado borrador.",
      correlationId,
    });
  }

  const audienceCfg = (initialCampaign.audience_config as {
    segment?: AudienceSegment;
    programId?: string | null;
    manualCustomerIds?: string[];
  } | null) ?? { segment: "ALL" as AudienceSegment };
  const rawChannelCfg = (initialCampaign.channel_config as {
    email?: boolean;
    googleWallet?: boolean;
    appleWallet?: boolean;
  } | null) ?? null;
  const hasExplicitChannel = Boolean(
    rawChannelCfg?.email || rawChannelCfg?.googleWallet || rawChannelCfg?.appleWallet
  );
  const fallbackChannel = String(initialCampaign.channel ?? "EMAIL").toUpperCase();
  const channelCfg = hasExplicitChannel
    ? rawChannelCfg!
    : {
        email: fallbackChannel === "EMAIL",
        googleWallet: fallbackChannel === "GOOGLE_WALLET",
        appleWallet: fallbackChannel === "APPLE_WALLET",
      };

  const audiencePreview = await resolveEligibleAudienceCustomers({
    adminClient: params.adminClient,
    businessId: parsed.businessId,
    segment: audienceCfg.segment ?? "ALL",
    programId: audienceCfg.programId ?? null,
    manualCustomerIds: audienceCfg.manualCustomerIds,
    channels: channelCfg,
  });

  // Preferred path: ONE single PostgreSQL transaction (migration 0017)
  if (typeof params.adminClient.database.rpc === "function") {
    let rpcResp: { data: unknown; error: unknown } | null = null;
    try {
      rpcResp = await params.adminClient.database.rpc(
        "rpc_launch_draft_campaign",
        {
          p_business_id: parsed.businessId,
          p_campaign_id: parsed.campaignId,
          p_actor_user_id: params.actorUserId,
          p_recipient_ids: audiencePreview.eligibleCustomerIds,
          p_excluded_no_consent: audiencePreview.excludedNoConsent,
          p_channel_config: channelCfg,
          p_idempotency_key: parsed.idempotencyKey ?? null,
          p_correlation_id: correlationId,
        }
      );
    } catch (rpcThrown) {
      if (!isMissingCampaignRpcError(rpcThrown)) {
        throw mapCampaignRpcError(
          rpcThrown,
          "No fue posible lanzar la campaña en borrador.",
          correlationId
        );
      }
      rpcResp = null;
    }

    if (rpcResp) {
      if (rpcResp.error) {
        if (!isMissingCampaignRpcError(rpcResp.error)) {
          throw mapCampaignRpcError(
            rpcResp.error,
            "No fue posible lanzar la campaña en borrador.",
            correlationId
          );
        }
      } else if (rpcResp.data && typeof rpcResp.data === "object") {
        const d = rpcResp.data as { campaign?: Record<string, unknown> };
        if (d.campaign) {
          return d.campaign;
        }
      }
    }
  }

  // Fail closed when migration 0017 is unavailable: NEVER launch a draft through a
  // non-atomic fallback, NEVER deduct quota, and NEVER enqueue outbox events.
  throw buildAtomicCampaignMigrationRequiredError(correlationId);
}

export async function getNotificationCenterData(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  days?: number;
  channelFilter?: string | null;
  statusFilter?: string | null;
  correlationId?: string;
}): Promise<{
  summary: {
    days: number;
    deliveriesAccepted: number;
    deliveriesFailed: number;
    activeCampaigns: number;
    scheduledCampaigns: number;
    couponsClaimed: number;
    couponsRedeemed: number;
    campaignsQuotaUsed: number;
    campaignsQuotaLimit: number;
  };
  channelReadiness: {
    EMAIL: { configured: boolean; note: string };
    GOOGLE_WALLET: { configured: boolean; note: string };
    APPLE_WALLET: { configured: boolean; note: string };
  };
  businessTimezone: string;
  campaigns: Array<Record<string, unknown>>;
  automations: Array<Record<string, unknown>>;
  phase1Automations: Phase1AutomationRule[];
  deliveries: UnifiedNotificationHistoryRow[];
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const days = Math.min(365, Math.max(1, params.days ?? 30));

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const safeQuery = async (
    queryPromise: PromiseLike<{ data?: unknown; error?: unknown }>
  ): Promise<Array<Record<string, unknown>>> => {
    try {
      const resp = await queryPromise;
      if (resp?.error || !Array.isArray(resp?.data)) return [];
      return resp.data as Array<Record<string, unknown>>;
    } catch {
      return [];
    }
  };

  const [
    entitlements,
    businessResp,
    campaignsResp,
    automationsResp,
    rawDeliveries,
    rawDirectNotifications,
    rawQueuedRecipients,
    rawCampaignOutbox,
    summaryRpc,
  ] = await Promise.all([
    getProductEntitlements({
      adminClient: params.adminClient,
      organizationId: businessId,
      productCode: "loyalty",
      correlationId,
    }),
    params.adminClient.database
      .from("businesses")
      .select("id, timezone")
      .eq("id", businessId)
      .maybeSingle(),
    params.adminClient.database
      .from("campaigns")
      .select(
        "id, name, campaign_type, title, message, status, audience_snapshot, channel, channel_config, scheduled_at, started_at, completed_at, created_at, promotions(id, name, benefit_type, allocation_mode, total_limit, claimed_count, redeemed_count, status, expires_at)"
      )
      .eq("business_id", businessId)
      .order("created_at", { ascending: false })
      .limit(40),
    params.adminClient.database
      .from("notification_automations")
      .select("*")
      .eq("business_id", businessId),
    safeQuery(
      params.adminClient.database
        .from("notification_deliveries")
        .select(
          "id, campaign_id, customer_id, channel, status, attempts, last_error, provider_reference, accepted_at, delivered_at, created_at, campaigns(name), customers(full_name, email)"
        )
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .limit(200)
    ),
    safeQuery(
      params.adminClient.database
        .from("notifications")
        .select(
          "id, campaign_id, customer_id, channel, notification_type, title, status, provider_reference, error_message, sent_at, created_at, campaigns(name), customers(full_name, email)"
        )
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .limit(200)
    ),
    safeQuery(
      params.adminClient.database
        .from("campaign_recipients")
        .select(
          "id, campaign_id, customer_id, eligibility_status, created_at, campaigns(id, name, status, channel, channel_config), customers(full_name, email)"
        )
        .eq("business_id", businessId)
        .eq("eligibility_status", "ELIGIBLE")
        .order("created_at", { ascending: false })
        .limit(200)
    ),
    safeQuery(
      params.adminClient.database
        .from("outbox_events")
        .select("id, aggregate_id, status, attempts, last_error, payload, created_at")
        .eq("business_id", businessId)
        .eq("event_type", "campaign.dispatch.requested")
        .order("created_at", { ascending: false })
        .limit(100)
    ),
    typeof params.adminClient.database.rpc === "function"
      ? Promise.resolve(
          params.adminClient.database.rpc("rpc_get_notification_center_summary", {
            p_business_id: businessId,
            p_days: days,
          })
        ).catch(() => ({ data: null, error: null }))
      : Promise.resolve({ data: null, error: null }),
  ]);

  const rawSummary = (summaryRpc.data as Record<string, number> | null) ?? {};

  const unifiedHistory = buildUnifiedNotificationHistory({
    deliveries: rawDeliveries,
    directNotifications: rawDirectNotifications,
    queuedRecipients: rawQueuedRecipients,
    campaignOutboxEvents: rawCampaignOutbox,
    channelFilter: params.channelFilter,
    statusFilter: params.statusFilter,
    limit: 100,
  });

  // Reconcile accepted/failed counts across both delivery flows within the requested window
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
  let unifiedAcceptedInWindow = 0;
  let unifiedFailedInWindow = 0;
  for (const row of unifiedHistory.allUnfilteredRows) {
    const ts = Date.parse(row.created_at);
    if (Number.isFinite(ts) && ts < sinceMs) continue;
    if (row.status === "ACCEPTED" || row.status === "DELIVERED") {
      unifiedAcceptedInWindow += 1;
    } else if (row.status === "FAILED") {
      unifiedFailedInWindow += 1;
    }
  }

  const campaignsList = (campaignsResp.data ?? []) as Array<Record<string, unknown>>;
  const activeCampaignsCount = Math.max(
    Number(rawSummary.activeCampaigns ?? 0),
    campaignsList.filter((c) => c.status === "DISPATCHING").length
  );
  const scheduledCampaignsCount = Math.max(
    Number(rawSummary.scheduledCampaigns ?? 0),
    campaignsList.filter((c) => c.status === "SCHEDULED").length
  );

  const emailR = getChannelProviderReadiness("EMAIL");
  const googleR = getChannelProviderReadiness("GOOGLE_WALLET");
  const appleR = getChannelProviderReadiness("APPLE_WALLET");

  const rawAutomations = (automationsResp.data ?? []) as Array<Record<string, unknown>>;
  const byTrigger = new Map<string, Record<string, unknown>>();
  for (const row of rawAutomations) {
    if (typeof row.trigger_type === "string") {
      byTrigger.set(row.trigger_type, row);
    }
  }
  const businessTimezone = sanitizeBusinessTimezone(
    (businessResp.data as { timezone?: string } | null)?.timezone
  );

  return {
    summary: {
      days,
      deliveriesAccepted: Math.max(
        Number(rawSummary.deliveriesAccepted ?? 0),
        unifiedAcceptedInWindow
      ),
      deliveriesFailed: Math.max(
        Number(rawSummary.deliveriesFailed ?? 0),
        unifiedFailedInWindow
      ),
      activeCampaigns: activeCampaignsCount,
      scheduledCampaigns: scheduledCampaignsCount,
      couponsClaimed: Number(rawSummary.couponsClaimed ?? 0),
      couponsRedeemed: Number(rawSummary.couponsRedeemed ?? 0),
      campaignsQuotaUsed: entitlements.campaignsUsed,
      campaignsQuotaLimit:
        entitlements.entitlements["campaigns.manual_monthly_limit"]?.limit ?? 0,
    },
    channelReadiness: {
      EMAIL: { configured: emailR.configured, note: emailR.reason ?? "Listo" },
      GOOGLE_WALLET: {
        configured: googleR.configured,
        note: googleR.reason ?? "Listo",
      },
      APPLE_WALLET: {
        configured: appleR.configured,
        note: appleR.reason ?? "Listo",
      },
    },
    businessTimezone,
    campaigns: campaignsList,
    automations: rawAutomations,
    phase1Automations: PHASE1_AUTOMATION_TRIGGERS.map((trigger) =>
      normalizePhase1AutomationRow(
        businessId,
        trigger,
        byTrigger.get(trigger) ?? null
      )
    ),
    deliveries: unifiedHistory.rows,
  };
}

export async function upsertNotificationAutomation(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const rawInput =
    params.input && typeof params.input === "object"
      ? (params.input as Record<string, unknown>)
      : null;

  if (rawInput && isPhase1AutomationTrigger(rawInput.triggerType)) {
    const saved = await savePhase1AutomationRule({
      adminClient: params.adminClient,
      actorUserId: params.actorUserId,
      input: params.input,
      correlationId,
    });
    return {
      id: saved.id,
      business_id: saved.businessId,
      trigger_type: saved.triggerType,
      enabled: saved.enabled,
      conditions: saved.conditions,
      template_config: saved.templateConfig,
      channel_config: saved.channelConfig,
      updated_at: saved.updatedAt,
      normalized: saved,
    };
  }

  const parsed = upsertAutomationSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const resp = await params.adminClient.database
    .from("notification_automations")
    .upsert(
      [
        {
          business_id: parsed.businessId,
          trigger_type: parsed.triggerType,
          enabled: parsed.enabled,
          conditions: parsed.conditions,
          template_config: parsed.templateConfig,
          channel_config: parsed.channelConfig,
        },
      ],
      { onConflict: "business_id,trigger_type" }
    )
    .select("*")
    .single();

  if (resp.error) {
    throw normalizeInsForgeError(
      resp.error,
      "No se pudo guardar la regla de automatización.",
      correlationId
    );
  }

  return resp.data as Record<string, unknown>;
}
