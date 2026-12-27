import { validateScannedCoupon } from "@/lib/features/coupons/coupon-engine-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const operatorToken = request.headers.get("x-pulso-operator-token")?.trim();
    if (!operatorToken) {
      throw new PulsoBackendError({
        code: "UNAUTHORIZED",
        status: 401,
        message: "Se requiere una sesión activa de operador con PIN.",
        correlationId,
      });
    }

    const body: unknown = await request.json();
    const adminClient = createInsForgeAdminClient();

    const validated = await validateScannedCoupon({
      adminClient,
      operatorToken,
      input: body,
      correlationId,
    });

    return jsonSuccess(validated.coupon, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible validar el cupón QR.", correlationId);
  }
}
