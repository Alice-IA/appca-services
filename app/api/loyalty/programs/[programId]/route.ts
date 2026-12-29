import { cookies } from "next/headers";
import { z } from "zod";
import {
  createNewProgramRulesVersion,
  transitionProgramStatus,
  updateLoyaltyProgramDetails,
} from "@/lib/features/loyalty/program-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { assertBranchEnabledForProduct } from "@/src/billing/entitlements";
import {
  loyaltyProgramRulesSchema,
  uuidSchema,
} from "@/lib/validation/pulso-schemas";
import { rewardInputSchema } from "@/lib/validation/loyalty-schemas";

const patchProgramBodySchema = z.object({
  businessId: uuidSchema,
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
  rules: loyaltyProgramRulesSchema.optional(),
  branchIds: z.array(uuidSchema).min(1).optional(),
  rewards: z.array(rewardInputSchema).optional(),
  design: z
    .object({
      backgroundColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
      foregroundColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
      labelColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
      logoUrl: z.string().url().nullable().optional(),
      stripImageUrl: z.string().url().nullable().optional(),
      iconUrl: z.string().url().nullable().optional(),
      designConfig: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ programId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { programId } = await context.params;
    const body = patchProgramBodySchema.parse(await request.json());

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    if (body.branchIds) {
      for (const bId of body.branchIds) {
        await assertBranchEnabledForProduct({
          adminClient,
          organizationId: body.businessId,
          productCode: "loyalty",
          branchId: bId,
          correlationId,
        });
      }
    }

    let updatedProgram = null;
    let newVersion = null;

    if (
      body.name !== undefined ||
      body.description !== undefined ||
      body.design !== undefined ||
      body.branchIds !== undefined ||
      (body.rewards !== undefined && body.rewards.length > 0)
    ) {
      updatedProgram = await updateLoyaltyProgramDetails({
        adminClient,
        actorUserId: user.userId,
        businessId: body.businessId,
        programId,
        name: body.name,
        description: body.description,
        branchIds: body.branchIds,
        design: body.design,
        rewards: body.rewards,
        correlationId,
      });
    }

    if (body.rules) {
      newVersion = await createNewProgramRulesVersion({
        adminClient,
        actorUserId: user.userId,
        input: {
          businessId: body.businessId,
          programId,
          rules: body.rules,
        },
        correlationId,
      });
    }

    if (body.status) {
      updatedProgram = await transitionProgramStatus({
        adminClient,
        actorUserId: user.userId,
        businessId: body.businessId,
        programId,
        nextStatus: body.status,
        correlationId,
      });
    }

    return jsonSuccess(
      { program: updatedProgram, rulesVersion: newVersion },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(error, "No fue posible actualizar el programa.", correlationId);
  }
}
