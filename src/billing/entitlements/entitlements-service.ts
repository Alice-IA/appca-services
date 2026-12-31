import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  countActiveProductBranches,
  setProductBranchAssignment,
  type ProductBranchAssignmentRecord,
} from "@/src/core/branches";
import {
  requirePermission,
  type PermissionKey,
  type UserPermissionContext,
} from "@/src/core/permissions";
import {
  PLAN_CATALOG,
  evaluateEntitlementAccess,
  isLoyaltyPlanCode,
  isOperationalSubscriptionStatus,
  normalizeFeatureKey,
  type BillingInterval,
  type BillingPlanCode,
  type EntitlementDecision,
  type EntitlementFeatureKey,
  type EntitlementMap,
  type StripeSubscriptionStatus,
} from "@/src/billing/plans";
import {
  listCatalogProducts,
  resolveCatalogProduct,
  type ProductCode,
} from "@/src/billing/products";

export interface OrganizationProductSummary {
  productId: string;
  productCode: ProductCode;
  productName: string;
  subscriptionId: string;
  planId: string;
  planCode: BillingPlanCode;
  planName: string;
  status: StripeSubscriptionStatus;
  operational: boolean;
  billingInterval: BillingInterval;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  lastSyncedAt: string | null;
}

export interface ProductSubscriptionProjection {
  id: string;
  organizationId: string;
  productId: string;
  productCode: ProductCode;
  productName: string;
  planId: string;
  planCode: BillingPlanCode;
  planName: string;
  priceId: string | null;
  stripeSubscriptionId: string | null;
  status: StripeSubscriptionStatus;
  billingInterval: BillingInterval;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
  lastSyncedAt: string | null;
}

export interface FeatureUsageRecord {
  organizationId: string;
  productId: string;
  productCode: ProductCode;
  featureKey: string;
  usedCount: number;
  limit: number | null;
  remaining: number | null;
  periodStart: string;
  periodEnd: string;
}

export interface ProductEntitlementSnapshot {
  organizationId: string;
  productId: string;
  productCode: ProductCode;
  productName: string;
  hasSubscription: boolean;
  subscriptionId: string | null;
  subscriptionStatus: StripeSubscriptionStatus | null;
  billingInterval: BillingInterval | null;
  planId: string | null;
  planCode: BillingPlanCode | null;
  planName: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
  lastSyncedAt: string | null;
  /** Total active Core branches owned by the organization */
  activeBranches: number;
  /** Active branches explicitly enabled for this specific product */
  productBranches: number;
  /** Manual campaigns used in current period (convenience metric for Loyalty) */
  campaignsUsed: number;
  entitlements: EntitlementMap;
}

/** Backward-compatible type alias */
export type BusinessEntitlementSnapshot = ProductEntitlementSnapshot;

function pickBestSubscriptionRow(
  rows: Array<Record<string, unknown>>
): Record<string, unknown> | null {
  if (rows.length === 0) return null;
  return (
    rows.find((r) => r.status === "active" || r.status === "trialing") ?? rows[0]
  );
}

/**
 * 1. Returns all products with subscriptions for an organization.
 */
export async function getOrganizationProducts(params: {
  adminClient: InsForgeClient;
  organizationId: string;
}): Promise<OrganizationProductSummary[]> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const [products, plansResp, subResp] = await Promise.all([
    listCatalogProducts({ adminClient: params.adminClient, includeInactive: true }),
    params.adminClient.database
      .from("billing_plans")
      .select("id, code, name, product_id"),
    params.adminClient.database
      .from("subscriptions")
      .select(
        "id, product_id, plan_id, status, billing_interval, current_period_start, current_period_end, cancel_at_period_end, last_synced_at, updated_at"
      )
      .eq("business_id", organizationId)
      .order("updated_at", { ascending: false })
      .limit(50),
  ]);

  if (subResp.error || !Array.isArray(subResp.data) || subResp.data.length === 0) {
    return [];
  }

  const productById = new Map(products.map((p) => [p.id, p]));
  const loyaltyProduct = products.find((p) => p.code === "loyalty") ?? products[0];
  const planById = new Map<string, { code?: string; name?: string; product_id?: string }>();
  for (const p of (plansResp.data ?? []) as Array<{
    id?: string;
    code?: string;
    name?: string;
    product_id?: string;
  }>) {
    if (p.id) {
      planById.set(String(p.id), p);
    }
  }

  // Group by productId and select best subscription per product
  const byProduct = new Map<string, Array<Record<string, unknown>>>();
  for (const raw of subResp.data as Array<Record<string, unknown>>) {
    const planObj =
      planById.get(String(raw.plan_id ?? "")) ??
      (raw.billing_plans as
        | { code?: string; name?: string; product_id?: string }
        | null
        | undefined);
    const pid = String(raw.product_id ?? planObj?.product_id ?? loyaltyProduct?.id ?? "");
    if (!pid) continue;
    const list = byProduct.get(pid) ?? [];
    list.push(raw);
    byProduct.set(pid, list);
  }

  const summaries: OrganizationProductSummary[] = [];
  for (const [productId, rows] of byProduct.entries()) {
    const chosen = pickBestSubscriptionRow(rows);
    if (!chosen) continue;
    const product = productById.get(productId) ?? loyaltyProduct;
    if (!product) continue;
    const planObj =
      planById.get(String(chosen.plan_id ?? "")) ??
      (chosen.billing_plans as
        | { code?: string; name?: string }
        | null
        | undefined);
    const planCode = String(planObj?.code ?? "");
    const status = chosen.status as StripeSubscriptionStatus;

    summaries.push({
      productId: product.id,
      productCode: product.code,
      productName: product.name,
      subscriptionId: String(chosen.id),
      planId: String(chosen.plan_id ?? ""),
      planCode,
      planName:
        planObj?.name ??
        (product.code === "loyalty" && isLoyaltyPlanCode(planCode)
          ? PLAN_CATALOG[planCode].name
          : planCode),
      status,
      operational: isOperationalSubscriptionStatus(status),
      billingInterval: (chosen.billing_interval as BillingInterval) ?? "MONTHLY",
      currentPeriodStart: (chosen.current_period_start as string | null) ?? null,
      currentPeriodEnd: (chosen.current_period_end as string | null) ?? null,
      cancelAtPeriodEnd: Boolean(chosen.cancel_at_period_end),
      lastSyncedAt: (chosen.last_synced_at as string | null) ?? null,
    });
  }

  return summaries;
}

/**
 * 2. Returns the current subscription projection for `(organizationId, productCode)`.
 */
export async function getProductSubscription(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  correlationId?: string;
}): Promise<ProductSubscriptionProjection | null> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
    correlationId: params.correlationId,
  });

  const [plansResp, subResp] = await Promise.all([
    params.adminClient.database
      .from("billing_plans")
      .select("id, code, name, product_id"),
    params.adminClient.database
      .from("subscriptions")
      .select(
        "id, product_id, plan_id, price_id, stripe_subscription_id, status, billing_interval, current_period_start, current_period_end, cancel_at_period_end, trial_end, last_synced_at, updated_at"
      )
      .eq("business_id", organizationId)
      .order("updated_at", { ascending: false })
      .limit(20),
  ]);

  if (subResp.error || !Array.isArray(subResp.data) || subResp.data.length === 0) {
    return null;
  }

  const planById = new Map<string, { code?: string; name?: string; product_id?: string }>();
  for (const p of (plansResp.data ?? []) as Array<{
    id?: string;
    code?: string;
    name?: string;
    product_id?: string;
  }>) {
    if (p.id) {
      planById.set(String(p.id), p);
    }
  }

  const allRows = subResp.data as Array<Record<string, unknown>>;
  // Filter rows belonging to this product (supporting legacy pre-0014 rows where product_id is undefined for loyalty)
  const matchingRows = allRows.filter((row) => {
    const planObj =
      planById.get(String(row.plan_id ?? "")) ??
      (row.billing_plans as { product_id?: string } | null | undefined);
    const rowProdId = row.product_id ?? planObj?.product_id ?? null;
    if (rowProdId) {
      return String(rowProdId) === product.id;
    }
    return product.code === "loyalty";
  });

  const chosen = pickBestSubscriptionRow(matchingRows);
  if (!chosen) return null;

  const planObj =
    planById.get(String(chosen.plan_id ?? "")) ??
    (chosen.billing_plans as
      | { code?: string; name?: string }
      | null
      | undefined);
  const planCode = String(planObj?.code ?? "");

  return {
    id: String(chosen.id),
    organizationId,
    productId: product.id,
    productCode: product.code,
    productName: product.name,
    planId: String(chosen.plan_id ?? ""),
    planCode,
    planName:
      planObj?.name ??
      (product.code === "loyalty" && isLoyaltyPlanCode(planCode)
        ? PLAN_CATALOG[planCode].name
        : planCode),
    priceId: (chosen.price_id as string | null) ?? null,
    stripeSubscriptionId: (chosen.stripe_subscription_id as string | null) ?? null,
    status: chosen.status as StripeSubscriptionStatus,
    billingInterval: (chosen.billing_interval as BillingInterval) ?? "MONTHLY",
    currentPeriodStart: (chosen.current_period_start as string | null) ?? null,
    currentPeriodEnd: (chosen.current_period_end as string | null) ?? null,
    cancelAtPeriodEnd: Boolean(chosen.cancel_at_period_end),
    trialEnd: (chosen.trial_end as string | null) ?? null,
    lastSyncedAt: (chosen.last_synced_at as string | null) ?? null,
  };
}

/**
 * 3. Loads the complete entitlement snapshot for `(organizationId, productCode)`.
 */
export async function getProductEntitlements(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  correlationId?: string;
}): Promise<ProductEntitlementSnapshot> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
    correlationId: params.correlationId,
  });

  const [subscription, branchesResp, productBranchesCount] = await Promise.all([
    getProductSubscription({
      adminClient: params.adminClient,
      organizationId,
      productCode: product.code,
      correlationId: params.correlationId,
    }),
    params.adminClient.database
      .from("branches")
      .select("id")
      .eq("business_id", organizationId)
      .neq("status", "ARCHIVED"),
    countActiveProductBranches({
      adminClient: params.adminClient,
      organizationId,
      productId: product.id,
    }),
  ]);

  const activeBranches = Array.isArray(branchesResp.data)
    ? branchesResp.data.length
    : 0;

  if (!subscription) {
    return {
      organizationId,
      productId: product.id,
      productCode: product.code,
      productName: product.name,
      hasSubscription: false,
      subscriptionId: null,
      subscriptionStatus: null,
      billingInterval: null,
      planId: null,
      planCode: null,
      planName: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trialEnd: null,
      lastSyncedAt: null,
      activeBranches,
      productBranches: productBranchesCount,
      campaignsUsed: 0,
      entitlements: {},
    };
  }

  const entResp = subscription.planId
    ? await params.adminClient.database
        .from("plan_entitlements")
        .select("feature_key, enabled, limit_value, config")
        .eq("plan_id", subscription.planId)
    : { data: [] };

  const entitlements: EntitlementMap =
    product.code === "loyalty" && isLoyaltyPlanCode(subscription.planCode)
      ? { ...PLAN_CATALOG[subscription.planCode].entitlements }
      : {};

  for (const row of (entResp.data ?? []) as Array<{
    feature_key: string;
    enabled: boolean;
    limit_value: number | null;
    config?: Record<string, unknown>;
  }>) {
    const normalized = normalizeFeatureKey(row.feature_key);
    entitlements[normalized] = {
      enabled: Boolean(row.enabled),
      limit: row.limit_value === null ? null : Number(row.limit_value),
      configuration: row.config ?? {},
    };
  }

  let campaignsUsed = 0;
  if (product.code === "loyalty" && subscription.currentPeriodStart) {
    const usage = await getFeatureUsage({
      adminClient: params.adminClient,
      organizationId,
      productCode: product.code,
      featureKey: "loyalty.campaigns.monthly_limit",
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd ?? undefined,
    });
    campaignsUsed = usage.usedCount;
  }

  return {
    organizationId,
    productId: product.id,
    productCode: product.code,
    productName: product.name,
    hasSubscription: true,
    subscriptionId: subscription.id,
    subscriptionStatus: subscription.status,
    billingInterval: subscription.billingInterval,
    planId: subscription.planId,
    planCode: subscription.planCode,
    planName: subscription.planName,
    currentPeriodStart: subscription.currentPeriodStart,
    currentPeriodEnd: subscription.currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    trialEnd: subscription.trialEnd,
    lastSyncedAt: subscription.lastSyncedAt,
    activeBranches,
    productBranches: productBranchesCount,
    campaignsUsed,
    entitlements,
  };
}

/**
 * 4. Boolean check: does the organization's subscription for `productCode` enable `featureKey`?
 */
export async function hasFeature(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  featureKey: EntitlementFeatureKey;
  correlationId?: string;
}): Promise<boolean> {
  const decision = await checkLimit({
    ...params,
    requestedIncrement: 0,
  });
  return decision.allowed;
}

/**
 * 5. Evaluates feature enablement & quota limits without throwing.
 */
export async function checkLimit(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  featureKey: EntitlementFeatureKey;
  currentUsage?: number;
  requestedIncrement?: number;
  correlationId?: string;
}): Promise<EntitlementDecision> {
  const snapshot = await getProductEntitlements({
    adminClient: params.adminClient,
    organizationId: params.organizationId,
    productCode: params.productCode,
    correlationId: params.correlationId,
  });

  const canonicalKey = normalizeFeatureKey(params.featureKey);
  let usage = params.currentUsage;
  if (usage === undefined) {
    if (canonicalKey === `${params.productCode}.branches.max`) {
      usage = snapshot.productBranches;
    } else if (canonicalKey === "loyalty.campaigns.monthly_limit") {
      usage = snapshot.campaignsUsed;
    } else {
      const rec = await getFeatureUsage({
        adminClient: params.adminClient,
        organizationId: params.organizationId,
        productCode: params.productCode,
        featureKey: canonicalKey,
        periodStart: snapshot.currentPeriodStart ?? undefined,
        periodEnd: snapshot.currentPeriodEnd ?? undefined,
      });
      usage = rec.usedCount;
    }
  }

  return evaluateEntitlementAccess({
    productCode: params.productCode,
    subscriptionStatus: snapshot.subscriptionStatus,
    planCode: snapshot.planCode,
    planName: snapshot.planName,
    featureKey: canonicalKey,
    currentUsage: usage,
    requestedIncrement: params.requestedIncrement ?? 1,
    entitlementsOverride: snapshot.entitlements,
  });
}

/**
 * 6. Throws 403 FORBIDDEN if the organization lacks an operational subscription,
 * feature flag, or remaining quota for `(organizationId, productCode, featureKey)`.
 */
export async function requireFeature(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  featureKey: EntitlementFeatureKey;
  currentUsage?: number;
  requestedIncrement?: number;
  correlationId?: string;
}): Promise<ProductEntitlementSnapshot> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const snapshot = await getProductEntitlements({
    adminClient: params.adminClient,
    organizationId: params.organizationId,
    productCode: params.productCode,
    correlationId,
  });

  const canonicalKey = normalizeFeatureKey(params.featureKey);
  const usage =
    params.currentUsage ??
    (canonicalKey === `${params.productCode}.branches.max`
      ? snapshot.productBranches
      : canonicalKey === "loyalty.campaigns.monthly_limit"
        ? snapshot.campaignsUsed
        : 0);

  const decision = evaluateEntitlementAccess({
    productCode: params.productCode,
    subscriptionStatus: snapshot.subscriptionStatus,
    planCode: snapshot.planCode,
    planName: snapshot.planName,
    featureKey: canonicalKey,
    currentUsage: usage,
    requestedIncrement: params.requestedIncrement ?? 1,
    entitlementsOverride: snapshot.entitlements,
  });

  if (!decision.allowed) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: decision.message,
      correlationId,
      details: {
        reasonCode: decision.reasonCode,
        productCode: params.productCode,
        featureKey: canonicalKey,
        requiredPlan: decision.requiredPlan ?? null,
        limit: decision.limit ?? null,
        currentUsage: decision.currentUsage ?? null,
        subscriptionStatus: snapshot.subscriptionStatus,
      },
    });
  }

  return snapshot;
}

/**
 * 7. Reads current period usage for `(organizationId, productCode, featureKey)`.
 */
export async function getFeatureUsage(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  featureKey: EntitlementFeatureKey;
  periodStart?: string;
  periodEnd?: string;
}): Promise<FeatureUsageRecord> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: params.productCode,
  });
  const canonicalKey = normalizeFeatureKey(params.featureKey);

  const now = new Date();
  const defaultStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0)
  ).toISOString();
  const defaultEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0)
  ).toISOString();
  const periodStart = params.periodStart ?? defaultStart;
  const periodEnd = params.periodEnd ?? defaultEnd;

  const usageResp = await params.adminClient.database
    .from("feature_usage")
    .select("used_count, limit_snapshot, period_start, period_end, product_id, feature_key")
    .eq("business_id", organizationId)
    .eq("period_start", periodStart);

  const rows = Array.isArray(usageResp.data)
    ? (usageResp.data as Array<Record<string, unknown>>)
    : [];

  const matched = rows.filter((r) => {
    const keyMatch =
      normalizeFeatureKey(String(r.feature_key ?? "")) === canonicalKey;
    const prodMatch =
      !r.product_id || String(r.product_id) === product.id;
    return keyMatch && prodMatch;
  });

  const usedCount = matched.reduce((sum, r) => sum + Number(r.used_count ?? 0), 0);
  const limitSnapshot =
    matched.length > 0 && matched[0].limit_snapshot !== undefined
      ? Number(matched[0].limit_snapshot)
      : null;

  return {
    organizationId,
    productId: product.id,
    productCode: product.code,
    featureKey: canonicalKey,
    usedCount,
    limit: limitSnapshot,
    remaining: limitSnapshot !== null ? Math.max(0, limitSnapshot - usedCount) : null,
    periodStart,
    periodEnd,
  };
}

/**
 * 8. Transactionally consumes metered feature usage for `(organizationId, productCode, featureKey)`.
 * Uses `rpc_consume_product_feature_usage` (`FOR UPDATE` row lock) when available.
 */
export async function consumeUsage(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode: ProductCode;
  featureKey: EntitlementFeatureKey;
  increment?: number;
  correlationId?: string;
}): Promise<FeatureUsageRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const increment = params.increment ?? 1;
  const canonicalKey = normalizeFeatureKey(params.featureKey);

  if (increment <= 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "El incremento de consumo debe ser mayor a cero.",
      correlationId,
    });
  }

  // Validate entitlement & current quota before attempting RPC
  const snapshot = await requireFeature({
    adminClient: params.adminClient,
    organizationId: params.organizationId,
    productCode: params.productCode,
    featureKey: canonicalKey,
    requestedIncrement: increment,
    correlationId,
  });

  // Prefer PostgreSQL transactional RPC with FOR UPDATE locking
  if (typeof params.adminClient.database.rpc === "function") {
    const rpcResp = await params.adminClient.database.rpc(
      "rpc_consume_product_feature_usage",
      {
        p_business_id: params.organizationId,
        p_product_code: params.productCode,
        p_feature_key: canonicalKey,
        p_increment: increment,
      }
    );

    if (!rpcResp.error && rpcResp.data && typeof rpcResp.data === "object") {
      const d = rpcResp.data as Record<string, unknown>;
      return {
        organizationId: params.organizationId,
        productId: String(d.productId ?? snapshot.productId),
        productCode: params.productCode,
        featureKey: canonicalKey,
        usedCount: Number(d.usedCount ?? 0),
        limit: d.limit === null || d.limit === undefined ? null : Number(d.limit),
        remaining:
          d.remaining === null || d.remaining === undefined
            ? null
            : Number(d.remaining),
        periodStart: String(d.periodStart ?? snapshot.currentPeriodStart ?? ""),
        periodEnd: String(d.periodEnd ?? snapshot.currentPeriodEnd ?? ""),
      };
    }

    if (rpcResp.error) {
      const errObj = rpcResp.error as { code?: unknown; message?: unknown };
      const code = String(errObj.code ?? "");
      const msg = String(errObj.message ?? "");
      const lowerMsg = msg.toLowerCase();
      if (
        msg.includes("QUOTA_EXCEEDED") ||
        msg.includes("PLAN_UPGRADE_REQUIRED") ||
        msg.includes("SUBSCRIPTION_REQUIRED")
      ) {
        throw new PulsoBackendError({
          code: "FORBIDDEN",
          status: 403,
          message: msg.replace(/^[A-Z_]+:\s*/, ""),
          correlationId,
        });
      }
      const isMissingRpc =
        code === "PGRST202" ||
        code === "42883" ||
        lowerMsg.includes("could not find the function") ||
        lowerMsg.includes("rpc_consume_product_feature_usage") ||
        lowerMsg.includes("unexpected rpc") ||
        lowerMsg === "not found";
      if (!isMissingRpc) {
        throw normalizeInsForgeError(
          rpcResp.error,
          "No fue posible confirmar el descuento de cuota del plan.",
          correlationId
        );
      }
    }
  }

  // Fallback for in-memory test harnesses without SQL RPC execution
  const current = await getFeatureUsage({
    adminClient: params.adminClient,
    organizationId: params.organizationId,
    productCode: params.productCode,
    featureKey: canonicalKey,
    periodStart: snapshot.currentPeriodStart ?? undefined,
    periodEnd: snapshot.currentPeriodEnd ?? undefined,
  });

  const limit = snapshot.entitlements[canonicalKey]?.limit ?? null;
  if (limit !== null && current.usedCount + increment > limit) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: `Alcanzaste el límite de ${canonicalKey} (${current.usedCount}/${limit}) para este periodo.`,
      correlationId,
    });
  }

  const nextUsed = current.usedCount + increment;
  const existingRow = await params.adminClient.database
    .from("feature_usage")
    .select("id")
    .eq("business_id", params.organizationId)
    .eq("product_id", snapshot.productId)
    .eq("feature_key", canonicalKey)
    .eq("period_start", current.periodStart)
    .maybeSingle();

  if (existingRow.data?.id) {
    await params.adminClient.database
      .from("feature_usage")
      .update({ used_count: nextUsed, limit_snapshot: limit ?? 0 })
      .eq("id", existingRow.data.id);
  } else {
    await params.adminClient.database.from("feature_usage").insert([
      {
        business_id: params.organizationId,
        product_id: snapshot.productId,
        feature_key: canonicalKey,
        period_start: current.periodStart,
        period_end: current.periodEnd,
        used_count: nextUsed,
        limit_snapshot: limit ?? 0,
      },
    ]);
  }

  return {
    ...current,
    usedCount: nextUsed,
    limit,
    remaining: limit !== null ? Math.max(0, limit - nextUsed) : null,
  };
}

/**
 * Dual Authorization Guard (Section 10):
 * Requires BOTH:
 * 1) User RBAC permission in Pulso Core (`permissionKey` in `organizationId`/`productCode`/`branchId`)
 * 2) Commercial Plan Entitlement in Pulso Billing (`featureKey` in `organizationId`/`productCode`)
 */
export async function requireAuthorizedProductFeature(params: {
  adminClient: InsForgeClient;
  userId: string;
  organizationId: string;
  productCode: ProductCode;
  permissionKey: PermissionKey;
  featureKey: EntitlementFeatureKey;
  branchId?: string | null;
  currentUsage?: number;
  requestedIncrement?: number;
  correlationId?: string;
}): Promise<{
  permission: UserPermissionContext;
  entitlements: ProductEntitlementSnapshot;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();

  const permission = await requirePermission({
    adminClient: params.adminClient,
    userId: params.userId,
    organizationId: params.organizationId,
    permissionKey: params.permissionKey,
    productCode: params.productCode,
    branchId: params.branchId ?? null,
    correlationId,
  });

  const entitlements = await requireFeature({
    adminClient: params.adminClient,
    organizationId: params.organizationId,
    productCode: params.productCode,
    featureKey: params.featureKey,
    currentUsage: params.currentUsage,
    requestedIncrement: params.requestedIncrement,
    correlationId,
  });

  return { permission, entitlements };
}

/**
 * Assigns or disables a shared Pulso Core branch for a specific product while
 * enforcing that product's `<productCode>.branches.max` entitlement.
 */
export async function assignBranchToProduct(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  organizationId: string;
  productCode: ProductCode;
  branchId: string;
  enabled: boolean;
  allowFirstBranchWithoutSubscription?: boolean;
  correlationId?: string;
}): Promise<ProductBranchAssignmentRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const snapshot = await getProductEntitlements({
    adminClient: params.adminClient,
    organizationId: params.organizationId,
    productCode: params.productCode,
    correlationId,
  });

  const branchFeatureKey = `${params.productCode}.branches.max`;
  let maxAllowedBranches = 0;

  if (isOperationalSubscriptionStatus(snapshot.subscriptionStatus)) {
    const rule = snapshot.entitlements[branchFeatureKey];
    if (!rule || !rule.enabled) {
      maxAllowedBranches = 0;
    } else {
      maxAllowedBranches = rule.limit ?? Number.MAX_SAFE_INTEGER;
    }
  } else if (params.allowFirstBranchWithoutSubscription) {
    maxAllowedBranches = 1;
  } else if (params.enabled) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: `Activa una suscripción de ${snapshot.productName} en Facturación para habilitar sucursales en este producto.`,
      correlationId,
      details: {
        reasonCode: "SUBSCRIPTION_REQUIRED",
        productCode: params.productCode,
      },
    });
  }

  return setProductBranchAssignment({
    adminClient: params.adminClient,
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    productId: snapshot.productId,
    productCode: snapshot.productCode,
    branchId: params.branchId,
    enabled: params.enabled,
    maxAllowedBranches,
    correlationId,
  });
}

// ============================================================================
// Backward-Compatible Wrappers (Scoped to Pulso Loyalty MVP)
// ============================================================================

export async function getBusinessEntitlements(params: {
  adminClient: InsForgeClient;
  businessId: string;
  correlationId?: string;
}): Promise<BusinessEntitlementSnapshot> {
  return getProductEntitlements({
    adminClient: params.adminClient,
    organizationId: params.businessId,
    productCode: "loyalty",
    correlationId: params.correlationId,
  });
}

export async function assertBusinessFeatureAccess(params: {
  adminClient: InsForgeClient;
  businessId: string;
  featureKey: EntitlementFeatureKey;
  currentUsage?: number;
  requestedIncrement?: number;
  allowFirstBranchWithoutSubscription?: boolean;
  correlationId?: string;
}): Promise<BusinessEntitlementSnapshot> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const canonicalKey = normalizeFeatureKey(params.featureKey);

  if (
    canonicalKey === "loyalty.branches.max" &&
    params.allowFirstBranchWithoutSubscription
  ) {
    const snapshot = await getProductEntitlements({
      adminClient: params.adminClient,
      organizationId: params.businessId,
      productCode: "loyalty",
      correlationId,
    });
    if (!snapshot.hasSubscription && snapshot.productBranches < 1) {
      return snapshot;
    }
  }

  return requireFeature({
    adminClient: params.adminClient,
    organizationId: params.businessId,
    productCode: "loyalty",
    featureKey: canonicalKey,
    currentUsage: params.currentUsage,
    requestedIncrement: params.requestedIncrement,
    correlationId,
  });
}

export async function assertActiveSubscriptionForPublish(params: {
  adminClient: InsForgeClient;
  businessId: string;
  correlationId?: string;
}): Promise<BusinessEntitlementSnapshot> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const snapshot = await getProductEntitlements({
    adminClient: params.adminClient,
    organizationId: params.businessId,
    productCode: "loyalty",
    correlationId,
  });

  if (!isOperationalSubscriptionStatus(snapshot.subscriptionStatus)) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message:
        "Puedes guardar borradores sin suscripción, pero necesitas un plan activo de Pulso Loyalty en Facturación para publicar tarjetas.",
      correlationId,
      details: {
        reasonCode: "SUBSCRIPTION_REQUIRED",
        productCode: "loyalty",
        subscriptionStatus: snapshot.subscriptionStatus,
      },
    });
  }

  return snapshot;
}
