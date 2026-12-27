import { cookies } from "next/headers";
import { listUserBusinesses } from "@/lib/features/identity/business-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const cookieStore = await cookies();
    const accessToken = extractBearerToken(request.headers) ?? undefined;
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken,
    });

    const user = await requireAuthenticatedUser(userClient, correlationId);
    const businesses = await listUserBusinesses({
      userClient,
      userId: user.userId,
      correlationId,
    });

    return jsonSuccess({ user, businesses }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible obtener la sesión actual.",
      correlationId
    );
  }
}
