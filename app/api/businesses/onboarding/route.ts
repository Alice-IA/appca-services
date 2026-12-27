import { cookies } from "next/headers";
import { onboardBusiness } from "@/lib/features/identity/business-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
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
    const accessToken = extractBearerToken(request.headers) ?? undefined;
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken,
    });

    const user = await requireAuthenticatedUser(userClient, correlationId);
    const result = await onboardBusiness({
      userClient,
      input: body,
      ownerFullName: user.email?.split("@")[0],
      correlationId,
    });

    return jsonSuccess(result, 201, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible crear el negocio.", correlationId);
  }
}
