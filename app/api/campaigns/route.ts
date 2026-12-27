import { cookies } from "next/headers";
import {
  createOrLaunchCampaign,
  handleCampaignAction,
} from "@/lib/features/campaigns/campaign-center-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

export async function POST(request: Request): Promise<Response> {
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

    const result = await createOrLaunchCampaign({
      adminClient,
      actorUserId: user.userId,
      input: body,
      correlationId,
    });

    return jsonSuccess(result, 201, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible crear o lanzar la campaña.",
      correlationId
    );
  }
}

export async function PATCH(request: Request): Promise<Response> {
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

    const updated = await handleCampaignAction({
      adminClient,
      actorUserId: user.userId,
      input: body,
      correlationId,
    });

    return jsonSuccess({ result: updated }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible ejecutar la acción sobre la campaña.",
      correlationId
    );
  }
}
