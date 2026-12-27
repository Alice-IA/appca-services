import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { invokeInsForgeEdgeFunction } from "@/lib/insforge/edge-adapter";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { buildStructuredLog, emitStructuredLog } from "@/lib/observability/logger";

/**
 * Thin Next.js pass-through adapter -> forwards raw body + `Stripe-Signature` verbatim
 * to the single centralized InsForge Edge Function `stripe-webhook` (§2).
 * Zero Stripe verification or webhook processing is duplicated in Next.js.
 */
export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const rawBody = await request.text();
    const signatureHeader = request.headers.get("stripe-signature");

    if (!signatureHeader) {
      throw new PulsoBackendError({
        code: "UNAUTHORIZED",
        status: 400,
        message: "Falta el encabezado Stripe-Signature.",
        correlationId,
      });
    }

    const { status, payload } = await invokeInsForgeEdgeFunction({
      slug: "stripe-webhook",
      method: "POST",
      rawBody,
      extraHeaders: {
        "Stripe-Signature": signatureHeader,
        "Content-Type": "application/json",
      },
      correlationId,
    });

    if (status >= 400 || payload.ok === false) {
      throw new PulsoBackendError({
        code: status === 400 ? "UNAUTHORIZED" : "EXTERNAL_PROVIDER_ERROR",
        status,
        message: payload.error?.message || "No fue posible procesar el webhook de Stripe.",
        correlationId,
      });
    }

    emitStructuredLog(
      buildStructuredLog({
        level: "info",
        module: "billing.webhook.adapter",
        action: "stripe.webhook.forwarded",
        correlationId,
        metadata: {
          outcome: (payload.data as { outcome?: string } | undefined)?.outcome ?? "PROCESSED",
        },
      })
    );

    return jsonSuccess(payload.data ?? payload, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible procesar el webhook de Stripe.",
      correlationId
    );
  }
}
