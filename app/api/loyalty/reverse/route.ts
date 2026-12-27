import { cookies } from "next/headers";
import { reverseLoyaltyOperation } from "@/lib/features/loyalty/loyalty-engine-service";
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
    const accessToken = extractBearerToken(request.headers) ?? undefined;

    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const result = await reverseLoyaltyOperation({
      adminClient,
      actorUserId: user.userId,
      input: body,
      correlationId,
    });

    return jsonSuccess(result, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible revertir la operación.", correlationId);
  }
}
