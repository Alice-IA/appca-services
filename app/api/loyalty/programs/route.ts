import { cookies } from "next/headers";
import { createLoyaltyProgram } from "@/lib/features/loyalty/program-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { assertBranchEnabledForProduct } from "@/src/billing/entitlements";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const cookieStore = await cookies();
    const accessToken = extractBearerToken(request.headers) ?? undefined;

    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    if (typeof body?.businessId === "string" && Array.isArray(body?.branchIds)) {
      for (const bId of body.branchIds) {
        if (typeof bId === "string") {
          await assertBranchEnabledForProduct({
            adminClient,
            organizationId: body.businessId,
            productCode: "loyalty",
            branchId: bId,
            correlationId,
          });
        }
      }
    }

    const created = await createLoyaltyProgram({
      adminClient,
      actorUserId: user.userId,
      input: body,
      correlationId,
    });

    return jsonSuccess(created, 201, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible crear el programa de fidelización.",
      correlationId
    );
  }
}
