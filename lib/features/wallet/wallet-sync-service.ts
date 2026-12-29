import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, normalizeInsForgeError } from "@/lib/insforge/errors";
import { generateOpaqueToken } from "@/lib/security/pin";
import type { LoyaltyProgramType } from "@/lib/types/domain";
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

/**
 * Resolves the true content-modification timestamp for one or more Apple Wallet passes
 * by combining `wallet_passes.created_at` with the latest mutation timestamp across the
 * rendered source-of-truth entities (`loyalty_accounts`, `card_designs` where `is_current`,
 * `loyalty_programs`, active `loyalty_program_versions`, active `rewards`, `businesses`,
 * and `customers`).
 *
 * Crucially, this detects published design edits (e.g. `background_color` changes in
 * `card_designs`) without relying on `wallet_passes.updated_at` — avoiding both stale
 * `204`/`304` responses after design edits AND download-triggered `updated_at` loops.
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
        "id, updated_at, businesses(updated_at), customers(updated_at), loyalty_programs(updated_at, card_designs(updated_at, is_current), loyalty_program_versions(created_at, effective_until), rewards(updated_at, status))"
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
  };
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
  fetchImpl?: typeof fetch;
}): Promise<WalletSyncOutcome[]> {
  const outcomes: WalletSyncOutcome[] = [];
  const ctx = await loadPassRenderContext({
    adminClient: params.adminClient,
    businessId: params.businessId,
    loyaltyAccountId: params.loyaltyAccountId,
  });

  // Always check existing wallet_passes records
  const { data: passes } = await params.adminClient.database
    .from("wallet_passes")
    .select("id, platform, last_synced_version, external_identifier, serial_number")
    .eq("business_id", params.businessId)
    .eq("loyalty_account_id", params.loyaltyAccountId);

  const googlePass = (passes ?? []).find((p) => p.platform === "GOOGLE");
  const applePass = (passes ?? []).find((p) => p.platform === "APPLE");

  // 1. Google Wallet synchronization
  const lastGoogleVersion = Number(googlePass?.last_synced_version ?? -1);
  if (!shouldSyncWalletVersion(ctx.balanceVersion, lastGoogleVersion)) {
    outcomes.push({
      platform: "GOOGLE",
      status: "SKIPPED_STALE",
      syncedVersion: lastGoogleVersion,
      reason: `Versión actual (${ctx.balanceVersion}) <= última sincronizada (${lastGoogleVersion}).`,
    });
  } else if (!isGoogleWalletConfigured()) {
    outcomes.push({
      platform: "GOOGLE",
      status: "PENDING_CONFIGURATION",
      reason: "Credenciales de Google Wallet aún no configuradas en Secrets/env.",
    });
  } else {
    const config = getGoogleWalletConfig();
    const synced = await syncGoogleWalletPass({
      config,
      context: ctx,
      fetchImpl: params.fetchImpl,
    });

    if (googlePass?.id) {
      await params.adminClient.database
        .from("wallet_passes")
        .update({
          external_identifier: synced.objectId,
          status: ctx.active ? "ACTIVE" : "REVOKED",
          last_synced_version: ctx.balanceVersion,
          last_synced_at: new Date().toISOString(),
        })
        .eq("id", googlePass.id);
    } else {
      await params.adminClient.database.from("wallet_passes").insert([
        {
          business_id: params.businessId,
          loyalty_account_id: params.loyaltyAccountId,
          platform: "GOOGLE",
          external_identifier: synced.objectId,
          serial_number: ctx.serialNumber,
          status: ctx.active ? "ACTIVE" : "REVOKED",
          last_synced_version: ctx.balanceVersion,
          last_synced_at: new Date().toISOString(),
        },
      ]);
    }

    outcomes.push({
      platform: "GOOGLE",
      status: "SYNCED",
      externalId: synced.objectId,
      syncedVersion: ctx.balanceVersion,
    });
  }

  // 2. Apple Wallet PassKit readiness check (certification pending by user request)
  const appleReadiness = getAppleWalletSigningReadiness();
  const lastAppleVersion = Number(applePass?.last_synced_version ?? -1);
  if (!appleReadiness.ready) {
    outcomes.push({
      platform: "APPLE",
      status: "PENDING_CONFIGURATION",
      reason:
        "Certificados de firma de Apple Wallet (.p12 / WWDR) aún no solicitados o configurados.",
    });
  } else if (!shouldSyncWalletVersion(ctx.balanceVersion, lastAppleVersion)) {
    outcomes.push({
      platform: "APPLE",
      status: "SKIPPED_STALE",
      syncedVersion: lastAppleVersion,
    });
  } else {
    outcomes.push({
      platform: "APPLE",
      status: "PENDING_CONFIGURATION",
      reason: "Pendiente verificación de envío APNs HTTP/2 con certificado Apple válido.",
    });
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
  origins?: string[];
}): Promise<{
  saveUrl: string;
  addToGoogleWalletUrl: string;
  classId: string;
  objectId: string;
  appleStatus: { ready: boolean; missing: string[] };
}> {
  if (!isGoogleWalletConfigured()) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message:
        "Google Wallet aún no está disponible. Intenta de nuevo más tarde.",
    });
  }

  const config = getGoogleWalletConfig();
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
  if (existing.data?.id) {
    await params.adminClient.database
      .from("wallet_passes")
      .update({
        external_identifier: objectId,
        status: ctx.active ? "ACTIVE" : "REVOKED",
        last_synced_version: ctx.balanceVersion,
        last_synced_at: nowIso,
      })
      .eq("id", existing.data.id);
  } else {
    await params.adminClient.database.from("wallet_passes").insert([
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
  }

  return {
    saveUrl: link.url,
    addToGoogleWalletUrl: link.url,
    classId: link.classId,
    objectId: link.objectId,
    appleStatus: getAppleWalletSigningReadiness(),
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
