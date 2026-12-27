import { cookies } from "next/headers";
import {
  getEmployeeActivityAndSessions,
  updateEmployeeDetails,
} from "@/lib/features/identity/employee-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { assertBranchEnabledForProduct } from "@/src/billing/entitlements";

export async function GET(
  request: Request,
  context: { params: Promise<{ employeeId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { employeeId } = await context.params;
    const url = new URL(request.url);
    const businessId = url.searchParams.get("businessId");
    if (!businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId es obligatorio.",
        correlationId,
      });
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const data = await getEmployeeActivityAndSessions({
      adminClient,
      actorUserId: user.userId,
      businessId,
      employeeId,
      correlationId,
    });

    return jsonSuccess(data, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible consultar la actividad del empleado.",
      correlationId
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ employeeId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { employeeId } = await context.params;
    const body = (await request.json()) as Record<string, unknown>;

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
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

    const employee = await updateEmployeeDetails({
      adminClient,
      actorUserId: user.userId,
      employeeId,
      input: body,
      correlationId,
    });

    return jsonSuccess({ employee }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible actualizar los datos del empleado.",
      correlationId
    );
  }
}
