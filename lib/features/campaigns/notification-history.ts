export type NotificationHistoryStatus =
  | "PENDING"
  | "ACCEPTED"
  | "DELIVERED"
  | "FAILED"
  | "SKIPPED";

export type NotificationHistorySource =
  | "notification_deliveries"
  | "notifications"
  | "campaign_queue";

export interface UnifiedNotificationHistoryRow {
  id: string;
  campaign_id: string | null;
  customer_id: string | null;
  channel: string;
  status: NotificationHistoryStatus;
  raw_status: string;
  source: NotificationHistorySource;
  attempts: number;
  last_error: string | null;
  provider_reference: string | null;
  accepted_at: string | null;
  delivered_at: string | null;
  created_at: string;
  campaigns: { name?: string } | null;
  customers: { full_name?: string; email?: string | null } | null;
}

const VALID_CHANNELS = new Set(["EMAIL", "GOOGLE_WALLET", "APPLE_WALLET"]);

function unwrapSingleRelation<T>(raw: unknown): T | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    return (raw[0] as T | undefined) ?? null;
  }
  if (typeof raw === "object") {
    return raw as T;
  }
  return null;
}

/**
 * Normalizes statuses across `notification_deliveries` and `notifications` into
 * canonical display/filter buckets:
 * - PENDING -> "En cola"
 * - SKIPPED / SKIPPED_NO_CONSENT / SKIPPED_RATE_LIMIT -> "Omitido"
 * - FAILED -> "Fallido"
 * - ACCEPTED / SENT -> "Aceptado por proveedor"
 * - DELIVERED -> "Entregado"
 */
export function normalizeNotificationHistoryStatus(
  rawStatus: unknown
): NotificationHistoryStatus {
  const s = String(rawStatus ?? "")
    .trim()
    .toUpperCase();
  if (s === "ACCEPTED" || s === "SENT") return "ACCEPTED";
  if (s === "DELIVERED") return "DELIVERED";
  if (s === "FAILED") return "FAILED";
  if (
    s === "SKIPPED" ||
    s === "SKIPPED_NO_CONSENT" ||
    s === "SKIPPED_RATE_LIMIT"
  ) {
    return "SKIPPED";
  }
  return "PENDING";
}

export function resolveCampaignRequestedChannels(campaign: {
  channel?: unknown;
  channel_config?: unknown;
}): Array<"EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"> {
  const cfg = (campaign.channel_config as {
    email?: boolean;
    googleWallet?: boolean;
    appleWallet?: boolean;
  } | null) ?? null;

  const channels: Array<"EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"> = [];
  if (cfg?.email) channels.push("EMAIL");
  if (cfg?.googleWallet) channels.push("GOOGLE_WALLET");
  if (cfg?.appleWallet) channels.push("APPLE_WALLET");

  if (channels.length > 0) return channels;

  const fallback = String(campaign.channel ?? "")
    .trim()
    .toUpperCase();
  if (VALID_CHANNELS.has(fallback)) {
    return [fallback as "EMAIL" | "GOOGLE_WALLET" | "APPLE_WALLET"];
  }
  return ["EMAIL"];
}

function buildDedupeKey(
  campaignId: string | null,
  customerId: string | null,
  channel: string
): string | null {
  if (!campaignId || !customerId || !channel) return null;
  return `${campaignId}:${customerId}:${channel}`;
}

/**
 * Unifies notification attempts across:
 * 1. `notification_deliveries` (batch campaigns processed by the Outbox worker)
 * 2. `notifications` (Reports / recovery flow via `/api/campaigns/dispatch`)
 * 3. Active queued `campaign_recipients` (`DISPATCHING`/`SCHEDULED` campaigns awaiting Outbox execution)
 *
 * Guarantees:
 * - Zero duplicate rows for the same `(campaign_id, customer_id, channel)`.
 * - Zero fabricated deliveries for campaigns with 0 eligible recipients.
 * - Consistent channel & normalized status filtering across all sources.
 */
export function buildUnifiedNotificationHistory(params: {
  deliveries: Array<Record<string, unknown>>;
  directNotifications: Array<Record<string, unknown>>;
  queuedRecipients: Array<Record<string, unknown>>;
  campaignOutboxEvents?: Array<Record<string, unknown>>;
  channelFilter?: string | null;
  statusFilter?: string | null;
  limit?: number;
}): {
  rows: UnifiedNotificationHistoryRow[];
  allUnfilteredRows: UnifiedNotificationHistoryRow[];
} {
  const seenKeys = new Set<string>();
  const unified: UnifiedNotificationHistoryRow[] = [];

  // Map latest outbox event by campaign_id so queued recipients reflect real attempts/failure state
  const outboxByCampaignId = new Map<
    string,
    { status: string; attempts: number; lastError: string | null }
  >();
  for (const ev of params.campaignOutboxEvents ?? []) {
    const campId = String(
      ev.aggregate_id ??
        (ev.payload as { campaign_id?: unknown } | null)?.campaign_id ??
        ""
    );
    if (!campId) continue;
    if (!outboxByCampaignId.has(campId)) {
      outboxByCampaignId.set(campId, {
        status: String(ev.status ?? "PENDING").toUpperCase(),
        attempts: Number(ev.attempts ?? 0),
        lastError: typeof ev.last_error === "string" ? ev.last_error : null,
      });
    }
  }

  // 1. Batch campaign deliveries (`notification_deliveries`) — highest authority
  for (const raw of params.deliveries) {
    const campaignId = raw.campaign_id ? String(raw.campaign_id) : null;
    const customerId = raw.customer_id ? String(raw.customer_id) : null;
    const channel = String(raw.channel ?? "EMAIL").toUpperCase();
    const rawStatus = String(raw.status ?? "PENDING").toUpperCase();
    const status = normalizeNotificationHistoryStatus(rawStatus);
    const key = buildDedupeKey(campaignId, customerId, channel);
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    }

    unified.push({
      id: String(raw.id),
      campaign_id: campaignId,
      customer_id: customerId,
      channel,
      status,
      raw_status: rawStatus,
      source: "notification_deliveries",
      attempts: Number(raw.attempts ?? 0),
      last_error: typeof raw.last_error === "string" ? raw.last_error : null,
      provider_reference:
        typeof raw.provider_reference === "string"
          ? raw.provider_reference
          : null,
      accepted_at: typeof raw.accepted_at === "string" ? raw.accepted_at : null,
      delivered_at:
        typeof raw.delivered_at === "string" ? raw.delivered_at : null,
      created_at: String(raw.created_at ?? new Date(0).toISOString()),
      campaigns: unwrapSingleRelation<{ name?: string }>(raw.campaigns),
      customers: unwrapSingleRelation<{ full_name?: string; email?: string | null }>(
        raw.customers
      ),
    });
  }

  // 2. Reports / recovery flow notifications (`notifications`)
  for (const raw of params.directNotifications) {
    const campaignId = raw.campaign_id ? String(raw.campaign_id) : null;
    const customerId = raw.customer_id ? String(raw.customer_id) : null;
    const channel = String(raw.channel ?? "EMAIL").toUpperCase();
    const rawStatus = String(raw.status ?? "PENDING").toUpperCase();
    const status = normalizeNotificationHistoryStatus(rawStatus);
    const key = buildDedupeKey(campaignId, customerId, channel);
    if (key && seenKeys.has(key)) {
      continue;
    }
    if (key) {
      seenKeys.add(key);
    }

    const sentAt = typeof raw.sent_at === "string" ? raw.sent_at : null;
    const attempts =
      status === "PENDING" || status === "SKIPPED" ? 0 : 1;
    const campRel = unwrapSingleRelation<{ name?: string }>(raw.campaigns);
    const fallbackTitle =
      typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : undefined;

    unified.push({
      id: `notif:${String(raw.id)}`,
      campaign_id: campaignId,
      customer_id: customerId,
      channel,
      status,
      raw_status: rawStatus,
      source: "notifications",
      attempts,
      last_error:
        typeof raw.error_message === "string" ? raw.error_message : null,
      provider_reference:
        typeof raw.provider_reference === "string"
          ? raw.provider_reference
          : null,
      accepted_at: status === "ACCEPTED" ? sentAt : null,
      delivered_at: null,
      created_at: String(raw.created_at ?? new Date(0).toISOString()),
      campaigns: campRel?.name ? campRel : fallbackTitle ? { name: fallbackTitle } : null,
      customers: unwrapSingleRelation<{ full_name?: string; email?: string | null }>(
        raw.customers
      ),
    });
  }

  // 3. Queued batch campaign recipients (`campaign_recipients`) awaiting Outbox processing
  for (const raw of params.queuedRecipients) {
    const eligibility = String(raw.eligibility_status ?? "").toUpperCase();
    if (eligibility && eligibility !== "ELIGIBLE") continue;

    const camp = unwrapSingleRelation<{
      id?: string;
      name?: string;
      status?: string;
      channel?: string;
      channel_config?: Record<string, unknown>;
    }>(raw.campaigns);
    if (!camp) continue;

    const campStatus = String(camp.status ?? "").toUpperCase();
    if (campStatus !== "DISPATCHING" && campStatus !== "SCHEDULED") {
      continue;
    }

    const campaignId = raw.campaign_id
      ? String(raw.campaign_id)
      : camp.id
        ? String(camp.id)
        : null;
    const customerId = raw.customer_id ? String(raw.customer_id) : null;
    if (!campaignId || !customerId) continue;

    const outbox = outboxByCampaignId.get(campaignId);
    const channels = resolveCampaignRequestedChannels(camp);

    for (const channel of channels) {
      const key = buildDedupeKey(campaignId, customerId, channel);
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);

      const isFailedOutbox = outbox?.status === "FAILED";
      const status: NotificationHistoryStatus = isFailedOutbox
        ? "FAILED"
        : "PENDING";

      unified.push({
        id: `queued:${String(raw.id)}:${channel}`,
        campaign_id: campaignId,
        customer_id: customerId,
        channel,
        status,
        raw_status: isFailedOutbox ? "FAILED" : "PENDING",
        source: "campaign_queue",
        attempts: outbox?.attempts ?? 0,
        last_error: isFailedOutbox ? outbox?.lastError ?? null : null,
        provider_reference: null,
        accepted_at: null,
        delivered_at: null,
        created_at: String(raw.created_at ?? new Date(0).toISOString()),
        campaigns: camp.name ? { name: camp.name } : null,
        customers: unwrapSingleRelation<{ full_name?: string; email?: string | null }>(
          raw.customers
        ),
      });
    }
  }

  // Sort newest first with stable deterministic tie-breaker
  unified.sort((a, b) => {
    const tDiff = Date.parse(b.created_at) - Date.parse(a.created_at);
    if (Number.isFinite(tDiff) && tDiff !== 0) return tDiff;
    return a.id.localeCompare(b.id);
  });

  const normalizedChannelFilter = params.channelFilter
    ? params.channelFilter.trim().toUpperCase()
    : "ALL";
  const normalizedStatusFilter =
    params.statusFilter && params.statusFilter.trim().toUpperCase() !== "ALL"
      ? normalizeNotificationHistoryStatus(params.statusFilter)
      : "ALL";

  const filtered = unified.filter((row) => {
    if (
      normalizedChannelFilter !== "ALL" &&
      row.channel !== normalizedChannelFilter
    ) {
      return false;
    }
    if (
      normalizedStatusFilter !== "ALL" &&
      row.status !== normalizedStatusFilter
    ) {
      return false;
    }
    return true;
  });

  const limit = Math.max(1, params.limit ?? 100);
  return {
    rows: filtered.slice(0, limit),
    allUnfilteredRows: unified,
  };
}

/**
 * Extracts normalized audience counts from either `audience_snapshot` schema
 * (Notification Center snake_case OR Reports camelCase).
 */
export function extractCampaignAudienceMetrics(
  snapshot: Record<string, unknown> | null | undefined
): {
  eligibleCount: number | null;
  excludedNoConsent: number;
  skippedRateLimit: number;
  totalRequested: number | null;
} {
  if (!snapshot || typeof snapshot !== "object") {
    return {
      eligibleCount: null,
      excludedNoConsent: 0,
      skippedRateLimit: 0,
      totalRequested: null,
    };
  }

  const rawEligible =
    snapshot.eligible_count !== undefined
      ? snapshot.eligible_count
      : snapshot.eligibleCount;
  const rawNoConsent =
    snapshot.excluded_no_consent !== undefined
      ? snapshot.excluded_no_consent
      : snapshot.skippedNoConsentCount;
  const rawRateLimit = snapshot.skippedRateLimitCount;
  const rawTotal = snapshot.totalRequested;

  const eligibleNum = Number(rawEligible);
  const noConsentNum = Number(rawNoConsent ?? 0);
  const rateLimitNum = Number(rawRateLimit ?? 0);
  const totalNum = Number(rawTotal);

  return {
    eligibleCount:
      rawEligible !== undefined &&
      rawEligible !== null &&
      Number.isFinite(eligibleNum)
        ? eligibleNum
        : null,
    excludedNoConsent: Number.isFinite(noConsentNum) ? noConsentNum : 0,
    skippedRateLimit: Number.isFinite(rateLimitNum) ? rateLimitNum : 0,
    totalRequested:
      rawTotal !== undefined && rawTotal !== null && Number.isFinite(totalNum)
        ? totalNum
        : null,
  };
}
