import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import { requirePermission } from "@/src/core/permissions";
import { writeAuditLog } from "@/src/shared/audit";
import { resolveCatalogProduct, type ProductCode } from "@/src/billing/products";

export interface PendingBranchDowngradeRecord {
  id: string;
  organizationId: string;
  productId: string;
  productCode: ProductCode;
  subscriptionId: string;
  currentPlanId: string;
  targetPlanId: string;
  targetPlanCode: string | null;
  targetPlanName: string | null;
  targetMaxBranches: number;
  effectiveAt: string;
  retainedBranchIds: string[] | null;
  status: "PENDING" | "APPLIED" | "CANCELLED";
  appliedAt: string | null;
}

export interface DowngradeBranchCandidate {
  branchId: string;
  name: string;
  address: string;
  isPrimary: boolean;
  enabledAt: string;
  createdAt: string;
}

export interface AppliedBranchDowngradeResult {
  productCode: ProductCode;
  targetMaxBranches: number;
  retainedBranchIds: string[];
  disabledBranchIds: string[];
}

/**
 * Pure deterministic selector for branch downgrade fallback (§5):
 * 1. Honor valid owner-selected branch IDs (preserving selection order up to `targetMaxBranches`).
 * 2. If owner did not select (or selected fewer than allowed), fill remaining slots prioritizing:
 *    - Primary branch (`isPrimary === true`) first, then
 *    - Oldest enabled branches (`enabledAt ASC`, then `createdAt ASC`, then `branchId ASC`).
 */
export function selectRetainedBranchesDeterministic(params: {
  enabledBranches: DowngradeBranchCandidate[];
  targetMaxBranches: number;
  ownerSelectedBranchIds?: string[] | null;
}): { retainedBranchIds: string[]; disabledBranchIds: string[] } {
  const maxAllowed = Math.max(0, Math.floor(params.targetMaxBranches));
  const byId = new Map(params.enabledBranches.map((b) => [b.branchId, b]));
  const retained: string[] = [];
  const retainedSet = new Set<string>();

  for (const rawId of params.ownerSelectedBranchIds ?? []) {
    if (retained.length >= maxAllowed) break;
    if (byId.has(rawId) && !retainedSet.has(rawId)) {
      retained.push(rawId);
      retainedSet.add(rawId);
    }
  }

  if (retained.length < maxAllowed) {
    const remaining = params.enabledBranches
      .filter((b) => !retainedSet.has(b.branchId))
      .sort((a, b) => {
        if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
        const enabledDiff = a.enabledAt.localeCompare(b.enabledAt);
        if (enabledDiff !== 0) return enabledDiff;
        const createdDiff = a.createdAt.localeCompare(b.createdAt);
        if (createdDiff !== 0) return createdDiff;
        return a.branchId.localeCompare(b.branchId);
      });

    for (const candidate of remaining) {
      if (retained.length >= maxAllowed) break;
      retained.push(candidate.branchId);
      retainedSet.add(candidate.branchId);
    }
  }

  const disabledBranchIds = params.enabledBranches
    .filter((b) => !retainedSet.has(b.branchId))
    .map((b) => b.branchId);

  return { retainedBranchIds: retained, disabledBranchIds };
}

/**
 * Lists currently enabled branches for a product with `isPrimary` and `enabledAt` metadata.
 */
export async function listEnabledProductBranches(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productId: string;
}): Promise<DowngradeBranchCandidate[]> {
  const [assignResp, branchesResp] = await Promise.all([
    params.adminClient.database
      .from("product_branch_assignments")
      .select("branch_id, status, enabled_at, created_at")
      .eq("business_id", params.organizationId)
      .eq("product_id", params.productId)
      .eq("status", "ACTIVE"),
    params.adminClient.database
      .from("branches")
      .select("id, name, address, is_primary, status, created_at")
      .eq("business_id", params.organizationId)
      .neq("status", "ARCHIVED"),
  ]);

  const branchMap = new Map(
    ((branchesResp.data ?? []) as Array<Record<string, unknown>>).map((b) => [
      String(b.id),
      b,
    ])
  );

  const candidates: DowngradeBranchCandidate[] = [];
  for (const row of (assignResp.data ?? []) as Array<Record<string, unknown>>) {
    const branchId = String(row.branch_id);
    const b = branchMap.get(branchId);
    if (!b) continue;
    candidates.push({
      branchId,
      name: String(b.name ?? "Sucursal"),
      address: String(b.address ?? ""),
      isPrimary: Boolean(b.is_primary),
      enabledAt: String(row.enabled_at ?? row.created_at ?? b.created_at ?? ""),
      createdAt: String(b.created_at ?? row.created_at ?? ""),
    });
  }

  return candidates.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.enabledAt.localeCompare(b.enabledAt);
  });
}

/**
 * Retrieves any PENDING scheduled branch downgrade for `(organizationId, productCode)`.
 */
export async function getPendingBranchDowngrade(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
}): Promise<{
  pending: PendingBranchDowngradeRecord | null;
  enabledBranches: DowngradeBranchCandidate[];
}> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
  });

  const enabledBranches = await listEnabledProductBranches({
    adminClient: params.adminClient,
    organizationId,
    productId: product.id,
  });

  try {
    const resp = await params.adminClient.database
      .from("subscription_branch_downgrades")
      .select("*")
      .eq("business_id", organizationId)
      .eq("product_id", product.id)
      .eq("status", "PENDING")
      .maybeSingle();

    if (resp.error || !resp.data) {
      return { pending: null, enabledBranches };
    }

    const row = resp.data as Record<string, unknown>;
    let targetPlanCode: string | null = null;
    let targetPlanName: string | null = null;

    if (row.target_plan_id) {
      const planResp = await params.adminClient.database
        .from("billing_plans")
        .select("code, name")
        .eq("id", String(row.target_plan_id))
        .maybeSingle();
      if (planResp.data) {
        targetPlanCode = String(planResp.data.code);
        targetPlanName = String(planResp.data.name);
      }
    }

    return {
      pending: {
        id: String(row.id),
        organizationId,
        productId: product.id,
        productCode: product.code,
        subscriptionId: String(row.subscription_id),
        currentPlanId: String(row.current_plan_id),
        targetPlanId: String(row.target_plan_id),
        targetPlanCode,
        targetPlanName,
        targetMaxBranches: Number(row.target_max_branches ?? 1),
        effectiveAt: String(row.effective_at),
        retainedBranchIds: Array.isArray(row.retained_branch_ids)
          ? (row.retained_branch_ids as string[])
          : null,
        status: row.status as "PENDING" | "APPLIED" | "CANCELLED",
        appliedAt: (row.applied_at as string | null) ?? null,
      },
      enabledBranches,
    };
  } catch {
    return { pending: null, enabledBranches };
  }
}

/**
 * Schedules a branch downgrade to take effect at `effectiveAt` (end of current billing period).
 * Current operations and limits remain active until `effectiveAt`.
 */
export async function scheduleProductBranchDowngrade(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  subscriptionId: string;
  currentPlanId: string;
  targetPlanId: string;
  targetMaxBranches: number;
  effectiveAt: string;
  retainedBranchIds?: string[] | null;
  actorUserId?: string | null;
  correlationId?: string;
}): Promise<PendingBranchDowngradeRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const organizationId = uuidSchema.parse(params.organizationId);
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
    correlationId,
  });

  if (params.retainedBranchIds && params.retainedBranchIds.length > params.targetMaxBranches) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message: `Puedes seleccionar máximo ${params.targetMaxBranches} sucursal(es) para el nuevo plan.`,
      correlationId,
    });
  }

  const existingResp = await params.adminClient.database
    .from("subscription_branch_downgrades")
    .select("*")
    .eq("business_id", organizationId)
    .eq("product_id", product.id)
    .eq("status", "PENDING")
    .maybeSingle();

  const fields = {
    business_id: organizationId,
    product_id: product.id,
    subscription_id: params.subscriptionId,
    current_plan_id: params.currentPlanId,
    target_plan_id: params.targetPlanId,
    target_max_branches: params.targetMaxBranches,
    effective_at: params.effectiveAt,
    ...(params.retainedBranchIds !== undefined
      ? { retained_branch_ids: params.retainedBranchIds }
      : {}),
    status: "PENDING",
  };

  let saved: Record<string, unknown>;
  if (existingResp.data?.id) {
    const upd = await params.adminClient.database
      .from("subscription_branch_downgrades")
      .update(fields)
      .eq("id", existingResp.data.id)
      .select("*")
      .single();
    saved = (upd.data as Record<string, unknown>) ?? {
      ...existingResp.data,
      ...fields,
    };
  } else {
    const ins = await params.adminClient.database
      .from("subscription_branch_downgrades")
      .insert([fields])
      .select("*")
      .single();
    saved = ins.data as Record<string, unknown>;
  }

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId,
    productId: product.id,
    actorUserId: params.actorUserId ?? null,
    action: "billing.branch_downgrade_scheduled",
    resourceType: "subscription_branch_downgrade",
    resourceId: String(saved.id),
    correlationId,
    metadata: {
      product_code: product.code,
      target_plan_id: params.targetPlanId,
      target_max_branches: params.targetMaxBranches,
      effective_at: params.effectiveAt,
    },
  });

  return {
    id: String(saved.id),
    organizationId,
    productId: product.id,
    productCode: product.code,
    subscriptionId: String(saved.subscription_id),
    currentPlanId: String(saved.current_plan_id),
    targetPlanId: String(saved.target_plan_id),
    targetPlanCode: null,
    targetPlanName: null,
    targetMaxBranches: Number(saved.target_max_branches),
    effectiveAt: String(saved.effective_at),
    retainedBranchIds: Array.isArray(saved.retained_branch_ids)
      ? (saved.retained_branch_ids as string[])
      : null,
    status: "PENDING",
    appliedAt: null,
  };
}

/**
 * Allows the business OWNER (`billing.manage`) to choose which enabled branches
 * will remain active when a scheduled plan downgrade takes effect.
 */
export async function saveDowngradeBranchSelection(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  organizationId: string;
  productCode: ProductCode;
  retainedBranchIds: string[];
  correlationId?: string;
}): Promise<PendingBranchDowngradeRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const organizationId = uuidSchema.parse(params.organizationId);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId,
    permissionKey: "billing.manage",
    productCode: params.productCode,
    correlationId,
  });

  const { pending, enabledBranches } = await getPendingBranchDowngrade({
    adminClient: params.adminClient,
    organizationId,
    productCode: params.productCode,
  });

  if (!pending) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: "No existe un cambio de plan pendiente con reducción de sucursales.",
      correlationId,
    });
  }

  const uniqueIds = Array.from(new Set(params.retainedBranchIds));
  if (uniqueIds.length > pending.targetMaxBranches) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message: `Puedes conservar máximo ${pending.targetMaxBranches} sucursal(es) con el nuevo plan.`,
      correlationId,
    });
  }

  const enabledSet = new Set(enabledBranches.map((b) => b.branchId));
  const invalid = uniqueIds.filter((id) => !enabledSet.has(id));
  if (invalid.length > 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message:
        "Todas las sucursales seleccionadas deben pertenecer a tu negocio y estar habilitadas actualmente.",
      details: { invalidBranchIds: invalid },
      correlationId,
    });
  }

  await params.adminClient.database
    .from("subscription_branch_downgrades")
    .update({ retained_branch_ids: uniqueIds })
    .eq("id", pending.id);

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId,
    productId: pending.productId,
    actorUserId: params.actorUserId,
    action: "billing.downgrade_branches_selected",
    resourceType: "subscription_branch_downgrade",
    resourceId: pending.id,
    correlationId,
    metadata: {
      product_code: pending.productCode,
      target_max_branches: pending.targetMaxBranches,
      retained_branch_ids: uniqueIds,
    },
  });

  return {
    ...pending,
    retainedBranchIds: uniqueIds,
  };
}

/**
 * Enforces the branch downgrade policy in the backend when a lower plan becomes active:
 * - Uses owner's explicit selection (`retained_branch_ids`) when present.
 * - Otherwise retains `is_primary` branch first, followed by oldest enabled branches.
 * - Disables ONLY excess `product_branch_assignments` (`status = 'DISABLED'`),
 *   preserving all branches, customers, cards, and historical transactions intact.
 */
export async function applyProductBranchDowngrade(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  targetMaxBranches: number;
  correlationId?: string;
}): Promise<AppliedBranchDowngradeResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const organizationId = uuidSchema.parse(params.organizationId);
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
    correlationId,
  });

  // Prefer atomic PostgreSQL RPC when available
  if (typeof params.adminClient.database.rpc === "function") {
    const rpcResp = await params.adminClient.database.rpc(
      "rpc_apply_branch_downgrade",
      {
        p_business_id: organizationId,
        p_product_code: product.code,
        p_target_max_branches: params.targetMaxBranches,
        p_correlation_id: correlationId,
      }
    );
    if (!rpcResp.error && rpcResp.data && typeof rpcResp.data === "object") {
      const d = rpcResp.data as Record<string, unknown>;
      return {
        productCode: product.code,
        targetMaxBranches: Number(d.targetMaxBranches ?? params.targetMaxBranches),
        retainedBranchIds: Array.isArray(d.retainedBranchIds)
          ? (d.retainedBranchIds as string[])
          : [],
        disabledBranchIds: Array.isArray(d.disabledBranchIds)
          ? (d.disabledBranchIds as string[])
          : [],
      };
    }
  }

  const { pending, enabledBranches } = await getPendingBranchDowngrade({
    adminClient: params.adminClient,
    organizationId,
    productCode: product.code,
  });

  const { retainedBranchIds, disabledBranchIds } =
    selectRetainedBranchesDeterministic({
      enabledBranches,
      targetMaxBranches: params.targetMaxBranches,
      ownerSelectedBranchIds: pending?.retainedBranchIds ?? null,
    });

  const nowIso = new Date().toISOString();
  for (const branchId of disabledBranchIds) {
    await params.adminClient.database
      .from("product_branch_assignments")
      .update({ status: "DISABLED", disabled_at: nowIso })
      .eq("business_id", organizationId)
      .eq("product_id", product.id)
      .eq("branch_id", branchId);
  }

  if (pending) {
    await params.adminClient.database
      .from("subscription_branch_downgrades")
      .update({
        status: "APPLIED",
        applied_at: nowIso,
        retained_branch_ids: retainedBranchIds,
      })
      .eq("id", pending.id);
  }

  if (disabledBranchIds.length > 0 || pending) {
    await writeAuditLog({
      adminClient: params.adminClient,
      organizationId,
      productId: product.id,
      action: "product_branch.downgrade_applied",
      resourceType: "subscription_branch_downgrade",
      resourceId: pending?.id ?? null,
      correlationId,
      metadata: {
        product_code: product.code,
        target_max_branches: params.targetMaxBranches,
        retained_branch_ids: retainedBranchIds,
        disabled_branch_ids: disabledBranchIds,
      },
    });
  }

  return {
    productCode: product.code,
    targetMaxBranches: params.targetMaxBranches,
    retainedBranchIds,
    disabledBranchIds,
  };
}

/**
 * Backend guard enforcing that a branch is currently ENABLED for `productCode`
 * in `product_branch_assignments` (blocks disabled/downgraded branches at backend level).
 */
export async function assertBranchEnabledForProduct(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  branchId: string;
  correlationId?: string;
}): Promise<void> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
    correlationId,
  });

  const resp = await params.adminClient.database
    .from("product_branch_assignments")
    .select("status")
    .eq("business_id", params.organizationId)
    .eq("product_id", product.id)
    .eq("branch_id", params.branchId)
    .maybeSingle();

  if (!resp.data || resp.data.status !== "ACTIVE") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: `Esta sucursal está deshabilitada para ${product.name} según el límite de tu plan actual. Habilítala o actualiza tu plan en Facturación para operar aquí.`,
      correlationId,
      details: {
        reasonCode: "BRANCH_PRODUCT_DISABLED",
        productCode: product.code,
        branchId: params.branchId,
      },
    });
  }
}
