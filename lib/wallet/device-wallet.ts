import {
  APPLE_WALLET_GENERATION_ERROR_MESSAGE,
  requestAppleWalletPassBlob,
} from "@/lib/api/apple-wallet-client";
import { apiRequest } from "@/lib/api/dashboard-client";

export type WalletDeviceKind = "ios" | "android" | "other";
export type WalletPlatform = "APPLE" | "GOOGLE";

export interface DeviceDetectionInput {
  userAgent?: string | null;
  platform?: string | null;
  maxTouchPoints?: number | null;
  userAgentDataPlatform?: string | null;
}

export const APPLE_WALLET_PREPARED_COPY =
  "Tu tarjeta de Apple Wallet está lista. Confirma en Apple Wallet para añadirla.";
export const GOOGLE_WALLET_PREPARED_COPY =
  "Tu pase de Google Wallet está listo. Confirma en Google Wallet para añadir tu tarjeta.";
export const GOOGLE_WALLET_ERROR_COPY =
  "No fue posible generar tu pase de Google Wallet. Intenta de nuevo.";

/**
 * Classifies the client device conservatively:
 * - `"ios"`: confident iPhone, iPad, iPod, or iPadOS desktop-mode Safari (`MacIntel` + touch).
 * - `"android"`: confident Android device (without conflicting iOS/Windows Phone signals).
 * - `"other"`: desktop, unknown, ambiguous, or failed detection -> manual choice only.
 */
export function detectWalletDevice(
  input?: DeviceDetectionInput | null
): WalletDeviceKind {
  try {
    if (!input) return "other";
    const ua = (input.userAgent ?? "").trim();
    const platform = (input.platform ?? "").trim();
    const uadPlatform = (input.userAgentDataPlatform ?? "").trim().toLowerCase();
    const maxTouchPoints = Number(input.maxTouchPoints ?? 0);

    const hasWindowsMobile = /Windows Phone|IEMobile|WPDesktop/i.test(ua);
    if (hasWindowsMobile) return "other";

    const hasExplicitIosUa = /\b(iPhone|iPad|iPod)\b/i.test(ua);
    const hasExplicitAndroidUa = /\bAndroid\b/i.test(ua);

    // Conflicting signals (e.g., spoofed/ambiguous UA mentioning both iOS and Android)
    if (hasExplicitIosUa && hasExplicitAndroidUa) {
      return "other";
    }

    if (uadPlatform === "ios") {
      return hasExplicitAndroidUa ? "other" : "ios";
    }
    if (uadPlatform === "android") {
      return hasExplicitIosUa ? "other" : "android";
    }

    if (hasExplicitIosUa) {
      return "ios";
    }

    // iPadOS 13+ reports Macintosh / MacIntel in Safari with multi-touch (> 1)
    const isIpadDesktopMode =
      !hasExplicitAndroidUa &&
      maxTouchPoints > 1 &&
      (platform === "MacIntel" ||
        uadPlatform === "macos" ||
        /\bMacintosh\b/i.test(ua));
    if (isIpadDesktopMode) {
      return "ios";
    }

    if (hasExplicitAndroidUa) {
      return "android";
    }

    return "other";
  } catch {
    return "other";
  }
}

export function detectBrowserWalletDevice(): WalletDeviceKind {
  if (typeof navigator === "undefined") return "other";
  try {
    const uad = (
      navigator as Navigator & { userAgentData?: { platform?: string } }
    ).userAgentData;
    return detectWalletDevice({
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
      userAgentDataPlatform: uad?.platform,
    });
  } catch {
    return "other";
  }
}

export function getAutoWalletPlatformForDevice(
  device: WalletDeviceKind
): WalletPlatform | null {
  if (device === "ios") return "APPLE";
  if (device === "android") return "GOOGLE";
  return null;
}

export interface WalletEnrollmentTarget {
  businessId?: string;
  loyaltyAccountId: string;
  qrCardToken: string;
  walletPromotionalConsentToken?: string | null;
}

export type WalletIssuanceResult =
  | {
      status: "skipped_duplicate";
    }
  | {
      status: "ready";
      platform: "APPLE";
      blob: Blob;
      filename: string;
      message: string;
      fromCache: boolean;
    }
  | {
      status: "ready";
      platform: "GOOGLE";
      saveUrl: string;
      message: string;
      fromCache: boolean;
    }
  | {
      status: "error";
      platform: WalletPlatform;
      message: string;
    };

export interface WalletIssuanceDeps {
  requestApplePass?: typeof requestAppleWalletPassBlob;
  requestGoogleLink?: (
    target: WalletEnrollmentTarget
  ) => Promise<
    | { ok: true; saveUrl: string | null; message?: string }
    | { ok: false; message: string }
  >;
}

async function defaultRequestGoogleLink(
  target: WalletEnrollmentTarget
): Promise<
  | { ok: true; saveUrl: string | null; message?: string }
  | { ok: false; message: string }
> {
  const res = await apiRequest<{
    saveUrl?: string | null;
    addToGoogleWalletUrl?: string | null;
    message?: string;
  }>("/api/wallet/issue", {
    method: "POST",
    body: JSON.stringify({
      businessId: target.businessId,
      loyaltyAccountId: target.loyaltyAccountId,
      qrCardToken: target.qrCardToken,
      platform: "GOOGLE",
      ...(target.walletPromotionalConsentToken
        ? {
            walletPromotionalConsentToken:
              target.walletPromotionalConsentToken,
          }
        : {}),
    }),
  });

  if (!res.ok) {
    return { ok: false, message: res.error.message };
  }

  return {
    ok: true,
    saveUrl: res.data.saveUrl ?? res.data.addToGoogleWalletUrl ?? null,
    message: res.data.message,
  };
}

/**
 * Stateful, synchronous-guard Wallet issuance controller that:
 * - Prevents duplicate concurrent calls (double taps / rapid clicks).
 * - Guarantees automatic issuance fires at most once per enrolled account+token (StrictMode / rerender safe).
 * - Caches a successfully prepared pass/link per platform so re-tapping opens it without redundant API calls.
 * - Allows clean manual retries after any failure without touching the enrollment itself.
 */
export function createWalletIssuanceController(deps?: WalletIssuanceDeps) {
  const requestApple = deps?.requestApplePass ?? requestAppleWalletPassBlob;
  const requestGoogle = deps?.requestGoogleLink ?? defaultRequestGoogleLink;

  let inFlight = false;
  const autoAttemptedKeys = new Set<string>();
  const cachedApple = new Map<string, { blob: Blob; filename: string }>();
  const cachedGoogle = new Map<string, string>();

  const buildKey = (target: WalletEnrollmentTarget) =>
    `${target.loyaltyAccountId}:${target.qrCardToken}`;

  async function issue(
    platform: WalletPlatform,
    target: WalletEnrollmentTarget,
    options?: { forceRefresh?: boolean }
  ): Promise<WalletIssuanceResult> {
    const key = buildKey(target);

    if (!options?.forceRefresh) {
      if (platform === "APPLE") {
        const cached = cachedApple.get(key);
        if (cached) {
          return {
            status: "ready",
            platform: "APPLE",
            blob: cached.blob,
            filename: cached.filename,
            message: APPLE_WALLET_PREPARED_COPY,
            fromCache: true,
          };
        }
      } else {
        const cached = cachedGoogle.get(key);
        if (cached) {
          return {
            status: "ready",
            platform: "GOOGLE",
            saveUrl: cached,
            message: GOOGLE_WALLET_PREPARED_COPY,
            fromCache: true,
          };
        }
      }
    }

    if (inFlight) {
      return { status: "skipped_duplicate" };
    }

    inFlight = true;
    try {
      if (platform === "APPLE") {
        const result = await requestApple({
          businessId: target.businessId,
          loyaltyAccountId: target.loyaltyAccountId,
          qrCardToken: target.qrCardToken,
          ...(target.walletPromotionalConsentToken
            ? {
                walletPromotionalConsentToken:
                  target.walletPromotionalConsentToken,
              }
            : {}),
        });
        if (!result.ok) {
          return {
            status: "error",
            platform: "APPLE",
            message: result.message || APPLE_WALLET_GENERATION_ERROR_MESSAGE,
          };
        }
        cachedApple.set(key, { blob: result.blob, filename: result.filename });
        return {
          status: "ready",
          platform: "APPLE",
          blob: result.blob,
          filename: result.filename,
          message: APPLE_WALLET_PREPARED_COPY,
          fromCache: false,
        };
      }

      const result = await requestGoogle(target);
      if (!result.ok || !result.saveUrl) {
        return {
          status: "error",
          platform: "GOOGLE",
          message: result.ok
            ? result.message ?? GOOGLE_WALLET_ERROR_COPY
            : result.message || GOOGLE_WALLET_ERROR_COPY,
        };
      }

      cachedGoogle.set(key, result.saveUrl);
      return {
        status: "ready",
        platform: "GOOGLE",
        saveUrl: result.saveUrl,
        message: GOOGLE_WALLET_PREPARED_COPY,
        fromCache: false,
      };
    } catch {
      return {
        status: "error",
        platform,
        message:
          platform === "APPLE"
            ? APPLE_WALLET_GENERATION_ERROR_MESSAGE
            : GOOGLE_WALLET_ERROR_COPY,
      };
    } finally {
      inFlight = false;
    }
  }

  async function autoIssueForDevice(
    device: WalletDeviceKind,
    target: WalletEnrollmentTarget
  ): Promise<WalletIssuanceResult | null> {
    const platform = getAutoWalletPlatformForDevice(device);
    if (!platform) return null;

    const key = buildKey(target);
    if (autoAttemptedKeys.has(key)) {
      return { status: "skipped_duplicate" };
    }
    autoAttemptedKeys.add(key);
    return issue(platform, target);
  }

  return {
    issue,
    autoIssueForDevice,
    isInFlight: () => inFlight,
  };
}
