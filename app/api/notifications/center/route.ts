import { cookies } from "next/headers";
import { getNotificationCenterData } from "@/lib/features/campaigns/campaign-center-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const businessId = url.searchParams.get("businessId");
    if (!businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId es obligatorio.",
        correlationId,
      });
    }

    const days = Number(url.searchParams.get("days") ?? 30);
    const channelFilter = url.searchParams.get("channel");
    const statusFilter = url.searchParams.get("status");

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const data = await getNotificationCenterData({
      adminClient,
      actorUserId: user.userId,
      businessId,
      days,
      channelFilter,
      statusFilter,
      correlationId,
    });

    return jsonSuccess(data, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible cargar el centro de notificaciones.",
      correlationId
    );
  }
}
