import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { InsForgeClient } from "@insforge/sdk";
import { normalizeInsForgeError } from "@/lib/insforge/errors";
import { sha256Hex } from "@/lib/security/pin";
import type { CommunicationChannel, WalletPlatform } from "@/lib/types/domain";

type EnvMap = Record<string, string | undefined>;

const TOKEN_VERSION = "v1";
export const WALLET_PROMOTIONAL_CONSENT_TTL_SECONDS = 24 * 60 * 60;

function resolveConsentSigningKey(env: EnvMap = process.env): Buffer | null {
  const secret =
    env.PULSO_OPERATOR_SESSION_SECRET?.trim() ||
    env.INSFORGE_API_KEY?.trim() ||
    (env.NODE_ENV === "test"
      ? "appca-test-wallet-promotional-consent-secret"
      : "");

  if (!secret) {
    return null;
  }

  return createHash("sha256")
    .update(`appca-wallet-promo-consent-key:${TOKEN_VERSION}:${secret}`, "utf8")
    .digest();
}

function buildConsentSigningPayload(params: {
  businessId: string;
  customerId: string;
  loyaltyAccountId: string;
  qrCardTokenHash: string;
  expUnixSec: number;
}): string {
  return [
    "appca:wallet-promo-consent",
    TOKEN_VERSION,
    params.businessId,
    params.customerId,
    params.loyaltyAccountId,
    params.qrCardTokenHash,
    String(params.expUnixSec),
  ].join(":");
}

/**
 * Signs a short-lived, PII-free consent intent token bound to a specific enrollment's
 * `(businessId, customerId, loyaltyAccountId, qrCardTokenHash)` so that `POST /api/wallet/issue`
 * records PROMOTIONAL consent strictly for the Wallet platform the customer chooses when issuing
 * their pass—and never allows forged or cross-account consent grants.
 */
export function signWalletPromotionalConsentToken(params: {
  businessId: string;
  customerId: string;
  loyaltyAccountId: string;
  qrCardTokenHash: string;
  nowMs?: number;
  ttlSeconds?: number;
  env?: EnvMap;
}): string | null {
  const key = resolveConsentSigningKey(params.env);
  if (!key) return null;

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = Math.max(
    60,
    Math.floor(params.ttlSeconds ?? WALLET_PROMOTIONAL_CONSENT_TTL_SECONDS)
  );
  const expUnixSec = nowSec + ttl;

  const payload = buildConsentSigningPayload({
    businessId: params.businessId,
    customerId: params.customerId,
    loyaltyAccountId: params.loyaltyAccountId,
    qrCardTokenHash: params.qrCardTokenHash,
    expUnixSec,
  });

  const macHex = createHmac("sha256", key).update(payload, "utf8").digest("hex");
  return `${TOKEN_VERSION}.${expUnixSec}.${macHex}`;
}

export function verifyWalletPromotionalConsentToken(params: {
  token: string | null | undefined;
  businessId: string;
  customerId: string;
  loyaltyAccountId: string;
  qrCardTokenHash: string;
  nowMs?: number;
  env?: EnvMap;
}): boolean {
  const raw = params.token?.trim();
  if (!raw) return false;

  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const [version, expRaw, macHex] = parts;
  if (version !== TOKEN_VERSION) return false;
  if (!/^\d+$/.test(expRaw) || !/^[0-9a-f]{64}$/i.test(macHex)) return false;

  const expUnixSec = Number(expRaw);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (!Number.isFinite(expUnixSec) || expUnixSec < nowSec) {
    return false;
  }

  const key = resolveConsentSigningKey(params.env);
  if (!key) return false;

  const payload = buildConsentSigningPayload({
    businessId: params.businessId,
    customerId: params.customerId,
    loyaltyAccountId: params.loyaltyAccountId,
    qrCardTokenHash: params.qrCardTokenHash,
    expUnixSec,
  });

  const expectedHex = createHmac("sha256", key)
    .update(payload, "utf8")
    .digest("hex");

  try {
    const providedBuf = Buffer.from(macHex.toLowerCase(), "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (providedBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(providedBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function walletPlatformToConsentChannel(
  platform: WalletPlatform
): Extract<CommunicationChannel, "APPLE_WALLET" | "GOOGLE_WALLET"> {
  return platform === "APPLE" ? "APPLE_WALLET" : "GOOGLE_WALLET";
}

/**
 * Records explicit PROMOTIONAL consent ONLY for the chosen Wallet platform
 * (`APPLE_WALLET` or `GOOGLE_WALLET`) after verifying the enrollment-bound
 * consent token. Never grants EMAIL promotional consent and never touches
 * the other Wallet platform.
 */
export async function recordWalletPlatformPromotionalConsent(params: {
  adminClient: InsForgeClient;
  businessId: string;
  customerId: string;
  loyaltyAccountId: string;
  qrCardToken: string;
  platform: WalletPlatform;
  consentToken?: string | null;
  correlationId?: string;
  nowMs?: number;
  env?: EnvMap;
}): Promise<{
  recorded: boolean;
  channel: Extract<CommunicationChannel, "APPLE_WALLET" | "GOOGLE_WALLET"> | null;
}> {
  if (!params.consentToken?.trim()) {
    return { recorded: false, channel: null };
  }

  const qrCardTokenHash = sha256Hex(params.qrCardToken);
  const valid = verifyWalletPromotionalConsentToken({
    token: params.consentToken,
    businessId: params.businessId,
    customerId: params.customerId,
    loyaltyAccountId: params.loyaltyAccountId,
    qrCardTokenHash,
    nowMs: params.nowMs,
    env: params.env,
  });

  if (!valid) {
    return { recorded: false, channel: null };
  }

  const channel = walletPlatformToConsentChannel(params.platform);
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();

  const resp = await params.adminClient.database
    .from("customer_consents")
    .upsert(
      [
        {
          business_id: params.businessId,
          customer_id: params.customerId,
          channel,
          purpose: "PROMOTIONAL",
          consent_status: "GRANTED",
          granted_at: nowIso,
          revoked_at: null,
          source: "enrollment_form",
        },
      ],
      { onConflict: "business_id,customer_id,channel,purpose" }
    );

  if (resp?.error) {
    throw normalizeInsForgeError(
      resp.error,
      "No fue posible registrar tu preferencia de promociones en Wallet.",
      params.correlationId
    );
  }

  return { recorded: true, channel };
}
