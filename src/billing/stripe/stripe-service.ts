import type { InsForgeClient } from "@insforge/sdk";
import { z } from "zod";
import { getStripeConfigReadiness } from "@/lib/insforge/config-status";
import { getPulsoAppEnv } from "@/lib/insforge/env";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import { requirePermission } from "@/src/core/permissions";
import { writeAuditLog } from "@/src/shared/audit";
import {
  getOrganizationProducts,
  getPendingBranchDowngrade,
  getProductEntitlements,
  getProductSubscription,
  scheduleProductBranchDowngrade,
  type DowngradeBranchCandidate,
  type OrganizationProductSummary,
  type PendingBranchDowngradeRecord,
  type ProductEntitlementSnapshot,
} from "@/src/billing/entitlements";
import {
  PLAN_CATALOG,
  PLAN_CATALOG_LIST,
  classifyPlanChange,
  getBillingMonthKey,
  isLoyaltyPlanCode,
  isOperationalSubscriptionStatus,
  listPlansForProduct,
  resolveBackendStripePrice,
  type BillingInterval,
  type BillingPlanCode,
  type PlanCatalogItem,
  type StripeSubscriptionStatus,
} from "@/src/billing/plans";
import {
  listCatalogProducts,
  resolveCatalogProduct,
  type CatalogProductRecord,
  type ProductCode,
} from "@/src/billing/products";
import {
  listOrganizationInvoices,
  type BillingInvoiceItem,
} from "@/src/billing/subscriptions";

const STRIPE_API_BASE = "https://api.stripe.com/v1";

export const createCheckoutRequestSchema = z
  .object({
    organizationId: uuidSchema.optional(),
    businessId: uuidSchema.optional(),
    productCode: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/)
      .default("loyalty"),
    planCode: z.string().trim().min(2).max(64),
    interval: z.enum(["MONTHLY", "YEARLY"]).default("MONTHLY"),
  })
  .refine((d) => Boolean(d.organizationId || d.businessId), {
    message: "organizationId (o businessId) es obligatorio.",
  })
  .transform((d) => ({
    organizationId: (d.organizationId ?? d.businessId)!,
    productCode: d.productCode,
    planCode: d.planCode,
    interval: d.interval,
  }));

export const createPortalRequestSchema = z
  .object({
    organizationId: uuidSchema.optional(),
    businessId: uuidSchema.optional(),
  })
  .refine((d) => Boolean(d.organizationId || d.businessId), {
    message: "organizationId (o businessId) es obligatorio.",
  })
  .transform((d) => ({
    organizationId: (d.organizationId ?? d.businessId)!,
  }));

export const changePlanRequestSchema = z
  .object({
    organizationId: uuidSchema.optional(),
    businessId: uuidSchema.optional(),
    productCode: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/)
      .default("loyalty"),
    planCode: z.string().trim().min(2).max(64),
    interval: z.enum(["MONTHLY", "YEARLY"]).default("MONTHLY"),
  })
  .refine((d) => Boolean(d.organizationId || d.businessId), {
    message: "organizationId (o businessId) es obligatorio.",
  })
  .transform((d) => ({
    organizationId: (d.organizationId ?? d.businessId)!,
    productCode: d.productCode,
    planCode: d.planCode,
    interval: d.interval,
  }));

export interface PendingPlanChangeRecord {
  targetPlanCode: string;
  targetPlanName: string;
  targetInterval: BillingInterval;
  effectiveAt: string;
  scheduleId: string | null;
  requestedAt: string;
}

export interface PlanChangePolicySnapshot {
  canDowngradeThisMonth: boolean;
  reason: string | null;
  lastDowngradeAt: string | null;
  lastUpgradeAt: string | null;
}

export interface ChangePlanResult {
  changeType: "UPGRADE" | "DOWNGRADE";
  appliedImmediately: boolean;
  effectiveAt: string;
  planCode: string;
  planName: string;
  interval: BillingInterval;
  message: string;
  pendingPlanChange: PendingPlanChangeRecord | null;
}

export type { BillingInvoiceItem };

export interface BillingOverviewPayload {
  stripeConfigured: boolean;
  stripeMissingCount: number;
  /** Active product catalog available for subscription (MVP: Pulso Loyalty) */
  products: CatalogProductRecord[];
  /** Multi-product subscription list for the organization */
  subscriptions: OrganizationProductSummary[];
  /** Available plans for the selected product (MVP default: Pulso Loyalty) */
  plans: Array<PlanCatalogItem & { monthlyPriceReady: boolean; yearlyPriceReady: boolean }>;
  /** Primary product entitlement snapshot (MVP default: Pulso Loyalty) */
  entitlements: ProductEntitlementSnapshot;
  /** Pending scheduled branch downgrade (if any) for the selected product */
  pendingDowngrade: PendingBranchDowngradeRecord | null;
  /** Pending scheduled plan change at end of current period (if any) */
  pendingPlanChange: PendingPlanChangeRecord | null;
  /** Enforced monthly downgrade policy state for the active subscription */
  planChangePolicy: PlanChangePolicySnapshot;
  /** Currently enabled branches eligible for retention selection during downgrade */
  enabledProductBranches: DowngradeBranchCandidate[];
  hasBillingCustomer: boolean;
  /** True only when the active product subscription has a real Stripe subscription ID (`sub_...`) */
  hasLinkedStripeSubscription: boolean;
  /** Centralized invoice history across all products */
  invoices: BillingInvoiceItem[];
}

export function isLinkedStripeSubscriptionId(raw: unknown): boolean {
  return typeof raw === "string" && /^sub_[A-Za-z0-9]+/.test(raw.trim());
}

function pickBestSubscriptionRowForProduct(
  rows: Array<Record<string, unknown>>
): Record<string, unknown> | null {
  if (rows.length === 0) return null;
  return (
    rows.find((r) => r.status === "active" || r.status === "trialing") ?? rows[0]
  );
}

export interface ReconcileBillingResult {
  organizationId: string;
  stripeCustomerId: string | null;
  syncedSubscriptions: number;
  syncedInvoices: number;
  syncedAt: string;
}

async function callStripeApi<T>(params: {
  secretKey: string;
  method: "GET" | "POST";
  path: string;
  form?: Record<string, string>;
  idempotencyKey?: string;
  correlationId: string;
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.secretKey}`,
  };

  let body: string | undefined;
  if (params.method === "POST") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(params.form ?? {}).toString();
    if (params.idempotencyKey) {
      headers["Idempotency-Key"] = params.idempotencyKey;
    }
  }

  const response = await fetchImpl(`${STRIPE_API_BASE}${params.path}`, {
    method: params.method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    error?: { message?: string; code?: string };
  } & T;

  if (!response.ok) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      status: 502,
      message:
        payload.error?.message ||
        `Stripe rechazó la operación (${response.status}).`,
      correlationId: params.correlationId,
    });
  }

  return payload;
}

/**
 * Guarantees ONE shared Stripe Customer per Pulso organization across all products.
 */
async function getOrCreateStripeCustomer(params: {
  adminClient: InsForgeClient;
  secretKey: string;
  organizationId: string;
  actorEmail: string | null;
  correlationId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; stripeCustomerId: string }> {
  const existing = await params.adminClient.database
    .from("billing_customers")
    .select("id, stripe_customer_id")
    .eq("business_id", params.organizationId)
    .maybeSingle();

  if (existing.data?.stripe_customer_id) {
    return {
      id: String(existing.data.id),
      stripeCustomerId: String(existing.data.stripe_customer_id),
    };
  }

  const orgResp = await params.adminClient.database
    .from("businesses")
    .select("name, email")
    .eq("id", params.organizationId)
    .single();

  const orgName = String(orgResp.data?.name ?? "Organización Pulso");
  const email = (orgResp.data?.email as string | null) ?? params.actorEmail ?? "";

  const stripeCustomer = await callStripeApi<{ id: string }>({
    secretKey: params.secretKey,
    method: "POST",
    path: "/customers",
    form: {
      name: orgName,
      ...(email ? { email } : {}),
      "metadata[organization_id]": params.organizationId,
      "metadata[business_id]": params.organizationId,
    },
    idempotencyKey: `pulso-cust-${params.organizationId}`,
    correlationId: params.correlationId,
    fetchImpl: params.fetchImpl,
  });

  const ins = await params.adminClient.database
    .from("billing_customers")
    .insert([
      {
        business_id: params.organizationId,
        stripe_customer_id: stripeCustomer.id,
        email: email || null,
      },
    ])
    .select("id, stripe_customer_id")
    .single();

  return {
    id: String(ins.data?.id ?? stripeCustomer.id),
    stripeCustomerId: stripeCustomer.id,
  };
}

/**
 * Creates a centralized Stripe Checkout Session for a specific `(organizationId, productCode, planCode, interval)`.
 * - Resolves Stripe Price ID strictly server-side (never accepts prices/amounts from frontend).
 * - Prevents duplicate active subscriptions for the SAME product while allowing multiple distinct products
 *   to share the organization's single Stripe Customer.
 */
export async function createBillingCheckoutSession(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  actorEmail: string | null;
  input: unknown;
  env?: Record<string, string | undefined>;
  correlationId?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ checkoutUrl: string; sessionId: string; productCode: ProductCode }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const env = params.env ?? process.env;
  const parsed = createCheckoutRequestSchema.parse(params.input);

  // Verify organization permission (OWNER has `billing.manage`; ADMIN can initiate checkout via `billing.view` if allowed,
  // while Portal remains strictly `billing.manage`/OWNER).
  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: parsed.organizationId,
    permissionKey: "billing.view",
    productCode: parsed.productCode,
    correlationId,
  });

  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: parsed.productCode,
    correlationId,
  });

  if (product.status !== "active") {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message: `El producto ${product.name} no está disponible para contratación.`,
      correlationId,
    });
  }

  // Prevent duplicate active subscriptions FOR THE SAME PRODUCT (different products CAN coexist)
  const existingProductSub = await getProductSubscription({
    adminClient: params.adminClient,
    organizationId: parsed.organizationId,
    productCode: product.code,
    correlationId,
  });

  if (existingProductSub && isOperationalSubscriptionStatus(existingProductSub.status)) {
    throw new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message: `Ya cuentas con una suscripción activa para ${product.name}. Usa el Portal de Facturación de Stripe para cambiar de plan o administrar tu cobro.`,
      correlationId,
      details: {
        productCode: product.code,
        subscriptionId: existingProductSub.id,
      },
    });
  }

  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message:
        "Stripe aún no está configurado en el servidor. Configura STRIPE_SECRET_KEY y los Price IDs.",
      correlationId,
    });
  }

  // Strictly resolve Stripe Price ID from `public.billing_prices.stripe_price_id` (no silent env fallback)
  const resolvedPrice = await resolveBackendStripePrice({
    adminClient: params.adminClient,
    productId: product.id,
    productCode: product.code,
    planCode: parsed.planCode as BillingPlanCode,
    interval: parsed.interval as BillingInterval,
  });

  if (!resolvedPrice.stripePriceId) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: `Este plan todavía no está disponible para pago (${parsed.planCode}, ${parsed.interval}). Intenta de nuevo más tarde.`,
      correlationId,
    });
  }

  const appUrl = getPulsoAppEnv(env).appUrl;
  const successUrl = `${appUrl}/dashboard?billing=success&product=${encodeURIComponent(product.code)}`;
  const cancelUrl = `${appUrl}/dashboard?billing=cancelled&product=${encodeURIComponent(product.code)}`;

  const customer = await getOrCreateStripeCustomer({
    adminClient: params.adminClient,
    secretKey,
    organizationId: parsed.organizationId,
    actorEmail: params.actorEmail,
    correlationId,
    fetchImpl: params.fetchImpl,
  });

  const session = await callStripeApi<{ id: string; url: string }>({
    secretKey,
    method: "POST",
    path: "/checkout/sessions",
    form: {
      mode: "subscription",
      customer: customer.stripeCustomerId,
      "line_items[0][price]": resolvedPrice.stripePriceId,
      "line_items[0][quantity]": "1",
      success_url: successUrl,
      cancel_url: cancelUrl,
      allow_promotion_codes: "true",
      "metadata[organization_id]": parsed.organizationId,
      "metadata[business_id]": parsed.organizationId,
      "metadata[product_id]": product.id,
      "metadata[product_code]": product.code,
      "metadata[plan_code]": parsed.planCode,
      "metadata[billing_interval]": parsed.interval,
      "subscription_data[metadata][organization_id]": parsed.organizationId,
      "subscription_data[metadata][business_id]": parsed.organizationId,
      "subscription_data[metadata][product_id]": product.id,
      "subscription_data[metadata][product_code]": product.code,
      "subscription_data[metadata][plan_code]": parsed.planCode,
      "subscription_data[metadata][billing_interval]": parsed.interval,
    },
    idempotencyKey: `pulso-chk-${parsed.organizationId}-${product.code}-${parsed.planCode}-${parsed.interval}-${correlationId}`,
    correlationId,
    fetchImpl: params.fetchImpl,
  });

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId: parsed.organizationId,
    productId: product.id,
    actorUserId: params.actorUserId,
    action: "billing.checkout_created",
    resourceType: "checkout_session",
    resourceId: session.id,
    correlationId,
    metadata: {
      product_code: product.code,
      plan_code: parsed.planCode,
      interval: parsed.interval,
    },
  });

  return {
    checkoutUrl: session.url,
    sessionId: session.id,
    productCode: product.code,
  };
}

/**
 * Opens Stripe Customer Portal for the organization's shared Stripe Customer.
 * Strictly requires `billing.manage` permission (OWNER by default).
 */
export async function createBillingPortalSession(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  env?: Record<string, string | undefined>;
  correlationId?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ portalUrl: string }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const env = params.env ?? process.env;
  const parsed = createPortalRequestSchema.parse(params.input);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: parsed.organizationId,
    permissionKey: "billing.manage",
    correlationId,
  });

  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: "Stripe no está configurado en el servidor.",
      correlationId,
    });
  }

  // Strictly lookup stripe_customer_id by organizationId (NEVER accept customerId from browser)
  const customerResp = await params.adminClient.database
    .from("billing_customers")
    .select("stripe_customer_id")
    .eq("business_id", parsed.organizationId)
    .maybeSingle();

  const stripeCustomerId = customerResp.data?.stripe_customer_id as string | undefined;
  if (!stripeCustomerId) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message:
        "Esta organización todavía no tiene una cuenta de facturación en Stripe. Elige un plan primero.",
      correlationId,
    });
  }

  const returnUrl = `${getPulsoAppEnv(env).appUrl}/dashboard`;
  const portalConfigurationId = env.STRIPE_PORTAL_CONFIGURATION_ID?.trim();

  const portal = await callStripeApi<{ url: string }>({
    secretKey,
    method: "POST",
    path: "/billing_portal/sessions",
    form: {
      customer: stripeCustomerId,
      return_url: returnUrl,
      ...(portalConfigurationId ? { configuration: portalConfigurationId } : {}),
    },
    correlationId,
    fetchImpl: params.fetchImpl,
  });

  return { portalUrl: portal.url };
}

function readPendingPlanChangeFromMetadata(
  metadata: Record<string, unknown> | null | undefined
): PendingPlanChangeRecord | null {
  const raw = metadata?.pending_plan_change;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.targetPlanCode !== "string" || typeof obj.effectiveAt !== "string") {
    return null;
  }
  return {
    targetPlanCode: obj.targetPlanCode,
    targetPlanName:
      typeof obj.targetPlanName === "string"
        ? obj.targetPlanName
        : obj.targetPlanCode,
    targetInterval: obj.targetInterval === "YEARLY" ? "YEARLY" : "MONTHLY",
    effectiveAt: obj.effectiveAt,
    scheduleId: typeof obj.scheduleId === "string" ? obj.scheduleId : null,
    requestedAt:
      typeof obj.requestedAt === "string" ? obj.requestedAt : obj.effectiveAt,
  };
}

function evaluatePlanChangePolicy(
  metadata: Record<string, unknown> | null | undefined,
  now = new Date()
): PlanChangePolicySnapshot {
  const currentMonth = getBillingMonthKey(now);
  const lastDowngradeAt =
    typeof metadata?.last_downgrade_at === "string" ? metadata.last_downgrade_at : null;
  const lastDowngradeMonth =
    typeof metadata?.last_downgrade_month === "string"
      ? metadata.last_downgrade_month
      : lastDowngradeAt
        ? getBillingMonthKey(new Date(lastDowngradeAt))
        : null;
  const lastUpgradeAt =
    typeof metadata?.last_upgrade_at === "string" ? metadata.last_upgrade_at : null;
  const lastUpgradeMonth =
    typeof metadata?.last_upgrade_month === "string"
      ? metadata.last_upgrade_month
      : lastUpgradeAt
        ? getBillingMonthKey(new Date(lastUpgradeAt))
        : null;

  if (lastDowngradeMonth === currentMonth) {
    return {
      canDowngradeThisMonth: false,
      reason:
        "Solo puedes realizar un cambio a un plan inferior una vez por mes. Podrás solicitar otro cambio el próximo mes.",
      lastDowngradeAt,
      lastUpgradeAt,
    };
  }

  if (lastUpgradeMonth === currentMonth) {
    return {
      canDowngradeThisMonth: false,
      reason:
        "No puedes regresar a un plan inferior durante el mismo mes en que mejoraste tu plan.",
      lastDowngradeAt,
      lastUpgradeAt,
    };
  }

  return {
    canDowngradeThisMonth: true,
    reason: null,
    lastDowngradeAt,
    lastUpgradeAt,
  };
}

/**
 * In-app subscription plan change (no Stripe Portal redirect required):
 * 1. Upgrade (inferior -> superior, or MONTHLY -> YEARLY): immediate, `proration_behavior: "none"` (invoiced at renewal).
 * 2. Downgrade (superior -> inferior, or YEARLY -> MONTHLY): scheduled at end of current period via Stripe Subscription Schedules, `proration_behavior: "none"`.
 * 3. Only one downgrade allowed per calendar month, and you cannot downgrade in the same month after upgrading.
 * 4. Invoices always apply on renewal (`proration_behavior: "none"`).
 */
export async function changeOrganizationSubscriptionPlan(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  env?: Record<string, string | undefined>;
  now?: Date;
  correlationId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ChangePlanResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const env = params.env ?? process.env;
  const now = params.now ?? new Date();
  const parsed = changePlanRequestSchema.parse(params.input);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: parsed.organizationId,
    permissionKey: "billing.manage",
    productCode: parsed.productCode,
    correlationId,
  });

  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: "Stripe no está configurado en el servidor.",
      correlationId,
    });
  }

  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode: parsed.productCode,
    correlationId,
  });

  // Query `subscriptions` WITHOUT embedding `billing_plans(...)` because `subscriptions`
  // holds two FKs to `billing_plans` (`subscriptions_plan_id_fkey` and
  // `fk_subscriptions_product_plan`), which causes PostgREST PGRST201 ambiguity.
  // Also query a list ordered by `updated_at DESC` so historical canceled rows for the
  // same `(business_id, product_id)` never trigger `.maybeSingle()` PGRST116 errors.
  const subResp = await params.adminClient.database
    .from("subscriptions")
    .select(
      "id, business_id, product_id, plan_id, price_id, stripe_subscription_id, stripe_price_id, status, billing_interval, current_period_start, current_period_end, metadata, updated_at"
    )
    .eq("business_id", parsed.organizationId)
    .eq("product_id", product.id)
    .order("updated_at", { ascending: false })
    .limit(20);

  if (subResp.error) {
    throw normalizeInsForgeError(
      subResp.error,
      "No fue posible consultar tu suscripción actual. Intenta de nuevo.",
      correlationId
    );
  }

  const subRows = Array.isArray(subResp.data)
    ? (subResp.data as Array<Record<string, unknown>>)
    : [];
  const subRow = pickBestSubscriptionRowForProduct(subRows);
  if (!subRow || !subRow.id) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message:
        "No tienes una suscripción activa para este producto. Selecciona un plan para comenzar.",
      correlationId,
    });
  }

  const subStatus = String(subRow.status ?? "") as StripeSubscriptionStatus;
  if (!isOperationalSubscriptionStatus(subStatus)) {
    throw new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message:
        "Tu suscripción actual no está activa. Regulariza tu pago antes de cambiar de plan.",
      correlationId,
    });
  }

  const stripeSubId =
    typeof subRow.stripe_subscription_id === "string"
      ? subRow.stripe_subscription_id.trim()
      : "";
  if (!isLinkedStripeSubscriptionId(stripeSubId)) {
    throw new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message:
        "Tu plan actual está asignado sin una suscripción vinculada en Stripe y no admite cambios automáticos desde este panel.",
      correlationId,
    });
  }

  // Resolve current plan separately (avoids PostgREST PGRST201 ambiguous embed)
  const currentPlanResp = subRow.plan_id
    ? await params.adminClient.database
        .from("billing_plans")
        .select("id, code, name")
        .eq("id", String(subRow.plan_id))
        .maybeSingle()
    : { data: null, error: null };

  if (currentPlanResp.error) {
    throw normalizeInsForgeError(
      currentPlanResp.error,
      "No fue posible verificar el plan actual de tu suscripción.",
      correlationId
    );
  }

  const joinedPlan = currentPlanResp.data as { code?: string; name?: string } | null;
  const currentPlanCode = String(joinedPlan?.code ?? "ESSENTIAL").toUpperCase();
  const currentInterval: BillingInterval =
    subRow.billing_interval === "YEARLY" ? "YEARLY" : "MONTHLY";
  const targetPlanCode = parsed.planCode.trim().toUpperCase();
  const targetInterval: BillingInterval = parsed.interval;
  const currentMetadata =
    subRow.metadata && typeof subRow.metadata === "object"
      ? (subRow.metadata as Record<string, unknown>)
      : {};

  const changeKind = classifyPlanChange({
    currentPlanCode,
    currentInterval,
    targetPlanCode,
    targetInterval,
  });

  if (changeKind === "NO_CHANGE") {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "Ya cuentas con este plan y periodo de facturación activos.",
      correlationId,
    });
  }

  // Rule 3: enforce monthly downgrade restriction before touching Stripe
  if (changeKind === "DOWNGRADE") {
    const policy = evaluatePlanChangePolicy(currentMetadata, now);
    if (!policy.canDowngradeThisMonth) {
      throw new PulsoBackendError({
        code: "CONFLICT",
        status: 409,
        message:
          policy.reason ??
          "Solo puedes realizar un cambio a un plan inferior una vez por mes.",
        correlationId,
      });
    }
  }

  // Resolve target plan & Stripe price strictly from PostgreSQL
  const resolvedPrice = await resolveBackendStripePrice({
    adminClient: params.adminClient,
    productId: product.id,
    productCode: product.code,
    planCode: targetPlanCode as BillingPlanCode,
    interval: targetInterval,
  });

  if (!resolvedPrice.stripePriceId || !resolvedPrice.planId) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: `Este plan todavía no está disponible para pago (${targetPlanCode}, ${targetInterval}). Intenta de nuevo más tarde.`,
      correlationId,
    });
  }

  const targetPlanMeta = isLoyaltyPlanCode(targetPlanCode)
    ? PLAN_CATALOG[targetPlanCode]
    : null;
  const targetPlanName = targetPlanMeta?.name ?? targetPlanCode;
  const currentPlanMeta = isLoyaltyPlanCode(currentPlanCode)
    ? PLAN_CATALOG[currentPlanCode]
    : null;
  const currentMaxBranches = currentPlanMeta?.maxBranches ?? 1;
  const targetMaxBranches = targetPlanMeta?.maxBranches ?? 1;

  // Fetch live Stripe subscription to get item ID, schedule, and period boundaries
  const stripeSub = await callStripeApi<{
    id: string;
    schedule?: string | { id?: string } | null;
    current_period_start?: number;
    current_period_end?: number;
    items?: {
      data?: Array<{
        id: string;
        current_period_start?: number;
        current_period_end?: number;
        price?: { id?: string };
      }>;
    };
  }>({
    secretKey,
    method: "GET",
    path: `/subscriptions/${encodeURIComponent(stripeSubId)}`,
    correlationId,
    fetchImpl: params.fetchImpl,
  });

  const firstItem = stripeSub.items?.data?.[0];
  if (!firstItem?.id) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      status: 502,
      message: "Stripe no devolvió el elemento actual de la suscripción.",
      correlationId,
    });
  }

  const existingScheduleId =
    typeof stripeSub.schedule === "string"
      ? stripeSub.schedule
      : stripeSub.schedule?.id ?? null;

  const nowIso = now.toISOString();
  const currentMonthKey = getBillingMonthKey(now);

  if (changeKind === "UPGRADE") {
    // Release any previously scheduled downgrade before upgrading immediately
    if (existingScheduleId) {
      await callStripeApi({
        secretKey,
        method: "POST",
        path: `/subscription_schedules/${encodeURIComponent(existingScheduleId)}/release`,
        form: {},
        correlationId,
        fetchImpl: params.fetchImpl,
      });
    }

    // Rule 1 & Rule 4: immediate upgrade, no prorated invoice today (billed at renewal)
    await callStripeApi({
      secretKey,
      method: "POST",
      path: `/subscriptions/${encodeURIComponent(stripeSubId)}`,
      form: {
        "items[0][id]": firstItem.id,
        "items[0][price]": resolvedPrice.stripePriceId,
        proration_behavior: "none",
        "metadata[organization_id]": parsed.organizationId,
        "metadata[business_id]": parsed.organizationId,
        "metadata[product_id]": product.id,
        "metadata[product_code]": product.code,
        "metadata[plan_code]": targetPlanCode,
        "metadata[billing_interval]": targetInterval,
      },
      idempotencyKey: `pulso-upg-${stripeSubId}-${targetPlanCode}-${targetInterval}-${correlationId}`,
      correlationId,
      fetchImpl: params.fetchImpl,
    });

    const nextMetadata: Record<string, unknown> = {
      ...currentMetadata,
      plan_code: targetPlanCode,
      billing_interval: targetInterval,
      last_upgrade_at: nowIso,
      last_upgrade_month: currentMonthKey,
    };
    delete nextMetadata.pending_plan_change;

    await params.adminClient.database
      .from("subscriptions")
      .update({
        plan_id: resolvedPrice.planId,
        price_id: resolvedPrice.priceId,
        stripe_price_id: resolvedPrice.stripePriceId,
        billing_interval: targetInterval,
        last_synced_at: nowIso,
        metadata: nextMetadata,
      })
      .eq("id", String(subRow.id));

    // Cancel any pending branch downgrade since the org upgraded
    await params.adminClient.database
      .from("subscription_branch_downgrades")
      .update({ status: "CANCELLED" })
      .eq("business_id", parsed.organizationId)
      .eq("product_id", product.id)
      .eq("status", "PENDING");

    await writeAuditLog({
      adminClient: params.adminClient,
      organizationId: parsed.organizationId,
      productId: product.id,
      actorUserId: params.actorUserId,
      action: "billing.plan_upgraded",
      resourceType: "subscription",
      resourceId: stripeSubId,
      correlationId,
      metadata: {
        from_plan: currentPlanCode,
        to_plan: targetPlanCode,
        from_interval: currentInterval,
        to_interval: targetInterval,
        proration_behavior: "none",
      },
    });

    return {
      changeType: "UPGRADE",
      appliedImmediately: true,
      effectiveAt: nowIso,
      planCode: targetPlanCode,
      planName: targetPlanName,
      interval: targetInterval,
      message: `Tu plan fue actualizado a ${targetPlanName} de inmediato. El nuevo monto se reflejará en tu próxima factura de renovación.`,
      pendingPlanChange: null,
    };
  }

  // Rule 2 & Rule 4: downgrade scheduled at end of current billing period via Stripe Subscription Schedules
  const periodStartUnix =
    stripeSub.current_period_start ??
    firstItem.current_period_start ??
    Math.floor(now.getTime() / 1000);
  const periodEndUnix =
    stripeSub.current_period_end ??
    firstItem.current_period_end ??
    Math.floor(
      new Date(String(subRow.current_period_end ?? nowIso)).getTime() / 1000
    );

  if (!periodEndUnix || periodEndUnix <= periodStartUnix) {
    throw new PulsoBackendError({
      code: "CONFLICT",
      status: 409,
      message:
        "No fue posible determinar la fecha de término del periodo actual para programar el cambio de plan.",
      correlationId,
    });
  }

  const currentStripePriceId =
    firstItem.price?.id ?? (subRow.stripe_price_id as string | null) ?? null;
  if (!currentStripePriceId) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      status: 502,
      message: "No se pudo identificar el precio actual de la suscripción en Stripe.",
      correlationId,
    });
  }

  let scheduleId = existingScheduleId;
  if (!scheduleId) {
    const createdSchedule = await callStripeApi<{ id: string }>({
      secretKey,
      method: "POST",
      path: "/subscription_schedules",
      form: {
        from_subscription: stripeSubId,
      },
      idempotencyKey: `pulso-sched-create-${stripeSubId}-${correlationId}`,
      correlationId,
      fetchImpl: params.fetchImpl,
    });
    scheduleId = createdSchedule.id;
  }

  await callStripeApi({
    secretKey,
    method: "POST",
    path: `/subscription_schedules/${encodeURIComponent(scheduleId)}`,
    form: {
      end_behavior: "release",
      "phases[0][start_date]": String(periodStartUnix),
      "phases[0][end_date]": String(periodEndUnix),
      "phases[0][items][0][price]": currentStripePriceId,
      "phases[0][items][0][quantity]": "1",
      "phases[0][proration_behavior]": "none",
      "phases[1][items][0][price]": resolvedPrice.stripePriceId,
      "phases[1][items][0][quantity]": "1",
      "phases[1][iterations]": "1",
      "phases[1][proration_behavior]": "none",
      "phases[1][metadata][organization_id]": parsed.organizationId,
      "phases[1][metadata][business_id]": parsed.organizationId,
      "phases[1][metadata][product_id]": product.id,
      "phases[1][metadata][product_code]": product.code,
      "phases[1][metadata][plan_code]": targetPlanCode,
      "phases[1][metadata][billing_interval]": targetInterval,
    },
    idempotencyKey: `pulso-sched-upd-${scheduleId}-${targetPlanCode}-${targetInterval}-${correlationId}`,
    correlationId,
    fetchImpl: params.fetchImpl,
  });

  const effectiveAtIso = new Date(periodEndUnix * 1000).toISOString();
  const pendingPlanChange: PendingPlanChangeRecord = {
    targetPlanCode,
    targetPlanName,
    targetInterval,
    effectiveAt: effectiveAtIso,
    scheduleId,
    requestedAt: nowIso,
  };

  const nextMetadata: Record<string, unknown> = {
    ...currentMetadata,
    last_downgrade_at: nowIso,
    last_downgrade_month: currentMonthKey,
    pending_plan_change: pendingPlanChange,
  };

  await params.adminClient.database
    .from("subscriptions")
    .update({
      last_synced_at: nowIso,
      metadata: nextMetadata,
    })
    .eq("id", String(subRow.id));

  if (targetMaxBranches < currentMaxBranches) {
    await scheduleProductBranchDowngrade({
      adminClient: params.adminClient,
      organizationId: parsed.organizationId,
      productCode: product.code,
      subscriptionId: String(subRow.id),
      currentPlanId: String(subRow.plan_id),
      targetPlanId: resolvedPrice.planId,
      targetMaxBranches,
      effectiveAt: effectiveAtIso,
      actorUserId: params.actorUserId,
      correlationId,
    });
  }

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId: parsed.organizationId,
    productId: product.id,
    actorUserId: params.actorUserId,
    action: "billing.plan_downgrade_scheduled",
    resourceType: "subscription",
    resourceId: stripeSubId,
    correlationId,
    metadata: {
      from_plan: currentPlanCode,
      to_plan: targetPlanCode,
      from_interval: currentInterval,
      to_interval: targetInterval,
      effective_at: effectiveAtIso,
      schedule_id: scheduleId,
      proration_behavior: "none",
    },
  });

  return {
    changeType: "DOWNGRADE",
    appliedImmediately: false,
    effectiveAt: effectiveAtIso,
    planCode: targetPlanCode,
    planName: targetPlanName,
    interval: targetInterval,
    message: `Cambio programado a ${targetPlanName} para el término de tu periodo actual. Tu plan y límites actuales siguen activos hasta entonces, y la nueva tarifa aplicará al renovar.`,
    pendingPlanChange,
  };
}

/**
 * Reconciles an organization's Stripe subscriptions and invoices back into PostgreSQL.
 * Protected by strict OWNER (`billing.manage`) OR internal administrative secret authorization (§2).
 */
export async function reconcileOrganizationBilling(params: {
  adminClient: InsForgeClient;
  actorUserId?: string | null;
  internalAuthorized?: boolean;
  organizationId: string;
  env?: Record<string, string | undefined>;
  correlationId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ReconcileBillingResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const env = params.env ?? process.env;
  const organizationId = uuidSchema.parse(params.organizationId);

  if (!params.internalAuthorized) {
    if (!params.actorUserId) {
      throw new PulsoBackendError({
        code: "UNAUTHORIZED",
        status: 401,
        message: "Se requiere autorización administrativa (OWNER) o secreta interna para reconciliar facturación.",
        correlationId,
      });
    }
    await requirePermission({
      adminClient: params.adminClient,
      userId: params.actorUserId,
      organizationId,
      permissionKey: "billing.manage",
      correlationId,
    });
  }

  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: "Stripe no está configurado en el servidor.",
      correlationId,
    });
  }

  const syncedAt = new Date().toISOString();
  const customerResp = await params.adminClient.database
    .from("billing_customers")
    .select("id, stripe_customer_id")
    .eq("business_id", organizationId)
    .maybeSingle();

  if (!customerResp.data?.stripe_customer_id) {
    return {
      organizationId,
      stripeCustomerId: null,
      syncedSubscriptions: 0,
      syncedInvoices: 0,
      syncedAt,
    };
  }

  const billingCustomerId = String(customerResp.data.id);
  const stripeCustomerId = String(customerResp.data.stripe_customer_id);

  const [subsList, invList] = await Promise.all([
    callStripeApi<{ data: Array<Record<string, unknown>> }>({
      secretKey,
      method: "GET",
      path: `/subscriptions?customer=${encodeURIComponent(stripeCustomerId)}&status=all&limit=25`,
      correlationId,
      fetchImpl: params.fetchImpl,
    }),
    callStripeApi<{ data: Array<Record<string, unknown>> }>({
      secretKey,
      method: "GET",
      path: `/invoices?customer=${encodeURIComponent(stripeCustomerId)}&limit=25`,
      correlationId,
      fetchImpl: params.fetchImpl,
    }),
  ]);

  const ACTIVE_LOCKED_STATUSES = new Set([
    "incomplete",
    "trialing",
    "active",
    "past_due",
    "unpaid",
    "paused",
  ]);

  // Sort newest-first so if Stripe Test Mode contains multiple active subscriptions
  // for the same (business_id, product_id), the newest one wins cleanly without hitting
  // `uq_subscriptions_active_per_product`.
  const sortedSubs = [...(subsList.data ?? [])].sort(
    (a, b) => Number(b.created ?? 0) - Number(a.created ?? 0)
  );
  const syncedActiveProducts = new Set<string>();

  let syncedSubscriptions = 0;
  for (const sub of sortedSubs) {
    const stripeSubId = String(sub.id ?? "");
    if (!stripeSubId) continue;

    const items = sub.items as { data?: Array<Record<string, unknown>> } | undefined;
    const firstItem = items?.data?.[0];
    const priceObj = firstItem?.price as Record<string, unknown> | undefined;
    const stripePriceId = typeof priceObj?.id === "string" ? priceObj.id : null;
    const recurring = priceObj?.recurring as { interval?: string } | undefined;
    const interval: BillingInterval =
      recurring?.interval === "year" ? "YEARLY" : "MONTHLY";
    const metadata = (sub.metadata as Record<string, string> | undefined) ?? {};

    // Resolve product + plan via DB prices first, then metadata
    let productId: string | null = null;
    let planId: string | null = null;
    let priceId: string | null = null;

    if (stripePriceId) {
      const dbPrice = await params.adminClient.database
        .from("billing_prices")
        .select("id, plan_id, billing_plans(product_id)")
        .eq("stripe_price_id", stripePriceId)
        .maybeSingle();
      if (dbPrice.data?.plan_id) {
        priceId = String(dbPrice.data.id);
        planId = String(dbPrice.data.plan_id);
        const bp = dbPrice.data.billing_plans as { product_id?: string } | null;
        productId = bp?.product_id ? String(bp.product_id) : null;
      }
    }

    if (!productId || !planId) {
      const prodCode = metadata.product_code ?? "loyalty";
      const prod = await resolveCatalogProduct({
        adminClient: params.adminClient,
        productCode: prodCode,
        correlationId,
      });
      productId = prod.id;
      if (metadata.plan_code) {
        const bpResp = await params.adminClient.database
          .from("billing_plans")
          .select("id")
          .eq("product_id", prod.id)
          .eq("code", metadata.plan_code)
          .maybeSingle();
        if (bpResp.data?.id) planId = String(bpResp.data.id);
      }
    }

    if (!productId || !planId) continue;

    const subStatus = String(sub.status ?? "canceled") as StripeSubscriptionStatus;
    const isLockedStatus = ACTIVE_LOCKED_STATUSES.has(subStatus);
    if (isLockedStatus && syncedActiveProducts.has(productId)) {
      continue;
    }

    const existingSub = await params.adminClient.database
      .from("subscriptions")
      .select("id")
      .eq("stripe_subscription_id", stripeSubId)
      .maybeSingle();

    const toIso = (val: unknown) =>
      typeof val === "number" && Number.isFinite(val) && val > 0
        ? new Date(val * 1000).toISOString()
        : null;

    const fields = {
      business_id: organizationId,
      product_id: productId,
      billing_customer_id: billingCustomerId,
      plan_id: planId,
      price_id: priceId,
      stripe_subscription_id: stripeSubId,
      stripe_price_id: stripePriceId,
      status: subStatus,
      billing_interval: interval,
      current_period_start: toIso(sub.current_period_start ?? firstItem?.current_period_start),
      current_period_end: toIso(sub.current_period_end ?? firstItem?.current_period_end),
      cancel_at_period_end: Boolean(sub.cancel_at_period_end),
      canceled_at: toIso(sub.canceled_at),
      trial_end: toIso(sub.trial_end),
      last_synced_at: syncedAt,
      metadata,
    };

    if (existingSub.data?.id) {
      await params.adminClient.database
        .from("subscriptions")
        .update(fields)
        .eq("id", existingSub.data.id);
    } else {
      const insRes = await params.adminClient.database
        .from("subscriptions")
        .insert([fields]);
      if (insRes.error) continue;
    }
    if (isLockedStatus) {
      syncedActiveProducts.add(productId);
    }
    syncedSubscriptions += 1;
  }

  let syncedInvoices = 0;
  for (const inv of invList.data ?? []) {
    const stripeInvoiceId = String(inv.id ?? "");
    if (!stripeInvoiceId) continue;
    const parentDetails = inv.parent as
      | { subscription_details?: { subscription?: unknown } }
      | undefined;
    const stripeSubId =
      typeof inv.subscription === "string"
        ? inv.subscription
        : typeof parentDetails?.subscription_details?.subscription === "string"
          ? parentDetails.subscription_details.subscription
          : null;

    const subResp = stripeSubId
      ? await params.adminClient.database
          .from("subscriptions")
          .select("id, product_id")
          .eq("stripe_subscription_id", stripeSubId)
          .maybeSingle()
      : { data: null };

    const toIso = (val: unknown) =>
      typeof val === "number" && Number.isFinite(val) && val > 0
        ? new Date(val * 1000).toISOString()
        : null;

    const fields = {
      business_id: organizationId,
      product_id: subResp.data?.product_id ? String(subResp.data.product_id) : null,
      subscription_id: subResp.data?.id ? String(subResp.data.id) : null,
      stripe_invoice_id: stripeInvoiceId,
      invoice_number: typeof inv.number === "string" ? inv.number : null,
      status: String(inv.status ?? "open"),
      amount_due_minor: Number(inv.amount_due ?? 0),
      amount_paid_minor: Number(inv.amount_paid ?? 0),
      currency: String(inv.currency ?? "mxn").toUpperCase().slice(0, 3),
      hosted_invoice_url:
        typeof inv.hosted_invoice_url === "string" ? inv.hosted_invoice_url : null,
      invoice_pdf_url:
        typeof inv.invoice_pdf === "string" ? inv.invoice_pdf : null,
      period_start: toIso(inv.period_start),
      period_end: toIso(inv.period_end),
      paid_at: toIso(
        (inv.status_transitions as { paid_at?: number } | undefined)?.paid_at
      ),
    };

    const existingInv = await params.adminClient.database
      .from("billing_invoices")
      .select("id")
      .eq("stripe_invoice_id", stripeInvoiceId)
      .maybeSingle();

    if (existingInv.data?.id) {
      await params.adminClient.database
        .from("billing_invoices")
        .update(fields)
        .eq("id", existingInv.data.id);
    } else {
      await params.adminClient.database.from("billing_invoices").insert([fields]);
    }
    syncedInvoices += 1;
  }

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId,
    actorUserId: params.actorUserId,
    action: "billing.reconciled",
    resourceType: "billing_customer",
    resourceId: stripeCustomerId,
    correlationId,
    metadata: { syncedSubscriptions, syncedInvoices },
  });

  return {
    organizationId,
    stripeCustomerId,
    syncedSubscriptions,
    syncedInvoices,
    syncedAt,
  };
}

/**
 * Loads the centralized Billing Overview for an organization:
 * active products, multi-product subscriptions, primary product entitlements,
 * available plans, and centralized invoice history.
 */
export async function getBillingOverview(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  productCode?: ProductCode;
  env?: Record<string, string | undefined>;
  correlationId?: string;
}): Promise<BillingOverviewPayload> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const env = params.env ?? process.env;
  const organizationId = uuidSchema.parse(params.businessId);
  const targetProductCode = params.productCode ?? "loyalty";

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId,
    permissionKey: "billing.view",
    correlationId,
  });

  const [products, subscriptions, entitlements, customerResp, invoices, downgradeInfo] =
    await Promise.all([
      listCatalogProducts({ adminClient: params.adminClient }),
      getOrganizationProducts({
        adminClient: params.adminClient,
        organizationId,
      }),
      getProductEntitlements({
        adminClient: params.adminClient,
        organizationId,
        productCode: targetProductCode,
        correlationId,
      }),
      params.adminClient.database
        .from("billing_customers")
        .select("id")
        .eq("business_id", organizationId)
        .maybeSingle(),
      listOrganizationInvoices({
        adminClient: params.adminClient,
        organizationId,
        limit: 24,
      }),
      getPendingBranchDowngrade({
        adminClient: params.adminClient,
        organizationId,
        productCode: targetProductCode,
      }),
    ]);

  const targetProduct =
    products.find((p) => p.code === targetProductCode) ?? products[0];
  const dbPlans = targetProduct
    ? await listPlansForProduct({
        adminClient: params.adminClient,
        productId: targetProduct.id,
        productCode: targetProduct.code,
      })
    : [];

  let activeSubMetadata: Record<string, unknown> | null = null;
  let hasLinkedStripeSubscription = false;
  if (targetProduct) {
    const activeSubResp = await params.adminClient.database
      .from("subscriptions")
      .select("id, status, stripe_subscription_id, metadata, updated_at")
      .eq("business_id", organizationId)
      .eq("product_id", targetProduct.id)
      .order("updated_at", { ascending: false })
      .limit(20);
    if (!activeSubResp.error && Array.isArray(activeSubResp.data)) {
      const chosenSub = pickBestSubscriptionRowForProduct(
        activeSubResp.data as Array<Record<string, unknown>>
      );
      if (chosenSub?.metadata && typeof chosenSub.metadata === "object") {
        activeSubMetadata = chosenSub.metadata as Record<string, unknown>;
      }
      hasLinkedStripeSubscription = Boolean(
        chosenSub &&
          isOperationalSubscriptionStatus(
            String(chosenSub.status ?? "") as StripeSubscriptionStatus
          ) &&
          isLinkedStripeSubscriptionId(chosenSub.stripe_subscription_id)
      );
    }
  }

  const pendingPlanChange = readPendingPlanChangeFromMetadata(activeSubMetadata);
  const planChangePolicy = evaluatePlanChangePolicy(activeSubMetadata);

  const dbPlanByCode = new Map(dbPlans.map((p) => [p.code, p]));
  const stripeReadiness = getStripeConfigReadiness(env);

  const plans = PLAN_CATALOG_LIST.map((plan) => {
    const dbPlan = dbPlanByCode.get(plan.code);
    const monthlyPrice = dbPlan?.prices.find((pr) => pr.billingInterval === "MONTHLY");
    const yearlyPrice = dbPlan?.prices.find((pr) => pr.billingInterval === "YEARLY");
    return {
      ...plan,
      monthlyPriceReady: Boolean(monthlyPrice?.stripePriceId),
      yearlyPriceReady: Boolean(yearlyPrice?.stripePriceId),
    };
  });

  const allPricesSyncedInDb = plans.every(
    (p) => p.monthlyPriceReady && p.yearlyPriceReady
  );

  return {
    stripeConfigured: stripeReadiness.webhookReady && allPricesSyncedInDb,
    stripeMissingCount:
      (stripeReadiness.webhookReady ? 0 : 1) +
      plans.reduce(
        (acc, p) => acc + (p.monthlyPriceReady ? 0 : 1) + (p.yearlyPriceReady ? 0 : 1),
        0
      ),
    products,
    subscriptions,
    plans,
    entitlements,
    pendingDowngrade: downgradeInfo.pending,
    pendingPlanChange,
    planChangePolicy,
    enabledProductBranches: downgradeInfo.enabledBranches,
    hasBillingCustomer: Boolean(customerResp.data?.id),
    hasLinkedStripeSubscription,
    invoices,
  };
}
