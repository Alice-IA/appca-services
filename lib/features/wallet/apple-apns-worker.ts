import { randomUUID } from "node:crypto";
import type { InsForgeClient } from "@insforge/sdk";
import { computeOutboxBackoffSeconds } from "@/lib/features/outbox/outbox-processor";
import type { ApnsTransportFn } from "./apple-apns";
import { OutboxLeaseLostError, syncAccountWallets } from "./wallet-sync-service";

export interface AppleWalletPushJobRow {
  id: string;
  business_id: string;
  loyalty_account_id: string;
  source_outbox_event_id?: string | null;
  balance_version: number;
  correlation_id: string;
  status: string;
  attempts: number;
  max_attempts: number;
  locked_until?: string | null;
  lease_token?: string | null;
}

export type ApplePushErrorCategory =
  | "TRANSIENT"
  | "INVALID_CONFIGURATION"
  | "DISABLED"
  | "LEASE_LOST"
  | "WRITE_ERROR"
  | "ERROR";

export interface AppleWalletPushBatchSummary {
  claimed: number;
  completed: number;
  retried: number;
  deadLettered: number;
  leaseLost: number;
  leaseRenewed: number;
  writeErrors: number;
  deferredForLeaseBudget: number;
  applePushStats: {
    apnsAccepted: number;
    invalidTokensRemoved: number;
    stale410Preserved: number;
    apnsTransientFailed: number;
    apnsInvalidConfig: number;
    apnsDisabled: number;
    apnsFailed: number;
    skippedNoDevices: number;
    skippedStale: number;
  };
  errors: Array<{
    jobId: string;
    loyaltyAccountId: string;
    category: ApplePushErrorCategory;
    message: string;
  }>;
}

class ApplePushCategorizedError extends Error {
  readonly category: Extract<
    ApplePushErrorCategory,
    "TRANSIENT" | "INVALID_CONFIGURATION" | "DISABLED" | "ERROR"
  >;

  constructor(
    category: Extract<
      ApplePushErrorCategory,
      "TRANSIENT" | "INVALID_CONFIGURATION" | "DISABLED" | "ERROR"
    >,
    message: string
  ) {
    super(message);
    this.name = "ApplePushCategorizedError";
    this.category = category;
  }
}

function parseTimestampMs(raw: string | null | undefined, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

/**
 * Dedicated worker consuming `public.apple_wallet_push_jobs` outside checkout requests
 * and completely decoupled from `public.outbox_events` (Google Wallet / campaigns / emails).
 *
 * Guarantees:
 * - Exclusive fenced leases (`lease_token`) via `rpc_claim_apple_wallet_push_jobs`,
 *   `rpc_renew_apple_wallet_push_lease`, `rpc_complete_apple_wallet_push_job`,
 *   and `rpc_fail_apple_wallet_push_job`.
 * - Verifies lease ownership BEFORE persisting any `wallet_device_registrations` updates/deletes.
 * - Bounds total execution time to the lease window and checks every DB write result.
 * - Never rolls back confirmed loyalty transactions or double-credits balances on APNs failure.
 */
export async function processAppleWalletPushBatch(params: {
  adminClient: InsForgeClient;
  batchSize?: number;
  lockSeconds?: number;
  leaseToken?: string;
  maxBatchDurationMs?: number;
  leaseRenewalMarginMs?: number;
  env?: Record<string, string | undefined>;
  apnsTransport?: ApnsTransportFn;
  apnsCaPem?: string;
  apnsMaxAttempts?: number;
  apnsRetryBaseDelayMs?: number;
  apnsTimeoutMs?: number;
  now?: () => number;
}): Promise<AppleWalletPushBatchSummary> {
  const now = params.now ?? Date.now;
  const batchSize = Math.max(1, Math.min(100, Math.floor(params.batchSize ?? 25)));
  const lockSeconds = Math.max(15, Math.min(900, Math.floor(params.lockSeconds ?? 120)));
  const workerLeaseToken = params.leaseToken ?? randomUUID();
  const leaseDurationMs = lockSeconds * 1000;
  const renewalMarginMs = Math.max(
    1_000,
    Math.min(
      Math.floor(leaseDurationMs / 2),
      params.leaseRenewalMarginMs ?? Math.min(15_000, Math.floor(leaseDurationMs / 4))
    )
  );
  const batchStartMs = now();
  const maxBatchDurationMs =
    params.maxBatchDurationMs ?? Math.max(5_000, leaseDurationMs - renewalMarginMs);
  const batchHardDeadlineMs = batchStartMs + maxBatchDurationMs;

  const claimRes = await params.adminClient.database.rpc(
    "rpc_claim_apple_wallet_push_jobs",
    {
      p_batch_size: batchSize,
      p_lock_seconds: lockSeconds,
      p_lease_token: workerLeaseToken,
    }
  );

  if (claimRes.error) {
    throw new Error(
      `No se pudieron reclamar trabajos APNs de Apple Wallet: ${claimRes.error.message}`
    );
  }

  const claimedJobs = (
    Array.isArray(claimRes.data) ? claimRes.data : []
  ) as AppleWalletPushJobRow[];

  const summary: AppleWalletPushBatchSummary = {
    claimed: claimedJobs.length,
    completed: 0,
    retried: 0,
    deadLettered: 0,
    leaseLost: 0,
    leaseRenewed: 0,
    writeErrors: 0,
    deferredForLeaseBudget: 0,
    applePushStats: {
      apnsAccepted: 0,
      invalidTokensRemoved: 0,
      stale410Preserved: 0,
      apnsTransientFailed: 0,
      apnsInvalidConfig: 0,
      apnsDisabled: 0,
      apnsFailed: 0,
      skippedNoDevices: 0,
      skippedStale: 0,
    },
    errors: [],
  };

  for (const job of claimedJobs) {
    const jobLeaseToken =
      typeof job.lease_token === "string" && job.lease_token.trim()
        ? job.lease_token.trim()
        : workerLeaseToken;
    let lockedUntilMs = parseTimestampMs(
      job.locked_until,
      batchStartMs + leaseDurationMs
    );

    const currentMs = now();
    if (currentMs >= batchHardDeadlineMs) {
      summary.deferredForLeaseBudget += 1;
      continue;
    }

    const remainingLeaseMs = lockedUntilMs - currentMs;
    if (remainingLeaseMs <= 0) {
      summary.leaseLost += 1;
      summary.errors.push({
        jobId: job.id,
        loyaltyAccountId: job.loyalty_account_id,
        category: "LEASE_LOST",
        message: "La reserva (lease) del trabajo APNs expiró antes de iniciar su procesamiento.",
      });
      continue;
    }

    if (remainingLeaseMs <= renewalMarginMs) {
      const renewRes = await params.adminClient.database.rpc(
        "rpc_renew_apple_wallet_push_lease",
        {
          p_job_id: job.id,
          p_lease_token: jobLeaseToken,
          p_lock_seconds: lockSeconds,
        }
      );

      const renewPayload = renewRes.data as {
        renewed?: boolean;
        lockedUntil?: string;
      } | null;

      if (renewRes.error || renewPayload?.renewed !== true) {
        summary.leaseLost += 1;
        summary.errors.push({
          jobId: job.id,
          loyaltyAccountId: job.loyalty_account_id,
          category: "LEASE_LOST",
          message:
            renewRes.error?.message ??
            "No fue posible renovar la reserva del trabajo APNs; otro worker pudo reclamarlo.",
        });
        continue;
      }

      summary.leaseRenewed += 1;
      lockedUntilMs = parseTimestampMs(
        renewPayload.lockedUntil,
        now() + leaseDurationMs
      );
    }

    const jobWorkDeadlineMs = Math.min(
      batchHardDeadlineMs,
      Math.max(
        now() + 250,
        lockedUntilMs - Math.min(2_000, Math.floor(renewalMarginMs / 2))
      )
    );

    const assertLeaseActive = async (): Promise<boolean> => {
      if (now() >= lockedUntilMs) {
        return false;
      }
      const verifyRes = await params.adminClient.database.rpc(
        "rpc_renew_apple_wallet_push_lease",
        {
          p_job_id: job.id,
          p_lease_token: jobLeaseToken,
          p_lock_seconds: lockSeconds,
        }
      );
      const verifyPayload = verifyRes.data as {
        renewed?: boolean;
        lockedUntil?: string;
      } | null;
      if (verifyRes.error || verifyPayload?.renewed !== true) {
        return false;
      }
      summary.leaseRenewed += 1;
      lockedUntilMs = parseTimestampMs(
        verifyPayload.lockedUntil,
        now() + leaseDurationMs
      );
      return true;
    };

    try {
      const outcomes = await syncAccountWallets({
        adminClient: params.adminClient,
        businessId: job.business_id,
        loyaltyAccountId: job.loyalty_account_id,
        eventBalanceVersion: Number(job.balance_version ?? 0),
        platforms: ["APPLE"],
        env: params.env,
        apnsTransport: params.apnsTransport,
        apnsCaPem: params.apnsCaPem,
        apnsMaxAttempts: params.apnsMaxAttempts,
        apnsRetryBaseDelayMs: params.apnsRetryBaseDelayMs,
        apnsTimeoutMs: params.apnsTimeoutMs,
        apnsDeadlineMs: jobWorkDeadlineMs,
        assertLeaseActive,
        now,
      });

      const appleOutcome = outcomes.find((o) => o.platform === "APPLE");
      if (appleOutcome) {
        summary.applePushStats.apnsAccepted += appleOutcome.apnsAcceptedCount ?? 0;
        summary.applePushStats.invalidTokensRemoved +=
          appleOutcome.invalidTokensRemovedCount ?? 0;
        summary.applePushStats.stale410Preserved +=
          appleOutcome.stale410PreservedCount ?? 0;

        if (appleOutcome.status === "NO_REGISTERED_DEVICES") {
          summary.applePushStats.skippedNoDevices += 1;
        } else if (appleOutcome.status === "SKIPPED_STALE") {
          summary.applePushStats.skippedStale += 1;
        } else if (
          appleOutcome.status === "DISABLED" &&
          (appleOutcome.eligibleDevicesCount ?? appleOutcome.registeredDevicesCount ?? 0) > 0
        ) {
          summary.applePushStats.apnsDisabled += 1;
          summary.applePushStats.apnsFailed += 1;
          throw new ApplePushCategorizedError(
            "DISABLED",
            `[APNS_DISABLED] ${appleOutcome.reason ?? "APNs deshabilitado en este entorno."}`
          );
        } else if (
          (appleOutcome.status === "INVALID_CONFIGURATION" ||
            appleOutcome.status === "SKIPPED_ENVIRONMENT_MISMATCH" ||
            appleOutcome.status === "PENDING_CONFIGURATION") &&
          (appleOutcome.eligibleDevicesCount ?? appleOutcome.registeredDevicesCount ?? 0) > 0
        ) {
          summary.applePushStats.apnsInvalidConfig += 1;
          summary.applePushStats.apnsFailed += 1;
          throw new ApplePushCategorizedError(
            "INVALID_CONFIGURATION",
            `[APNS_INVALID_CONFIG] ${appleOutcome.reason ?? "Configuración APNs inválida."}`
          );
        } else if (appleOutcome.status === "FAILED") {
          summary.applePushStats.apnsTransientFailed +=
            appleOutcome.failedCount ?? 1;
          summary.applePushStats.apnsFailed += appleOutcome.failedCount ?? 1;
          const cat =
            appleOutcome.failureCategory === "INVALID_CONFIGURATION"
              ? "INVALID_CONFIGURATION"
              : "TRANSIENT";
          throw new ApplePushCategorizedError(
            cat,
            `[APNS_TRANSIENT] ${appleOutcome.reason ?? "Fallo transitorio al enviar APNs."}`
          );
        }
      }

      const completeRes = await params.adminClient.database.rpc(
        "rpc_complete_apple_wallet_push_job",
        {
          p_job_id: job.id,
          p_lease_token: jobLeaseToken,
        }
      );

      if (completeRes.error) {
        summary.writeErrors += 1;
        summary.errors.push({
          jobId: job.id,
          loyaltyAccountId: job.loyalty_account_id,
          category: "WRITE_ERROR",
          message: `No se pudo confirmar COMPLETED en cola APNs: ${completeRes.error.message}`,
        });
        continue;
      }

      const completeData = completeRes.data as {
        updated?: boolean;
        reason?: string;
      } | null;
      if (completeData && completeData.updated === false) {
        summary.leaseLost += 1;
        summary.errors.push({
          jobId: job.id,
          loyaltyAccountId: job.loyalty_account_id,
          category: "LEASE_LOST",
          message: `Reserva perdida al completar trabajo APNs (${completeData.reason ?? "LEASE_LOST"}).`,
        });
        continue;
      }

      summary.completed += 1;
    } catch (err) {
      if (err instanceof OutboxLeaseLostError) {
        summary.leaseLost += 1;
        summary.errors.push({
          jobId: job.id,
          loyaltyAccountId: job.loyalty_account_id,
          category: "LEASE_LOST",
          message: err.message,
        });
        continue;
      }

      const category: ApplePushErrorCategory =
        err instanceof ApplePushCategorizedError ? err.category : "ERROR";
      const message =
        err instanceof Error
          ? err.message
          : "Error desconocido procesando trabajo APNs de Apple Wallet.";
      const backoff = computeOutboxBackoffSeconds(job.attempts);

      const failRes = await params.adminClient.database.rpc(
        "rpc_fail_apple_wallet_push_job",
        {
          p_job_id: job.id,
          p_lease_token: jobLeaseToken,
          p_error_message: message,
          p_backoff_seconds: backoff,
        }
      );

      if (failRes.error) {
        summary.writeErrors += 1;
        summary.errors.push({
          jobId: job.id,
          loyaltyAccountId: job.loyalty_account_id,
          category: "WRITE_ERROR",
          message: `No se pudo registrar fallo en cola APNs: ${failRes.error.message}`,
        });
        continue;
      }

      const failData = failRes.data as {
        updated?: boolean;
        status?: string;
        reason?: string;
      } | null;
      if (failData && failData.updated === false) {
        summary.leaseLost += 1;
        summary.errors.push({
          jobId: job.id,
          loyaltyAccountId: job.loyalty_account_id,
          category: "LEASE_LOST",
          message: `Reserva perdida al registrar fallo APNs (${failData.reason ?? "LEASE_LOST"}).`,
        });
        continue;
      }

      const finalStatus = failData?.status;
      if (finalStatus === "FAILED" || job.attempts >= job.max_attempts) {
        summary.deadLettered += 1;
      } else {
        summary.retried += 1;
      }

      summary.errors.push({
        jobId: job.id,
        loyaltyAccountId: job.loyalty_account_id,
        category,
        message,
      });
    }
  }

  return summary;
}
