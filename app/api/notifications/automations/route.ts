import { cookies } from "next/headers";
import { upsertNotificationAutomation } from "@/lib/features/campaigns/campaign-center-service";
import { getPhase1AutomationRules } from "@/lib/features/notifications/automation-rules";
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

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const data = await getPhase1AutomationRules({
      adminClient,
      actorUserId: user.userId,
      businessId,
      correlationId,
    });

    return jsonSuccess(data, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible cargar las automatizaciones.",
      correlationId
    );
  }
}

export async function PUT(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const automation = await upsertNotificationAutomation({
      adminClient,
      actorUserId: user.userId,
      input: body,
      correlationId,
    });

    return jsonSuccess({ automation }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible actualizar la automatización.",
      correlationId
    );
  }
}
