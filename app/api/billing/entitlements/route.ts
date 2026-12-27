import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
  requireBusinessRole,
} from "@/src/core/auth";
import { getProductEntitlements } from "@/src/billing/entitlements";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const organizationId =
      url.searchParams.get("organizationId") ?? url.searchParams.get("businessId");
    const productCode = url.searchParams.get("productCode")?.trim() || "loyalty";
    if (!organizationId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "organizationId es obligatorio.",
        correlationId,
      });
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    await requireBusinessRole({
      client: adminClient,
      userId: user.userId,
      businessId: organizationId,
      allowedRoles: ["OWNER", "ADMIN", "EMPLOYEE"],
      correlationId,
    });

    const entitlements = await getProductEntitlements({
      adminClient,
      organizationId,
      productCode,
      correlationId,
    });

    return jsonSuccess({ organizationId, productCode, entitlements }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible consultar los entitlements del producto.", correlationId);
  }
}
