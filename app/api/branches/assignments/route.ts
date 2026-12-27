import { cookies } from "next/headers";
import { z } from "zod";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  extractBearerToken,
  requireAuthenticatedUser,
  requireBusinessRole,
} from "@/src/core/auth";
import { listProductBranchAssignments } from "@/src/core/branches";
import {
  assignBranchToProduct,
  getProductEntitlements,
} from "@/src/billing/entitlements";
import { resolveCatalogProduct } from "@/src/billing/products";

const toggleAssignmentSchema = z
  .object({
    organizationId: uuidSchema.optional(),
    businessId: uuidSchema.optional(),
    productCode: z.string().trim().min(2).max(64).default("loyalty"),
    branchId: uuidSchema,
    enabled: z.boolean(),
  })
  .refine((d) => Boolean(d.organizationId || d.businessId), {
    message: "organizationId (o businessId) es obligatorio.",
  })
  .transform((d) => ({
    organizationId: (d.organizationId ?? d.businessId)!,
    productCode: d.productCode,
    branchId: d.branchId,
    enabled: d.enabled,
  }));

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const organizationId =
      url.searchParams.get("organizationId") ?? url.searchParams.get("businessId");
    const productCode = url.searchParams.get("productCode")?.trim() || "loyalty";
    if (!organizationId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "organizationId es obligatorio.",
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

    await requireBusinessRole({
      client: adminClient,
      userId: user.userId,
      businessId: organizationId,
      allowedRoles: ["OWNER", "ADMIN", "EMPLOYEE"],
      correlationId,
    });

    const [product, entitlements] = await Promise.all([
      resolveCatalogProduct({ adminClient, productCode, correlationId }),
      getProductEntitlements({
        adminClient,
        organizationId,
        productCode,
        correlationId,
      }),
    ]);

    const assignments = await listProductBranchAssignments({
      adminClient,
      organizationId,
      productId: product.id,
    });

    const maxBranches =
      entitlements.entitlements[`${product.code}.branches.max`]?.limit ??
      (entitlements.hasSubscription ? 0 : 1);

    return jsonSuccess(
      {
        organizationId,
        productCode: product.code,
        productName: product.name,
        maxBranches,
        assignedCount: entitlements.productBranches,
        assignments,
      },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(
      error,
      "No fue posible consultar las sucursales habilitadas para el producto.",
      correlationId
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const parsed = toggleAssignmentSchema.parse(body);

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const assignment = await assignBranchToProduct({
      adminClient,
      actorUserId: user.userId,
      organizationId: parsed.organizationId,
      productCode: parsed.productCode,
      branchId: parsed.branchId,
      enabled: parsed.enabled,
      allowFirstBranchWithoutSubscription: parsed.productCode === "loyalty",
      correlationId,
    });

    return jsonSuccess({ assignment }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible actualizar la asignación de la sucursal.",
      correlationId
    );
  }
}
