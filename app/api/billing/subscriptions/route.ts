import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/src/core/auth";
import { requirePermission } from "@/src/core/permissions";
import { listOrganizationSubscriptions } from "@/src/billing/subscriptions";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const organizationId =
      url.searchParams.get("organizationId") ?? url.searchParams.get("businessId");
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

    await requirePermission({
      adminClient,
      userId: user.userId,
      organizationId,
      permissionKey: "billing.view",
      correlationId,
    });

    const subscriptions = await listOrganizationSubscriptions({
      adminClient,
      organizationId,
    });

    return jsonSuccess({ organizationId, subscriptions }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible consultar las suscripciones.", correlationId);
  }
}
