import { scanLoyaltyCard } from "@/lib/features/loyalty/loyalty-engine-service";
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
      requiredScope: "loyalty:scan",
      correlationId,
    });

    const summary = await scanLoyaltyCard({
      adminClient,
      operator,
      input: body,
      correlationId,
    });

    return jsonSuccess(summary, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible validar la tarjeta QR.", correlationId);
  }
}
