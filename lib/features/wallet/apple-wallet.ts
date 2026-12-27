import { createHash } from "node:crypto";
import { PulsoBackendError } from "@/lib/insforge/errors";
import type { WalletPassRenderContext } from "./types";

type EnvMap = Record<string, string | undefined>;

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
 * Builds a spec-compliant Apple Wallet `pass.json` (storeCard style).
 * QR barcode carries ONLY the opaque 256-bit card token (no PII, no balance, no PIN).
 */
export function buildApplePassJson(params: {
  context: WalletPassRenderContext;
  passTypeIdentifier: string;
  teamIdentifier: string;
  webServiceUrl: string;
  authenticationToken: string;
}): Record<string, unknown> {
  const { context } = params;

  let primaryField: Record<string, unknown>;
  if (context.programType === "CASHBACK") {
    primaryField = {
      key: "balance",
      label: "CASHBACK DISPONIBLE",
      value: Number((context.balance / 100).toFixed(2)),
      currencyCode: context.currency || "MXN",
      changeMessage: "Tu cashback actualizado es %@",
    };
  } else if (context.programType === "POINTS") {
    primaryField = {
      key: "balance",
      label: "PUNTOS",
      value: context.balance,
      changeMessage: "Ahora tienes %@ puntos acumulados",
    };
  } else {
    primaryField = {
      key: "balance",
      label: "SELLOS",
      value:
        context.targetValue && context.targetValue > 0
          ? `${context.balance} / ${context.targetValue}`
          : `${context.balance}`,
      changeMessage: "Tu progreso de visitas ahora es %@",
    };
  }

  return {
    formatVersion: 1,
    passTypeIdentifier: params.passTypeIdentifier,
    serialNumber: context.serialNumber,
    teamIdentifier: params.teamIdentifier,
    organizationName: context.businessName,
    description: context.programName,
    webServiceURL: params.webServiceUrl.replace(/\/+$/, ""),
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
    storeCard: {
      primaryFields: [primaryField],
      secondaryFields: [
        {
          key: "customer",
          label: "TITULAR",
          value: context.customerName,
        },
        {
          key: "program",
          label: "PROGRAMA",
          value: context.programName,
        },
      ],
      backFields: [
        {
          key: "version",
          label: "Versión de saldo",
          value: `v${context.balanceVersion}`,
        },
      ],
    },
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

/**
 * Entry point for `.pkpass` PKCS#7 signing.
 * Explicitly blocks signing when Apple Developer Pass Type ID certificates are not provisioned.
 * NEVER uses self-signed certificates as a substitute for valid Apple certificates.
 */
export async function signAndPackageApplePass(params: {
  context: WalletPassRenderContext;
  env?: EnvMap;
}): Promise<{ pkpassBuffer: Buffer; filename: string }> {
  const readiness = getAppleWalletSigningReadiness(params.env);
  if (!readiness.ready) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message:
        "La firma de pases .pkpass para Apple Wallet está pendiente de certificados de Apple Developer (.p12 y WWDR). No se utilizan certificados autofirmados.",
      details: {
        pendingCertificate: true,
        missingEnv: readiness.missing,
      },
    });
  }

  // Once the user provisions valid Apple Developer Pass Type ID + .p12 + WWDR
  // certificates, PKCS#7 detached signature + ZIP packaging will be executed here.
  throw new PulsoBackendError({
    code: "CONFIGURATION_ERROR",
    status: 501,
    message:
      "Certificados detectados. Activa el empaquetador PKCS#7 (.pkpass) tras verificar el certificado de producción en entorno de pruebas con dispositivo iOS.",
    details: {
      serialNumber: params.context.serialNumber,
    },
  });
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

export function parsePassKitRoute(segments: string[]): ParsedPassKitRoute {
  // Expected under `/api/wallet/apple/v1/[...passkit]`:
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

/**
 * Builds an Apple Wallet PassKit `coupon` style `pass.json`.
 * Signing remains honestly gated by `getAppleWalletSigningReadiness` until
 * real Apple Developer Pass Type ID certificates are provisioned.
 */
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
    webServiceURL: params.webServiceUrl.replace(/\/+$/, ""),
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

/**
 * Builds PassKit-compliant promotional field update for a storeCard pass.
 * Apple Wallet only surfaces lock-screen alerts when a pass field with `changeMessage`
 * changes and the device fetches the new pass after a silent APNs ping.
 */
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
