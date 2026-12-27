import { claimPromotionCoupon } from "@/lib/features/coupons/coupon-engine-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { assertRateLimit } from "@/lib/security/rate-limit";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "anonymous";
    assertRateLimit({
      key: `coupon-claim:${ip}`,
      maxRequests: 25,
      windowMs: 60_000,
      correlationId,
    });

    const body: unknown = await request.json();
    const adminClient = createInsForgeAdminClient();

    const claimed = await claimPromotionCoupon({
      adminClient,
      input: body,
      correlationId,
    });

    return jsonSuccess(claimed, 201, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible reclamar el cupón.", correlationId);
  }
}
