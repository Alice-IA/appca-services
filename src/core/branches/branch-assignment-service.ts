import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { writeAuditLog } from "@/src/shared/audit";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import { requirePermission } from "@/src/core/permissions";

export type ProductBranchAssignmentStatus = "ACTIVE" | "DISABLED";

export interface ProductBranchAssignmentRecord {
  id: string;
  business_id: string;
  product_id: string;
  branch_id: string;
  status: ProductBranchAssignmentStatus;
  enabled_at: string;
  disabled_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Lists all active branch assignments for a specific product within an organization.
 */
export async function listProductBranchAssignments(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productId: string;
}): Promise<ProductBranchAssignmentRecord[]> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const { data, error } = await params.adminClient.database
    .from("product_branch_assignments")
    .select("*")
    .eq("business_id", organizationId)
    .eq("product_id", params.productId);

  if (error || !Array.isArray(data)) {
    return [];
  }

  return data as ProductBranchAssignmentRecord[];
}

/**
 * Counts active, non-archived branches assigned to a given product in an organization.
 */
export async function countActiveProductBranches(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productId: string;
}): Promise<number> {
  const [assignments, branchesResp] = await Promise.all([
    listProductBranchAssignments(params),
    params.adminClient.database
      .from("branches")
      .select("id")
      .eq("business_id", params.organizationId)
      .neq("status", "ARCHIVED"),
  ]);

  const activeBranchIds = new Set(
    ((branchesResp.data ?? []) as Array<{ id: string }>).map((b) => String(b.id))
  );

  return assignments.filter(
    (a) => a.status === "ACTIVE" && activeBranchIds.has(String(a.branch_id))
  ).length;
}

/**
 * Assigns or disables a shared Pulso Core branch for a specific product.
 * Enforces `maxAllowedBranches` (resolved externally by Billing Entitlements Service)
 * so Core remains decoupled from Billing internals and enforces limits per product.
 */
export async function setProductBranchAssignment(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  organizationId: string;
  productId: string;
  productCode: string;
  branchId: string;
  enabled: boolean;
  maxAllowedBranches: number;
  correlationId?: string;
}): Promise<ProductBranchAssignmentRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const organizationId = uuidSchema.parse(params.organizationId);
  const branchId = uuidSchema.parse(params.branchId);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId,
    permissionKey: "organization.branches.manage",
    productCode: params.productCode,
    branchId,
    correlationId,
  });

  // Verify branch belongs to this organization and is not archived
  const branchResp = await params.adminClient.database
    .from("branches")
    .select("id, status")
    .eq("business_id", organizationId)
    .eq("id", branchId)
    .maybeSingle();

  if (branchResp.error || !branchResp.data || branchResp.data.status === "ARCHIVED") {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: "La sucursal no pertenece a esta organización o está archivada.",
      correlationId,
    });
  }

  const existingResp = await params.adminClient.database
    .from("product_branch_assignments")
    .select("*")
    .eq("business_id", organizationId)
    .eq("product_id", params.productId)
    .eq("branch_id", branchId)
    .maybeSingle();

  const existing = (existingResp.data as ProductBranchAssignmentRecord | null) ?? null;

  if (!params.enabled) {
    const nowIso = new Date().toISOString();
    let result: ProductBranchAssignmentRecord;

    if (existing) {
      const upd = await params.adminClient.database
        .from("product_branch_assignments")
        .update({ status: "DISABLED", disabled_at: nowIso })
        .eq("id", existing.id)
        .select("*")
        .single();
      result = (upd.data as ProductBranchAssignmentRecord) ?? {
        ...existing,
        status: "DISABLED",
        disabled_at: nowIso,
      };
    } else {
      const ins = await params.adminClient.database
        .from("product_branch_assignments")
        .insert([
          {
            business_id: organizationId,
            product_id: params.productId,
            branch_id: branchId,
            status: "DISABLED",
            enabled_at: nowIso,
            disabled_at: nowIso,
          },
        ])
        .select("*")
        .single();
      result = ins.data as ProductBranchAssignmentRecord;
    }

    await writeAuditLog({
      adminClient: params.adminClient,
      organizationId,
      productId: params.productId,
      actorUserId: params.actorUserId,
      action: "product_branch.disabled",
      resourceType: "product_branch_assignment",
      resourceId: result.id,
      correlationId,
      metadata: { product_code: params.productCode, branch_id: branchId },
    });

    return result;
  }

  // Already active -> idempotent return
  if (existing && existing.status === "ACTIVE") {
    return existing;
  }

  // Enforce per-product branch quota
  const currentAssigned = await countActiveProductBranches({
    adminClient: params.adminClient,
    organizationId,
    productId: params.productId,
  });

  if (currentAssigned >= params.maxAllowedBranches) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: `Tu plan de ${params.productCode} permite máximo ${params.maxAllowedBranches} sucursal(es) habilitada(s) (${currentAssigned}/${params.maxAllowedBranches}). Actualiza tu plan en Facturación o deshabilita otra sucursal primero.`,
      correlationId,
      details: {
        reasonCode: "QUOTA_EXCEEDED",
        productCode: params.productCode,
        currentUsage: currentAssigned,
        limit: params.maxAllowedBranches,
      },
    });
  }

  const nowIso = new Date().toISOString();
  let result: ProductBranchAssignmentRecord;

  if (existing) {
    const upd = await params.adminClient.database
      .from("product_branch_assignments")
      .update({ status: "ACTIVE", enabled_at: nowIso, disabled_at: null })
      .eq("id", existing.id)
      .select("*")
      .single();
    result = (upd.data as ProductBranchAssignmentRecord) ?? {
      ...existing,
      status: "ACTIVE",
      enabled_at: nowIso,
      disabled_at: null,
    };
  } else {
    const ins = await params.adminClient.database
      .from("product_branch_assignments")
      .insert([
        {
          business_id: organizationId,
          product_id: params.productId,
          branch_id: branchId,
          status: "ACTIVE",
          enabled_at: nowIso,
          disabled_at: null,
        },
      ])
      .select("*")
      .single();
    result = ins.data as ProductBranchAssignmentRecord;
  }

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId,
    productId: params.productId,
    actorUserId: params.actorUserId,
    action: "product_branch.enabled",
    resourceType: "product_branch_assignment",
    resourceId: result.id,
    correlationId,
    metadata: {
      product_code: params.productCode,
      branch_id: branchId,
      assigned_count: currentAssigned + 1,
      max_branches: params.maxAllowedBranches,
    },
  });

  return result;
}
