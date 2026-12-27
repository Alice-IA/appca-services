import { cookies } from "next/headers";
import { z } from "zod";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/src/core/auth";
import {
  getPendingBranchDowngrade,
  saveDowngradeBranchSelection,
} from "@/src/billing/entitlements";

const saveSelectionSchema = z
  .object({
    organizationId: uuidSchema.optional(),
    businessId: uuidSchema.optional(),
    productCode: z.string().trim().min(2).max(64).default("loyalty"),
    retainedBranchIds: z.array(uuidSchema),
  })
  .refine((d) => Boolean(d.organizationId || d.businessId), {
    message: "organizationId (o businessId) es obligatorio.",
  })
  .transform((d) => ({
    organizationId: (d.organizationId ?? d.businessId)!,
    productCode: d.productCode,
    retainedBranchIds: d.retainedBranchIds,
  }));

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const organizationId =
      url.searchParams.get("organizationId") ?? url.searchParams.get("businessId") ?? "";
    const productCode = url.searchParams.get("productCode")?.trim() || "loyalty";

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    await requireAuthenticatedUser(userClient, correlationId);

    const data = await getPendingBranchDowngrade({
      adminClient,
      organizationId,
      productCode,
    });

    return jsonSuccess(data, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible consultar la selección de sucursales para cambio de plan.",
      correlationId
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const parsed = saveSelectionSchema.parse(body);

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const updated = await saveDowngradeBranchSelection({
      adminClient,
      actorUserId: user.userId,
      organizationId: parsed.organizationId,
      productCode: parsed.productCode,
      retainedBranchIds: parsed.retainedBranchIds,
      correlationId,
    });

    return jsonSuccess({ pendingDowngrade: updated }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible guardar las sucursales seleccionadas para el nuevo plan.",
      correlationId
    );
  }
}
