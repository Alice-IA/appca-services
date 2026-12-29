import { X509Certificate, createPublicKey } from "node:crypto";
import http2 from "node:http2";
import {
  decodeBase64Flexible,
  extractP12CertAndKeyPem,
} from "./apple-wallet";

type EnvMap = Record<string, string | undefined>;

export type AppleApnsEnvironment = "production" | "staging" | "test";
export type AppleApnsReadinessStatus = "READY" | "DISABLED" | "INVALID_CONFIGURATION";

export const DEFAULT_APPLE_APNS_HOST = "https://api.push.apple.com";
export const APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD = "{}";

const ALLOWED_APPLE_APNS_HOSTNAME = "api.push.apple.com";
const ALLOWED_APPLE_APNS_PORTS = new Set(["", "443", "2197"]);
const DEFAULT_APNS_TIMEOUT_MS = 8_000;
const DEFAULT_APNS_MAX_ATTEMPTS = 3;
const DEFAULT_APNS_RETRY_BASE_DELAY_MS = 250;
const MAX_APNS_RETRY_DELAY_MS = 2_000;
const MAX_APNS_RESPONSE_BODY_BYTES = 4_096;

/**
 * Only genuine invalid-token 400 reasons may trigger registration deletion.
 * Crucially, `DeviceTokenNotForTopic` and `TopicDisallowed` are excluded so a
 * topic/cert misconfiguration can NEVER wipe valid customer device registrations.
 */
const INVALID_TOKEN_400_REASONS = new Set([
  "BadDeviceToken",
  "Unregistered",
  "MissingDeviceToken",
]);

const CONFIGURATION_ERROR_400_REASONS = new Set([
  "DeviceTokenNotForTopic",
  "TopicDisallowed",
  "MissingTopic",
  "BadCertificate",
  "BadCertificateEnvironment",
  "InvalidProviderToken",
  "ExpiredProviderToken",
]);

export interface AppleApnsReadiness {
  status: AppleApnsReadinessStatus;
  enabled: boolean;
  ready: boolean;
  environment: AppleApnsEnvironment;
  apnsHost: string;
  passTypeId: string | null;
  credentialSource: "apns_override_p12" | "pass_type_signer_p12" | "missing";
  missing: string[];
  reason?: string;
}

export interface AppleApnsConfig {
  enabled: true;
  environment: AppleApnsEnvironment;
  apnsHost: string;
  passTypeId: string;
  certP12Buffer: Buffer;
  certPassword: string;
  credentialSource: "apns_override_p12" | "pass_type_signer_p12";
}

export type ApnsOutcomeKind =
  | "APNS_ACCEPTED"
  | "INVALID_TOKEN"
  | "STALE_410_IGNORED"
  | "CONFIGURATION_ERROR"
  | "TRANSIENT_ERROR"
  | "NON_TRANSIENT_ERROR";

export interface ApnsResponseClassification {
  kind: Exclude<ApnsOutcomeKind, "STALE_410_IGNORED">;
  statusCode: number | null;
  apnsReason: string | null;
  apnsTimestampMs: number | null;
  retryable: boolean;
  shouldDeleteRegistration: boolean;
}

export interface AppleDeviceRegistrationTarget {
  id: string;
  deviceLibraryIdentifier: string;
  pushToken: string;
  updatedAt?: string | null;
  createdAt?: string | null;
  lastApnsAcceptedVersion?: number | null;
}

export interface ApnsTransportRequest {
  config: AppleApnsConfig;
  pushToken: string;
  timeoutMs: number;
  caPem?: string;
  extractedPem?: { certPem: string; keyPem: string };
}

export interface ApnsTransportResponse {
  statusCode: number | null;
  apnsId: string | null;
  rawBody: string;
  networkErrorCode?: string | null;
}

export type ApnsTransportFn = (
  request: ApnsTransportRequest
) => Promise<ApnsTransportResponse>;

export interface AppleApnsDeviceDeliveryResult {
  registrationId: string;
  deviceLibraryIdentifier: string;
  kind: ApnsOutcomeKind;
  statusCode: number | null;
  apnsReason: string | null;
  apnsTimestampMs: number | null;
  apnsId: string | null;
  attempts: number;
  retryable: boolean;
  shouldDeleteRegistration: boolean;
}

export interface AppleApnsRegistrationMatch {
  registrationId: string;
  attemptedPushToken: string;
  attemptedUpdatedAt: string | null;
}

export interface AppleApnsBatchDeliveryResult {
  totalDevices: number;
  apnsAcceptedCount: number;
  acceptedRegistrations: AppleApnsRegistrationMatch[];
  deletableRegistrations: AppleApnsRegistrationMatch[];
  stale410PreservedCount: number;
  configurationErrorCount: number;
  transientFailedCount: number;
  nonTransientFailedCount: number;
  failedCount: number;
  retryableFailure: boolean;
  configurationErrorSummary: string | null;
  lastErrorSummary: string | null;
  results: AppleApnsDeviceDeliveryResult[];
}

export interface ApnsCredentialValidationResult {
  valid: boolean;
  certPem?: string;
  keyPem?: string;
  certPassTypeIds?: string[];
  reason?: string;
}

function parseBooleanFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

export function resolveAppleApnsEnvironment(
  env: EnvMap = process.env
): AppleApnsEnvironment {
  const raw = env.APPLE_WALLET_APNS_ENVIRONMENT?.trim().toLowerCase();
  if (raw === "production" || raw === "staging" || raw === "test") {
    return raw;
  }
  if (env.NODE_ENV === "test") return "test";
  if (env.NODE_ENV === "production") return "production";
  return "staging";
}

/**
 * Restricts deployed workers (production AND staging) strictly to Apple's official
 * PassKit APNs endpoint (`https://api.push.apple.com`, port 443 or 2197).
 *
 * A loopback mock host (`127.0.0.1` / `localhost`) is permitted ONLY when BOTH
 * `APPLE_WALLET_APNS_ENVIRONMENT=test` AND `NODE_ENV=test` so a deployed worker
 * can never be redirected to a non-Apple host with production/staging certificates
 * or customer device push tokens.
 */
function validateApnsHostForEnvironment(
  rawHost: string | undefined,
  environment: AppleApnsEnvironment,
  nodeEnv: string | undefined
): { ok: true; origin: string } | { ok: false; reason: string } {
  const candidate = rawHost?.trim() || DEFAULT_APPLE_APNS_HOST;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: "APNs host inválido." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "APNs requiere conexión HTTPS/HTTP2." };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, reason: "APNs host no debe incluir credenciales ni query." };
  }
  if (parsed.pathname && parsed.pathname !== "/") {
    return { ok: false, reason: "APNs host debe especificar únicamente el origen." };
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (hostLower === "api.sandbox.push.apple.com") {
    return {
      ok: false,
      reason:
        "Apple Wallet PassKit no usa api.sandbox.push.apple.com; utiliza https://api.push.apple.com con el certificado Pass Type ID del entorno.",
    };
  }

  if (hostLower === ALLOWED_APPLE_APNS_HOSTNAME) {
    if (!ALLOWED_APPLE_APNS_PORTS.has(parsed.port)) {
      return {
        ok: false,
        reason: "Puerto APNs inválido; Apple APNs solo admite 443 o 2197.",
      };
    }
    return { ok: true, origin: parsed.origin };
  }

  const isLoopback =
    hostLower === "localhost" ||
    hostLower === "127.0.0.1" ||
    hostLower === "::1" ||
    hostLower === "[::1]";

  if (environment === "test" && nodeEnv === "test" && isLoopback) {
    return { ok: true, origin: parsed.origin };
  }

  return {
    ok: false,
    reason:
      "En entornos desplegados el destino APNs está restringido exclusivamente a https://api.push.apple.com.",
  };
}

/**
 * Evaluates whether Apple Wallet APNs HTTP/2 push is `READY`, `DISABLED`, or
 * `INVALID_CONFIGURATION`.
 *
 * Explicitly separates:
 * - `DISABLED`: `APPLE_WALLET_APNS_ENABLED` is false/unset.
 * - `INVALID_CONFIGURATION`: enabled, but missing required Pass Type ID/cert vars,
 *   malformed `.p12`, or non-Apple destination host.
 * - `READY`: enabled and structurally configured (X.509 Pass Type ID match + expiry
 *   are further verified asynchronously by `validateApnsCredentialForPassTypeId`).
 */
export function getAppleApnsReadiness(
  env: EnvMap = process.env
): AppleApnsReadiness {
  const enabled = parseBooleanFlag(env.APPLE_WALLET_APNS_ENABLED);
  const environment = resolveAppleApnsEnvironment(env);
  const passTypeId = env.APPLE_WALLET_PASS_TYPE_ID?.trim() || null;

  const hostValidation = validateApnsHostForEnvironment(
    env.APPLE_WALLET_APNS_HOST,
    environment,
    env.NODE_ENV
  );
  const apnsHost = hostValidation.ok ? hostValidation.origin : DEFAULT_APPLE_APNS_HOST;

  const hasOverrideCert = Boolean(env.APPLE_WALLET_APNS_CERT_P12_BASE64?.trim());
  const hasOverridePass = Boolean(env.APPLE_WALLET_APNS_CERT_PASSWORD?.trim());
  const hasSignerCert = Boolean(env.APPLE_WALLET_SIGNER_CERT_P12_BASE64?.trim());
  const hasSignerPass = Boolean(env.APPLE_WALLET_SIGNER_CERT_PASSWORD?.trim());

  const missing: string[] = [];
  if (!passTypeId) {
    missing.push("APPLE_WALLET_PASS_TYPE_ID");
  }

  let credentialSource: AppleApnsReadiness["credentialSource"] = "missing";
  if (hasOverrideCert || hasOverridePass) {
    if (!hasOverrideCert) missing.push("APPLE_WALLET_APNS_CERT_P12_BASE64");
    if (!hasOverridePass) missing.push("APPLE_WALLET_APNS_CERT_PASSWORD");
    if (hasOverrideCert && hasOverridePass) {
      credentialSource = "apns_override_p12";
    }
  } else {
    if (!hasSignerCert) missing.push("APPLE_WALLET_SIGNER_CERT_P12_BASE64");
    if (!hasSignerPass) missing.push("APPLE_WALLET_SIGNER_CERT_PASSWORD");
    if (hasSignerCert && hasSignerPass) {
      credentialSource = "pass_type_signer_p12";
    }
  }

  if (!enabled) {
    return {
      status: "DISABLED",
      enabled: false,
      ready: false,
      environment,
      apnsHost,
      passTypeId,
      credentialSource,
      missing,
      reason: "APNs de Apple Wallet está deshabilitado en este entorno.",
    };
  }

  if (!hostValidation.ok) {
    return {
      status: "INVALID_CONFIGURATION",
      enabled: true,
      ready: false,
      environment,
      apnsHost,
      passTypeId,
      credentialSource,
      missing,
      reason: hostValidation.reason,
    };
  }

  if (passTypeId && !passTypeId.startsWith("pass.")) {
    return {
      status: "INVALID_CONFIGURATION",
      enabled: true,
      ready: false,
      environment,
      apnsHost,
      passTypeId,
      credentialSource,
      missing,
      reason: "APPLE_WALLET_PASS_TYPE_ID debe comenzar con el prefijo pass.",
    };
  }

  if (missing.length > 0 || credentialSource === "missing") {
    return {
      status: "INVALID_CONFIGURATION",
      enabled: true,
      ready: false,
      environment,
      apnsHost,
      passTypeId,
      credentialSource,
      missing,
      reason: "Configuración APNs inválida: falta el certificado Pass Type ID (.p12) o su contraseña.",
    };
  }

  const rawP12 =
    credentialSource === "apns_override_p12"
      ? env.APPLE_WALLET_APNS_CERT_P12_BASE64!
      : env.APPLE_WALLET_SIGNER_CERT_P12_BASE64!;
  const p12Buf = decodeBase64Flexible(rawP12);
  if (p12Buf.length < 32) {
    return {
      status: "INVALID_CONFIGURATION",
      enabled: true,
      ready: false,
      environment,
      apnsHost,
      passTypeId,
      credentialSource,
      missing,
      reason: "Configuración APNs inválida: el certificado .p12 está vacío o corrupto.",
    };
  }

  return {
    status: "READY",
    enabled: true,
    ready: true,
    environment,
    apnsHost,
    passTypeId,
    credentialSource,
    missing: [],
  };
}

export function getAppleApnsConfig(
  env: EnvMap = process.env
): AppleApnsConfig | null {
  const readiness = getAppleApnsReadiness(env);
  if (
    readiness.status !== "READY" ||
    !readiness.passTypeId ||
    readiness.credentialSource === "missing"
  ) {
    return null;
  }

  const rawP12 =
    readiness.credentialSource === "apns_override_p12"
      ? env.APPLE_WALLET_APNS_CERT_P12_BASE64!
      : env.APPLE_WALLET_SIGNER_CERT_P12_BASE64!;
  const certPassword =
    readiness.credentialSource === "apns_override_p12"
      ? env.APPLE_WALLET_APNS_CERT_PASSWORD!
      : env.APPLE_WALLET_SIGNER_CERT_PASSWORD!;

  const certP12Buffer = decodeBase64Flexible(rawP12);
  if (certP12Buffer.length < 32) {
    return null;
  }

  return {
    enabled: true,
    environment: readiness.environment,
    apnsHost: readiness.apnsHost,
    passTypeId: readiness.passTypeId,
    certP12Buffer,
    certPassword,
    credentialSource: readiness.credentialSource,
  };
}

/**
 * Extracts Apple Pass Type IDs bound in an X.509 certificate's Subject
 * (`UID=pass.*`, `userId=pass.*`, `0.9.2342.19200300.100.1.1=pass.*`,
 * `CN=Pass Type ID: pass.*`, or `CN=pass.*`).
 */
export function extractPassTypeIdsFromCertPem(certPem: string): string[] {
  const x509 = new X509Certificate(certPem);
  const found = new Set<string>();
  const lines = x509.subject
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const value = line.slice(eqIdx + 1).trim();

    if (
      key === "uid" ||
      key === "userid" ||
      key === "0.9.2342.19200300.100.1.1"
    ) {
      if (value.startsWith("pass.")) {
        found.add(value);
      }
    } else if (key === "cn") {
      const prefixMatch = value.match(/^Pass Type ID:\s*(pass\.[A-Za-z0-9._-]+)$/i);
      if (prefixMatch?.[1]) {
        found.add(prefixMatch[1]);
      } else if (/^pass\.[A-Za-z0-9._-]+$/.test(value)) {
        found.add(value);
      }
    }
  }

  return Array.from(found);
}

/**
 * Validates that the configured `.p12` certificate:
 * 1. Extracts cleanly into a valid certificate and private key pair.
 * 2. Has a private key matching the certificate's public key.
 * 3. Is currently within its X.509 validity window (`validFrom <= now <= validTo`).
 * 4. Explicitly binds the configured `APPLE_WALLET_PASS_TYPE_ID` in its X.509 Subject.
 */
export async function validateApnsCredentialForPassTypeId(
  config: Pick<AppleApnsConfig, "passTypeId" | "certP12Buffer" | "certPassword">,
  nowMs = Date.now()
): Promise<ApnsCredentialValidationResult> {
  let extracted: { certPem: string; keyPem: string };
  try {
    extracted = await extractP12CertAndKeyPem({
      signerCertP12Buffer: config.certP12Buffer,
      signerCertPassword: config.certPassword,
    });
  } catch {
    return {
      valid: false,
      reason:
        "Credencial APNs inválida: no se pudo abrir el certificado .p12 (archivo o contraseña incorrectos).",
    };
  }

  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(extracted.certPem);
  } catch {
    return {
      valid: false,
      reason: "Credencial APNs inválida: el certificado X.509 no es válido.",
    };
  }

  const validFromMs = Date.parse(x509.validFrom);
  const validToMs = Date.parse(x509.validTo);
  if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs)) {
    return {
      valid: false,
      reason: "Credencial APNs inválida: fechas de vigencia X.509 ilegibles.",
    };
  }
  if (nowMs < validFromMs) {
    return {
      valid: false,
      reason: "Credencial APNs inválida: el certificado Pass Type ID aún no es vigente.",
    };
  }
  if (nowMs > validToMs) {
    return {
      valid: false,
      reason: "Credencial APNs inválida: el certificado Pass Type ID ha expirado.",
    };
  }

  try {
    const derivedPubPem = createPublicKey(extracted.keyPem)
      .export({ type: "spki", format: "pem" })
      .toString();
    const certPubPem = x509.publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    if (derivedPubPem !== certPubPem) {
      return {
        valid: false,
        reason:
          "Credencial APNs inválida: la llave privada no corresponde al certificado Pass Type ID.",
      };
    }
  } catch {
    return {
      valid: false,
      reason: "Credencial APNs inválida: la llave privada del .p12 no es utilizable.",
    };
  }

  const certPassTypeIds = extractPassTypeIdsFromCertPem(extracted.certPem);
  if (certPassTypeIds.length === 0) {
    return {
      valid: false,
      certPassTypeIds,
      reason:
        "Credencial APNs inválida: el certificado no declara ningún Pass Type ID (UID/CN pass.*).",
    };
  }

  if (!certPassTypeIds.includes(config.passTypeId.trim())) {
    return {
      valid: false,
      certPassTypeIds,
      reason:
        "Credencial APNs inválida: el Pass Type ID del certificado no coincide con APPLE_WALLET_PASS_TYPE_ID.",
    };
  }

  return {
    valid: true,
    certPem: extracted.certPem,
    keyPem: extracted.keyPem,
    certPassTypeIds,
  };
}

/**
 * Ensures a persisted `wallet_passes.external_identifier` belongs to the active
 * environment's `APPLE_WALLET_PASS_TYPE_ID`, preventing staging/production cross-pushes.
 */
export function doesPassMatchApnsTopic(
  passExternalIdentifier: string | null | undefined,
  configuredPassTypeId: string
): boolean {
  const trimmed = passExternalIdentifier?.trim();
  if (!trimmed) return true;
  return trimmed === configuredPassTypeId.trim();
}

/**
 * Sanitizes an APNs reason or error code so tokens, secrets, or arbitrary long payloads
 * can never appear in logs or `outbox_events.last_error`.
 */
export function sanitizeApnsReason(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, "")
    .slice(0, 64);
  if (!cleaned) return null;
  if (/^[0-9a-fA-F]{32,}$/.test(cleaned)) {
    return "RedactedIdentifier";
  }
  return cleaned;
}

/**
 * Parses Apple's APNs 410 `timestamp` (milliseconds since Unix epoch per APNs spec;
 * normalizes 10-digit seconds safely if encountered).
 */
export function parseApnsTimestampMs(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  const intVal = Math.floor(raw);
  // Apple sends epoch ms (e.g. 1700000000000). Normalize seconds (< 1e11) to ms safely.
  return intVal < 100_000_000_000 ? intVal * 1000 : intVal;
}

/**
 * Per Apple's APNs specification, a 410 Unregistered response carries a `timestamp`
 * indicating when the token became invalid.
 *
 * Deletion is permitted ONLY when:
 * 1. APNs provided a valid positive `timestamp`, AND
 * 2. The device registration has a valid `updated_at` (or `created_at`), AND
 * 3. `apnsTimestampMs >= registrationTimestampMs`.
 *
 * If APNs returns 410 without a valid timestamp, or with a timestamp older than the
 * current registration revision, the registration MUST NOT be deleted.
 */
export function shouldDeleteRegistrationForApns410(
  apnsTimestampMs: number | null,
  registrationUpdatedAt?: string | null,
  registrationCreatedAt?: string | null
): boolean {
  if (
    apnsTimestampMs === null ||
    !Number.isFinite(apnsTimestampMs) ||
    apnsTimestampMs <= 0
  ) {
    return false;
  }
  const regTsRaw = registrationUpdatedAt ?? registrationCreatedAt ?? null;
  if (!regTsRaw) {
    return false;
  }
  const regMs = Date.parse(regTsRaw);
  if (!Number.isFinite(regMs)) {
    return false;
  }
  return apnsTimestampMs >= regMs;
}

function parseApnsErrorBody(rawBody: string): {
  reason: string | null;
  timestampMs: number | null;
} {
  if (!rawBody?.trim()) return { reason: null, timestampMs: null };
  try {
    const parsed = JSON.parse(rawBody) as { reason?: unknown; timestamp?: unknown };
    return {
      reason: sanitizeApnsReason(parsed?.reason),
      timestampMs: parseApnsTimestampMs(parsed?.timestamp),
    };
  } catch {
    return { reason: null, timestampMs: null };
  }
}

function isPlausiblePushToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 512) return false;
  return !/[\s\r\n\0]/.test(trimmed);
}

/**
 * Classifies an APNs HTTP/2 response according to Apple's PassKit / APNs specification:
 * - `200` -> `APNS_ACCEPTED`
 * - `410` -> `INVALID_TOKEN` (carries `apnsTimestampMs`; deletion requires timestamp >= registration revision)
 * - `400` (`BadDeviceToken`, `Unregistered`, `MissingDeviceToken`) -> `INVALID_TOKEN`
 * - `400` (`DeviceTokenNotForTopic`, `TopicDisallowed`, `BadCertificate`, ...) or `403`
 *   -> `CONFIGURATION_ERROR` (NEVER delete device registrations; do NOT retry in-process)
 * - `429`, `5xx`, or network/timeout -> `TRANSIENT_ERROR` (bounded retry + outbox backoff)
 * - Other `4xx` -> `NON_TRANSIENT_ERROR`
 */
export function classifyApnsResponse(
  response: Pick<ApnsTransportResponse, "statusCode" | "rawBody" | "networkErrorCode">
): ApnsResponseClassification {
  const { statusCode, rawBody, networkErrorCode } = response;

  if (statusCode === null) {
    return {
      kind: "TRANSIENT_ERROR",
      statusCode: null,
      apnsReason: sanitizeApnsReason(networkErrorCode) ?? "NetworkError",
      apnsTimestampMs: null,
      retryable: true,
      shouldDeleteRegistration: false,
    };
  }

  const parsed = parseApnsErrorBody(rawBody);

  if (statusCode === 200) {
    return {
      kind: "APNS_ACCEPTED",
      statusCode: 200,
      apnsReason: null,
      apnsTimestampMs: null,
      retryable: false,
      shouldDeleteRegistration: false,
    };
  }

  if (statusCode === 410) {
    return {
      kind: "INVALID_TOKEN",
      statusCode: 410,
      apnsReason: parsed.reason ?? "Unregistered",
      apnsTimestampMs: parsed.timestampMs,
      retryable: false,
      shouldDeleteRegistration: true,
    };
  }

  if (
    statusCode === 400 &&
    parsed.reason &&
    INVALID_TOKEN_400_REASONS.has(parsed.reason)
  ) {
    return {
      kind: "INVALID_TOKEN",
      statusCode: 400,
      apnsReason: parsed.reason,
      apnsTimestampMs: null,
      retryable: false,
      shouldDeleteRegistration: true,
    };
  }

  if (
    statusCode === 403 ||
    (statusCode === 400 &&
      parsed.reason &&
      CONFIGURATION_ERROR_400_REASONS.has(parsed.reason))
  ) {
    return {
      kind: "CONFIGURATION_ERROR",
      statusCode,
      apnsReason: parsed.reason ?? `HTTP_${statusCode}`,
      apnsTimestampMs: null,
      retryable: false,
      shouldDeleteRegistration: false,
    };
  }

  if (statusCode === 429 || (statusCode >= 500 && statusCode <= 599)) {
    return {
      kind: "TRANSIENT_ERROR",
      statusCode,
      apnsReason: parsed.reason ?? `HTTP_${statusCode}`,
      apnsTimestampMs: null,
      retryable: true,
      shouldDeleteRegistration: false,
    };
  }

  return {
    kind: "NON_TRANSIENT_ERROR",
    statusCode,
    apnsReason: parsed.reason ?? `HTTP_${statusCode}`,
    apnsTimestampMs: null,
    retryable: false,
    shouldDeleteRegistration: false,
  };
}

/**
 * Sends a single Apple Wallet PassKit update notification over HTTP/2 with mTLS
 * using the verified Pass Type ID certificate.
 *
 * Protocol invariants:
 * - Path: `/3/device/{pushToken}`
 * - Headers: `apns-topic: <passTypeId>`, `apns-push-type: background`, `apns-priority: 5`
 * - Payload: strictly `{}` (NEVER includes balance, customer data, serial, or secrets)
 */
export async function sendSingleApnsPushHttp2(
  request: ApnsTransportRequest
): Promise<ApnsTransportResponse> {
  const pem =
    request.extractedPem ??
    (await extractP12CertAndKeyPem({
      signerCertP12Buffer: request.config.certP12Buffer,
      signerCertPassword: request.config.certPassword,
    }));

  const encodedToken = encodeURIComponent(request.pushToken.trim());

  return new Promise<ApnsTransportResponse>((resolve) => {
    let settled = false;
    let client: http2.ClientHttp2Session | null = null;
    let reqStream: http2.ClientHttp2Stream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (res: ApnsTransportResponse) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (reqStream && !reqStream.destroyed) {
        reqStream.destroy();
      }
      if (client && !client.destroyed) {
        if (res.statusCode === null) {
          client.destroy();
        } else {
          client.close();
        }
      }
      resolve(res);
    };

    try {
      client = http2.connect(request.config.apnsHost, {
        cert: pem.certPem,
        key: pem.keyPem,
        ...(request.caPem ? { ca: request.caPem } : {}),
        minVersion: "TLSv1.2",
        rejectUnauthorized: true,
      });
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? sanitizeApnsReason((err as { code?: unknown }).code)
          : null;
      finish({
        statusCode: null,
        apnsId: null,
        rawBody: "",
        networkErrorCode: code ?? "ConnectError",
      });
      return;
    }

    timer = setTimeout(() => {
      finish({
        statusCode: null,
        apnsId: null,
        rawBody: "",
        networkErrorCode: "Timeout",
      });
    }, Math.max(250, request.timeoutMs));

    client.on("error", (err: NodeJS.ErrnoException) => {
      finish({
        statusCode: null,
        apnsId: null,
        rawBody: "",
        networkErrorCode: sanitizeApnsReason(err?.code) ?? "SessionError",
      });
    });

    client.on("goaway", () => {
      finish({
        statusCode: null,
        apnsId: null,
        rawBody: "",
        networkErrorCode: "GoAway",
      });
    });

    try {
      reqStream = client.request({
        ":method": "POST",
        ":path": `/3/device/${encodedToken}`,
        "apns-topic": request.config.passTypeId,
        "apns-push-type": "background",
        "apns-priority": "5",
        "content-type": "application/json",
      });
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? sanitizeApnsReason((err as { code?: unknown }).code)
          : null;
      finish({
        statusCode: null,
        apnsId: null,
        rawBody: "",
        networkErrorCode: code ?? "StreamError",
      });
      return;
    }

    let statusCode: number | null = null;
    let apnsId: string | null = null;
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    reqStream.on("response", (headers) => {
      const rawStatus = headers[":status"];
      if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) {
        statusCode = rawStatus;
      } else if (typeof rawStatus === "string" && /^\d{3}$/.test(rawStatus)) {
        statusCode = Number(rawStatus);
      }

      const rawApnsId = headers["apns-id"];
      if (typeof rawApnsId === "string") {
        apnsId = sanitizeApnsReason(rawApnsId);
      }
    });

    reqStream.on("data", (chunk: Buffer | string) => {
      if (totalBytes >= MAX_APNS_RESPONSE_BODY_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      const remaining = MAX_APNS_RESPONSE_BODY_BYTES - totalBytes;
      chunks.push(buf.subarray(0, remaining));
      totalBytes += Math.min(buf.length, remaining);
    });

    reqStream.on("end", () => {
      finish({
        statusCode,
        apnsId,
        rawBody: Buffer.concat(chunks).toString("utf8"),
      });
    });

    reqStream.on("error", (err: NodeJS.ErrnoException) => {
      finish({
        statusCode: null,
        apnsId: null,
        rawBody: "",
        networkErrorCode: sanitizeApnsReason(err?.code) ?? "StreamError",
      });
    });

    // Strictly empty JSON object `{}` per Apple Wallet PassKit update protocol
    reqStream.end(APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD, "utf8");
  });
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Dispatches Apple Wallet PassKit update pushes to all eligible registered devices
 * for a pass, validating the Pass Type ID `.p12` credential upfront, enforcing a
 * strict lease deadline budget, retrying only transient errors, respecting APNs
 * `410` timestamps, and NEVER deleting registrations on topic/cert misconfiguration.
 */
export async function sendApplePassUpdatePushes(params: {
  config: AppleApnsConfig;
  registrations: AppleDeviceRegistrationTarget[];
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  timeoutMs?: number;
  deadlineMs?: number;
  caPem?: string;
  transport?: ApnsTransportFn;
  sleepFn?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<AppleApnsBatchDeliveryResult> {
  const now = params.now ?? Date.now;
  const maxAttempts = Math.min(
    5,
    Math.max(1, Math.floor(params.maxAttempts ?? DEFAULT_APNS_MAX_ATTEMPTS))
  );
  const retryBaseDelayMs = Math.max(
    0,
    Math.floor(params.retryBaseDelayMs ?? DEFAULT_APNS_RETRY_BASE_DELAY_MS)
  );
  const timeoutMs = params.timeoutMs ?? DEFAULT_APNS_TIMEOUT_MS;
  const transport = params.transport ?? sendSingleApnsPushHttp2;
  const sleepFn = params.sleepFn ?? defaultSleep;

  // Validate Pass Type ID certificate upfront before contacting APNs
  const credValidation = await validateApnsCredentialForPassTypeId(
    params.config,
    now()
  );
  if (!credValidation.valid || !credValidation.certPem || !credValidation.keyPem) {
    const summary =
      credValidation.reason ??
      "Credencial APNs inválida para el Pass Type ID configurado.";
    return {
      totalDevices: params.registrations.length,
      apnsAcceptedCount: 0,
      acceptedRegistrations: [],
      deletableRegistrations: [],
      stale410PreservedCount: 0,
      configurationErrorCount: params.registrations.length,
      transientFailedCount: 0,
      nonTransientFailedCount: 0,
      failedCount: params.registrations.length,
      retryableFailure: false,
      configurationErrorSummary: summary,
      lastErrorSummary: summary,
      results: params.registrations.map((reg) => ({
        registrationId: reg.id,
        deviceLibraryIdentifier: reg.deviceLibraryIdentifier,
        kind: "CONFIGURATION_ERROR",
        statusCode: null,
        apnsReason: "InvalidCredential",
        apnsTimestampMs: null,
        apnsId: null,
        attempts: 0,
        retryable: false,
        shouldDeleteRegistration: false,
      })),
    };
  }

  const extractedPem = {
    certPem: credValidation.certPem,
    keyPem: credValidation.keyPem,
  };

  const results: AppleApnsDeviceDeliveryResult[] = [];
  const acceptedRegistrations: AppleApnsRegistrationMatch[] = [];
  const deletableRegistrations: AppleApnsRegistrationMatch[] = [];
  let apnsAcceptedCount = 0;
  let stale410PreservedCount = 0;
  let configurationErrorCount = 0;
  let transientFailedCount = 0;
  let nonTransientFailedCount = 0;
  let configurationErrorSummary: string | null = null;
  let lastErrorSummary: string | null = null;

  for (const reg of params.registrations) {
    const rawPushToken = reg.pushToken;
    const trimmedPushToken = rawPushToken.trim();
    const attemptedUpdatedAt = reg.updatedAt ?? null;

    if (!isPlausiblePushToken(rawPushToken)) {
      deletableRegistrations.push({
        registrationId: reg.id,
        attemptedPushToken: rawPushToken,
        attemptedUpdatedAt,
      });
      results.push({
        registrationId: reg.id,
        deviceLibraryIdentifier: reg.deviceLibraryIdentifier,
        kind: "INVALID_TOKEN",
        statusCode: 400,
        apnsReason: "BadDeviceToken",
        apnsTimestampMs: null,
        apnsId: null,
        attempts: 0,
        retryable: false,
        shouldDeleteRegistration: true,
      });
      continue;
    }

    let attempts = 0;
    let lastClassification: ApnsResponseClassification = {
      kind: "TRANSIENT_ERROR",
      statusCode: null,
      apnsReason: "LeaseDeadlineExceeded",
      apnsTimestampMs: null,
      retryable: true,
      shouldDeleteRegistration: false,
    };
    let lastApnsId: string | null = null;

    while (attempts < maxAttempts) {
      if (params.deadlineMs !== undefined) {
        const remainingMs = params.deadlineMs - now();
        if (remainingMs <= 0) {
          lastClassification = {
            kind: "TRANSIENT_ERROR",
            statusCode: null,
            apnsReason: "LeaseDeadlineExceeded",
            apnsTimestampMs: null,
            retryable: true,
            shouldDeleteRegistration: false,
          };
          break;
        }
      }

      attempts += 1;
      const effectiveTimeoutMs =
        params.deadlineMs !== undefined
          ? Math.max(250, Math.min(timeoutMs, params.deadlineMs - now()))
          : timeoutMs;

      let response: ApnsTransportResponse;
      try {
        response = await transport({
          config: params.config,
          pushToken: trimmedPushToken,
          timeoutMs: effectiveTimeoutMs,
          caPem: params.caPem,
          extractedPem,
        });
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err
            ? sanitizeApnsReason((err as { code?: unknown }).code)
            : null;
        response = {
          statusCode: null,
          apnsId: null,
          rawBody: "",
          networkErrorCode: code ?? "TransportError",
        };
      }

      lastApnsId = response.apnsId ? sanitizeApnsReason(response.apnsId) : null;
      lastClassification = classifyApnsResponse(response);

      if (!lastClassification.retryable || attempts >= maxAttempts) {
        break;
      }

      const delayMs = Math.min(
        MAX_APNS_RETRY_DELAY_MS,
        retryBaseDelayMs * 2 ** (attempts - 1)
      );

      if (params.deadlineMs !== undefined && now() + delayMs >= params.deadlineMs) {
        break;
      }

      await sleepFn(delayMs);
    }

    // Respect APNs 410 `timestamp`: if the registration was updated AFTER Apple's
    // Unregistered timestamp, preserve the registration instead of deleting it.
    if (
      lastClassification.kind === "INVALID_TOKEN" &&
      lastClassification.statusCode === 410 &&
      !shouldDeleteRegistrationForApns410(
        lastClassification.apnsTimestampMs,
        reg.updatedAt,
        reg.createdAt
      )
    ) {
      stale410PreservedCount += 1;
      results.push({
        registrationId: reg.id,
        deviceLibraryIdentifier: reg.deviceLibraryIdentifier,
        kind: "STALE_410_IGNORED",
        statusCode: 410,
        apnsReason: lastClassification.apnsReason,
        apnsTimestampMs: lastClassification.apnsTimestampMs,
        apnsId: lastApnsId,
        attempts,
        retryable: false,
        shouldDeleteRegistration: false,
      });
      continue;
    }

    const deviceResult: AppleApnsDeviceDeliveryResult = {
      registrationId: reg.id,
      deviceLibraryIdentifier: reg.deviceLibraryIdentifier,
      kind: lastClassification.kind,
      statusCode: lastClassification.statusCode,
      apnsReason: lastClassification.apnsReason,
      apnsTimestampMs: lastClassification.apnsTimestampMs,
      apnsId: lastApnsId,
      attempts,
      retryable: lastClassification.retryable,
      shouldDeleteRegistration: lastClassification.shouldDeleteRegistration,
    };
    results.push(deviceResult);

    if (deviceResult.kind === "APNS_ACCEPTED") {
      apnsAcceptedCount += 1;
      acceptedRegistrations.push({
        registrationId: reg.id,
        attemptedPushToken: rawPushToken,
        attemptedUpdatedAt,
      });
    } else if (deviceResult.kind === "INVALID_TOKEN") {
      deletableRegistrations.push({
        registrationId: reg.id,
        attemptedPushToken: rawPushToken,
        attemptedUpdatedAt,
      });
    } else if (deviceResult.kind === "CONFIGURATION_ERROR") {
      configurationErrorCount += 1;
      const statusLabel =
        deviceResult.statusCode !== null
          ? `HTTP ${deviceResult.statusCode}`
          : "config";
      const reasonLabel = deviceResult.apnsReason ?? "ConfigurationError";
      configurationErrorSummary = `APNs ${statusLabel} (${reasonLabel})`;
      lastErrorSummary = configurationErrorSummary;
    } else if (deviceResult.kind === "TRANSIENT_ERROR") {
      transientFailedCount += 1;
      const statusLabel =
        deviceResult.statusCode !== null
          ? `HTTP ${deviceResult.statusCode}`
          : "network";
      const reasonLabel = deviceResult.apnsReason ?? "Unknown";
      lastErrorSummary = `APNs ${statusLabel} (${reasonLabel}) tras ${attempts} intento(s)`;
    } else {
      nonTransientFailedCount += 1;
      const statusLabel =
        deviceResult.statusCode !== null
          ? `HTTP ${deviceResult.statusCode}`
          : "error";
      const reasonLabel = deviceResult.apnsReason ?? "Unknown";
      lastErrorSummary = `APNs ${statusLabel} (${reasonLabel})`;
    }
  }

  const failedCount =
    configurationErrorCount + transientFailedCount + nonTransientFailedCount;

  return {
    totalDevices: params.registrations.length,
    apnsAcceptedCount,
    acceptedRegistrations,
    deletableRegistrations,
    stale410PreservedCount,
    configurationErrorCount,
    transientFailedCount,
    nonTransientFailedCount,
    failedCount,
    retryableFailure: transientFailedCount > 0 && configurationErrorCount === 0,
    configurationErrorSummary,
    lastErrorSummary,
    results,
  };
}
