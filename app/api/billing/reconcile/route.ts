import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { invokeInsForgeEdgeFunction } from "@/lib/insforge/edge-adapter";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/src/core/auth";

/**
 * Thin Next.js adapter -> delegates Stripe reconciliation strictly to InsForge Edge Function `billing-reconcile`.
 * Supports either authenticated OWNER session OR internal admin secret header (`x-pulso-internal-secret`).
 */
export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const internalSecret = request.headers.get("x-pulso-internal-secret")?.trim();

    if (internalSecret) {
      const { status, payload } = await invokeInsForgeEdgeFunction({
        slug: "billing-reconcile",
        method: "POST",
        body,
        extraHeaders: { "X-Pulso-Internal-Secret": internalSecret },
        correlationId,
      });
      if (status >= 400 || payload.ok === false) {
        throw new PulsoBackendError({
          code: status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN" : "EXTERNAL_PROVIDER_ERROR",
          status,
          message: payload.error?.message || "No fue posible reconciliar el estado de facturación.",
          correlationId,
        });
      }
      return jsonSuccess(payload.data ?? payload, 200, correlationId);
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const { data, error } = await userClient.functions.invoke("billing-reconcile", {
      method: "POST",
      body,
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
            : "EXTERNAL_PROVIDER_ERROR";
      throw new PulsoBackendError({
        code,
        status,
        message:
          sdkErr.error?.message ||
          sdkErr.message ||
          "No fue posible reconciliar el estado de facturación.",
        correlationId,
      });
    }

    const envelope = data as { ok?: boolean; data?: unknown; error?: { message?: string } };
    if (envelope && envelope.ok === false) {
      throw new PulsoBackendError({
        code: "FORBIDDEN",
        status: 403,
        message: envelope.error?.message || "No fue posible reconciliar el estado de facturación.",
        correlationId,
      });
    }

    return jsonSuccess(envelope?.data ?? data, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible reconciliar el estado de facturación.", correlationId);
  }
}
