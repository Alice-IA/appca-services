import { cookies } from "next/headers";
import { z } from "zod";
import { previewBusinessAutomations } from "@/lib/features/notifications/automation-evaluator";
import { PHASE1_AUTOMATION_TRIGGERS } from "@/lib/features/notifications/automation-rules";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

const previewRequestSchema = z.object({
  businessId: uuidSchema,
  triggerType: z.enum(PHASE1_AUTOMATION_TRIGGERS).optional(),
  ruleOverride: z
    .object({
      triggerType: z.enum(PHASE1_AUTOMATION_TRIGGERS),
      conditions: z.record(z.string(), z.unknown()).optional(),
      templateConfig: z
        .object({
          title: z.string().optional(),
          message: z.string().optional(),
        })
        .optional(),
      channelConfig: z
        .object({
          email: z.boolean().optional(),
          googleWallet: z.boolean().optional(),
          appleWallet: z.boolean().optional(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
  referenceDate: z.string().datetime().optional(),
});

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body = previewRequestSchema.parse(await request.json());
    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const preview = await previewBusinessAutomations({
      adminClient,
      actorUserId: user.userId,
      businessId: body.businessId,
      triggerType: body.triggerType,
      ruleOverride: body.ruleOverride ?? null,
      referenceDate: body.referenceDate
        ? new Date(body.referenceDate)
        : undefined,
      correlationId,
    });

    return jsonSuccess(preview, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible ejecutar la prueba de automatizaciones.",
      correlationId
    );
  }
}
