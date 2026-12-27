import { earnLoyaltyReward } from "@/lib/features/loyalty/loyalty-engine-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import {
  extractOperatorToken,
  requireVerifiedOperatorSession,
} from "@/lib/security/tenant-auth";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const adminClient = createInsForgeAdminClient();

    const operator = await requireVerifiedOperatorSession({
      adminClient,
      rawToken: extractOperatorToken(request.headers),
      requiredScope: "loyalty:earn",
      correlationId,
    });

    const result = await earnLoyaltyReward({
      adminClient,
      operator,
      input: body,
      correlationId,
    });

    return jsonSuccess(result, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible registrar la operación de fidelización.",
      correlationId
    );
  }
}
