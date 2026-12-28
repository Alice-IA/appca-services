import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, normalizeInsForgeError } from "@/lib/insforge/errors";
import { generateOpaqueToken } from "@/lib/security/pin";
import type { LoyaltyProgramType } from "@/lib/types/domain";
import {
  getAppleWalletConfig,
  getAppleWalletSigningReadiness,
  signAndPackageApplePass,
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
      "id, business_id, customer_id, program_id, status, balance, balance_version, businesses(name, currency, logo_url), customers(full_name), loyalty_programs(name, type, status, card_designs(background_color, foreground_color, label_color, logo_url, strip_image_url, icon_url, is_current), loyalty_program_versions(rules, effective_until))"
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
    loyalty_program_versions?: Array<{ rules?: Record<string, unknown>; effective_until?: string | null }>;
  } | null;

  const designs = prog?.card_designs ?? [];
  const design = designs.find((d) => d.is_current) ?? designs[0] ?? {};
  const versions = prog?.loyalty_program_versions ?? [];
  const activeVersion = versions.find((v) => v.effective_until == null) ?? versions[0];
  const stampsRequired =
    prog?.type === "VISITS"
      ? Number(activeVersion?.rules?.stampsRequired ?? 5)
      : null;

  return {
    businessId,
    businessName: biz?.name ?? "Appca",
    programId: String(acc.program_id),
    programName: prog?.name ?? "Programa de lealtad",
    programType: prog?.type ?? "VISITS",
    loyaltyAccountId: String(acc.id),
    customerId: String(acc.customer_id),
    customerName: cust?.full_name ?? "Cliente",
    balance: Number(acc.balance ?? 0),
    balanceVersion: Number(acc.balance_version ?? 0),
    targetValue: stampsRequired,
    currency: biz?.currency ?? "MXN",
    qrCardToken: params.qrCardToken ?? `pulso-account-${String(acc.id)}`,
    serialNumber: `PULSO-${String(acc.id).slice(0, 12).toUpperCase()}`,
    design: {
      backgroundColor: String(design.background_color ?? "#D94F26"),
      foregroundColor: String(design.foreground_color ?? "#FFFFFF"),
      labelColor: String(design.label_color ?? "#FFE7DC"),
      logoUrl: (design.logo_url as string | null) ?? biz?.logo_url ?? null,
      stripImageUrl: (design.strip_image_url as string | null) ?? null,
      iconUrl: (design.icon_url as string | null) ?? null,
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
        "Google Wallet no está configurado todavía. Define GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL y GOOGLE_WALLET_PRIVATE_KEY.",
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

/**
 * Signs and packages a real Apple Wallet `.pkpass` bundle for an authorized loyalty account
 * and persists the hashed `authenticationToken` in `wallet_passes` for PassKit Web Service updates.
 */
export async function issueAppleWalletPass(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  qrCardToken: string;
  env?: Record<string, string | undefined>;
  correlationId?: string;
}): Promise<{
  pkpassBuffer: Buffer;
  filename: string;
  serialNumber: string;
  passTypeIdentifier: string;
}> {
  // Validate Apple signing configuration upfront before querying or mutating DB state
  getAppleWalletConfig(params.env, params.correlationId);

  const ctx = await loadPassRenderContext({
    adminClient: params.adminClient,
    businessId: params.businessId,
    loyaltyAccountId: params.loyaltyAccountId,
    qrCardToken: params.qrCardToken,
  });

  const { rawToken: authToken, tokenHash: authTokenHash } = generateOpaqueToken();

  const packaged = await signAndPackageApplePass({
    context: ctx,
    authenticationToken: authToken,
    env: params.env,
    correlationId: params.correlationId,
  });

  const existing = await params.adminClient.database
    .from("wallet_passes")
    .select("id")
    .eq("loyalty_account_id", ctx.loyaltyAccountId)
    .eq("platform", "APPLE")
    .maybeSingle();

  const nowIso = new Date().toISOString();
  if (existing.data?.id) {
    await params.adminClient.database
      .from("wallet_passes")
      .update({
        external_identifier: packaged.passTypeIdentifier,
        serial_number: ctx.serialNumber,
        auth_token_hash: authTokenHash,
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
        platform: "APPLE",
        external_identifier: packaged.passTypeIdentifier,
        serial_number: ctx.serialNumber,
        auth_token_hash: authTokenHash,
        status: ctx.active ? "ACTIVE" : "REVOKED",
        last_synced_version: ctx.balanceVersion,
        last_synced_at: nowIso,
      },
    ]);
  }

  return {
    pkpassBuffer: packaged.pkpassBuffer,
    filename: packaged.filename,
    serialNumber: ctx.serialNumber,
    passTypeIdentifier: packaged.passTypeIdentifier,
  };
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
  correlationId?: string;
}): Promise<{
  pkpassBuffer: Buffer;
  filename: string;
  balanceVersion: number;
}> {
  getAppleWalletConfig(params.env, params.correlationId);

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
