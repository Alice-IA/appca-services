import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createCorrelationId, PulsoBackendError } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/src/core/auth";

/**
 * Thin Next.js adapter -> delegates Stripe Customer Portal creation strictly to InsForge Edge Function `billing-create-portal-session`.
 * Zero private Stripe logic runs inside Next.js (§2).
 */
export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const { data, error } = await userClient.functions.invoke("billing-create-portal-session", {
      method: "POST",
      body: body as Record<string, unknown>,
      headers: { "X-Correlation-Id": correlationId },
    });

    if (error) {
      const sdkErr = error as {
        statusCode?: number;
        message?: string;
        error?: { code?: string; message?: string };
      };
      const status = sdkErr.statusCode ?? 502;
      const code =
        status === 403
          ? "FORBIDDEN"
          : status === 401
            ? "UNAUTHORIZED"
            : status === 404
              ? "NOT_FOUND"
              : "EXTERNAL_PROVIDER_ERROR";
      throw new PulsoBackendError({
        code,
        status,
        message:
          sdkErr.error?.message ||
          sdkErr.message ||
          "No fue posible abrir el Portal de Facturación de Stripe.",
        correlationId,
      });
    }

    const envelope = data as { ok?: boolean; data?: unknown; error?: { code?: string; message?: string } };
    if (envelope && envelope.ok === false) {
      throw new PulsoBackendError({
        code: "EXTERNAL_PROVIDER_ERROR",
        status: 400,
        message: envelope.error?.message || "No fue posible abrir el Portal de Facturación de Stripe.",
        correlationId,
      });
    }

    return jsonSuccess(envelope?.data ?? data, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible abrir el Portal de Facturación de Stripe.",
      correlationId
    );
  }
}
