import { cookies } from "next/headers";
import { revokeOperatorSession } from "@/lib/features/identity/employee-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  extractOperatorToken,
  requireAuthenticatedUser,
  requireVerifiedOperatorSession,
} from "@/lib/security/tenant-auth";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json().catch(() => ({}));

    // Self-revocation by active operator shift token (used by Appca Scan mobile logout)
    const rawOperatorToken = extractOperatorToken(request.headers);
    if (rawOperatorToken) {
      const adminClient = createInsForgeAdminClient();
      const operator = await requireVerifiedOperatorSession({
        adminClient,
        rawToken: rawOperatorToken,
        requiredScope: "loyalty:scan",
        correlationId,
      });

      const revokedAt = new Date().toISOString();
      await adminClient.database
        .from("operator_sessions")
        .update({ revoked_at: revokedAt })
        .eq("business_id", operator.businessId)
        .eq("id", operator.sessionId);

      return jsonSuccess(
        { revoked: true, sessionId: operator.sessionId, revokedAt },
        200,
        correlationId
      );
    }

    const cookieStore = await cookies();
    const accessToken = extractBearerToken(request.headers) ?? undefined;

    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const result = await revokeOperatorSession({
      userClient,
      input: body,
      correlationId,
    });

    return jsonSuccess(result, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible revocar la sesión de operador.",
      correlationId
    );
  }
}
