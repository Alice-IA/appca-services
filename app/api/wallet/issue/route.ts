import { cookies } from "next/headers";
import { z } from "zod";
import {
  extractPublicHttpsOriginFromRequest,
  isAppleWalletSigningConfigured,
} from "@/lib/features/wallet/apple-wallet";
import {
  issueAppleWalletPass,
  issueGoogleWalletSaveLink,
} from "@/lib/features/wallet/wallet-sync-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import { sha256Hex } from "@/lib/security/pin";
import { assertRateLimit } from "@/lib/security/rate-limit";
import {
  extractBearerToken,
  requireAuthenticatedUser,
  requireBusinessRole,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

const issueWalletSchema = z.object({
  businessId: uuidSchema.optional(),
  loyaltyAccountId: uuidSchema,
  qrCardToken: z.string().trim().min(16).max(128),
  platform: z.enum(["GOOGLE", "APPLE"]).default("GOOGLE"),
  walletPromotionalConsentToken: z.string().trim().min(16).max(256).optional(),
});

function resolveAllowedOrigins(request: Request): string[] {
  const origins = new Set<string>();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
  try {
    origins.add(new URL(appUrl).origin);
  } catch {
    origins.add("http://localhost:3000");
  }

  const reqOrigin = request.headers.get("origin")?.trim();
  if (reqOrigin) {
    try {
      const parsedOrigin = new URL(reqOrigin);
      if (parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:") {
        origins.add(parsedOrigin.origin);
      }
    } catch {
      // Ignore malformed origin header
    }
  }

  return Array.from(origins);
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "anonymous";

    assertRateLimit({
      key: `wallet-issue:${ip}`,
      maxRequests: 30,
      windowMs: 60_000,
      correlationId,
    });

    const parsed = issueWalletSchema.parse(await request.json());
    const adminClient = createInsForgeAdminClient();

    // Authorize either via the customer's active 256-bit opaque QR card token
    // (public enrollment flow) or via an authenticated business staff session.
    const tokenHash = sha256Hex(parsed.qrCardToken);
    const tokenResp = await adminClient.database
      .from("loyalty_card_tokens")
      .select("id, business_id, loyalty_account_id, status")
      .eq("token_hash", tokenHash)
      .eq("loyalty_account_id", parsed.loyaltyAccountId)
      .eq("status", "ACTIVE")
      .maybeSingle();

    let resolvedBusinessId: string;
    let authorizedByQrToken = false;

    if (tokenResp.data?.business_id) {
      const tokenBusinessId = String(tokenResp.data.business_id);
      if (parsed.businessId && parsed.businessId !== tokenBusinessId) {
        throw new PulsoBackendError({
          code: "FORBIDDEN",
          message: "El identificador de la tarjeta no corresponde al negocio indicado.",
          correlationId,
        });
      }
      resolvedBusinessId = tokenBusinessId;
      authorizedByQrToken = true;
    } else {
      if (!parsed.businessId) {
        throw new PulsoBackendError({
          code: "UNAUTHORIZED",
          message:
            "No fue posible validar el identificador de tu tarjeta. Vuelve a generar tu tarjeta e intenta de nuevo.",
          correlationId,
        });
      }

      const cookieStore = await cookies();
      const userClient = createInsForgeServerClient({
        cookies: cookieStore,
        accessToken: extractBearerToken(request.headers) ?? undefined,
      });
      const user = await requireAuthenticatedUser(userClient, correlationId);

      await requireBusinessRole({
        client: adminClient,
        userId: user.userId,
        businessId: parsed.businessId,
        allowedRoles: ["OWNER", "ADMIN", "EMPLOYEE"],
        correlationId,
      });

      resolvedBusinessId = parsed.businessId;
    }

    if (parsed.platform === "APPLE") {
      if (!isAppleWalletSigningConfigured()) {
        throw new PulsoBackendError({
          code: "CONFIGURATION_ERROR",
          status: 503,
          message: "Apple Wallet todavía no está configurado para este entorno.",
          correlationId,
        });
      }

      const issued = await issueAppleWalletPass({
        adminClient,
        businessId: resolvedBusinessId,
        loyaltyAccountId: parsed.loyaltyAccountId,
        qrCardToken: parsed.qrCardToken,
        walletPromotionalConsentToken: authorizedByQrToken
          ? parsed.walletPromotionalConsentToken
          : undefined,
        requestOrigin: extractPublicHttpsOriginFromRequest(request),
        correlationId,
      });

      return new Response(new Uint8Array(issued.pkpassBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.pkpass",
          "Content-Disposition": `attachment; filename="${issued.filename}"`,
          "Cache-Control": "no-store",
          "x-correlation-id": correlationId,
        },
      });
    }

    const result = await issueGoogleWalletSaveLink({
      adminClient,
      businessId: resolvedBusinessId,
      loyaltyAccountId: parsed.loyaltyAccountId,
      qrCardToken: parsed.qrCardToken,
      walletPromotionalConsentToken: authorizedByQrToken
        ? parsed.walletPromotionalConsentToken
        : undefined,
      origins: resolveAllowedOrigins(request),
    });

    return jsonSuccess(
      {
        platform: "GOOGLE",
        ...result,
      },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(
      error,
      "No fue posible emitir el enlace de Wallet.",
      correlationId
    );
  }
}
