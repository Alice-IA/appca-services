import { cookies } from "next/headers";
import { authenticateEmployeeByPin } from "@/lib/features/identity/employee-service";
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

    // Device authorization: an authenticated OWNER/ADMIN authorizes the branch scanner
    const authorizedUser = await requireAuthenticatedUser(userClient, correlationId);
    const forwardedFor = request.headers.get("x-forwarded-for");
    const ipAddress = forwardedFor?.split(",")[0]?.trim() ?? null;

    if (typeof body?.businessId === "string" && typeof body?.branchId === "string") {
      await assertBranchEnabledForProduct({
        adminClient,
        organizationId: body.businessId,
        productCode: "loyalty",
        branchId: body.branchId,
        correlationId,
      });
    }

    const session = await authenticateEmployeeByPin({
      adminClient,
      authorizedByUserId: authorizedUser.userId,
      input: body,
      ipAddress,
      correlationId,
    });

    return jsonSuccess(session, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible autenticar al operador por PIN.",
      correlationId
    );
  }
}
