import type { InsForgeClient } from "@insforge/sdk";
import { processCampaignDispatchOutboxEvent } from "@/lib/features/notifications/batch-campaign-dispatcher";
import { processNotificationOutboxEvent } from "@/lib/features/notifications/campaign-notification-service";
import type { ApnsTransportFn } from "@/lib/features/wallet/apple-apns";
import { syncAccountWallets } from "@/lib/features/wallet/wallet-sync-service";

export interface OutboxEventRow {
  id: string;
  business_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: number;
  correlation_id: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  max_attempts: number;
}

export type OutboxEventHandler = (event: OutboxEventRow) => Promise<void>;

export interface OutboxBatchSummary {
  claimed: number;
  completed: number;
  retried: number;
  deadLettered: number;
  errors: Array<{ eventId: string; eventType: string; message: string }>;
}

/**
 * Exponential backoff in seconds (30s, 60s, 120s, 240s, ... capped at 3600s).
 */
export function computeOutboxBackoffSeconds(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(3600, 30 * 2 ** (safeAttempt - 1));
}

const WALLET_SYNC_EVENT_TYPES = new Set([
  "wallet.pass.requested",
  "loyalty.balance.updated",
  "reward.unlocked",
  "reward.redeemed",
  "loyalty.transaction.reversed",
]);

/**
 * Claims a bounded batch of Outbox events via `rpc_claim_outbox_events` (SKIP LOCKED),
 * dispatches each event independently, and records completion or exponential backoff failure.
 *
 * CRITICAL: An external provider error here NEVER rolls back confirmed PostgreSQL
 * commercial operations or loyalty ledger rows.
 */
export async function processOutboxBatch(params: {
  adminClient: InsForgeClient;
  batchSize?: number;
  lockSeconds?: number;
  customHandlers?: Partial<Record<string, OutboxEventHandler>>;
}): Promise<OutboxBatchSummary> {
  const batchSize = params.batchSize ?? 25;
  const lockSeconds = params.lockSeconds ?? 120;

  const claimRes = await params.adminClient.database.rpc("rpc_claim_outbox_events", {
    p_batch_size: batchSize,
    p_lock_seconds: lockSeconds,
  });

  if (claimRes.error) {
    throw new Error(`No se pudieron reclamar eventos Outbox: ${claimRes.error.message}`);
  }

  const claimedEvents = (Array.isArray(claimRes.data) ? claimRes.data : []) as OutboxEventRow[];
  const summary: OutboxBatchSummary = {
    claimed: claimedEvents.length,
    completed: 0,
    retried: 0,
    deadLettered: 0,
    errors: [],
  };

  for (const event of claimedEvents) {
    try {
      const custom = params.customHandlers?.[event.event_type];
      if (custom) {
        await custom(event);
      } else if (event.event_type === "campaign.dispatch.requested") {
        const campaignId =
          typeof event.payload?.campaign_id === "string"
            ? event.payload.campaign_id
            : event.aggregate_id;
        await processCampaignDispatchOutboxEvent({
          adminClient: params.adminClient,
          businessId: event.business_id,
          campaignId,
        });
      } else if (event.event_type === "notification.requested") {
        const notifId =
          typeof event.payload?.notification_id === "string"
            ? event.payload.notification_id
            : event.aggregate_id;
        await processNotificationOutboxEvent({
          adminClient: params.adminClient,
          businessId: event.business_id,
          notificationId: notifId,
        });
      } else if (WALLET_SYNC_EVENT_TYPES.has(event.event_type)) {
        // Apple Wallet APNs runs on its dedicated queue (`apple_wallet_push_jobs` /
        // `/api/wallet/apple/apns/process`); keep the general Outbox strictly on Google Wallet
        // so existing outbox RPCs, campaigns, and Google Wallet remain completely isolated.
        const outcomes = await syncAccountWallets({
          adminClient: params.adminClient,
          businessId: event.business_id,
          loyaltyAccountId: event.aggregate_id,
          eventBalanceVersion: Number(event.aggregate_version ?? 0),
          platforms: ["GOOGLE"],
        });
        const googleOutcome = outcomes.find((o) => o.platform === "GOOGLE");
        if (googleOutcome?.status === "FAILED") {
          throw new Error(
            googleOutcome.reason ?? "Error sincronizando Google Wallet."
          );
        }
      }

      await params.adminClient.database.rpc("rpc_complete_outbox_event", {
        p_event_id: event.id,
      });
      summary.completed += 1;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Error desconocido procesando evento Outbox";
      const backoff = computeOutboxBackoffSeconds(event.attempts);

      const failRes = await params.adminClient.database.rpc("rpc_fail_outbox_event", {
        p_event_id: event.id,
        p_error_message: message,
        p_backoff_seconds: backoff,
      });

      const finalStatus = (failRes.data as { status?: string } | null)?.status;
      if (finalStatus === "FAILED" || event.attempts >= event.max_attempts) {
        summary.deadLettered += 1;
      } else {
        summary.retried += 1;
      }

      summary.errors.push({
        eventId: event.id,
        eventType: event.event_type,
        message,
      });
    }
  }

  return summary;
}

/**
 * Processes ONLY the pending `campaign.dispatch.requested` outbox event(s) for a single
 * explicit `campaignId` WITHOUT claiming or draining any other event from `outbox_events`.
 * Ideal for controlled single-campaign QA verification before enabling the general cron.
 */
export async function processSingleCampaignOutboxEvent(params: {
  adminClient: InsForgeClient;
  campaignId: string;
  lockSeconds?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  apnsCaPem?: string;
}): Promise<
  OutboxBatchSummary & {
    targetedCampaignId: string;
    dispatchResult?: Awaited<
      ReturnType<typeof processCampaignDispatchOutboxEvent>
    >;
  }
> {
  const lockSeconds = Math.max(15, Math.min(900, Math.floor(params.lockSeconds ?? 120)));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const lockedUntilIso = new Date(nowMs + lockSeconds * 1000).toISOString();

  const pendingResp = await params.adminClient.database
    .from("outbox_events")
    .select("*")
    .eq("event_type", "campaign.dispatch.requested")
    .eq("aggregate_id", params.campaignId)
    .eq("status", "PENDING")
    .order("created_at", { ascending: true })
    .limit(1);

  if (pendingResp.error) {
    throw new Error(
      `No se pudo consultar el evento Outbox de la campaña: ${pendingResp.error.message}`
    );
  }

  const candidate = (
    Array.isArray(pendingResp.data) ? pendingResp.data[0] : null
  ) as OutboxEventRow | null;

  const summary: OutboxBatchSummary & {
    targetedCampaignId: string;
    dispatchResult?: Awaited<
      ReturnType<typeof processCampaignDispatchOutboxEvent>
    >;
  } = {
    targetedCampaignId: params.campaignId,
    claimed: 0,
    completed: 0,
    retried: 0,
    deadLettered: 0,
    errors: [],
  };

  if (!candidate) {
    return summary;
  }

  // Conditionally claim ONLY this single PENDING event (zero impact on other queue rows)
  const claimResp = await params.adminClient.database
    .from("outbox_events")
    .update({
      status: "PROCESSING",
      attempts: Number(candidate.attempts ?? 0) + 1,
      locked_until: lockedUntilIso,
    })
    .eq("id", candidate.id)
    .eq("status", "PENDING")
    .select("*")
    .maybeSingle();

  if (claimResp.error || !claimResp.data) {
    return summary;
  }

  const claimed = claimResp.data as OutboxEventRow;
  summary.claimed = 1;

  try {
    const dispatchResult = await processCampaignDispatchOutboxEvent({
      adminClient: params.adminClient,
      businessId: claimed.business_id,
      campaignId: params.campaignId,
      env: params.env,
      fetchImpl: params.fetchImpl,
      apnsTransport: params.apnsTransport,
      apnsCaPem: params.apnsCaPem,
    });
    summary.dispatchResult = dispatchResult;

    await params.adminClient.database.rpc("rpc_complete_outbox_event", {
      p_event_id: claimed.id,
    });
    summary.completed = 1;
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : `Error desconocido procesando campaña dirigida (${nowIso})`;
    const backoff = computeOutboxBackoffSeconds(claimed.attempts);
    const failRes = await params.adminClient.database.rpc("rpc_fail_outbox_event", {
      p_event_id: claimed.id,
      p_error_message: message,
      p_backoff_seconds: backoff,
    });

    const finalStatus = (failRes.data as { status?: string } | null)?.status;
    if (finalStatus === "FAILED" || claimed.attempts >= claimed.max_attempts) {
      summary.deadLettered = 1;
    } else {
      summary.retried = 1;
    }

    summary.errors.push({
      eventId: claimed.id,
      eventType: claimed.event_type,
      message,
    });
  }

  return summary;
}
