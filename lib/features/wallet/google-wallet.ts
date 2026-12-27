import { createSign } from "node:crypto";
import { PulsoBackendError } from "@/lib/insforge/errors";
import type { WalletPassRenderContext } from "./types";

const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_WALLET_API_BASE =
  "https://walletobjects.googleapis.com/walletobjects/v1";
const GOOGLE_WALLET_SCOPE =
  "https://www.googleapis.com/auth/wallet_object.issuer";

export interface GoogleWalletConfig {
  issuerId: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
}

type EnvMap = Record<string, string | undefined>;

const MAX_SIGNED_INT64 = BigInt("9223372036854775807");

export function isValidGoogleWalletIssuerId(issuerId: string): boolean {
  const trimmed = issuerId.trim();
  if (!/^\d{1,19}$/.test(trimmed)) return false;
  try {
    const parsed = BigInt(trimmed);
    return parsed > BigInt(0) && parsed <= MAX_SIGNED_INT64;
  } catch {
    return false;
  }
}

export function isGoogleWalletConfigured(env: EnvMap = process.env): boolean {
  return Boolean(
    env.GOOGLE_WALLET_ISSUER_ID?.trim() &&
      env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim() &&
      env.GOOGLE_WALLET_PRIVATE_KEY?.trim()
  );
}

export function getGoogleWalletConfig(env: EnvMap = process.env): GoogleWalletConfig {
  const issuerId = env.GOOGLE_WALLET_ISSUER_ID?.trim();
  const serviceAccountEmail = env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim();
  const rawKey = env.GOOGLE_WALLET_PRIVATE_KEY?.trim();

  if (!issuerId || !serviceAccountEmail || !rawKey) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      message:
        "Credenciales de Google Wallet no configuradas (GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL, GOOGLE_WALLET_PRIVATE_KEY).",
    });
  }

  if (!isValidGoogleWalletIssuerId(issuerId)) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message:
        "GOOGLE_WALLET_ISSUER_ID no es un Issuer ID válido de Google Wallet (debe ser un número entero de hasta 19 dígitos obtenido en Google Pay & Wallet Console, no el client_id de la cuenta de servicio).",
    });
  }

  return {
    issuerId,
    serviceAccountEmail,
    privateKeyPem: rawKey.replace(/\\n/g, "\n"),
  };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKeyPem: string
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${body}`;

  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKeyPem);

  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export function buildGoogleLoyaltyClassId(
  issuerId: string,
  programId: string
): string {
  const cleanProgram = programId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${issuerId}.pulso_program_${cleanProgram}`;
}

export function buildGoogleLoyaltyObjectId(
  issuerId: string,
  loyaltyAccountId: string
): string {
  const cleanAcc = loyaltyAccountId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${issuerId}.pulso_account_${cleanAcc}`;
}

export function buildGoogleLoyaltyClassPayload(
  issuerId: string,
  ctx: WalletPassRenderContext
): Record<string, unknown> {
  const classId = buildGoogleLoyaltyClassId(issuerId, ctx.programId);
  const programLogoUri = ctx.design.iconUrl || ctx.design.logoUrl;
  const wideProgramLogoUri =
    ctx.design.iconUrl && ctx.design.logoUrl && ctx.design.logoUrl !== ctx.design.iconUrl
      ? ctx.design.logoUrl
      : null;

  return {
    id: classId,
    issuerName: ctx.businessName,
    programName: ctx.programName,
    reviewStatus: "UNDER_REVIEW",
    countryCode: "MX",
    hexBackgroundColor: ctx.design.backgroundColor,
    ...(programLogoUri
      ? {
          programLogo: {
            sourceUri: { uri: programLogoUri },
            contentDescription: {
              defaultValue: { language: "es-MX", value: ctx.businessName },
            },
          },
        }
      : {}),
    ...(wideProgramLogoUri
      ? {
          wideProgramLogo: {
            sourceUri: { uri: wideProgramLogoUri },
            contentDescription: {
              defaultValue: { language: "es-MX", value: ctx.businessName },
            },
          },
        }
      : {}),
    ...(ctx.design.stripImageUrl
      ? {
          heroImage: {
            sourceUri: { uri: ctx.design.stripImageUrl },
            contentDescription: {
              defaultValue: { language: "es-MX", value: ctx.programName },
            },
          },
        }
      : {}),
  };
}

export function buildGoogleLoyaltyObjectPayload(
  issuerId: string,
  ctx: WalletPassRenderContext
): Record<string, unknown> {
  const classId = buildGoogleLoyaltyClassId(issuerId, ctx.programId);
  const objectId = buildGoogleLoyaltyObjectId(issuerId, ctx.loyaltyAccountId);

  let loyaltyPoints: Record<string, unknown>;
  if (ctx.programType === "CASHBACK") {
    // Google Wallet Money uses micros (1 MXN = 1_000_000 micros; 1 centavo = 10_000 micros)
    loyaltyPoints = {
      label: "Cashback disponible",
      balance: {
        money: {
          micros: ctx.balance * 10_000,
          currencyCode: ctx.currency || "MXN",
        },
      },
    };
  } else if (ctx.programType === "POINTS") {
    loyaltyPoints = {
      label: "Puntos",
      balance: {
        int: ctx.balance,
      },
    };
  } else {
    loyaltyPoints = {
      label: "Sellos",
      balance: {
        string:
          ctx.targetValue && ctx.targetValue > 0
            ? `${ctx.balance} / ${ctx.targetValue}`
            : String(ctx.balance),
      },
    };
  }

  return {
    id: objectId,
    classId,
    state: ctx.active ? "ACTIVE" : "INACTIVE",
    accountId: ctx.serialNumber,
    accountName: ctx.customerName,
    loyaltyPoints,
    // QR contains strictly the opaque 256-bit card token (no PII, no balance, no PIN)
    barcode: {
      type: "QR_CODE",
      value: ctx.qrCardToken,
      alternateText: ctx.serialNumber,
    },
    textModulesData: [
      {
        id: "pulso_balance_version",
        header: "Actualización",
        body: `v${ctx.balanceVersion}`,
      },
    ],
  };
}

/**
 * Generates a signed "Add to Google Wallet" Save URL embedding the class & object.
 */
export function generateAddToGoogleWalletLink(params: {
  config: GoogleWalletConfig;
  context: WalletPassRenderContext;
  origins?: string[];
  nowEpochSeconds?: number;
}): { url: string; jwt: string; classId: string; objectId: string } {
  const { config, context } = params;
  const iat = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);

  const loyaltyClass = buildGoogleLoyaltyClassPayload(config.issuerId, context);
  const loyaltyObject = buildGoogleLoyaltyObjectPayload(config.issuerId, context);

  const claims: Record<string, unknown> = {
    iss: config.serviceAccountEmail,
    aud: "google",
    typ: "savetowallet",
    iat,
    origins: params.origins ?? ["http://localhost:3000"],
    payload: {
      loyaltyClasses: [loyaltyClass],
      loyaltyObjects: [loyaltyObject],
    },
  };

  const jwt = signRs256Jwt(claims, config.privateKeyPem);
  return {
    url: `https://pay.google.com/gp/v/save/${jwt}`,
    jwt,
    classId: String(loyaltyClass.id),
    objectId: String(loyaltyObject.id),
  };
}

async function fetchGoogleAccessToken(
  config: GoogleWalletConfig,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const assertion = signRs256Jwt(
    {
      iss: config.serviceAccountEmail,
      scope: GOOGLE_WALLET_SCOPE,
      aud: GOOGLE_OAUTH_TOKEN_URL,
      iat,
      exp: iat + 3600,
    },
    config.privateKeyPem
  );

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const resp = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      message: `Error de autenticación OAuth con Google Wallet (${resp.status}).`,
      details: { status: resp.status, bodyPreview: text.slice(0, 200) },
    });
  }

  const json = (await resp.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      message: "Google OAuth no devolvió access_token.",
    });
  }
  return json.access_token;
}

/**
 * Upserts LoyaltyClass + LoyaltyObject against Google Wallet REST API.
 */
export async function syncGoogleWalletPass(params: {
  config: GoogleWalletConfig;
  context: WalletPassRenderContext;
  fetchImpl?: typeof fetch;
}): Promise<{ classId: string; objectId: string }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const accessToken = await fetchGoogleAccessToken(params.config, fetchImpl);
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };

  const classPayload = buildGoogleLoyaltyClassPayload(
    params.config.issuerId,
    params.context
  );
  const classId = String(classPayload.id);
  const objectPayload = buildGoogleLoyaltyObjectPayload(
    params.config.issuerId,
    params.context
  );
  const objectId = String(objectPayload.id);

  // Upsert LoyaltyClass (PATCH if exists, else POST)
  const patchClass = await fetchImpl(
    `${GOOGLE_WALLET_API_BASE}/loyaltyClass/${encodeURIComponent(classId)}`,
    { method: "PATCH", headers, body: JSON.stringify(classPayload) }
  );
  if (patchClass.status === 404) {
    const createClass = await fetchImpl(`${GOOGLE_WALLET_API_BASE}/loyaltyClass`, {
      method: "POST",
      headers,
      body: JSON.stringify(classPayload),
    });
    if (!createClass.ok) {
      throw new PulsoBackendError({
        code: "EXTERNAL_PROVIDER_ERROR",
        message: `Google Wallet falló al crear LoyaltyClass (${createClass.status}).`,
      });
    }
  } else if (!patchClass.ok) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      message: `Google Wallet falló al actualizar LoyaltyClass (${patchClass.status}).`,
    });
  }

  // Upsert LoyaltyObject (PATCH if exists, else POST)
  const patchObj = await fetchImpl(
    `${GOOGLE_WALLET_API_BASE}/loyaltyObject/${encodeURIComponent(objectId)}`,
    { method: "PATCH", headers, body: JSON.stringify(objectPayload) }
  );
  if (patchObj.status === 404) {
    const createObj = await fetchImpl(`${GOOGLE_WALLET_API_BASE}/loyaltyObject`, {
      method: "POST",
      headers,
      body: JSON.stringify(objectPayload),
    });
    if (!createObj.ok) {
      throw new PulsoBackendError({
        code: "EXTERNAL_PROVIDER_ERROR",
        message: `Google Wallet falló al crear LoyaltyObject (${createObj.status}).`,
      });
    }
  } else if (!patchObj.ok) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      message: `Google Wallet falló al actualizar LoyaltyObject (${patchObj.status}).`,
    });
  }

  return { classId, objectId };
}

// ----------------------------------------------------------------------------
// Google Wallet Offers (OfferClass / OfferObject) & LoyaltyObject Messaging
// ----------------------------------------------------------------------------

export interface GoogleOfferContext {
  promotionId: string;
  couponId: string;
  businessName: string;
  promotionTitle: string;
  benefitSummary: string;
  qrCouponToken: string;
  startsAtIso: string;
  expiresAtIso: string;
  backgroundColor?: string;
  logoUrl?: string | null;
  redemptionLinkUrl?: string | null;
}

export function buildGoogleOfferClassId(
  issuerId: string,
  promotionId: string
): string {
  const clean = promotionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${issuerId}.pulso_offer_class_${clean}`;
}

export function buildGoogleOfferObjectId(
  issuerId: string,
  couponId: string
): string {
  const clean = couponId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${issuerId}.pulso_offer_obj_${clean}`;
}

export function buildGoogleOfferClassPayload(
  issuerId: string,
  ctx: GoogleOfferContext
): Record<string, unknown> {
  return {
    id: buildGoogleOfferClassId(issuerId, ctx.promotionId),
    issuerName: ctx.businessName,
    provider: ctx.businessName,
    title: ctx.promotionTitle,
    redemptionChannel: "INSTORE",
    reviewStatus: "UNDER_REVIEW",
    countryCode: "MX",
    hexBackgroundColor: ctx.backgroundColor ?? "#17171d",
    ...(ctx.logoUrl
      ? {
          titleImage: {
            sourceUri: { uri: ctx.logoUrl },
            contentDescription: {
              defaultValue: { language: "es-MX", value: ctx.businessName },
            },
          },
        }
      : {}),
  };
}

export function buildGoogleOfferObjectPayload(
  issuerId: string,
  ctx: GoogleOfferContext
): Record<string, unknown> {
  return {
    id: buildGoogleOfferObjectId(issuerId, ctx.couponId),
    classId: buildGoogleOfferClassId(issuerId, ctx.promotionId),
    state: "ACTIVE",
    validTimeInterval: {
      start: { date: ctx.startsAtIso },
      end: { date: ctx.expiresAtIso },
    },
    barcode: {
      type: "QR_CODE",
      value: ctx.qrCouponToken,
      alternateText: ctx.promotionTitle.slice(0, 32),
    },
    textModulesData: [
      {
        id: "pulso_offer_benefit",
        header: "Beneficio",
        body: ctx.benefitSummary,
      },
    ],
    ...(ctx.redemptionLinkUrl
      ? {
          linksModuleData: {
            uris: [
              {
                uri: ctx.redemptionLinkUrl,
                description: "Ver detalles del cupón",
                id: "pulso_coupon_link",
              },
            ],
          },
        }
      : {}),
  };
}

export function generateAddToGoogleOfferWalletLink(params: {
  config: GoogleWalletConfig;
  context: GoogleOfferContext;
  origins?: string[];
  nowEpochSeconds?: number;
}): { url: string; jwt: string; classId: string; objectId: string } {
  const iat = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const offerClass = buildGoogleOfferClassPayload(
    params.config.issuerId,
    params.context
  );
  const offerObject = buildGoogleOfferObjectPayload(
    params.config.issuerId,
    params.context
  );

  const claims: Record<string, unknown> = {
    iss: params.config.serviceAccountEmail,
    aud: "google",
    typ: "savetowallet",
    iat,
    origins: params.origins ?? ["http://localhost:3000"],
    payload: {
      offerClasses: [offerClass],
      offerObjects: [offerObject],
    },
  };

  const jwt = signRs256Jwt(claims, params.config.privateKeyPem);
  return {
    url: `https://pay.google.com/gp/v/save/${jwt}`,
    jwt,
    classId: String(offerClass.id),
    objectId: String(offerObject.id),
  };
}

/**
 * Sends an official Google Wallet pass message via `loyaltyObject/{id}/addMessage`.
 * Uses `TEXT_AND_NOTIFY` so Google enforces its native rate limits & user preferences.
 */
export async function addGoogleLoyaltyObjectMessage(params: {
  config: GoogleWalletConfig;
  loyaltyAccountId: string;
  messageId: string;
  header: string;
  body: string;
  fetchImpl?: typeof fetch;
}): Promise<{ objectId: string; messageId: string; accepted: true }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const accessToken = await fetchGoogleAccessToken(params.config, fetchImpl);
  const objectId = buildGoogleLoyaltyObjectId(
    params.config.issuerId,
    params.loyaltyAccountId
  );

  const resp = await fetchImpl(
    `${GOOGLE_WALLET_API_BASE}/loyaltyObject/${encodeURIComponent(objectId)}/addMessage`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          id: params.messageId.slice(0, 64),
          header: params.header.slice(0, 120),
          body: params.body.slice(0, 500),
          messageType: "TEXT_AND_NOTIFY",
        },
      }),
    }
  );

  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      status: 502,
      message: `Google Wallet rechazó el mensaje del pase (${resp.status}).`,
      details: { objectId, bodyPreview: text.slice(0, 200) },
    });
  }

  return {
    objectId,
    messageId: params.messageId,
    accepted: true,
  };
}
