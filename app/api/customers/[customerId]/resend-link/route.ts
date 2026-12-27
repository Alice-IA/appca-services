import { cookies } from "next/headers";
import { z } from "zod";
import { resendCustomerCardLink } from "@/lib/features/customers/customer-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

const resendBodySchema = z.object({
  businessId: uuidSchema,
  enrollmentSlug: z.string().trim().min(2).max(80),
  programName: z.string().trim().min(1).max(120),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ customerId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { customerId } = await context.params;
    const body = resendBodySchema.parse(await request.json());

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const result = await resendCustomerCardLink({
      adminClient,
      actorUserId: user.userId,
      businessId: body.businessId,
      customerId,
      enrollmentSlug: body.enrollmentSlug,
      programName: body.programName,
      correlationId,
    });

    return jsonSuccess(result, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible reenviar el enlace de la tarjeta.",
      correlationId
    );
  }
}
