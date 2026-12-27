import { cookies } from "next/headers";
import { z } from "zod";
import { duplicateLoyaltyProgram } from "@/lib/features/loyalty/program-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

const duplicateBodySchema = z.object({
  businessId: uuidSchema,
});

export async function POST(
  request: Request,
  context: { params: Promise<{ programId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { programId } = await context.params;
    const body = duplicateBodySchema.parse(await request.json());

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const duplicated = await duplicateLoyaltyProgram({
      adminClient,
      actorUserId: user.userId,
      businessId: body.businessId,
      programId,
      correlationId,
    });

    return jsonSuccess(duplicated, 201, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible duplicar el programa.", correlationId);
  }
}
