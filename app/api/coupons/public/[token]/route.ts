import { getPublicCouponByToken } from "@/lib/features/coupons/coupon-engine-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { isInsForgeAdminConfigured } from "@/lib/insforge/env";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    if (!isInsForgeAdminConfigured()) {
      throw new PulsoBackendError({
        code: "CONFIGURATION_ERROR",
        status: 503,
        message: "El servicio de cupones todavía no está configurado.",
        correlationId,
      });
    }

    const { token } = await context.params;
    const adminClient = createInsForgeAdminClient();
    const coupon = await getPublicCouponByToken({
      adminClient,
      rawToken: token,
      correlationId,
    });

    return jsonSuccess(coupon, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible consultar el cupón.", correlationId);
  }
}
