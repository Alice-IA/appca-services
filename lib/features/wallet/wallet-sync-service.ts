import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, normalizeInsForgeError } from "@/lib/insforge/errors";
import { recordWalletPlatformPromotionalConsent } from "@/lib/features/loyalty/wallet-promotional-consent";
import { generateOpaqueToken } from "@/lib/security/pin";
import type { LoyaltyProgramType } from "@/lib/types/domain";
import {
  doesPassMatchApnsTopic,
  getAppleApnsConfig,
  getAppleApnsReadiness,
  sendApplePassUpdatePushes,
  type ApnsTransportFn,
} from "./apple-apns";
import {
  deriveStableApplePassAuthToken,
  getAppleWalletConfig,
  getAppleWalletSigningReadiness,
  signAndPackageApplePass,
  verifyApplePassTokenHash,
} from "./apple-wallet";
import {
  buildGoogleLoyaltyObjectId,
  generateAddToGoogleWalletLink,
  getGoogleWalletConfig,
  isGoogleWalletConfigured,
  syncGoogleWalletPass,
} from "./google-wallet";
import {
  shouldSyncWalletVersion,
  type WalletPassRenderContext,
  type WalletSyncOutcome,
} from "./types";

function normalizeOptionalAssetUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function normalizeDesignLinks(
  raw: unknown
): Array<{ label: string; url: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ label: string; url: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const url = typeof rec.url === "string" ? rec.url.trim() : "";
    if (label && url && /^https?:\/\//i.test(url)) {
      out.push({ label, url });
    }
  }
  return out;
}

function normalizeDesignExtraSections(
  raw: unknown
): Array<{ title: string; content: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ title: string; content: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const content = typeof rec.content === "string" ? rec.content.trim() : "";
    if (title && content) {
      out.push({ title, content });
    }
  }
  return out;
}

/**
 * Computes the latest valid ISO timestamp among a list of candidate timestamps
 * using numeric epoch comparison (safe across mixed timezone offsets and fractional seconds).
 */
export function computeEffectivePassUpdatedAtIso(
  timestamps: Array<string | null | undefined>
): string | null {
  let latestIso: string | null = null;
  let latestMs = -Infinity;

  for (const raw of timestamps) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) continue;
    if (ms > latestMs) {
      latestMs = ms;
      latestIso = raw;
    }
  }

  return latestIso;
}

/**
 * Evaluates HTTP `If-Modified-Since` at RFC 9110 whole-second granularity so
 * unchanged passes reliably receive `304 Not Modified` even when database timestamps
 * include sub-second milliseconds, while any later second triggers a fresh `200`.
 */
export function isPassUnmodifiedSince(
  effectiveUpdatedAt: string | null | undefined,
  ifModifiedSince: string | null | undefined
): boolean {
  if (!effectiveUpdatedAt || !ifModifiedSince) return false;
  const updatedMs = Date.parse(effectiveUpdatedAt);
  const sinceMs = Date.parse(ifModifiedSince);
  if (!Number.isFinite(updatedMs) || !Number.isFinite(sinceMs)) return false;
  return Math.floor(updatedMs / 1000) <= Math.floor(sinceMs / 1000);
}

export interface LatestAppleCampaignMessage {
  id: string;
  title: string | null;
  message: string;
  updatedAt: string;
}

/**
 * Loads the newest non-cancelled Apple Wallet manual campaign/notification message
 * applicable to each loyalty account from existing `notification_deliveries` and
 * `notifications` tables (zero schema changes required).
 *
 * Uses stable timestamps (`notification_deliveries.created_at` / `notifications.sent_at`)
 * so PassKit `list_updated_passes` and `If-Modified-Since` invalidate once per campaign
 * without creating download loops, even when balance and `balance_version` do not change.
 */
async function loadLatestAppleCampaignMessagesByAccounts(params: {
  adminClient: InsForgeClient;
  accounts: Array<{
    loyaltyAccountId: string;
    businessId: string;
    customerId: string;
    programId: string;
  }>;
}): Promise<Map<string, LatestAppleCampaignMessage>> {
  const result = new Map<string, LatestAppleCampaignMessage>();
  const validAccounts = params.accounts.filter(
    (a) => a.loyaltyAccountId && a.businessId && a.customerId
  );
  if (validAccounts.length === 0) return result;

  const uniqueCustomerIds = Array.from(
    new Set(validAccounts.map((a) => a.customerId))
  );

  type Candidate = LatestAppleCampaignMessage & {
    businessId: string;
    customerId: string;
    programId: string | null;
    loyaltyAccountId: string | null;
  };
  const candidates: Candidate[] = [];

  // 1. Batch campaign deliveries (`notification_deliveries` + `campaigns`)
  try {
    const delResp = await params.adminClient.database
      .from("notification_deliveries")
      .select(
        "id, business_id, customer_id, status, created_at, campaigns(title, message, status, audience_config)"
      )
      .eq("channel", "APPLE_WALLET")
      .in("status", ["PENDING", "ACCEPTED", "DELIVERED"])
      .in("customer_id", uniqueCustomerIds);

    if (!delResp.error && Array.isArray(delResp.data)) {
      for (const raw of delResp.data as Array<Record<string, unknown>>) {
        const rawCamp = Array.isArray(raw.campaigns)
          ? (raw.campaigns[0] as Record<string, unknown> | undefined)
          : (raw.campaigns as Record<string, unknown> | null | undefined);
        if (!rawCamp) continue;
        if (String(rawCamp.status ?? "") === "CANCELLED") continue;
        const msg = typeof rawCamp.message === "string" ? rawCamp.message.trim() : "";
        const updatedAt =
          typeof raw.created_at === "string" ? raw.created_at : null;
        if (!msg || !updatedAt || !Number.isFinite(Date.parse(updatedAt))) continue;
        const audienceConfig =
          (rawCamp.audience_config as Record<string, unknown> | null | undefined) ??
          null;
        const targetProgramId =
          typeof audienceConfig?.programId === "string" &&
          audienceConfig.programId.trim()
            ? audienceConfig.programId.trim()
            : null;
        candidates.push({
          id: String(raw.id ?? ""),
          businessId: String(raw.business_id ?? ""),
          customerId: String(raw.customer_id ?? ""),
          programId: targetProgramId,
          loyaltyAccountId: null,
          title:
            typeof rawCamp.title === "string" && rawCamp.title.trim()
              ? rawCamp.title.trim()
              : null,
          message: msg,
          updatedAt,
        });
      }
    }
  } catch {
    // Table unavailable in minimal unit mocks or transient read issue — never block pass rendering
  }

  // 2. Direct/recovery notifications (`notifications`)
  try {
    const notifResp = await params.adminClient.database
      .from("notifications")
      .select(
        "id, business_id, customer_id, loyalty_account_id, title, message, sent_at, created_at"
      )
      .eq("channel", "APPLE_WALLET")
      .in("status", ["ACCEPTED", "SENT"])
      .in("customer_id", uniqueCustomerIds);

    if (!notifResp.error && Array.isArray(notifResp.data)) {
      for (const raw of notifResp.data as Array<Record<string, unknown>>) {
        const msg = typeof raw.message === "string" ? raw.message.trim() : "";
        const updatedAt =
          typeof raw.sent_at === "string" && raw.sent_at.trim()
            ? raw.sent_at
            : typeof raw.created_at === "string"
              ? raw.created_at
              : null;
        if (!msg || !updatedAt || !Number.isFinite(Date.parse(updatedAt))) continue;
        candidates.push({
          id: String(raw.id ?? ""),
          businessId: String(raw.business_id ?? ""),
          customerId: String(raw.customer_id ?? ""),
          programId: null,
          loyaltyAccountId:
            typeof raw.loyalty_account_id === "string" &&
            raw.loyalty_account_id.trim()
              ? raw.loyalty_account_id.trim()
              : null,
          title:
            typeof raw.title === "string" && raw.title.trim()
              ? raw.title.trim()
              : null,
          message: msg,
          updatedAt,
        });
      }
    }
  } catch {
    // Table unavailable in minimal unit mocks or transient read issue — never block pass rendering
  }

  if (candidates.length === 0) return result;

  for (const acc of validAccounts) {
    let best: LatestAppleCampaignMessage | null = null;
    let bestMs = -Infinity;

    for (const c of candidates) {
      if (c.businessId !== acc.businessId || c.customerId !== acc.customerId) {
        continue;
      }
      if (c.loyaltyAccountId && c.loyaltyAccountId !== acc.loyaltyAccountId) {
        continue;
      }
      if (c.programId && c.programId !== acc.programId) {
        continue;
      }
      const ms = Date.parse(c.updatedAt);
      if (ms > bestMs) {
        bestMs = ms;
        best = {
          id: c.id,
          title: c.title,
          message: c.message,
          updatedAt: c.updatedAt,
        };
      }
    }

    if (best) {
      result.set(acc.loyaltyAccountId, best);
    }
  }

  return result;
}

/**
 * Resolves the true content-modification timestamp for one or more Apple Wallet passes
 * by combining `wallet_passes.created_at` with the latest mutation timestamp across the
 * rendered source-of-truth entities (`loyalty_accounts`, `card_designs` where `is_current`,
 * `loyalty_programs`, active `loyalty_program_versions`, active `rewards`, `businesses`,
 * `customers`, and the latest Apple Wallet campaign/notification message for the account).
 *
 * Crucially, this detects published design edits (e.g. `background_color` changes in
 * `card_designs`) AND non-balance manual campaign messages without relying on
 * `wallet_passes.updated_at` — avoiding both stale `204`/`304` responses AND
 * download-triggered `updated_at` loops.
 */
export async function resolveApplePassesEffectiveUpdatedAt(params: {
  adminClient: InsForgeClient;
  passes: Array<{
    loyaltyAccountId: string;
    createdAt?: string | null;
    updatedAt?: string | null;
  }>;
}): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (params.passes.length === 0) return result;

  const uniqueAccountIds = Array.from(
    new Set(params.passes.map((p) => p.loyaltyAccountId).filter(Boolean))
  );

  const accountRowsById = new Map<string, Record<string, unknown>>();
  if (uniqueAccountIds.length > 0) {
    const resp = await params.adminClient.database
      .from("loyalty_accounts")
      .select(
        "id, business_id, customer_id, program_id, updated_at, businesses(updated_at), customers(updated_at), loyalty_programs(updated_at, card_designs(updated_at, is_current), loyalty_program_versions(created_at, effective_until), rewards(updated_at, status))"
      )
      .in("id", uniqueAccountIds);

    if (!resp.error && Array.isArray(resp.data)) {
      for (const row of resp.data as Array<Record<string, unknown>>) {
        if (typeof row.id === "string") {
          accountRowsById.set(row.id, row);
        }
      }
    }
  }

  const campaignMessageByAccount = await loadLatestAppleCampaignMessagesByAccounts({
    adminClient: params.adminClient,
    accounts: Array.from(accountRowsById.values())
      .filter(
        (acc) =>
          typeof acc.id === "string" &&
          typeof acc.business_id === "string" &&
          typeof acc.customer_id === "string"
      )
      .map((acc) => ({
        loyaltyAccountId: String(acc.id),
        businessId: String(acc.business_id),
        customerId: String(acc.customer_id),
        programId: String(acc.program_id ?? ""),
      })),
  });

  for (const pass of params.passes) {
    const acc = accountRowsById.get(pass.loyaltyAccountId);
    const sourceTimestamps: Array<string | null | undefined> = [];

    if (acc) {
      sourceTimestamps.push(acc.updated_at as string | null | undefined);

      const biz = acc.businesses as { updated_at?: string | null } | null | undefined;
      const cust = acc.customers as { updated_at?: string | null } | null | undefined;
      const prog = acc.loyalty_programs as
        | {
            updated_at?: string | null;
            card_designs?: Array<{ updated_at?: string | null; is_current?: boolean }>;
            loyalty_program_versions?: Array<{
              created_at?: string | null;
              effective_until?: string | null;
            }>;
            rewards?: Array<{ updated_at?: string | null; status?: string }>;
          }
        | null
        | undefined;

      sourceTimestamps.push(biz?.updated_at, cust?.updated_at, prog?.updated_at);

      const designs = prog?.card_designs ?? [];
      const currentDesign = designs.find((d) => d.is_current) ?? designs[0];
      sourceTimestamps.push(currentDesign?.updated_at);

      const versions = prog?.loyalty_program_versions ?? [];
      const activeVersion = versions.find((v) => v.effective_until == null) ?? versions[0];
      sourceTimestamps.push(activeVersion?.created_at);

      const activeRewards = (prog?.rewards ?? []).filter(
        (r) => r && r.status !== "INACTIVE" && r.status !== "ARCHIVED"
      );
      for (const reward of activeRewards) {
        sourceTimestamps.push(reward.updated_at);
      }

      const latestCampaignMsg = campaignMessageByAccount.get(pass.loyaltyAccountId);
      if (latestCampaignMsg?.updatedAt) {
        sourceTimestamps.push(latestCampaignMsg.updatedAt);
      }
    }

    const latestSource = computeEffectivePassUpdatedAtIso(sourceTimestamps);
    const effective = latestSource
      ? computeEffectivePassUpdatedAtIso([pass.createdAt, latestSource])
      : computeEffectivePassUpdatedAtIso([pass.updatedAt, pass.createdAt]);

    if (effective) {
      result.set(pass.loyaltyAccountId, effective);
    }
  }

  return result;
}

export async function loadPassRenderContext(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  qrCardToken?: string;
}): Promise<WalletPassRenderContext> {
  const { adminClient, businessId, loyaltyAccountId } = params;

  const { data: acc, error: accErr } = await adminClient.database
    .from("loyalty_accounts")
    .select(
      "id, business_id, customer_id, program_id, status, balance, balance_version, welcome_bonus_status, businesses(name, currency, logo_url), customers(full_name), loyalty_programs(name, type, status, card_designs(background_color, foreground_color, label_color, logo_url, strip_image_url, icon_url, design_config, is_current), loyalty_program_versions(rules, effective_until), rewards(name, description, required_balance, status))"
    )
    .eq("business_id", businessId)
    .eq("id", loyaltyAccountId)
    .single();

  if (accErr || !acc) {
    throw normalizeInsForgeError(
      accErr,
      "Cuenta de fidelización no encontrada para sincronización Wallet."
    );
  }

  // Never emit a provisional Wallet pass while a published welcome bonus is still pending.
  if ((acc as Record<string, unknown>).welcome_bonus_status === "PENDING") {
    throw new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message:
        "Tu bono de bienvenida aún se está acreditando. Reintenta emitir tu tarjeta en unos segundos.",
    });
  }

  const biz = acc.businesses as unknown as {
    name?: string;
    currency?: string;
    logo_url?: string | null;
  } | null;
  const cust = acc.customers as unknown as { full_name?: string } | null;
  const prog = acc.loyalty_programs as unknown as {
    name?: string;
    type?: LoyaltyProgramType;
    status?: string;
    card_designs?: Array<Record<string, unknown>>;
    loyalty_program_versions?: Array<{
      rules?: Record<string, unknown>;
      effective_until?: string | null;
    }>;
    rewards?: Array<{
      name?: string;
      description?: string | null;
      required_balance?: number;
      status?: string;
    }>;
  } | null;

  const designs = prog?.card_designs ?? [];
  const design = designs.find((d) => d.is_current) ?? designs[0] ?? {};
  const designConfig =
    (design.design_config as Record<string, unknown> | null | undefined) ?? {};
  const versions = prog?.loyalty_program_versions ?? [];
  const activeVersion = versions.find((v) => v.effective_until == null) ?? versions[0];
  const balance = Number(acc.balance ?? 0);

  const activeRewards = (prog?.rewards ?? [])
    .filter((r) => r && r.status !== "INACTIVE" && r.status !== "ARCHIVED" && r.name)
    .sort((a, b) => Number(a.required_balance ?? 0) - Number(b.required_balance ?? 0));

  let targetValue: number | null = null;
  let rewardName: string | null = null;

  if (prog?.type === "VISITS") {
    targetValue = Number(activeVersion?.rules?.stampsRequired ?? 5);
    const ruleReward =
      typeof activeVersion?.rules?.rewardName === "string"
        ? activeVersion.rules.rewardName.trim()
        : "";
    rewardName = ruleReward || activeRewards[0]?.name?.trim() || null;
  } else if (prog?.type === "POINTS") {
    const nextReward =
      activeRewards.find((r) => Number(r.required_balance ?? 0) > balance) ??
      activeRewards[activeRewards.length - 1] ??
      null;
    if (nextReward) {
      const reqBal = Number(nextReward.required_balance ?? 0);
      targetValue = Number.isFinite(reqBal) && reqBal > 0 ? reqBal : null;
      rewardName = nextReward.name?.trim() || null;
    }
  }

  const configuredBusinessName =
    typeof designConfig.businessName === "string" && designConfig.businessName.trim()
      ? designConfig.businessName.trim()
      : null;
  const designLogoUrl = normalizeOptionalAssetUrl(design.logo_url);
  const businessLogoUrl = normalizeOptionalAssetUrl(biz?.logo_url);
  const designIconUrl = normalizeOptionalAssetUrl(design.icon_url);
  const designStripImageUrl = normalizeOptionalAssetUrl(design.strip_image_url);
  const designTerms =
    typeof designConfig.terms === "string" && designConfig.terms.trim()
      ? designConfig.terms.trim()
      : null;

  const latestCampaignMessages = await loadLatestAppleCampaignMessagesByAccounts({
    adminClient,
    accounts: [
      {
        loyaltyAccountId: String(acc.id),
        businessId,
        customerId: String(acc.customer_id),
        programId: String(acc.program_id),
      },
    ],
  });

  return {
    businessId,
    businessName: configuredBusinessName ?? biz?.name ?? "Appca",
    programId: String(acc.program_id),
    programName: prog?.name ?? "Programa de lealtad",
    programType: prog?.type ?? "VISITS",
    loyaltyAccountId: String(acc.id),
    customerId: String(acc.customer_id),
    customerName: cust?.full_name ?? "Cliente",
    balance,
    balanceVersion: Number(acc.balance_version ?? 0),
    targetValue,
    rewardName,
    currency: biz?.currency ?? "MXN",
    qrCardToken: params.qrCardToken ?? `pulso-account-${String(acc.id)}`,
    serialNumber: `PULSO-${String(acc.id).slice(0, 12).toUpperCase()}`,
    design: {
      backgroundColor: String(design.background_color ?? "#D94F26"),
      foregroundColor: String(design.foreground_color ?? "#FFFFFF"),
      labelColor: String(design.label_color ?? "#FFE7DC"),
      logoUrl: designLogoUrl ?? businessLogoUrl ?? null,
      stripImageUrl: designStripImageUrl,
      iconUrl: designIconUrl,
      terms: designTerms,
      links: normalizeDesignLinks(designConfig.links),
      extraSections: normalizeDesignExtraSections(designConfig.extraSections),
    },
    active: acc.status === "ACTIVE" && prog?.status === "ACTIVE",
    latestCampaignMessage: latestCampaignMessages.get(String(acc.id)) ?? null,
  };
}

export class OutboxLeaseLostError extends Error {
  constructor(message = "La reserva (lease) del evento expiró antes de persistir resultados.") {
    super(message);
    this.name = "OutboxLeaseLostError";
  }
}

async function reevaluateRegistrationAfterMissedConditionalWrite(params: {
  adminClient: InsForgeClient;
  walletPassId: string;
  registrationId: string;
  targetVersion: number;
}): Promise<{ needsRetry: boolean; readError: boolean }> {
  const res = await params.adminClient.database
    .from("wallet_device_registrations")
    .select("id, push_token, updated_at, last_apns_accepted_version")
    .eq("id", params.registrationId)
    .eq("wallet_pass_id", params.walletPassId)
    .maybeSingle();

  if (res.error) {
    return { needsRetry: true, readError: true };
  }

  // Row no longer exists (e.g., concurrently unregistered by device DELETE /v1/devices/...)
  if (!res.data) {
    return { needsRetry: false, readError: false };
  }

  // Row still exists: if another newer acceptance already reached or exceeded
  // `targetVersion`, no retry is needed and we must NOT regress the stored version.
  const currentAcceptedVersion = Number(
    (res.data as Record<string, unknown>).last_apns_accepted_version ?? 0
  );
  if (currentAcceptedVersion >= params.targetVersion) {
    return { needsRetry: false, readError: false };
  }

  // Row was concurrently mutated (e.g., rotated push_token or refreshed updated_at)
  // and still has NOT been accepted by APNs for `targetVersion` -> must retry!
  return { needsRetry: true, readError: false };
}

/**
 * Synchronizes Wallet passes strictly from PostgreSQL's `loyalty_accounts` source of truth.
 * Enforces `balance_version` monotonicity so out-of-order events never regress displayed balances.
 */
export async function syncAccountWallets(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  eventBalanceVersion: number;
  env?: Record<string, string | undefined>;
  platforms?: Array<"GOOGLE" | "APPLE">;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  apnsCaPem?: string;
  apnsMaxAttempts?: number;
  apnsRetryBaseDelayMs?: number;
  apnsTimeoutMs?: number;
  apnsDeadlineMs?: number;
  assertLeaseActive?: () => Promise<boolean>;
  now?: () => number;
}): Promise<WalletSyncOutcome[]> {
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now;
  const targetPlatforms = new Set<"GOOGLE" | "APPLE">(
    params.platforms ?? ["GOOGLE", "APPLE"]
  );
  const outcomes: WalletSyncOutcome[] = [];
  const ctx = await loadPassRenderContext({
    adminClient: params.adminClient,
    businessId: params.businessId,
    loyaltyAccountId: params.loyaltyAccountId,
  });

  // Always check existing wallet_passes records
  const { data: passes, error: passesErr } = await params.adminClient.database
    .from("wallet_passes")
    .select("id, platform, last_synced_version, external_identifier, serial_number")
    .eq("business_id", params.businessId)
    .eq("loyalty_account_id", params.loyaltyAccountId);

  if (passesErr) {
    throw new Error("No fue posible consultar los pases Wallet de la cuenta.");
  }

  const googlePass = (passes ?? []).find((p) => p.platform === "GOOGLE");
  const applePass = (passes ?? []).find((p) => p.platform === "APPLE");

  // 1. Google Wallet synchronization — isolated so a Google failure NEVER blocks Apple APNs.
  // Background sync NEVER creates a new Google Wallet pass for accounts that have not
  // explicitly issued one (first issuance happens strictly via `issueGoogleWalletSaveLink`
  // when the customer clicks "Añadir a Google Wallet").
  if (targetPlatforms.has("GOOGLE")) {
    try {
      if (!googlePass?.id) {
        outcomes.push({
          platform: "GOOGLE",
          status: "NO_ISSUED_PASS",
          reason:
            "La cuenta no tiene un pase de Google Wallet emitido; la sincronización en segundo plano omite la creación de pases nuevos.",
        });
      } else {
        const lastGoogleVersion = Number(googlePass.last_synced_version ?? -1);
        if (!shouldSyncWalletVersion(ctx.balanceVersion, lastGoogleVersion)) {
          outcomes.push({
            platform: "GOOGLE",
            status: "SKIPPED_STALE",
            syncedVersion: lastGoogleVersion,
            reason: `Versión actual (${ctx.balanceVersion}) <= última sincronizada (${lastGoogleVersion}).`,
          });
        } else if (!isGoogleWalletConfigured(env)) {
          outcomes.push({
            platform: "GOOGLE",
            status: "PENDING_CONFIGURATION",
            reason: "Credenciales de Google Wallet aún no configuradas en Secrets/env.",
          });
        } else {
          const config = getGoogleWalletConfig(env);
          const synced = await syncGoogleWalletPass({
            config,
            context: ctx,
            fetchImpl: params.fetchImpl,
          });

          const syncedAtIso = new Date(now()).toISOString();
          if (params.assertLeaseActive && !(await params.assertLeaseActive())) {
            throw new OutboxLeaseLostError(
              "Reserva expirada antes de persistir sincronización de Google Wallet."
            );
          }

          const updRes = await params.adminClient.database
            .from("wallet_passes")
            .update({
              external_identifier: synced.objectId,
              status: ctx.active ? "ACTIVE" : "REVOKED",
              last_synced_version: ctx.balanceVersion,
              last_synced_at: syncedAtIso,
            })
            .eq("id", googlePass.id)
            .lt("last_synced_version", ctx.balanceVersion);
          if (updRes.error) {
            throw new Error(
              "No fue posible guardar el estado sincronizado de Google Wallet."
            );
          }

          outcomes.push({
            platform: "GOOGLE",
            status: "SYNCED",
            externalId: synced.objectId,
            syncedVersion: ctx.balanceVersion,
          });
        }
      }
    } catch (googleErr) {
      if (googleErr instanceof OutboxLeaseLostError) {
        throw googleErr;
      }
      const msg =
        googleErr instanceof Error
          ? googleErr.message.slice(0, 240)
          : "Error sincronizando Google Wallet.";
      outcomes.push({
        platform: "GOOGLE",
        status: "FAILED",
        failureCategory: "TRANSIENT",
        retryableFailure: true,
        reason: msg,
      });
    }
  }

  // 2. Apple Wallet PassKit automatic update push via APNs HTTP/2 mTLS
  // IMPORTANT: Never use pass-level `wallet_passes.last_synced_version` to suppress
  // APNs pushes across all devices. If Device A downloads the pass while Device B's
  // APNs push failed, Device B MUST remain eligible for retry via per-device tracking.
  if (targetPlatforms.has("APPLE")) {
    if (!applePass?.id) {
      outcomes.push({
        platform: "APPLE",
        status: "NO_REGISTERED_DEVICES",
        deliveryStage: "NO_DEVICES_REGISTERED",
        registeredDevicesCount: 0,
        eligibleDevicesCount: 0,
        reason: "La cuenta aún no tiene un pase de Apple Wallet emitido.",
      });
    } else {
      const regResp = await params.adminClient.database
        .from("wallet_device_registrations")
        .select(
          "id, device_library_identifier, push_token, updated_at, created_at, last_apns_accepted_version"
        )
        .eq("wallet_pass_id", applePass.id);

      if (regResp.error) {
        outcomes.push({
          platform: "APPLE",
          status: "FAILED",
          deliveryStage: "APNS_FAILED",
          failureCategory: "TRANSIENT",
          retryableFailure: true,
          reason:
            "No fue posible leer dispositivos Apple Wallet registrados para enviar APNs.",
        });
      } else {
        const registrations = (
          (regResp.data ?? []) as Array<{
            id?: unknown;
            device_library_identifier?: unknown;
            push_token?: unknown;
            updated_at?: unknown;
            created_at?: unknown;
            last_apns_accepted_version?: unknown;
          }>
        )
          .filter((row) => typeof row.id === "string" && row.id.trim().length > 0)
          .map((row) => ({
            id: String(row.id),
            deviceLibraryIdentifier: String(row.device_library_identifier ?? ""),
            pushToken: String(row.push_token ?? ""),
            updatedAt:
              typeof row.updated_at === "string" ? row.updated_at : null,
            createdAt:
              typeof row.created_at === "string" ? row.created_at : null,
            lastApnsAcceptedVersion: Number(row.last_apns_accepted_version ?? 0),
          }));

        if (registrations.length === 0) {
          outcomes.push({
            platform: "APPLE",
            status: "NO_REGISTERED_DEVICES",
            deliveryStage: "NO_DEVICES_REGISTERED",
            externalId:
              typeof applePass.external_identifier === "string"
                ? applePass.external_identifier
                : undefined,
            registeredDevicesCount: 0,
            eligibleDevicesCount: 0,
            reason:
              "El pase de Apple Wallet no tiene dispositivos registrados para push.",
          });
        } else {
          // Per-device eligibility: only devices that have not yet had APNs accept
          // `ctx.balanceVersion` (or newer) need a push.
          const eligibleRegistrations = registrations.filter((reg) =>
            shouldSyncWalletVersion(ctx.balanceVersion, reg.lastApnsAcceptedVersion)
          );

          if (eligibleRegistrations.length === 0) {
            outcomes.push({
              platform: "APPLE",
              status: "SKIPPED_STALE",
              deliveryStage: "APNS_ACCEPTED",
              externalId:
                typeof applePass.external_identifier === "string"
                  ? applePass.external_identifier
                  : undefined,
              syncedVersion: ctx.balanceVersion,
              registeredDevicesCount: registrations.length,
              eligibleDevicesCount: 0,
              reason: `Todos los dispositivos registrados ya recibieron aceptación APNs para la versión ${ctx.balanceVersion}.`,
            });
          } else {
            const apnsReadiness = getAppleApnsReadiness(env);
            const apnsConfig = getAppleApnsConfig(env);

            if (apnsReadiness.status === "DISABLED") {
              outcomes.push({
                platform: "APPLE",
                status: "DISABLED",
                deliveryStage: "APNS_DISABLED",
                failureCategory: "DISABLED",
                registeredDevicesCount: registrations.length,
                eligibleDevicesCount: eligibleRegistrations.length,
                retryableFailure: false,
                reason:
                  apnsReadiness.reason ??
                  "APNs de Apple Wallet está deshabilitado en este entorno.",
              });
            } else if (
              apnsReadiness.status === "INVALID_CONFIGURATION" ||
              !apnsConfig
            ) {
              outcomes.push({
                platform: "APPLE",
                status: "INVALID_CONFIGURATION",
                deliveryStage: "APNS_CONFIGURATION_ERROR",
                failureCategory: "INVALID_CONFIGURATION",
                registeredDevicesCount: registrations.length,
                eligibleDevicesCount: eligibleRegistrations.length,
                retryableFailure: false,
                reason:
                  apnsReadiness.reason ??
                  "Configuración APNs de Apple Wallet inválida en este entorno.",
              });
            } else if (
              !doesPassMatchApnsTopic(
                typeof applePass.external_identifier === "string"
                  ? applePass.external_identifier
                  : null,
                apnsConfig.passTypeId
              )
            ) {
              outcomes.push({
                platform: "APPLE",
                status: "INVALID_CONFIGURATION",
                deliveryStage: "APNS_CONFIGURATION_ERROR",
                failureCategory: "INVALID_CONFIGURATION",
                externalId:
                  typeof applePass.external_identifier === "string"
                    ? applePass.external_identifier
                    : undefined,
                registeredDevicesCount: registrations.length,
                eligibleDevicesCount: eligibleRegistrations.length,
                retryableFailure: false,
                reason:
                  "El Pass Type ID del pase no coincide con el Pass Type ID APNs activo; envío omitido para evitar cruces de entorno.",
              });
            } else {
              const batch = await sendApplePassUpdatePushes({
                config: apnsConfig,
                registrations: eligibleRegistrations,
                maxAttempts: params.apnsMaxAttempts,
                retryBaseDelayMs: params.apnsRetryBaseDelayMs,
                timeoutMs: params.apnsTimeoutMs,
                deadlineMs: params.apnsDeadlineMs,
                caPem: params.apnsCaPem,
                transport: params.apnsTransport,
                now,
              });

              // Verify outbox lease is STILL active & owned BEFORE persisting any
              // per-device APNs acceptance updates or invalid-token deletions.
              const hasDeviceWrites =
                batch.acceptedRegistrations.length > 0 ||
                batch.deletableRegistrations.length > 0;
              if (
                hasDeviceWrites &&
                params.assertLeaseActive &&
                !(await params.assertLeaseActive())
              ) {
                throw new OutboxLeaseLostError(
                  "Reserva expirada antes de persistir resultados APNs en wallet_device_registrations."
                );
              }

              let persistenceWriteError: string | null = null;
              let concurrentRotationPendingCount = 0;
              const acceptedAtIso = new Date(now()).toISOString();

              // Record per-device APNs acceptance conditionally on the exact token,
              // revision, AND monotonic version (`last_apns_accepted_version < ctx.balanceVersion`)
              // so a late acceptance can NEVER regress a newer version.
              // If 0 rows are affected, re-evaluate the current registration before
              // allowing the event to complete (catches concurrent token rotation).
              for (const accepted of batch.acceptedRegistrations) {
                let updQuery = params.adminClient.database
                  .from("wallet_device_registrations")
                  .update({
                    last_apns_accepted_version: ctx.balanceVersion,
                    last_apns_accepted_at: acceptedAtIso,
                  })
                  .eq("id", accepted.registrationId)
                  .eq("wallet_pass_id", applePass.id)
                  .eq("push_token", accepted.attemptedPushToken)
                  .lt("last_apns_accepted_version", ctx.balanceVersion);
                if (accepted.attemptedUpdatedAt) {
                  updQuery = updQuery.eq("updated_at", accepted.attemptedUpdatedAt);
                }
                const updRes = await updQuery.select("id");
                if (updRes.error) {
                  persistenceWriteError =
                    "No fue posible persistir el estado de aceptación APNs por dispositivo.";
                } else {
                  const affected = Array.isArray(updRes.data) ? updRes.data.length : 0;
                  if (affected === 0) {
                    const reeval = await reevaluateRegistrationAfterMissedConditionalWrite({
                      adminClient: params.adminClient,
                      walletPassId: String(applePass.id),
                      registrationId: accepted.registrationId,
                      targetVersion: ctx.balanceVersion,
                    });
                    if (reeval.readError) {
                      persistenceWriteError =
                        "No fue posible re-evaluar el registro tras escritura condicional sin filas.";
                    } else if (reeval.needsRetry) {
                      concurrentRotationPendingCount += 1;
                    }
                  }
                }
              }

              // Conditionally delete rejected invalid-token registrations ONLY when the row
              // still matches the exact push_token and updated_at revision attempted.
              // If 0 rows are affected, re-evaluate the registration before completing!
              let removedCount = 0;
              for (const del of batch.deletableRegistrations) {
                let delQuery = params.adminClient.database
                  .from("wallet_device_registrations")
                  .delete()
                  .eq("id", del.registrationId)
                  .eq("wallet_pass_id", applePass.id)
                  .eq("push_token", del.attemptedPushToken);
                if (del.attemptedUpdatedAt) {
                  delQuery = delQuery.eq("updated_at", del.attemptedUpdatedAt);
                }
                const delRes = await delQuery.select("id");
                if (delRes.error) {
                  persistenceWriteError =
                    "No fue posible depurar un registro APNs inválido.";
                } else {
                  const deletedRows = Array.isArray(delRes.data)
                    ? delRes.data.length
                    : 0;
                  removedCount += deletedRows;
                  if (deletedRows === 0) {
                    const reeval = await reevaluateRegistrationAfterMissedConditionalWrite({
                      adminClient: params.adminClient,
                      walletPassId: String(applePass.id),
                      registrationId: del.registrationId,
                      targetVersion: ctx.balanceVersion,
                    });
                    if (reeval.readError) {
                      persistenceWriteError =
                        "No fue posible re-evaluar el registro tras borrado condicional sin filas.";
                    } else if (reeval.needsRetry) {
                      concurrentRotationPendingCount += 1;
                    }
                  }
                }
              }

              // IMPORTANT: Do NOT update `wallet_passes.last_synced_version` on APNs 200.
              // `last_synced_version` advances strictly when Wallet fetches `GET /v1/passes/...`.
              if (batch.configurationErrorCount > 0) {
                outcomes.push({
                  platform: "APPLE",
                  status: "INVALID_CONFIGURATION",
                  deliveryStage: "APNS_CONFIGURATION_ERROR",
                  failureCategory: "INVALID_CONFIGURATION",
                  externalId: apnsConfig.passTypeId,
                  registeredDevicesCount: registrations.length,
                  eligibleDevicesCount: eligibleRegistrations.length,
                  apnsAcceptedCount: batch.apnsAcceptedCount,
                  invalidTokensRemovedCount: removedCount,
                  stale410PreservedCount: batch.stale410PreservedCount,
                  failedCount: batch.failedCount,
                  retryableFailure: false,
                  reason:
                    batch.configurationErrorSummary ??
                    "Configuración o credencial APNs inválida para el Pass Type ID.",
                });
              } else if (
                batch.failedCount > 0 ||
                persistenceWriteError ||
                concurrentRotationPendingCount > 0
              ) {
                outcomes.push({
                  platform: "APPLE",
                  status: "FAILED",
                  deliveryStage: "APNS_FAILED",
                  failureCategory:
                    persistenceWriteError ||
                    concurrentRotationPendingCount > 0 ||
                    batch.retryableFailure
                      ? "TRANSIENT"
                      : "NON_TRANSIENT",
                  externalId: apnsConfig.passTypeId,
                  registeredDevicesCount: registrations.length,
                  eligibleDevicesCount: eligibleRegistrations.length,
                  apnsAcceptedCount: batch.apnsAcceptedCount,
                  invalidTokensRemovedCount: removedCount,
                  stale410PreservedCount: batch.stale410PreservedCount,
                  failedCount:
                    batch.failedCount + concurrentRotationPendingCount,
                  retryableFailure: Boolean(
                    persistenceWriteError ||
                      concurrentRotationPendingCount > 0 ||
                      batch.retryableFailure
                  ),
                  reason:
                    persistenceWriteError ??
                    (concurrentRotationPendingCount > 0
                      ? "El token o revisión del dispositivo cambió durante el envío APNs; se requiere reintento para el registro vigente."
                      : batch.lastErrorSummary ??
                        "APNs rechazó o no respondió a la notificación de actualización."),
                });
              } else if (batch.stale410PreservedCount > 0) {
                // Device re-registered after Apple's 410 timestamp or 410 lacked a valid
                // timestamp; keep registration and retry rather than deleting or marking delivered.
                outcomes.push({
                  platform: "APPLE",
                  status: "FAILED",
                  deliveryStage: "APNS_FAILED",
                  failureCategory: "TRANSIENT",
                  externalId: apnsConfig.passTypeId,
                  registeredDevicesCount: registrations.length,
                  eligibleDevicesCount: eligibleRegistrations.length,
                  apnsAcceptedCount: batch.apnsAcceptedCount,
                  invalidTokensRemovedCount: removedCount,
                  stale410PreservedCount: batch.stale410PreservedCount,
                  failedCount: batch.stale410PreservedCount,
                  retryableFailure: true,
                  reason:
                    "APNs devolvió 410 sin timestamp válido o anterior al registro vigente; se conserva el dispositivo para reintento.",
                });
              } else if (batch.apnsAcceptedCount > 0) {
                outcomes.push({
                  platform: "APPLE",
                  status: "APNS_ACCEPTED",
                  deliveryStage: "APNS_ACCEPTED",
                  externalId: apnsConfig.passTypeId,
                  registeredDevicesCount: registrations.length,
                  eligibleDevicesCount: eligibleRegistrations.length,
                  apnsAcceptedCount: batch.apnsAcceptedCount,
                  invalidTokensRemovedCount: removedCount,
                  stale410PreservedCount: 0,
                  failedCount: 0,
                  reason:
                    "APNs aceptó la notificación vacía; pendiente que Apple Wallet descargue el pase actualizado.",
                });
              } else {
                outcomes.push({
                  platform: "APPLE",
                  status: "INVALID_TOKENS_REMOVED",
                  deliveryStage: "NO_DEVICES_REGISTERED",
                  externalId: apnsConfig.passTypeId,
                  registeredDevicesCount: registrations.length,
                  eligibleDevicesCount: eligibleRegistrations.length,
                  apnsAcceptedCount: 0,
                  invalidTokensRemovedCount: removedCount,
                  stale410PreservedCount: 0,
                  failedCount: 0,
                  reason:
                    "Los registros APNs inválidos coincidentes fueron depurados; no quedan dispositivos pendientes para este pase.",
                });
              }
            }
          }
        }
      }
    }
  }

  return outcomes;
}

/**
 * Generates an "Add to Google Wallet" Save link and ensures the `wallet_passes` row exists.
 */
export async function issueGoogleWalletSaveLink(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  qrCardToken: string;
  walletPromotionalConsentToken?: string | null;
  origins?: string[];
  env?: Record<string, string | undefined>;
}): Promise<{
  saveUrl: string;
  addToGoogleWalletUrl: string;
  classId: string;
  objectId: string;
  appleStatus: { ready: boolean; missing: string[] };
}> {
  const env = params.env ?? process.env;
  if (!isGoogleWalletConfigured(env)) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message:
        "Google Wallet aún no está disponible. Intenta de nuevo más tarde.",
    });
  }

  const config = getGoogleWalletConfig(env);
  const ctx = await loadPassRenderContext({
    adminClient: params.adminClient,
    businessId: params.businessId,
    loyaltyAccountId: params.loyaltyAccountId,
    qrCardToken: params.qrCardToken,
  });

  const link = generateAddToGoogleWalletLink({
    config,
    context: ctx,
    origins: params.origins,
  });

  const objectId = buildGoogleLoyaltyObjectId(config.issuerId, ctx.loyaltyAccountId);

  const existing = await params.adminClient.database
    .from("wallet_passes")
    .select("id")
    .eq("loyalty_account_id", ctx.loyaltyAccountId)
    .eq("platform", "GOOGLE")
    .maybeSingle();

  const nowIso = new Date().toISOString();
  const passWriteResp = existing.data?.id
    ? await params.adminClient.database
        .from("wallet_passes")
        .update({
          external_identifier: objectId,
          status: ctx.active ? "ACTIVE" : "REVOKED",
          last_synced_version: ctx.balanceVersion,
          last_synced_at: nowIso,
        })
        .eq("id", existing.data.id)
    : await params.adminClient.database.from("wallet_passes").insert([
        {
          business_id: params.businessId,
          loyalty_account_id: ctx.loyaltyAccountId,
          platform: "GOOGLE",
          external_identifier: objectId,
          serial_number: ctx.serialNumber,
          status: ctx.active ? "ACTIVE" : "REVOKED",
          last_synced_version: ctx.balanceVersion,
          last_synced_at: nowIso,
        },
      ]);

  if (passWriteResp?.error) {
    throw normalizeInsForgeError(
      passWriteResp.error,
      "No fue posible registrar el pase de Google Wallet."
    );
  }

  if (params.walletPromotionalConsentToken) {
    const consentEnv =
      params.env?.PULSO_OPERATOR_SESSION_SECRET || params.env?.INSFORGE_API_KEY
        ? params.env
        : undefined;
    await recordWalletPlatformPromotionalConsent({
      adminClient: params.adminClient,
      businessId: params.businessId,
      customerId: ctx.customerId,
      loyaltyAccountId: ctx.loyaltyAccountId,
      qrCardToken: params.qrCardToken,
      platform: "GOOGLE",
      consentToken: params.walletPromotionalConsentToken,
      env: consentEnv,
    });
  }

  return {
    saveUrl: link.url,
    addToGoogleWalletUrl: link.url,
    classId: link.classId,
    objectId: link.objectId,
    appleStatus: getAppleWalletSigningReadiness(env),
  };
}

const APPLE_PASS_PERSISTENCE_ERROR_MESSAGE =
  "No pudimos generar tu tarjeta de Apple Wallet. Intenta de nuevo.";
const APPLE_PASS_LEGACY_CONFLICT_MESSAGE =
  "Ya existe un pase de Apple Wallet activo emitido con credenciales anteriores para esta cuenta. Conservamos tu pase actual sin cambios; usa tu tarjeta instalada o muestra tu código en caja.";

/**
 * In-process per-account mutex serializing concurrent Apple Wallet pass issuance
 * requests for the same `loyaltyAccountId` so simultaneous retries never race on
 * read-then-insert against `wallet_passes`.
 */
const appleIssuanceQueues = new Map<string, Promise<unknown>>();

function runSerializedByAccount<T>(
  accountKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = appleIssuanceQueues.get(accountKey) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  const tracked = next
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (appleIssuanceQueues.get(accountKey) === tracked) {
        appleIssuanceQueues.delete(accountKey);
      }
    });
  appleIssuanceQueues.set(accountKey, tracked);
  return next;
}

interface PersistedApplePassRow {
  id: string;
  external_identifier: string | null;
  serial_number: string | null;
  auth_token_hash: string | null;
}

function isConfirmedApplePassRow(
  row: PersistedApplePassRow | null | undefined,
  expected: {
    passTypeIdentifier: string;
    serialNumber: string;
    authTokenHash: string;
  }
): boolean {
  if (!row || !row.id) return false;
  return (
    row.external_identifier === expected.passTypeIdentifier &&
    row.serial_number === expected.serialNumber &&
    verifyApplePassTokenHash(row.auth_token_hash, expected.authTokenHash)
  );
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; statusCode?: unknown };
  if (String(e.code ?? "") === "23505" || e.statusCode === 409) return true;
  const msg = String(e.message ?? "").toLowerCase();
  return msg.includes("duplicate key") || msg.includes("unique constraint");
}

function makeSanitizedPersistenceError(correlationId?: string): PulsoBackendError {
  return new PulsoBackendError({
    code: "INTERNAL_ERROR",
    status: 500,
    message: APPLE_PASS_PERSISTENCE_ERROR_MESSAGE,
    correlationId,
  });
}

function makeLegacyPassConflictError(correlationId?: string): PulsoBackendError {
  return new PulsoBackendError({
    code: "CONFLICT",
    status: 409,
    message: APPLE_PASS_LEGACY_CONFLICT_MESSAGE,
    correlationId,
  });
}

/**
 * Signs and packages a real Apple Wallet `.pkpass` bundle for an authorized loyalty account
 * and confirms persistence of `(external_identifier, serial_number, auth_token_hash)` in
 * `wallet_passes` BEFORE returning the `.pkpass` binary.
 *
 * Guarantees:
 * - Explicit checks on every `wallet_passes` read and write; never delivers a `.pkpass`
 *   if persistence fails or cannot be confirmed.
 * - Serializes concurrent requests per account (plus unique-constraint race recovery)
 *   to prevent duplicate rows.
 * - Never silently overwrites an existing `auth_token_hash` that differs from the derived
 *   token (e.g., a legacy pass or secret rotation); preserves the installed pass and
 *   returns a controlled `409 CONFLICT`.
 */
export async function issueAppleWalletPass(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  qrCardToken: string;
  walletPromotionalConsentToken?: string | null;
  env?: Record<string, string | undefined>;
  requestOrigin?: string | null;
  fetchImpl?: typeof fetch;
  correlationId?: string;
}): Promise<{
  pkpassBuffer: Buffer;
  filename: string;
  serialNumber: string;
  passTypeIdentifier: string;
}> {
  // Validate Apple signing configuration upfront before querying or mutating DB state
  getAppleWalletConfig(params.env, params.correlationId, {
    requestOrigin: params.requestOrigin,
  });

  return runSerializedByAccount(
    `${params.businessId}:${params.loyaltyAccountId}`,
    async () => {
      const ctx = await loadPassRenderContext({
        adminClient: params.adminClient,
        businessId: params.businessId,
        loyaltyAccountId: params.loyaltyAccountId,
        qrCardToken: params.qrCardToken,
      });

      const { rawToken: authToken, tokenHash: authTokenHash } =
        deriveStableApplePassAuthToken({
          businessId: params.businessId,
          loyaltyAccountId: ctx.loyaltyAccountId,
          serialNumber: ctx.serialNumber,
          env: params.env,
        });

      const readExisting = async (): Promise<PersistedApplePassRow | null> => {
        const resp = await params.adminClient.database
          .from("wallet_passes")
          .select("id, external_identifier, serial_number, auth_token_hash")
          .eq("loyalty_account_id", ctx.loyaltyAccountId)
          .eq("platform", "APPLE")
          .maybeSingle();

        if (resp.error) {
          throw makeSanitizedPersistenceError(params.correlationId);
        }

        return (resp.data as PersistedApplePassRow | null) ?? null;
      };

      const existingRow = await readExisting();

      // Guard: if a pass already exists with a DIFFERENT non-empty auth_token_hash
      // (legacy random-token pass or rotated secret), preserve it untouched and return 409.
      if (
        existingRow?.auth_token_hash &&
        existingRow.auth_token_hash.trim().length > 0 &&
        !verifyApplePassTokenHash(existingRow.auth_token_hash, authTokenHash)
      ) {
        throw makeLegacyPassConflictError(params.correlationId);
      }

      const packaged = await signAndPackageApplePass({
        context: ctx,
        authenticationToken: authToken,
        env: params.env,
        requestOrigin: params.requestOrigin,
        fetchImpl: params.fetchImpl,
        correlationId: params.correlationId,
      });

      const expectedIdentity = {
        passTypeIdentifier: packaged.passTypeIdentifier,
        serialNumber: ctx.serialNumber,
        authTokenHash,
      };
      const nowIso = new Date().toISOString();

      const updateExistingAndConfirm = async (rowId: string): Promise<void> => {
        const updateResp = await params.adminClient.database
          .from("wallet_passes")
          .update({
            external_identifier: packaged.passTypeIdentifier,
            serial_number: ctx.serialNumber,
            auth_token_hash: authTokenHash,
            status: ctx.active ? "ACTIVE" : "REVOKED",
            last_synced_version: ctx.balanceVersion,
            last_synced_at: nowIso,
          })
          .eq("id", rowId)
          .select("id, external_identifier, serial_number, auth_token_hash")
          .single();

        if (updateResp.error) {
          throw makeSanitizedPersistenceError(params.correlationId);
        }

        const confirmed = updateResp.data as PersistedApplePassRow | null;
        if (!isConfirmedApplePassRow(confirmed, expectedIdentity)) {
          throw makeSanitizedPersistenceError(params.correlationId);
        }
      };

      if (existingRow?.id) {
        await updateExistingAndConfirm(existingRow.id);
      } else {
        const insertResp = await params.adminClient.database
          .from("wallet_passes")
          .insert([
            {
              business_id: params.businessId,
              loyalty_account_id: ctx.loyaltyAccountId,
              platform: "APPLE",
              external_identifier: packaged.passTypeIdentifier,
              serial_number: ctx.serialNumber,
              auth_token_hash: authTokenHash,
              status: ctx.active ? "ACTIVE" : "REVOKED",
              last_synced_version: ctx.balanceVersion,
              last_synced_at: nowIso,
            },
          ])
          .select("id, external_identifier, serial_number, auth_token_hash")
          .single();

        if (insertResp.error) {
          // Cross-instance concurrent insert race: re-read and verify/preserve atomically
          if (isUniqueConstraintError(insertResp.error)) {
            const racedRow = await readExisting();
            if (!racedRow) {
              throw makeSanitizedPersistenceError(params.correlationId);
            }
            if (
              racedRow.auth_token_hash &&
              racedRow.auth_token_hash.trim().length > 0 &&
              !verifyApplePassTokenHash(racedRow.auth_token_hash, authTokenHash)
            ) {
              throw makeLegacyPassConflictError(params.correlationId);
            }
            if (!isConfirmedApplePassRow(racedRow, expectedIdentity)) {
              await updateExistingAndConfirm(racedRow.id);
            }
          } else {
            throw makeSanitizedPersistenceError(params.correlationId);
          }
        } else {
          const confirmed = insertResp.data as PersistedApplePassRow | null;
          if (!isConfirmedApplePassRow(confirmed, expectedIdentity)) {
            throw makeSanitizedPersistenceError(params.correlationId);
          }
        }
      }

      if (params.walletPromotionalConsentToken) {
        const consentEnv =
          params.env?.PULSO_OPERATOR_SESSION_SECRET || params.env?.INSFORGE_API_KEY
            ? params.env
            : undefined;
        await recordWalletPlatformPromotionalConsent({
          adminClient: params.adminClient,
          businessId: params.businessId,
          customerId: ctx.customerId,
          loyaltyAccountId: ctx.loyaltyAccountId,
          qrCardToken: params.qrCardToken,
          platform: "APPLE",
          consentToken: params.walletPromotionalConsentToken,
          correlationId: params.correlationId,
          env: consentEnv,
        });
      }

      return {
        pkpassBuffer: packaged.pkpassBuffer,
        filename: packaged.filename,
        serialNumber: ctx.serialNumber,
        passTypeIdentifier: packaged.passTypeIdentifier,
      };
    }
  );
}

/**
 * Generates the latest signed `.pkpass` for Apple Wallet's PassKit Web Service
 * (`GET /v1/passes/{passTypeIdentifier}/{serialNumber}`).
 * Reuses the verified `authenticationToken` from `Authorization: ApplePass ...`
 * and mints a fresh active 256-bit QR token so the updated pass remains scannable at checkout.
 */
export async function buildLatestAppleWalletPass(params: {
  adminClient: InsForgeClient;
  walletPassId: string;
  businessId: string;
  loyaltyAccountId: string;
  authenticationToken: string;
  env?: Record<string, string | undefined>;
  requestOrigin?: string | null;
  fetchImpl?: typeof fetch;
  correlationId?: string;
}): Promise<{
  pkpassBuffer: Buffer;
  filename: string;
  balanceVersion: number;
}> {
  getAppleWalletConfig(params.env, params.correlationId, {
    requestOrigin: params.requestOrigin,
  });

  const { rawToken: freshQrToken, tokenHash: freshQrTokenHash } =
    generateOpaqueToken();

  const tokenInsert = await params.adminClient.database
    .from("loyalty_card_tokens")
    .insert([
      {
        business_id: params.businessId,
        loyalty_account_id: params.loyaltyAccountId,
        token_hash: freshQrTokenHash,
        status: "ACTIVE",
      },
    ]);

  if (tokenInsert.error) {
    throw normalizeInsForgeError(
      tokenInsert.error,
      "No fue posible actualizar el pase digital.",
      params.correlationId
    );
  }

  const ctx = await loadPassRenderContext({
    adminClient: params.adminClient,
    businessId: params.businessId,
    loyaltyAccountId: params.loyaltyAccountId,
    qrCardToken: freshQrToken,
  });

  const packaged = await signAndPackageApplePass({
    context: ctx,
    authenticationToken: params.authenticationToken,
    env: params.env,
    requestOrigin: params.requestOrigin,
    fetchImpl: params.fetchImpl,
    correlationId: params.correlationId,
  });

  await params.adminClient.database
    .from("wallet_passes")
    .update({
      external_identifier: packaged.passTypeIdentifier,
      status: ctx.active ? "ACTIVE" : "REVOKED",
      last_synced_version: ctx.balanceVersion,
      last_synced_at: new Date().toISOString(),
    })
    .eq("id", params.walletPassId);

  return {
    pkpassBuffer: packaged.pkpassBuffer,
    filename: packaged.filename,
    balanceVersion: ctx.balanceVersion,
  };
}

export interface AppleCampaignPushResult {
  outcome:
    | "APNS_ACCEPTED"
    | "NO_REGISTERED_DEVICES"
    | "INVALID_TOKENS_REMOVED"
    | "DISABLED"
    | "INVALID_CONFIGURATION"
    | "FAILED";
  passTypeId?: string;
  registeredDevicesCount: number;
  apnsAcceptedCount: number;
  invalidTokensRemovedCount: number;
  failedCount: number;
  retryableFailure: boolean;
  reason: string;
}

/**
 * Sends Apple Wallet PassKit update pushes (`{}`) for a non-balance manual campaign or
 * announcement to all registered iOS devices of the customer's active Apple pass(es).
 *
 * Isolation guarantees:
 * - Completely separate from `syncAccountWallets` and `apple_wallet_push_jobs` (never
 *   alters the working balance APNs flow).
 * - Bypasses `last_apns_accepted_version` deduplication so a campaign message can update
 *   the installed pass even when balance and `balance_version` have NOT changed.
 * - Never mutates `wallet_device_registrations.last_apns_accepted_version` or
 *   `wallet_passes.last_synced_version`.
 * - Enforces APNs Pass Type ID topic isolation and conditional invalid-token cleanup.
 */
export async function sendAppleWalletCampaignPush(params: {
  adminClient: InsForgeClient;
  businessId: string;
  customerId: string;
  loyaltyAccountId?: string | null;
  programId?: string | null;
  env?: Record<string, string | undefined>;
  apnsTransport?: ApnsTransportFn;
  apnsCaPem?: string;
  apnsMaxAttempts?: number;
  apnsRetryBaseDelayMs?: number;
  apnsTimeoutMs?: number;
  now?: () => number;
}): Promise<AppleCampaignPushResult> {
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now;

  // 1. Check APNs readiness upfront (explicitly distinguishes DISABLED vs INVALID_CONFIGURATION)
  const apnsReadiness = getAppleApnsReadiness(env);
  const apnsConfig = getAppleApnsConfig(env);

  if (apnsReadiness.status === "DISABLED") {
    return {
      outcome: "DISABLED",
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 0,
      retryableFailure: false,
      reason:
        apnsReadiness.reason ??
        "APNs de Apple Wallet está deshabilitado en este entorno.",
    };
  }

  if (apnsReadiness.status === "INVALID_CONFIGURATION" || !apnsConfig) {
    return {
      outcome: "INVALID_CONFIGURATION",
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 1,
      retryableFailure: false,
      reason:
        apnsReadiness.reason ??
        "Configuración APNs de Apple Wallet inválida en este entorno.",
    };
  }

  // 2. Resolve target active loyalty account(s) for this customer
  let targetAccountIds: string[] = [];
  if (params.loyaltyAccountId) {
    targetAccountIds = [params.loyaltyAccountId];
  } else {
    const accResp = await params.adminClient.database
      .from("loyalty_accounts")
      .select("id, program_id, status")
      .eq("business_id", params.businessId)
      .eq("customer_id", params.customerId)
      .eq("status", "ACTIVE");

    if (accResp.error) {
      return {
        outcome: "FAILED",
        passTypeId: apnsConfig.passTypeId,
        registeredDevicesCount: 0,
        apnsAcceptedCount: 0,
        invalidTokensRemovedCount: 0,
        failedCount: 1,
        retryableFailure: true,
        reason: "No fue posible consultar las cuentas activas del cliente.",
      };
    }

    targetAccountIds = ((accResp.data ?? []) as Array<Record<string, unknown>>)
      .filter((row) =>
        params.programId ? String(row.program_id ?? "") === params.programId : true
      )
      .map((row) => String(row.id ?? ""))
      .filter(Boolean);
  }

  if (targetAccountIds.length === 0) {
    return {
      outcome: "NO_REGISTERED_DEVICES",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 0,
      retryableFailure: false,
      reason: "El cliente no tiene una cuenta activa elegible para Apple Wallet.",
    };
  }

  // 3. Load active Apple Wallet pass(es) matching the active environment Pass Type ID
  const passesResp = await params.adminClient.database
    .from("wallet_passes")
    .select("id, loyalty_account_id, external_identifier, status")
    .eq("business_id", params.businessId)
    .eq("platform", "APPLE")
    .in("loyalty_account_id", targetAccountIds);

  if (passesResp.error) {
    return {
      outcome: "FAILED",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 1,
      retryableFailure: true,
      reason: "No fue posible consultar los pases de Apple Wallet del cliente.",
    };
  }

  const activePasses = ((passesResp.data ?? []) as Array<Record<string, unknown>>).filter(
    (p) => typeof p.id === "string" && String(p.status ?? "ACTIVE") === "ACTIVE"
  );

  if (activePasses.length === 0) {
    return {
      outcome: "NO_REGISTERED_DEVICES",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 0,
      retryableFailure: false,
      reason: "El cliente aún no tiene un pase de Apple Wallet emitido.",
    };
  }

  const topicMatchedPasses = activePasses.filter((p) =>
    doesPassMatchApnsTopic(
      typeof p.external_identifier === "string" ? p.external_identifier : null,
      apnsConfig.passTypeId
    )
  );

  if (topicMatchedPasses.length === 0) {
    return {
      outcome: "INVALID_CONFIGURATION",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 1,
      retryableFailure: false,
      reason:
        "El Pass Type ID del pase no coincide con el Pass Type ID APNs activo; envío omitido para evitar cruces de entorno.",
    };
  }

  const passIds = topicMatchedPasses.map((p) => String(p.id));
  const regResp = await params.adminClient.database
    .from("wallet_device_registrations")
    .select("id, wallet_pass_id, device_library_identifier, push_token, updated_at, created_at")
    .in("wallet_pass_id", passIds);

  if (regResp.error) {
    return {
      outcome: "FAILED",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 1,
      retryableFailure: true,
      reason:
        "No fue posible leer dispositivos Apple Wallet registrados para enviar APNs.",
    };
  }

  const passIdByRegistrationId = new Map<string, string>();
  const registrations = ((regResp.data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => typeof row.id === "string" && row.id.trim().length > 0)
    .map((row) => {
      const regId = String(row.id);
      if (typeof row.wallet_pass_id === "string") {
        passIdByRegistrationId.set(regId, row.wallet_pass_id);
      }
      return {
        id: regId,
        deviceLibraryIdentifier: String(row.device_library_identifier ?? ""),
        pushToken: String(row.push_token ?? ""),
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
        createdAt: typeof row.created_at === "string" ? row.created_at : null,
      };
    });

  if (registrations.length === 0) {
    return {
      outcome: "NO_REGISTERED_DEVICES",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: 0,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: 0,
      failedCount: 0,
      retryableFailure: false,
      reason:
        "Sin dispositivos Apple Wallet registrados para este cliente (pase no instalado o sin registro PassKit).",
    };
  }

  // 4. Send empty `{}` PassKit push to ALL registered devices (bypassing balance_version dedupe)
  const batch = await sendApplePassUpdatePushes({
    config: apnsConfig,
    registrations,
    maxAttempts: params.apnsMaxAttempts,
    retryBaseDelayMs: params.apnsRetryBaseDelayMs,
    timeoutMs: params.apnsTimeoutMs,
    caPem: params.apnsCaPem,
    transport: params.apnsTransport,
    now,
  });

  // 5. Conditionally purge confirmed invalid tokens (never mutates last_apns_accepted_version)
  let removedCount = 0;
  for (const del of batch.deletableRegistrations) {
    const wpId = passIdByRegistrationId.get(del.registrationId);
    let delQuery = params.adminClient.database
      .from("wallet_device_registrations")
      .delete()
      .eq("id", del.registrationId)
      .eq("push_token", del.attemptedPushToken);
    if (wpId) {
      delQuery = delQuery.eq("wallet_pass_id", wpId);
    }
    if (del.attemptedUpdatedAt) {
      delQuery = delQuery.eq("updated_at", del.attemptedUpdatedAt);
    }
    const delRes = await delQuery.select("id");
    if (!delRes.error && Array.isArray(delRes.data)) {
      removedCount += delRes.data.length;
    }
  }

  if (batch.configurationErrorCount > 0) {
    return {
      outcome: "INVALID_CONFIGURATION",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: registrations.length,
      apnsAcceptedCount: batch.apnsAcceptedCount,
      invalidTokensRemovedCount: removedCount,
      failedCount: batch.failedCount,
      retryableFailure: false,
      reason:
        batch.configurationErrorSummary ??
        "Configuración o credencial APNs inválida para el Pass Type ID.",
    };
  }

  if (batch.apnsAcceptedCount > 0) {
    const partialNote =
      batch.failedCount > 0
        ? ` (${batch.failedCount} dispositivo(s) con error APNs)`
        : "";
    return {
      outcome: "APNS_ACCEPTED",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: registrations.length,
      apnsAcceptedCount: batch.apnsAcceptedCount,
      invalidTokensRemovedCount: removedCount,
      failedCount: batch.failedCount,
      retryableFailure: false,
      reason: `APNs aceptó la notificación vacía para ${batch.apnsAcceptedCount} dispositivo(s)${partialNote}; pendiente que Apple Wallet descargue el pase actualizado.`,
    };
  }

  if (batch.failedCount > 0 || batch.stale410PreservedCount > 0) {
    return {
      outcome: "FAILED",
      passTypeId: apnsConfig.passTypeId,
      registeredDevicesCount: registrations.length,
      apnsAcceptedCount: 0,
      invalidTokensRemovedCount: removedCount,
      failedCount: batch.failedCount + batch.stale410PreservedCount,
      retryableFailure:
        batch.retryableFailure || batch.stale410PreservedCount > 0,
      reason:
        batch.lastErrorSummary ??
        "APNs rechazó o no respondió a la notificación de actualización.",
    };
  }

  return {
    outcome: "INVALID_TOKENS_REMOVED",
    passTypeId: apnsConfig.passTypeId,
    registeredDevicesCount: registrations.length,
    apnsAcceptedCount: 0,
    invalidTokensRemovedCount: removedCount,
    failedCount: 0,
    retryableFailure: false,
    reason:
      "Los registros APNs inválidos coincidentes fueron depurados; no quedan dispositivos activos para este pase.",
  };
}
