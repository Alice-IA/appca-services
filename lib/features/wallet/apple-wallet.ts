import { execFile } from "node:child_process";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PulsoBackendError } from "@/lib/insforge/errors";
import { generateOpaqueToken } from "@/lib/security/pin";
import { createPkpassZip } from "./pkpass-zip";
import type { WalletPassRenderContext } from "./types";

const execFileAsync = promisify(execFile);

type EnvMap = Record<string, string | undefined>;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const MAX_REMOTE_ASSET_BYTES = 4 * 1024 * 1024; // 4 MB (covers Dashboard's 2 MB upload limit)
const REMOTE_ASSET_TIMEOUT_MS = 5_000;
const OPENSSL_TIMEOUT_MS = 15_000;

const REQUIRED_APPLE_SIGNING_ENV = [
  "APPLE_WALLET_TEAM_ID",
  "APPLE_WALLET_PASS_TYPE_ID",
  "APPLE_WALLET_SIGNER_CERT_P12_BASE64",
  "APPLE_WALLET_SIGNER_CERT_PASSWORD",
  "APPLE_WALLET_WWDR_CERT_PEM_BASE64",
] as const;

export interface AppleSigningReadiness {
  ready: boolean;
  missing: string[];
}

export interface AppleWalletSigningConfig {
  teamId: string;
  passTypeId: string;
  signerCertP12Buffer: Buffer;
  signerCertPassword: string;
  wwdrCertPem: string;
  webServiceUrl: string;
}

export function getAppleWalletSigningReadiness(
  env: EnvMap = process.env
): AppleSigningReadiness {
  const missing = REQUIRED_APPLE_SIGNING_ENV.filter((key) => !env[key]?.trim());
  return {
    ready: missing.length === 0,
    missing,
  };
}

export function isAppleWalletSigningConfigured(env: EnvMap = process.env): boolean {
  return getAppleWalletSigningReadiness(env).ready;
}

const PUBLIC_MULTI_LABEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.mx",
  "org.mx",
  "gob.mx",
  "com.br",
  "com.ar",
  "com.co",
  "com.pe",
  "com.au",
  "net.au",
  "org.au",
  "co.jp",
  "ne.jp",
  "vercel.app",
  "pages.dev",
  "netlify.app",
  "onrender.com",
  "fly.dev",
  "herokuapp.com",
  "insforge.app",
  "workers.dev",
  "azurewebsites.net",
  "cloudfront.net",
]);

function isNonPublicHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower) return true;
  if (
    lower === "localhost" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  // Reject IPv4 and IPv6 literals
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(lower) || lower.includes(":")) {
    return true;
  }
  // Require at least two dot-separated labels
  return !lower.includes(".");
}

function parsePublicHttpsOrigin(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (isNonPublicHostname(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function extractTrustedParentDomain(hostname: string): string | null {
  const labels = hostname.trim().toLowerCase().split(".").filter(Boolean);
  // Require a subdomain (e.g., `dashboard.appca.app`) so its parent (`appca.app`) is specific
  if (labels.length < 3) return null;
  const parent = labels.slice(-2).join(".");
  if (PUBLIC_MULTI_LABEL_SUFFIXES.has(parent)) return null;
  return parent;
}

function isStandardSelfHostedPassKitPath(pathname: string): boolean {
  const clean = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return clean === "/api/wallet/apple/v1" || clean === "/api/wallet/apple";
}

/**
 * Safely extracts the public HTTPS origin (`https://<host>`) from an incoming Request,
 * respecting reverse-proxy headers (`x-forwarded-proto` / `x-forwarded-host`).
 * Returns `null` for `http:`, localhost, IP literals, or malformed headers.
 */
export function extractPublicHttpsOriginFromRequest(
  request?: Pick<Request, "url" | "headers"> | null
): string | null {
  if (!request) return null;

  const rawForwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const rawHost = request.headers.get("host")?.split(",")[0]?.trim();
  const hostCandidate = rawForwardedHost || rawHost || "";

  let fallbackProto = "";
  let urlOrigin: string | null = null;
  try {
    const parsedUrl = new URL(request.url);
    fallbackProto = parsedUrl.protocol.replace(/:$/, "").toLowerCase();
    urlOrigin = parsePublicHttpsOrigin(parsedUrl.origin);
  } catch {
    // Ignore unparseable request.url
  }

  if (hostCandidate) {
    const rawForwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    const effectiveProto = rawForwardedProto || fallbackProto;
    if (effectiveProto === "https") {
      // Reject hosts containing path/query/credentials characters
      if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(hostCandidate)) {
        return null;
      }
      const headerOrigin = parsePublicHttpsOrigin(`https://${hostCandidate}`);
      if (headerOrigin) {
        return headerOrigin;
      }
    }
  }

  return urlOrigin;
}

export function normalizeAppleWebServiceUrl(
  rawUrl?: string | null,
  fallbackAppUrl?: string | null
): string {
  const candidate =
    rawUrl?.trim() ||
    `${(fallbackAppUrl?.trim() || "https://dashboard.appca.app").replace(/\/+$/, "")}/api/wallet/apple/v1`;

  try {
    const parsed = new URL(candidate);
    const cleanPath = parsed.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return "https://dashboard.appca.app/api/wallet/apple/v1";
  }
}

/**
 * Resolves the PassKit `webServiceURL` for the current environment while preventing
 * cross-environment hijack (e.g., staging passes phoning home to production `dashboard.appca.app`
 * and being overwritten with an older pass layout right after tapping Add in Apple Wallet).
 *
 * Security:
 * - Only overrides the configured origin when `requestOrigin` is a valid public HTTPS origin,
 *   the configured URL targets this app's self-hosted PassKit route (`/api/wallet/apple[/v1]`),
 *   AND `requestOrigin` is explicitly configured or shares the same non-public-suffix parent
 *   domain as the configured Dashboard/PassKit host (e.g., `dashboard-staging.appca.app` <->
 *   `dashboard.appca.app`). Untrusted hosts (e.g. `evil.com`) are always ignored.
 */
export function resolveAppleWebServiceUrl(params?: {
  env?: EnvMap;
  requestOrigin?: string | null;
}): string {
  const env = params?.env ?? process.env;
  const fallbackDashboardUrl =
    env.NEXT_PUBLIC_DASHBOARD_URL?.trim() || env.NEXT_PUBLIC_APP_URL?.trim() || null;

  const baseUrl = normalizeAppleWebServiceUrl(
    env.APPLE_WALLET_WEB_SERVICE_URL,
    fallbackDashboardUrl
  );

  const validRequestOrigin = parsePublicHttpsOrigin(params?.requestOrigin);
  if (!validRequestOrigin) {
    return baseUrl;
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    return baseUrl;
  }

  if (!isStandardSelfHostedPassKitPath(parsedBase.pathname)) {
    return baseUrl;
  }

  const cleanPath = parsedBase.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  if (validRequestOrigin === parsedBase.origin) {
    return `${parsedBase.origin}${cleanPath}`;
  }

  const explicitTrustedOrigins = new Set<string>();
  const originCandidates = [
    env.APPLE_WALLET_WEB_SERVICE_URL,
    env.NEXT_PUBLIC_DASHBOARD_URL,
    env.NEXT_PUBLIC_APP_URL,
    ...(env.SCAN_ALLOWED_ORIGINS?.split(",") ?? []),
  ];
  for (const candidate of originCandidates) {
    const parsedOrigin = parsePublicHttpsOrigin(candidate);
    if (parsedOrigin) {
      explicitTrustedOrigins.add(parsedOrigin);
    }
  }

  if (explicitTrustedOrigins.has(validRequestOrigin)) {
    return `${validRequestOrigin}${cleanPath}`;
  }

  // Allow sibling subdomains under the same owned parent domain (e.g., dashboard-staging.appca.app)
  const reqHost = new URL(validRequestOrigin).hostname.toLowerCase();
  const baseParent = extractTrustedParentDomain(parsedBase.hostname);
  if (baseParent && reqHost.endsWith(`.${baseParent}`) && reqHost.length > baseParent.length + 1) {
    return `${validRequestOrigin}${cleanPath}`;
  }

  return baseUrl;
}

export function decodeBase64Flexible(raw: string): Buffer {
  const compact = raw.replace(/\s+/g, "");
  return Buffer.from(compact, "base64");
}

export function decodeWwdrCertToPem(rawBase64OrPem: string): string {
  const trimmed = rawBase64OrPem.trim();
  if (trimmed.includes("-----BEGIN CERTIFICATE-----")) {
    return `${trimmed}\n`;
  }

  const decoded = decodeBase64Flexible(trimmed);
  const asUtf8 = decoded.toString("utf8").trim();
  if (asUtf8.includes("-----BEGIN CERTIFICATE-----")) {
    return `${asUtf8}\n`;
  }

  // Support DER-encoded Apple WWDR (.cer) encoded directly as Base64
  const b64 = decoded.toString("base64");
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  return `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;
}

export function getAppleWalletConfig(
  env: EnvMap = process.env,
  correlationId?: string,
  options?: { requestOrigin?: string | null }
): AppleWalletSigningConfig {
  const readiness = getAppleWalletSigningReadiness(env);
  if (!readiness.ready) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: "Apple Wallet todavía no está configurado para este entorno.",
      correlationId,
    });
  }

  const teamId = env.APPLE_WALLET_TEAM_ID!.trim();
  const passTypeId = env.APPLE_WALLET_PASS_TYPE_ID!.trim();
  const signerCertP12Buffer = decodeBase64Flexible(
    env.APPLE_WALLET_SIGNER_CERT_P12_BASE64!
  );
  const signerCertPassword = env.APPLE_WALLET_SIGNER_CERT_PASSWORD!;
  const wwdrCertPem = decodeWwdrCertToPem(env.APPLE_WALLET_WWDR_CERT_PEM_BASE64!);

  if (signerCertP12Buffer.length < 32) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: "Apple Wallet todavía no está configurado para este entorno.",
      correlationId,
    });
  }

  const webServiceUrl = resolveAppleWebServiceUrl({
    env,
    requestOrigin: options?.requestOrigin,
  });

  return {
    teamId,
    passTypeId,
    signerCertP12Buffer,
    signerCertPassword,
    wwdrCertPem,
    webServiceUrl,
  };
}

/**
 * Derives a deterministic, cryptographically strong 256-bit PassKit `authenticationToken`
 * bound to `(businessId, loyaltyAccountId, serialNumber)` and server-side secret material.
 *
 * This guarantees that automatic re-issuance, retries, or re-enrollment for the same
 * loyalty account produce the exact same `authenticationToken` / `auth_token_hash`,
 * preventing invalidation of an Apple Wallet pass already installed on a customer's device.
 */
export function deriveStableApplePassAuthToken(params: {
  businessId: string;
  loyaltyAccountId: string;
  serialNumber: string;
  env?: EnvMap;
}): { rawToken: string; tokenHash: string } {
  const env = params.env ?? process.env;
  const primarySecret = env.PULSO_OPERATOR_SESSION_SECRET?.trim();
  const keyMaterial = primarySecret
    ? createHash("sha256")
        .update(`appca-apple-auth-key:v1:${primarySecret}`, "utf8")
        .digest()
    : createHash("sha256")
        .update(
          `appca-apple-auth-fallback:v1:${env.APPLE_WALLET_TEAM_ID?.trim() ?? ""}:${env.APPLE_WALLET_PASS_TYPE_ID?.trim() ?? ""}:${env.APPLE_WALLET_SIGNER_CERT_PASSWORD ?? ""}`,
          "utf8"
        )
        .digest();

  const rawToken = createHmac("sha256", keyMaterial)
    .update(
      `appca:apple-pass-auth:v1:${params.businessId}:${params.loyaltyAccountId}:${params.serialNumber}`,
      "utf8"
    )
    .digest("base64url");

  const tokenHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
  return { rawToken, tokenHash };
}

/**
 * Sanitizes a pass serial number into a safe, PII-free `.pkpass` attachment filename.
 */
export function sanitizePkpassFilename(serialNumber: string): string {
  const safeSerial = serialNumber
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .toLowerCase();

  return `appca-loyalty-${safeSerial || "pass"}.pkpass`;
}

export function isValidPngBuffer(buf: Buffer): boolean {
  return buf.length > PNG_MAGIC.length && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

export function isSupportedRasterImageBuffer(buf: Buffer): boolean {
  if (isValidPngBuffer(buf)) return true;
  if (buf.length > JPEG_MAGIC.length && buf.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) {
    return true;
  }
  if (
    buf.length > 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return true;
  }
  return false;
}

/**
 * Converts #RRGGBB hex color into Apple PassKit `rgb(r, g, b)` format.
 */
export function hexToAppleRgb(hex: string): string {
  const match = hex.trim().match(/^#([0-9A-Fa-f]{6})$/);
  if (!match) return "rgb(217, 79, 38)";
  const r = parseInt(match[1].slice(0, 2), 16);
  const g = parseInt(match[1].slice(2, 4), 16);
  const b = parseInt(match[1].slice(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Builds a spec-compliant Apple Wallet `pass.json` (`storeCard` style).
 * - QR barcode carries ONLY the opaque 256-bit card token (no PII, no balance, no PIN).
 * - When a merchant strip image (`strip.png`) is bundled, places the balance in `headerFields`
 *   and leaves `primaryFields` empty so the strip banner renders unobstructed.
 * - When no strip image is bundled, places the balance prominently in `primaryFields`.
 * - Displays active reward progress/details in `secondaryFields` and `backFields` when configured.
 */
export function buildApplePassJson(params: {
  context: WalletPassRenderContext;
  passTypeIdentifier: string;
  teamIdentifier: string;
  webServiceUrl: string;
  authenticationToken: string;
  hasStripImage?: boolean;
  hasHorizontalLogo?: boolean;
}): Record<string, unknown> {
  const { context } = params;
  const hasStripImage = Boolean(params.hasStripImage);
  const hasHorizontalLogo = Boolean(params.hasHorizontalLogo);

  let balanceField: Record<string, unknown>;
  if (context.programType === "CASHBACK") {
    balanceField = {
      key: "balance",
      label: "CASHBACK DISPONIBLE",
      value: Number((context.balance / 100).toFixed(2)),
      currencyCode: context.currency || "MXN",
      changeMessage: "Tu cashback actualizado es %@",
    };
  } else if (context.programType === "POINTS") {
    balanceField = {
      key: "balance",
      label: "PUNTOS",
      value: context.balance,
      changeMessage: "Ahora tienes %@ puntos acumulados",
    };
  } else {
    balanceField = {
      key: "balance",
      label: "SELLOS",
      value:
        context.targetValue && context.targetValue > 0
          ? `${context.balance} / ${context.targetValue}`
          : `${context.balance}`,
      changeMessage: "Tu progreso de visitas ahora es %@",
    };
  }

  const trimmedReward = context.rewardName?.trim() || null;
  const secondaryFields: Array<Record<string, unknown>> = [];

  if (trimmedReward) {
    if (
      context.programType === "POINTS" &&
      context.targetValue &&
      context.targetValue > 0
    ) {
      const remaining = Math.max(0, context.targetValue - context.balance);
      secondaryFields.push({
        key: "reward",
        label: remaining > 0 ? `FALTAN ${remaining} PTS` : "RECOMPENSA LISTA",
        value: trimmedReward,
      });
    } else {
      secondaryFields.push({
        key: "reward",
        label: "RECOMPENSA",
        value: trimmedReward,
      });
    }
    secondaryFields.push({
      key: "customer",
      label: "TITULAR",
      value: context.customerName,
    });
  } else {
    secondaryFields.push(
      {
        key: "customer",
        label: "TITULAR",
        value: context.customerName,
      },
      {
        key: "program",
        label: "PROGRAMA",
        value: context.programName,
      }
    );
  }

  const backFields: Array<Record<string, unknown>> = [
    {
      key: "program_back",
      label: "Programa",
      value: context.programName,
    },
    {
      key: "customer_back",
      label: "Titular",
      value: context.customerName,
    },
  ];

  if (trimmedReward) {
    const targetUnit =
      context.programType === "POINTS"
        ? "pts"
        : context.programType === "VISITS"
          ? "sellos"
          : "";
    const targetSuffix =
      context.targetValue && context.targetValue > 0 && targetUnit
        ? ` (${context.targetValue} ${targetUnit})`
        : "";
    backFields.push({
      key: "reward_back",
      label: "Recompensa",
      value: `${trimmedReward}${targetSuffix}`,
    });
  }

  for (const [idx, section] of (context.design.extraSections ?? []).entries()) {
    if (section.title.trim() && section.content.trim()) {
      backFields.push({
        key: `section_${idx + 1}`,
        label: section.title.trim(),
        value: section.content.trim(),
      });
    }
  }

  for (const [idx, link] of (context.design.links ?? []).entries()) {
    if (link.label.trim() && link.url.trim()) {
      backFields.push({
        key: `link_${idx + 1}`,
        label: link.label.trim(),
        value: link.url.trim(),
      });
    }
  }

  if (context.design.terms?.trim()) {
    backFields.push({
      key: "terms",
      label: "Términos y condiciones",
      value: context.design.terms.trim(),
    });
  }

  const latestCampaignMessage = context.latestCampaignMessage?.message?.trim()
    ? context.latestCampaignMessage
    : null;
  if (latestCampaignMessage) {
    const campaignTitle = latestCampaignMessage.title?.trim();
    const campaignBody = latestCampaignMessage.message.trim();
    const formattedCampaignValue = campaignTitle
      ? `${campaignTitle} — ${campaignBody}`
      : campaignBody;
    backFields.push({
      key: "latest_campaign_message",
      label: "NOVEDAD",
      value: formattedCampaignValue,
      changeMessage: "%@",
    });
  }

  backFields.push({
    key: "version",
    label: "Versión de saldo",
    value: `v${context.balanceVersion}`,
  });

  const storeCard: Record<string, unknown> = {
    ...(hasStripImage ? { headerFields: [balanceField] } : {}),
    primaryFields: hasStripImage ? [] : [balanceField],
    secondaryFields,
    backFields,
  };

  return {
    formatVersion: 1,
    passTypeIdentifier: params.passTypeIdentifier,
    serialNumber: context.serialNumber,
    teamIdentifier: params.teamIdentifier,
    organizationName: context.businessName,
    description: context.programName,
    ...(!hasHorizontalLogo && context.businessName.trim()
      ? { logoText: context.businessName.trim() }
      : {}),
    webServiceURL: normalizeAppleWebServiceUrl(params.webServiceUrl),
    authenticationToken: params.authenticationToken,
    backgroundColor: hexToAppleRgb(context.design.backgroundColor),
    foregroundColor: hexToAppleRgb(context.design.foregroundColor),
    labelColor: hexToAppleRgb(context.design.labelColor),
    voided: !context.active,
    barcodes: [
      {
        format: "PKBarcodeFormatQR",
        message: context.qrCardToken,
        messageEncoding: "iso-8859-1",
        altText: context.serialNumber,
      },
    ],
    storeCard,
  };
}

/**
 * Generates the SHA-1 `manifest.json` map required before PKCS#7 signing a `.pkpass`.
 */
export function buildPassKitManifest(
  files: Record<string, Buffer>
): Record<string, string> {
  const manifest: Record<string, string> = {};
  for (const [filename, content] of Object.entries(files)) {
    manifest[filename] = createHash("sha1").update(content).digest("hex");
  }
  return manifest;
}

async function tryFetchRemoteImage(
  url: string | null | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<Buffer | null> {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REMOTE_ASSET_TIMEOUT_MS);
  try {
    const resp = await fetchImpl(parsed.toString(), {
      method: "GET",
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_REMOTE_ASSET_BYTES) {
      return null;
    }
    const buf = Buffer.from(arrayBuf);
    return isSupportedRasterImageBuffer(buf) ? buf : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

type PassKitAssetSlot = "icon" | "logo" | "strip";

async function renderPassKitPngPair(
  rawBuf: Buffer,
  slot: PassKitAssetSlot
): Promise<{ x1: Buffer; x2: Buffer } | null> {
  try {
    const sharpMod = await import("sharp");
    const sharp = sharpMod.default;
    const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

    let x1: Buffer;
    let x2: Buffer;

    if (slot === "icon") {
      // Apple PassKit icon: 29x29 (@1x) and 58x58 (@2x)
      [x1, x2] = await Promise.all([
        sharp(rawBuf)
          .rotate()
          .resize(29, 29, { fit: "contain", background: transparent })
          .png()
          .toBuffer(),
        sharp(rawBuf)
          .rotate()
          .resize(58, 58, { fit: "contain", background: transparent })
          .png()
          .toBuffer(),
      ]);
    } else if (slot === "logo") {
      // Apple PassKit logo: max 160x50 (@1x) and max 320x100 (@2x), aspect ratio preserved
      [x1, x2] = await Promise.all([
        sharp(rawBuf)
          .rotate()
          .resize(160, 50, { fit: "inside", withoutEnlargement: true })
          .png()
          .toBuffer(),
        sharp(rawBuf)
          .rotate()
          .resize(320, 100, { fit: "inside", withoutEnlargement: true })
          .png()
          .toBuffer(),
      ]);
    } else {
      // Apple PassKit storeCard strip: 375x123 (@1x) and 750x246 (@2x)
      [x1, x2] = await Promise.all([
        sharp(rawBuf)
          .rotate()
          .resize(375, 123, { fit: "cover", position: "centre" })
          .png()
          .toBuffer(),
        sharp(rawBuf)
          .rotate()
          .resize(750, 246, { fit: "cover", position: "centre" })
          .png()
          .toBuffer(),
      ]);
    }

    if (isValidPngBuffer(x1) && isValidPngBuffer(x2)) {
      return { x1, x2 };
    }
  } catch {
    // Fallback below if raw buffer is already a valid PNG
  }

  if (isValidPngBuffer(rawBuf)) {
    return { x1: rawBuf, x2: rawBuf };
  }

  return null;
}

export interface LoadedApplePassAssetsResult {
  assets: Record<string, Buffer>;
  hasStripImage: boolean;
  hasHorizontalLogo: boolean;
  hasMerchantIcon: boolean;
  hasMerchantLogo: boolean;
}

/**
 * Loads Apple Wallet PNG assets (`icon`, `logo`, and optional `strip`) using the merchant's
 * published `card_designs` resources (`iconUrl`, `logoUrl`, `stripImageUrl`), converting PNG,
 * JPEG, or WebP images to PassKit-compliant PNGs at `@1x` and `@2x` dimensions.
 * Falls back cleanly to bundled `public/wallet/apple/` PNGs whenever a merchant image is missing
 * or unreachable so the `.pkpass` bundle is always valid.
 */
export async function loadApplePassAssetsWithMeta(params?: {
  design?: WalletPassRenderContext["design"];
  assetsDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<LoadedApplePassAssetsResult> {
  const resolveAssetPath = (filename: string): string => {
    if (params?.assetsDir) {
      return path.join(/*turbopackIgnore: true*/ params.assetsDir, filename);
    }
    return path.join(process.cwd(), "public", "wallet", "apple", filename);
  };

  const requiredNames = ["icon.png", "icon@2x.png"] as const;
  const optionalNames = ["logo.png", "logo@2x.png"] as const;
  const assets: Record<string, Buffer> = {};

  for (const name of requiredNames) {
    const content = await fs.readFile(/*turbopackIgnore: true*/ resolveAssetPath(name));
    if (!isValidPngBuffer(content)) {
      throw new Error(`Bundled Apple Wallet asset ${name} is not a valid PNG.`);
    }
    assets[name] = content;
  }

  for (const name of optionalNames) {
    try {
      const content = await fs.readFile(/*turbopackIgnore: true*/ resolveAssetPath(name));
      if (isValidPngBuffer(content)) {
        assets[name] = content;
      }
    } catch {
      // Optional asset missing; skip cleanly
    }
  }

  const iconUrl = params?.design?.iconUrl?.trim() || null;
  const logoUrl = params?.design?.logoUrl?.trim() || null;
  const stripImageUrl = params?.design?.stripImageUrl?.trim() || null;

  const uniqueUrls = Array.from(
    new Set([iconUrl, logoUrl, stripImageUrl].filter((u): u is string => Boolean(u)))
  );
  const fetchedMap = new Map<string, Buffer | null>();
  await Promise.all(
    uniqueUrls.map(async (url) => {
      fetchedMap.set(url, await tryFetchRemoteImage(url, params?.fetchImpl));
    })
  );

  const iconRaw = iconUrl ? (fetchedMap.get(iconUrl) ?? null) : null;
  const logoRaw = logoUrl ? (fetchedMap.get(logoUrl) ?? null) : null;
  const stripRaw = stripImageUrl ? (fetchedMap.get(stripImageUrl) ?? null) : null;

  // 1. Icon (`icon.png`, `icon@2x.png`): prefer merchant square icon, then merchant logo, else bundled fallback
  let hasMerchantIcon = false;
  const iconSource = iconRaw ?? logoRaw;
  if (iconSource) {
    const renderedIcon = await renderPassKitPngPair(iconSource, "icon");
    if (renderedIcon) {
      assets["icon.png"] = renderedIcon.x1;
      assets["icon@2x.png"] = renderedIcon.x2;
      hasMerchantIcon = true;
    }
  }

  // 2. Logo (`logo.png`, `logo@2x.png`): prefer merchant horizontal logo, then merchant square icon, else bundled fallback
  let hasMerchantLogo = false;
  let hasHorizontalLogo = false;
  if (logoRaw) {
    const renderedLogo = await renderPassKitPngPair(logoRaw, "logo");
    if (renderedLogo) {
      assets["logo.png"] = renderedLogo.x1;
      assets["logo@2x.png"] = renderedLogo.x2;
      hasMerchantLogo = true;
      hasHorizontalLogo = true;
    }
  }
  if (!hasMerchantLogo && iconRaw) {
    const renderedLogoFromIcon = await renderPassKitPngPair(iconRaw, "logo");
    if (renderedLogoFromIcon) {
      assets["logo.png"] = renderedLogoFromIcon.x1;
      assets["logo@2x.png"] = renderedLogoFromIcon.x2;
      hasMerchantLogo = true;
    }
  }

  // 3. Strip (`strip.png`, `strip@2x.png`): merchant main/banner image (omitted cleanly if missing or unavailable)
  let hasStripImage = false;
  if (stripRaw) {
    const renderedStrip = await renderPassKitPngPair(stripRaw, "strip");
    if (renderedStrip) {
      assets["strip.png"] = renderedStrip.x1;
      assets["strip@2x.png"] = renderedStrip.x2;
      hasStripImage = true;
    }
  }

  return {
    assets,
    hasStripImage,
    hasHorizontalLogo,
    hasMerchantIcon,
    hasMerchantLogo,
  };
}

export async function loadApplePassAssets(params?: {
  design?: WalletPassRenderContext["design"];
  assetsDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<Record<string, Buffer>> {
  const loaded = await loadApplePassAssetsWithMeta(params);
  return loaded.assets;
}

async function runOpenSsl(
  args: string[],
  extraEnv?: Record<string, string>
): Promise<void> {
  await execFileAsync("openssl", args, {
    timeout: OPENSSL_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
}

async function extractP12WithOpenSsl(params: {
  p12Path: string;
  certOutPath: string;
  keyOutPath: string;
  password: string;
}): Promise<void> {
  const passEnv = { APPCA_P12_PASSWORD: params.password };

  const runExtract = async (useLegacy: boolean) => {
    const legacyFlag = useLegacy ? ["-legacy"] : [];
    await runOpenSsl(
      [
        "pkcs12",
        ...legacyFlag,
        "-in",
        params.p12Path,
        "-clcerts",
        "-nokeys",
        "-out",
        params.certOutPath,
        "-passin",
        "env:APPCA_P12_PASSWORD",
      ],
      passEnv
    );
    await runOpenSsl(
      [
        "pkcs12",
        ...legacyFlag,
        "-in",
        params.p12Path,
        "-nocerts",
        "-nodes",
        "-out",
        params.keyOutPath,
        "-passin",
        "env:APPCA_P12_PASSWORD",
      ],
      passEnv
    );
  };

  try {
    await runExtract(false);
  } catch {
    // OpenSSL 3 requires `-legacy` for older macOS Keychain PKCS#12 exports (RC2/3DES)
    await runExtract(true);
  }
}

const MAX_P12_PEM_CACHE_ENTRIES = 8;
const p12PemCache = new Map<string, { certPem: string; keyPem: string }>();

/**
 * Extracts client certificate and unencrypted private key PEM blocks from a PKCS#12 (`.p12`)
 * bundle using OpenSSL (with automatic `-legacy` fallback for OpenSSL 3 + macOS Keychain exports).
 *
 * - Writes temporary files inside a `0o700` directory and always removes them in `finally`.
 * - Caches the extracted PEM pair in memory keyed by a SHA-256 digest of `(p12, password)`.
 * - Never logs or throws raw OpenSSL output, private keys, or passwords.
 */
export async function extractP12CertAndKeyPem(params: {
  signerCertP12Buffer: Buffer;
  signerCertPassword: string;
}): Promise<{ certPem: string; keyPem: string }> {
  const cacheKey = createHash("sha256")
    .update(params.signerCertP12Buffer)
    .update("\0", "utf8")
    .update(params.signerCertPassword, "utf8")
    .digest("hex");

  const cached = p12PemCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "appca-p12-pem-"));
  try {
    await fs.chmod(tmpDir, 0o700).catch(() => {});

    const p12Path = path.join(tmpDir, "signer.p12");
    const signerCertPath = path.join(tmpDir, "signer.pem");
    const signerKeyPath = path.join(tmpDir, "signer.key");

    await fs.writeFile(p12Path, params.signerCertP12Buffer, { mode: 0o600 });

    await extractP12WithOpenSsl({
      p12Path,
      certOutPath: signerCertPath,
      keyOutPath: signerKeyPath,
      password: params.signerCertPassword,
    });

    const [certPem, keyPem] = await Promise.all([
      fs.readFile(signerCertPath, "utf8"),
      fs.readFile(signerKeyPath, "utf8"),
    ]);

    if (
      !certPem.includes("-----BEGIN CERTIFICATE-----") ||
      !keyPem.includes("PRIVATE KEY-----")
    ) {
      throw new Error("El archivo .p12 no contiene certificado y llave privada válidos.");
    }

    if (p12PemCache.size >= MAX_P12_PEM_CACHE_ENTRIES) {
      const oldestKey = p12PemCache.keys().next().value;
      if (oldestKey) {
        p12PemCache.delete(oldestKey);
      }
    }
    const extracted = { certPem, keyPem };
    p12PemCache.set(cacheKey, extracted);
    return extracted;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "El archivo .p12 no contiene certificado y llave privada válidos."
    ) {
      throw error;
    }
    throw new Error("No se pudo extraer el certificado .p12 de Apple Wallet.");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Signs `manifest.json` using OpenSSL `smime -sign` producing a detached PKCS#7 DER signature
 * with the Apple WWDR intermediate certificate embedded.
 * Uses an isolated per-request temporary directory that is always deleted in `finally`.
 */
export async function signManifestDetachedDer(params: {
  manifestBuffer: Buffer;
  signerCertP12Buffer: Buffer;
  signerCertPassword: string;
  wwdrCertPem: string;
}): Promise<Buffer> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "appca-pkpass-"));
  try {
    await fs.chmod(tmpDir, 0o700).catch(() => {});

    const p12Path = path.join(tmpDir, "signer.p12");
    const wwdrPath = path.join(tmpDir, "wwdr.pem");
    const signerCertPath = path.join(tmpDir, "signer.pem");
    const signerKeyPath = path.join(tmpDir, "signer.key");
    const manifestPath = path.join(tmpDir, "manifest.json");
    const signaturePath = path.join(tmpDir, "signature");

    await Promise.all([
      fs.writeFile(p12Path, params.signerCertP12Buffer, { mode: 0o600 }),
      fs.writeFile(wwdrPath, params.wwdrCertPem, { mode: 0o600, encoding: "utf8" }),
      fs.writeFile(manifestPath, params.manifestBuffer, { mode: 0o600 }),
    ]);

    await extractP12WithOpenSsl({
      p12Path,
      certOutPath: signerCertPath,
      keyOutPath: signerKeyPath,
      password: params.signerCertPassword,
    });

    await runOpenSsl([
      "smime",
      "-binary",
      "-sign",
      "-certfile",
      wwdrPath,
      "-signer",
      signerCertPath,
      "-inkey",
      signerKeyPath,
      "-in",
      manifestPath,
      "-out",
      signaturePath,
      "-outform",
      "DER",
    ]);

    const signature = await fs.readFile(signaturePath);
    if (signature.length === 0 || signature[0] !== 0x30) {
      throw new Error("Generated PKCS#7 signature is not valid DER.");
    }
    return signature;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Signs and packages a spec-compliant Apple Wallet `.pkpass` bundle on the server.
 * Never logs or leaks certificates, private keys, passwords, or raw OpenSSL output.
 */
export async function signAndPackageApplePass(params: {
  context: WalletPassRenderContext;
  authenticationToken?: string;
  env?: EnvMap;
  requestOrigin?: string | null;
  assetsDir?: string;
  fetchImpl?: typeof fetch;
  correlationId?: string;
}): Promise<{
  pkpassBuffer: Buffer;
  filename: string;
  authenticationToken: string;
  passTypeIdentifier: string;
  webServiceUrl: string;
}> {
  const config = getAppleWalletConfig(params.env, params.correlationId, {
    requestOrigin: params.requestOrigin,
  });

  const authToken =
    params.authenticationToken?.trim() ||
    params.context.authToken?.trim() ||
    generateOpaqueToken().rawToken;

  if (authToken.length < 16) {
    throw new PulsoBackendError({
      code: "INTERNAL_ERROR",
      status: 500,
      message: "No pudimos generar tu tarjeta de Apple Wallet. Intenta de nuevo.",
      correlationId: params.correlationId,
    });
  }

  try {
    const loadedAssets = await loadApplePassAssetsWithMeta({
      design: params.context.design,
      assetsDir: params.assetsDir,
      fetchImpl: params.fetchImpl,
    });

    const passJson = buildApplePassJson({
      context: params.context,
      passTypeIdentifier: config.passTypeId,
      teamIdentifier: config.teamId,
      webServiceUrl: config.webServiceUrl,
      authenticationToken: authToken,
      hasStripImage: loadedAssets.hasStripImage,
      hasHorizontalLogo: loadedAssets.hasHorizontalLogo,
    });

    const passJsonBuffer = Buffer.from(JSON.stringify(passJson), "utf8");

    const passFiles: Record<string, Buffer> = {
      ...loadedAssets.assets,
      "pass.json": passJsonBuffer,
    };

    const manifestObj = buildPassKitManifest(passFiles);
    const manifestBuffer = Buffer.from(JSON.stringify(manifestObj), "utf8");

    const signatureBuffer = await signManifestDetachedDer({
      manifestBuffer,
      signerCertP12Buffer: config.signerCertP12Buffer,
      signerCertPassword: config.signerCertPassword,
      wwdrCertPem: config.wwdrCertPem,
    });

    const pkpassBuffer = createPkpassZip({
      ...passFiles,
      "manifest.json": manifestBuffer,
      signature: signatureBuffer,
    });

    return {
      pkpassBuffer,
      filename: sanitizePkpassFilename(params.context.serialNumber),
      authenticationToken: authToken,
      passTypeIdentifier: config.passTypeId,
      webServiceUrl: config.webServiceUrl,
    };
  } catch (error) {
    if (error instanceof PulsoBackendError) {
      throw error;
    }
    // Never leak OpenSSL stderr, certificate paths, passwords, or Base64 content
    throw new PulsoBackendError({
      code: "INTERNAL_ERROR",
      status: 500,
      message: "No pudimos generar tu tarjeta de Apple Wallet. Intenta de nuevo.",
      correlationId: params.correlationId,
    });
  }
}

// ----------------------------------------------------------------------------
// PassKit Web Service Route Parser (Official Apple PassKit v1 Protocol)
// ----------------------------------------------------------------------------

export type ParsedPassKitRoute =
  | {
      kind: "register_or_unregister_device";
      deviceLibraryIdentifier: string;
      passTypeIdentifier: string;
      serialNumber: string;
    }
  | {
      kind: "list_updated_passes";
      deviceLibraryIdentifier: string;
      passTypeIdentifier: string;
    }
  | {
      kind: "get_latest_pass";
      passTypeIdentifier: string;
      serialNumber: string;
    }
  | {
      kind: "log_errors";
    }
  | {
      kind: "unknown";
    };

export function parsePassKitRoute(rawSegments: string[]): ParsedPassKitRoute {
  // Accept both `/api/wallet/apple/v1/devices/...` and `/api/wallet/apple/v1/v1/devices/...`
  // (Apple PassKit appends `/v1/...` to `webServiceURL`, so stripping an optional leading `v1`
  // keeps compatibility whether `APPLE_WALLET_WEB_SERVICE_URL` ends with `/apple` or `/apple/v1`).
  const segments =
    rawSegments.length > 1 && rawSegments[0] === "v1"
      ? rawSegments.slice(1)
      : rawSegments;

  // 1. devices/{deviceId}/registrations/{passTypeId}/{serialNumber}
  if (
    segments.length === 5 &&
    segments[0] === "devices" &&
    segments[2] === "registrations"
  ) {
    return {
      kind: "register_or_unregister_device",
      deviceLibraryIdentifier: decodeURIComponent(segments[1]),
      passTypeIdentifier: decodeURIComponent(segments[3]),
      serialNumber: decodeURIComponent(segments[4]),
    };
  }

  // 2. devices/{deviceId}/registrations/{passTypeId}
  if (
    segments.length === 4 &&
    segments[0] === "devices" &&
    segments[2] === "registrations"
  ) {
    return {
      kind: "list_updated_passes",
      deviceLibraryIdentifier: decodeURIComponent(segments[1]),
      passTypeIdentifier: decodeURIComponent(segments[3]),
    };
  }

  // 3. passes/{passTypeId}/{serialNumber}
  if (segments.length === 3 && segments[0] === "passes") {
    return {
      kind: "get_latest_pass",
      passTypeIdentifier: decodeURIComponent(segments[1]),
      serialNumber: decodeURIComponent(segments[2]),
    };
  }

  // 4. log
  if (segments.length === 1 && segments[0] === "log") {
    return { kind: "log_errors" };
  }

  return { kind: "unknown" };
}

export function extractApplePassAuthToken(headers: Headers): string | null {
  const raw = headers.get("authorization") ?? headers.get("Authorization");
  if (!raw) return null;
  const match = raw.match(/^ApplePass\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

/**
 * Constant-time comparison for SHA-256 hex hashes stored in `wallet_passes.auth_token_hash`.
 */
export function verifyApplePassTokenHash(
  storedHash: string | null | undefined,
  candidateHash: string
): boolean {
  if (!storedHash || !candidateHash) return false;
  try {
    const expectedBuf = Buffer.from(storedHash, "hex");
    const actualBuf = Buffer.from(candidateHash, "hex");
    if (expectedBuf.length === 0 || expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------------------
// Apple Wallet PassKit Coupon Pass & Promotional Pass Field Updates
// ----------------------------------------------------------------------------

export interface AppleCouponPassContext {
  serialNumber: string;
  businessName: string;
  promotionTitle: string;
  benefitSummary: string;
  qrCouponToken: string;
  expiresAtIso: string;
  backgroundColor: string;
  foregroundColor: string;
  labelColor: string;
  couponUrl?: string | null;
}

export function buildAppleCouponPassJson(params: {
  context: AppleCouponPassContext;
  passTypeIdentifier: string;
  teamIdentifier: string;
  webServiceUrl: string;
  authenticationToken: string;
}): Record<string, unknown> {
  const { context } = params;
  return {
    formatVersion: 1,
    passTypeIdentifier: params.passTypeIdentifier,
    serialNumber: context.serialNumber,
    teamIdentifier: params.teamIdentifier,
    organizationName: context.businessName,
    description: context.promotionTitle,
    webServiceURL: normalizeAppleWebServiceUrl(params.webServiceUrl),
    authenticationToken: params.authenticationToken,
    expirationDate: context.expiresAtIso,
    backgroundColor: hexToAppleRgb(context.backgroundColor),
    foregroundColor: hexToAppleRgb(context.foregroundColor),
    labelColor: hexToAppleRgb(context.labelColor),
    barcodes: [
      {
        format: "PKBarcodeFormatQR",
        message: context.qrCouponToken,
        messageEncoding: "iso-8859-1",
        altText: context.serialNumber,
      },
    ],
    coupon: {
      primaryFields: [
        {
          key: "offer",
          label: "BENEFICIO",
          value: context.benefitSummary,
        },
      ],
      secondaryFields: [
        {
          key: "title",
          label: "PROMOCIÓN",
          value: context.promotionTitle,
        },
      ],
      backFields: [
        ...(context.couponUrl
          ? [
              {
                key: "coupon_link",
                label: "Enlace del cupón",
                value: context.couponUrl,
              },
            ]
          : []),
      ],
    },
  };
}

export function buildApplePromotionalPassField(params: {
  campaignId: string;
  title: string;
  message: string;
  couponUrl?: string | null;
}): {
  auxiliaryField: Record<string, unknown>;
  backField: Record<string, unknown>;
} {
  return {
    auxiliaryField: {
      key: "latest_promo",
      label: "NOVEDAD",
      value: params.title.slice(0, 64),
      changeMessage: `${params.title.slice(0, 40)}: %@`,
    },
    backField: {
      key: `promo_${params.campaignId.slice(0, 8)}`,
      label: params.title,
      value: params.couponUrl
        ? `${params.message}\n\nVer cupón: ${params.couponUrl}`
        : params.message,
    },
  };
}
