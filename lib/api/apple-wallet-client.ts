/**
 * Browser-safe binary client helper for downloading Apple Wallet `.pkpass` files
 * from `POST /api/wallet/issue` without exposing internal server details.
 */

export const APPLE_WALLET_NOT_CONFIGURED_MESSAGE =
  "Apple Wallet todavía no está configurado para este entorno.";
export const APPLE_WALLET_GENERATION_ERROR_MESSAGE =
  "No pudimos generar tu tarjeta de Apple Wallet. Intenta de nuevo.";
export const APPLE_WALLET_READY_MESSAGE =
  "Tu tarjeta de Apple Wallet está lista.";

export type ApplePassFetchOutcome =
  | {
      ok: true;
      blob: Blob;
      filename: string;
      message: string;
    }
  | {
      ok: false;
      status: number;
      message: string;
    };

export function parseAttachmentFilename(
  contentDisposition: string | null | undefined,
  fallback = "appca-loyalty.pkpass"
): string {
  if (!contentDisposition) return fallback;
  const match = contentDisposition.match(/filename="?([^";]+)"?/i);
  const raw = match?.[1]?.trim();
  if (!raw) return fallback;
  const safe = raw.replace(/[^A-Za-z0-9._-]+/g, "-");
  return safe.toLowerCase().endsWith(".pkpass") ? safe : fallback;
}

export async function requestAppleWalletPassBlob(params: {
  businessId?: string;
  loyaltyAccountId: string;
  qrCardToken: string;
  walletPromotionalConsentToken?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<ApplePassFetchOutcome> {
  const fetchImpl = params.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl("/api/wallet/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/vnd.apple.pkpass, application/json",
      },
      body: JSON.stringify({
        businessId: params.businessId,
        loyaltyAccountId: params.loyaltyAccountId,
        qrCardToken: params.qrCardToken,
        platform: "APPLE",
        ...(params.walletPromotionalConsentToken
          ? {
              walletPromotionalConsentToken:
                params.walletPromotionalConsentToken,
            }
          : {}),
      }),
    });

    if (!response.ok) {
      if (response.status === 503) {
        return {
          ok: false,
          status: 503,
          message: APPLE_WALLET_NOT_CONFIGURED_MESSAGE,
        };
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        if (response.status >= 400 && response.status < 500 && body?.error?.message) {
          return {
            ok: false,
            status: response.status,
            message: body.error.message,
          };
        }
      }

      return {
        ok: false,
        status: response.status,
        message: APPLE_WALLET_GENERATION_ERROR_MESSAGE,
      };
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("application/vnd.apple.pkpass")) {
      return {
        ok: false,
        status: 500,
        message: APPLE_WALLET_GENERATION_ERROR_MESSAGE,
      };
    }

    const blob = await response.blob();
    if (!blob || blob.size === 0) {
      return {
        ok: false,
        status: 500,
        message: APPLE_WALLET_GENERATION_ERROR_MESSAGE,
      };
    }

    const filename = parseAttachmentFilename(
      response.headers.get("content-disposition")
    );

    return {
      ok: true,
      blob,
      filename,
      message: APPLE_WALLET_READY_MESSAGE,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: APPLE_WALLET_GENERATION_ERROR_MESSAGE,
    };
  }
}
