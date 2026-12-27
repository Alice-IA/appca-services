import { cookies } from "next/headers";
import { z } from "zod";
import {
  getCustomerProfile,
  updateCustomerStatus,
} from "@/lib/features/customers/customer-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

const patchCustomerSchema = z.object({
  businessId: uuidSchema,
  status: z.enum(["ACTIVE", "BLOCKED"]),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ customerId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { customerId } = await context.params;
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
    await requireAuthenticatedUser(userClient, correlationId);

    const profile = await getCustomerProfile({
      userClient,
      businessId,
      customerId,
      correlationId,
    });

    return jsonSuccess(profile, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible cargar el perfil del cliente.",
      correlationId
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ customerId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { customerId } = await context.params;
    const body = patchCustomerSchema.parse(await request.json());

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const updated = await updateCustomerStatus({
      adminClient,
      actorUserId: user.userId,
      businessId: body.businessId,
      customerId,
      status: body.status,
      correlationId,
    });

    return jsonSuccess({ customer: updated }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible actualizar el estado del cliente.",
      correlationId
    );
  }
}
