import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import {
  PulsoBackendError,
  createCorrelationId,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

export async function GET(
  request: Request,
  context: { params: Promise<{ campaignId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { campaignId } = await context.params;
    const url = new URL(request.url);
    const businessId = uuidSchema.parse(url.searchParams.get("businessId"));

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const resp = await userClient.database.rpc("rpc_get_campaign_analytics", {
      p_business_id: businessId,
      p_campaign_id: uuidSchema.parse(campaignId),
    });

    const analytics = unwrapSdkResponse<Record<string, unknown>>(
      resp,
      "No se pudieron obtener las métricas de la campaña.",
      correlationId
    );

    return jsonSuccess(analytics, 200, correlationId);
  } catch (error) {
    if (error instanceof PulsoBackendError) {
      return jsonError(error, error.message, correlationId);
    }
    return jsonError(
      error,
      "No fue posible consultar los resultados de la campaña.",
      correlationId
    );
  }
}
