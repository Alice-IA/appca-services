import type { InsForgeClient } from "@insforge/sdk";
import type { ProductCode } from "@/src/billing/products";

export type LoyaltyPlanCode = "ESSENTIAL" | "GROWTH" | "ENTERPRISE";
/**
 * Plan codes are extensible strings across future products while retaining
 * strict literal autocomplete for Pulso Loyalty MVP plans.
 */
export type BillingPlanCode = LoyaltyPlanCode | (string & {});
export type BillingInterval = "MONTHLY" | "YEARLY";
export type StripeSubscriptionStatus =
  | "incomplete"
  | "incomplete_expired"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "paused";

/**
 * Canonical product-namespaced Loyalty feature keys.
 */
export type CanonicalLoyaltyFeatureKey =
  | "loyalty.cards.create"
  | "loyalty.programs.visits"
  | "loyalty.programs.points"
  | "loyalty.cashback.enabled"
  | "loyalty.tiers.silver_gold"
  | "loyalty.coupons.enabled"
  | "loyalty.referrals.enabled"
  | "loyalty.campaigns.manual"
  | "loyalty.campaigns.monthly_limit"
  | "loyalty.notifications.advanced_custom"
  | "loyalty.branches.max"
  | "loyalty.multi_branch.enabled";

/**
 * Legacy pre-multiproduct feature keys retained as transparent aliases.
 */
export type LegacyLoyaltyFeatureKey =
  | "branches.max"
  | "programs.visits"
  | "programs.points"
  | "programs.cashback"
  | "tiers.silver_gold"
  | "coupons.enabled"
  | "referrals.enabled"
  | "campaigns.manual_monthly_limit"
  | "notifications.advanced_custom"
  | "multi_branch.enabled";

/**
 * Product-agnostic feature key type: future products register `<product>.*`
 * keys in `plan_entitlements` without modifying Billing internals.
 */
export type EntitlementFeatureKey =
  | CanonicalLoyaltyFeatureKey
  | LegacyLoyaltyFeatureKey
  | (string & {});

export interface EntitlementValue {
  enabled: boolean;
  limit: number | null;
  configuration?: Record<string, unknown>;
}

export type EntitlementMap = Record<string, EntitlementValue>;

export interface PlanCatalogItem {
  productCode: ProductCode;
  code: LoyaltyPlanCode;
  name: string;
  description: string;
  recommended: boolean;
  monthlyAmountMinor: number;
  yearlyAmountMinor: number;
  currency: "MXN";
  maxBranches: number;
  manualCampaignsPerMonth: number;
  features: string[];
  entitlements: Record<CanonicalLoyaltyFeatureKey, EntitlementValue>;
}

export interface ProductPlanPriceRecord {
  id: string;
  planId: string;
  stripePriceId: string | null;
  currency: string;
  amountMinor: number;
  billingInterval: BillingInterval;
  status: string;
}

export interface ProductPlanRecord {
  id: string;
  productId: string;
  productCode: ProductCode;
  code: string;
  name: string;
  description: string;
  recommended: boolean;
  status: string;
  prices: ProductPlanPriceRecord[];
  entitlements: EntitlementMap;
}

const LEGACY_TO_CANONICAL_FEATURE_KEY: Record<
  LegacyLoyaltyFeatureKey,
  CanonicalLoyaltyFeatureKey
> = {
  "branches.max": "loyalty.branches.max",
  "programs.visits": "loyalty.programs.visits",
  "programs.points": "loyalty.programs.points",
  "programs.cashback": "loyalty.cashback.enabled",
  "tiers.silver_gold": "loyalty.tiers.silver_gold",
  "coupons.enabled": "loyalty.coupons.enabled",
  "referrals.enabled": "loyalty.referrals.enabled",
  "campaigns.manual_monthly_limit": "loyalty.campaigns.monthly_limit",
  "notifications.advanced_custom": "loyalty.notifications.advanced_custom",
  "multi_branch.enabled": "loyalty.multi_branch.enabled",
};

/**
 * Normalizes legacy unprefixed Loyalty keys into canonical `loyalty.*` keys,
 * while passing any product-namespaced key (including future products) through unchanged.
 */
export function normalizeFeatureKey(key: EntitlementFeatureKey): string {
  if (key in LEGACY_TO_CANONICAL_FEATURE_KEY) {
    return LEGACY_TO_CANONICAL_FEATURE_KEY[key as LegacyLoyaltyFeatureKey];
  }
  return key;
}

/**
 * Canonical MXN commercial catalog for Pulso Loyalty (exclusively bound to `productCode: "loyalty"`).
 */
export const PLAN_CATALOG: Record<LoyaltyPlanCode, PlanCatalogItem> = {
  ESSENTIAL: {
    productCode: "loyalty",
    code: "ESSENTIAL",
    name: "Loyalty Esencial",
    description:
      "Para un local que quiere que los clientes vuelvan más a menudo.",
    recommended: false,
    monthlyAmountMinor: 27900,
    yearlyAmountMinor: 301300,
    currency: "MXN",
    maxBranches: 1,
    manualCampaignsPerMonth: 0,
    features: [
      "Hasta 1 sucursal habilitada en Loyalty",
      "Tarjeta de sellos o de puntos con tu diseño",
      "Avisos automáticos: premio listo, cumpleaños, inactividad y reseña en Google",
      "Todo tu equipo, cada uno con su PIN",
      "Informes y métricas semanales",
      "Aviso por cercanía cuando la plataforma lo permite",
    ],
    entitlements: {
      "loyalty.cards.create": { enabled: true, limit: null },
      "loyalty.branches.max": { enabled: true, limit: 1 },
      "loyalty.programs.visits": { enabled: true, limit: null },
      "loyalty.programs.points": { enabled: true, limit: null },
      "loyalty.cashback.enabled": { enabled: false, limit: null },
      "loyalty.tiers.silver_gold": { enabled: false, limit: null },
      "loyalty.coupons.enabled": { enabled: false, limit: null },
      "loyalty.referrals.enabled": { enabled: false, limit: null },
      "loyalty.campaigns.manual": { enabled: false, limit: null },
      "loyalty.campaigns.monthly_limit": { enabled: false, limit: 0 },
      "loyalty.notifications.advanced_custom": { enabled: false, limit: null },
      "loyalty.multi_branch.enabled": { enabled: false, limit: null },
    },
  },
  GROWTH: {
    productCode: "loyalty",
    code: "GROWTH",
    name: "Loyalty Crecimiento",
    description:
      "Para negocios con más movimiento, tickets altos o hasta 3 locales.",
    recommended: true,
    monthlyAmountMinor: 54900,
    yearlyAmountMinor: 592900,
    currency: "MXN",
    maxBranches: 3,
    manualCampaignsPerMonth: 3,
    features: [
      "Todo lo del plan Loyalty Esencial",
      "Hasta 3 sucursales habilitadas en Loyalty",
      "Sellos, puntos o cashback con niveles Plata y Oro",
      "Personalización avanzada de avisos y regalos",
      "Cupones promocionales con QR y programa de referidos",
      "3 campañas promocionales manuales al mes y propuestas de campañas",
    ],
    entitlements: {
      "loyalty.cards.create": { enabled: true, limit: null },
      "loyalty.branches.max": { enabled: true, limit: 3 },
      "loyalty.programs.visits": { enabled: true, limit: null },
      "loyalty.programs.points": { enabled: true, limit: null },
      "loyalty.cashback.enabled": { enabled: true, limit: null },
      "loyalty.tiers.silver_gold": { enabled: true, limit: null },
      "loyalty.coupons.enabled": { enabled: true, limit: null },
      "loyalty.referrals.enabled": { enabled: true, limit: null },
      "loyalty.campaigns.manual": { enabled: true, limit: null },
      "loyalty.campaigns.monthly_limit": { enabled: true, limit: 3 },
      "loyalty.notifications.advanced_custom": { enabled: true, limit: null },
      "loyalty.multi_branch.enabled": { enabled: true, limit: null },
    },
  },
  ENTERPRISE: {
    productCode: "loyalty",
    code: "ENTERPRISE",
    name: "Loyalty Enterprise",
    description:
      "De 4 hasta 10 locales, con tarjeta común o una por local.",
    recommended: false,
    monthlyAmountMinor: 79900,
    yearlyAmountMinor: 862900,
    currency: "MXN",
    maxBranches: 10,
    manualCampaignsPerMonth: 10,
    features: [
      "Todo lo del plan Loyalty Crecimiento en cada local",
      "Hasta 10 sucursales habilitadas en Loyalty",
      "Tarjeta común o una tarjeta por sucursal",
      "Configuración individual por establecimiento",
      "10 campañas promocionales manuales al mes",
      "Puesta en marcha y capacitación de tu equipo",
    ],
    entitlements: {
      "loyalty.cards.create": { enabled: true, limit: null },
      "loyalty.branches.max": { enabled: true, limit: 10 },
      "loyalty.programs.visits": { enabled: true, limit: null },
      "loyalty.programs.points": { enabled: true, limit: null },
      "loyalty.cashback.enabled": { enabled: true, limit: null },
      "loyalty.tiers.silver_gold": { enabled: true, limit: null },
      "loyalty.coupons.enabled": { enabled: true, limit: null },
      "loyalty.referrals.enabled": { enabled: true, limit: null },
      "loyalty.campaigns.manual": { enabled: true, limit: null },
      "loyalty.campaigns.monthly_limit": { enabled: true, limit: 10 },
      "loyalty.notifications.advanced_custom": { enabled: true, limit: null },
      "loyalty.multi_branch.enabled": { enabled: true, limit: null },
    },
  },
};

export const PLAN_CATALOG_LIST: PlanCatalogItem[] = [
  PLAN_CATALOG.ESSENTIAL,
  PLAN_CATALOG.GROWTH,
  PLAN_CATALOG.ENTERPRISE,
];

export const SUBSCRIPTION_STATUS_LABELS: Record<
  StripeSubscriptionStatus,
  { label: string; tone: "ok" | "warn" | "error" | "neutral"; description: string }
> = {
  active: {
    label: "Activa",
    tone: "ok",
    description:
      "Tu suscripción está al corriente y todas las funciones del plan están habilitadas.",
  },
  trialing: {
    label: "Periodo de prueba",
    tone: "ok",
    description:
      "Disfrutas acceso completo a tu plan durante el periodo de prueba.",
  },
  past_due: {
    label: "Pago pendiente",
    tone: "warn",
    description:
      "El último cobro falló. Actualiza tu método de pago en Stripe para evitar interrupciones.",
  },
  unpaid: {
    label: "Impaga",
    tone: "error",
    description:
      "La suscripción tiene facturas vencidas. Regulariza tu pago en el Portal de Facturación.",
  },
  canceled: {
    label: "Cancelada",
    tone: "neutral",
    description:
      "Tu suscripción fue cancelada. Puedes volver a suscribirte en cualquier momento sin perder tus datos.",
  },
  incomplete: {
    label: "Pago incompleto",
    tone: "warn",
    description:
      "El pago inicial aún no se confirma. Completa la autenticación o intenta de nuevo.",
  },
  incomplete_expired: {
    label: "Expirada",
    tone: "neutral",
    description:
      "La sesión de pago inicial expiró antes de completarse. Selecciona un plan para iniciar de nuevo.",
  },
  paused: {
    label: "Pausada",
    tone: "neutral",
    description: "La suscripción está pausada temporalmente.",
  },
};

export const LOYALTY_PLAN_RANK: Record<LoyaltyPlanCode, number> = {
  ESSENTIAL: 1,
  GROWTH: 2,
  ENTERPRISE: 3,
};

export type PlanChangeKind = "UPGRADE" | "DOWNGRADE" | "NO_CHANGE";

/**
 * Classifies a requested transition between two plans/intervals:
 * - Higher tier (ESSENTIAL < GROWTH < ENTERPRISE) -> UPGRADE (immediate)
 * - Lower tier (ENTERPRISE > GROWTH > ESSENTIAL) -> DOWNGRADE (end of period)
 * - Same tier, MONTHLY -> YEARLY -> UPGRADE
 * - Same tier, YEARLY -> MONTHLY -> DOWNGRADE
 */
export function classifyPlanChange(params: {
  currentPlanCode: string;
  currentInterval: BillingInterval;
  targetPlanCode: string;
  targetInterval: BillingInterval;
}): PlanChangeKind {
  const currentCode = params.currentPlanCode.trim().toUpperCase();
  const targetCode = params.targetPlanCode.trim().toUpperCase();

  if (currentCode === targetCode && params.currentInterval === params.targetInterval) {
    return "NO_CHANGE";
  }

  const currentRank = LOYALTY_PLAN_RANK[currentCode as LoyaltyPlanCode] ?? 0;
  const targetRank = LOYALTY_PLAN_RANK[targetCode as LoyaltyPlanCode] ?? 0;

  if (targetRank > currentRank) return "UPGRADE";
  if (targetRank < currentRank) return "DOWNGRADE";

  if (params.currentInterval === "MONTHLY" && params.targetInterval === "YEARLY") {
    return "UPGRADE";
  }
  return "DOWNGRADE";
}

export function getBillingMonthKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? String(date.getUTCFullYear());
  const month =
    parts.find((p) => p.type === "month")?.value ??
    String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function isOperationalSubscriptionStatus(
  status: StripeSubscriptionStatus | null | undefined
): boolean {
  return status === "active" || status === "trialing";
}

type EnvMap = Record<string, string | undefined>;

const LOYALTY_PRICE_ENV_MAP: Record<LoyaltyPlanCode, Record<BillingInterval, string>> = {
  ESSENTIAL: {
    MONTHLY: "STRIPE_PRICE_ESSENTIAL_MONTHLY",
    YEARLY: "STRIPE_PRICE_ESSENTIAL_YEARLY",
  },
  GROWTH: {
    MONTHLY: "STRIPE_PRICE_GROWTH_MONTHLY",
    YEARLY: "STRIPE_PRICE_GROWTH_YEARLY",
  },
  ENTERPRISE: {
    MONTHLY: "STRIPE_PRICE_ENTERPRISE_MONTHLY",
    YEARLY: "STRIPE_PRICE_ENTERPRISE_YEARLY",
  },
};

export function isLoyaltyPlanCode(code: string | null | undefined): code is LoyaltyPlanCode {
  return code === "ESSENTIAL" || code === "GROWTH" || code === "ENTERPRISE";
}

export function resolveStripePriceIdFromEnv(
  planCode: BillingPlanCode,
  interval: BillingInterval,
  env: EnvMap = process.env,
  productCode: ProductCode = "loyalty"
): string | null {
  if (productCode === "loyalty" && isLoyaltyPlanCode(planCode)) {
    const key = LOYALTY_PRICE_ENV_MAP[planCode][interval];
    const val = env[key]?.trim();
    if (val) return val;
  }

  // Generic convention for future products if env-backed:
  // STRIPE_PRICE_<PRODUCT>_<PLAN>_<INTERVAL>
  const genericKey = `STRIPE_PRICE_${productCode.toUpperCase()}_${planCode.toUpperCase()}_${interval}`;
  const genericVal = env[genericKey]?.trim();
  return genericVal ? genericVal : null;
}

export function resolvePlanFromStripePriceId(
  stripePriceId: string | null | undefined,
  env: EnvMap = process.env
): { productCode: ProductCode; planCode: LoyaltyPlanCode; interval: BillingInterval } | null {
  if (!stripePriceId) return null;
  for (const planCode of ["ESSENTIAL", "GROWTH", "ENTERPRISE"] as const) {
    for (const interval of ["MONTHLY", "YEARLY"] as const) {
      if (resolveStripePriceIdFromEnv(planCode, interval, env, "loyalty") === stripePriceId) {
        return { productCode: "loyalty", planCode, interval };
      }
    }
  }
  return null;
}

/**
 * Resolves a Stripe Price ID STRICTLY from PostgreSQL (`public.billing_prices.stripe_price_id`).
 * Never uses silent environment-variable fallbacks during billing operations (§1).
 * Never trusts price IDs or amounts sent from the browser.
 */
export async function resolveBackendStripePrice(params: {
  adminClient: InsForgeClient;
  productId: string;
  productCode: ProductCode;
  planCode: BillingPlanCode;
  interval: BillingInterval;
}): Promise<{
  planId: string | null;
  priceId: string | null;
  stripePriceId: string | null;
}> {
  const planResp = await params.adminClient.database
    .from("billing_plans")
    .select("id, code, product_id, status, active")
    .eq("code", params.planCode)
    .eq("product_id", params.productId)
    .maybeSingle();

  let planId: string | null = planResp.data?.id ? String(planResp.data.id) : null;

  // Compatibility lookup for legacy test harnesses lacking product_id on billing_plans
  if (!planId && params.productCode === "loyalty") {
    const legacyPlanResp = await params.adminClient.database
      .from("billing_plans")
      .select("id, code")
      .eq("code", params.planCode)
      .maybeSingle();
    if (legacyPlanResp.data?.id) {
      planId = String(legacyPlanResp.data.id);
    }
  }

  if (!planId) {
    return { planId: null, priceId: null, stripePriceId: null };
  }

  const priceResp = await params.adminClient.database
    .from("billing_prices")
    .select("id, stripe_price_id, billing_interval, status, active")
    .eq("plan_id", planId)
    .eq("billing_interval", params.interval)
    .maybeSingle();

  if (
    priceResp.error ||
    !priceResp.data ||
    priceResp.data.active === false ||
    priceResp.data.status === "inactive" ||
    priceResp.data.status === "archived"
  ) {
    return { planId, priceId: null, stripePriceId: null };
  }

  const dbStripePriceId =
    typeof priceResp.data.stripe_price_id === "string" &&
    priceResp.data.stripe_price_id.trim().length > 0
      ? priceResp.data.stripe_price_id.trim()
      : null;

  return {
    planId,
    priceId: String(priceResp.data.id),
    stripePriceId: dbStripePriceId,
  };
}

/**
 * Loads all active plans, prices, and entitlements for a product from PostgreSQL.
 * `stripePriceId` comes strictly from `public.billing_prices.stripe_price_id` (no silent env fallbacks).
 */
export async function listPlansForProduct(params: {
  adminClient: InsForgeClient;
  productId: string;
  productCode: ProductCode;
}): Promise<ProductPlanRecord[]> {
  try {
    const plansResp = await params.adminClient.database
      .from("billing_plans")
      .select("id, product_id, code, name, description, is_recommended, status, active, sort_order")
      .eq("product_id", params.productId)
      .order("sort_order", { ascending: true });

    const rawPlans = (!plansResp.error && Array.isArray(plansResp.data)
      ? plansResp.data
      : []) as Array<Record<string, unknown>>;

    if (rawPlans.length > 0) {
      const results: ProductPlanRecord[] = [];
      for (const plan of rawPlans) {
        if (plan.active === false || plan.status === "inactive" || plan.status === "archived") {
          continue;
        }
        const planId = String(plan.id);
        const planCode = String(plan.code);
        const [pricesResp, entResp] = await Promise.all([
          params.adminClient.database
            .from("billing_prices")
            .select("id, plan_id, stripe_price_id, currency, unit_amount_minor, billing_interval, status, active")
            .eq("plan_id", planId),
          params.adminClient.database
            .from("plan_entitlements")
            .select("feature_key, enabled, limit_value, config")
            .eq("plan_id", planId),
        ]);

        const prices: ProductPlanPriceRecord[] = (
          (pricesResp.data ?? []) as Array<Record<string, unknown>>
        ).map((pr) => {
          const interval = (pr.billing_interval as BillingInterval) ?? "MONTHLY";
          const dbStripePrice =
            typeof pr.stripe_price_id === "string" && pr.stripe_price_id.trim()
              ? pr.stripe_price_id.trim()
              : null;
          return {
            id: String(pr.id),
            planId,
            stripePriceId: dbStripePrice,
            currency: String(pr.currency ?? "MXN"),
            amountMinor: Number(pr.unit_amount_minor ?? 0),
            billingInterval: interval,
            status: String(pr.status ?? (pr.active === false ? "inactive" : "active")),
          };
        });

        const entitlements: EntitlementMap = {};
        if (params.productCode === "loyalty" && isLoyaltyPlanCode(planCode)) {
          Object.assign(entitlements, PLAN_CATALOG[planCode].entitlements);
        }
        for (const e of (entResp.data ?? []) as Array<Record<string, unknown>>) {
          const normalized = normalizeFeatureKey(String(e.feature_key));
          entitlements[normalized] = {
            enabled: Boolean(e.enabled),
            limit: e.limit_value === null || e.limit_value === undefined ? null : Number(e.limit_value),
            configuration: (e.config as Record<string, unknown> | undefined) ?? {},
          };
        }

        results.push({
          id: planId,
          productId: params.productId,
          productCode: params.productCode,
          code: planCode,
          name: String(plan.name),
          description: String(plan.description ?? ""),
          recommended: Boolean(plan.is_recommended),
          status: String(plan.status ?? "active"),
          prices,
          entitlements,
        });
      }
      if (results.length > 0) return results;
    }
  } catch {
    // Fall back to static MVP catalog metadata (with stripePriceId = null so Checkout stays blocked until DB is synced)
  }

  if (params.productCode === "loyalty") {
    return PLAN_CATALOG_LIST.map((item) => ({
      id: `loyalty-${item.code.toLowerCase()}`,
      productId: params.productId,
      productCode: "loyalty",
      code: item.code,
      name: item.name,
      description: item.description,
      recommended: item.recommended,
      status: "active",
      prices: [
        {
          id: `price-${item.code.toLowerCase()}-monthly`,
          planId: `loyalty-${item.code.toLowerCase()}`,
          stripePriceId: null,
          currency: item.currency,
          amountMinor: item.monthlyAmountMinor,
          billingInterval: "MONTHLY",
          status: "active",
        },
        {
          id: `price-${item.code.toLowerCase()}-yearly`,
          planId: `loyalty-${item.code.toLowerCase()}`,
          stripePriceId: null,
          currency: item.currency,
          amountMinor: item.yearlyAmountMinor,
          billingInterval: "YEARLY",
          status: "active",
        },
      ],
      entitlements: { ...item.entitlements },
    }));
  }

  return [];
}

export function getRequiredPlanForFeature(
  feature: EntitlementFeatureKey
): BillingPlanCode | undefined {
  const canonical = normalizeFeatureKey(feature);
  if (canonical in PLAN_CATALOG.ESSENTIAL.entitlements) {
    const k = canonical as CanonicalLoyaltyFeatureKey;
    if (PLAN_CATALOG.ESSENTIAL.entitlements[k].enabled) return "ESSENTIAL";
    if (PLAN_CATALOG.GROWTH.entitlements[k].enabled) return "GROWTH";
    return "ENTERPRISE";
  }
  return undefined;
}

export interface EntitlementDecision {
  allowed: boolean;
  reasonCode:
    | "ALLOWED"
    | "SUBSCRIPTION_REQUIRED"
    | "PLAN_UPGRADE_REQUIRED"
    | "QUOTA_EXCEEDED";
  message: string;
  productCode?: ProductCode;
  requiredPlan?: BillingPlanCode;
  limit?: number | null;
  currentUsage?: number;
  remaining?: number | null;
}

/**
 * Pure deterministic, product-agnostic entitlement evaluator.
 * Works for Pulso Loyalty AND any future product whose rules are passed via
 * `entitlementsOverride` (loaded from PostgreSQL `plan_entitlements`).
 */
export function evaluateEntitlementAccess(params: {
  productCode?: ProductCode;
  subscriptionStatus: StripeSubscriptionStatus | null;
  planCode: BillingPlanCode | null;
  planName?: string | null;
  featureKey: EntitlementFeatureKey;
  currentUsage?: number;
  requestedIncrement?: number;
  entitlementsOverride?: Partial<EntitlementMap>;
}): EntitlementDecision {
  const productCode = params.productCode ?? "loyalty";
  const canonicalKey = normalizeFeatureKey(params.featureKey);

  if (!isOperationalSubscriptionStatus(params.subscriptionStatus) || !params.planCode) {
    return {
      allowed: false,
      reasonCode: "SUBSCRIPTION_REQUIRED",
      productCode,
      message:
        params.subscriptionStatus === "past_due" || params.subscriptionStatus === "unpaid"
          ? "Tu suscripción tiene un pago pendiente. Regulariza tu método de pago en Facturación para continuar."
          : "Activa una suscripción en el apartado Facturación para usar esta funcionalidad.",
      requiredPlan: getRequiredPlanForFeature(canonicalKey),
    };
  }

  // Lookup rule in DB-loaded entitlements first (supports exact key & normalized canonical key)
  let rule: EntitlementValue | undefined =
    params.entitlementsOverride?.[canonicalKey] ??
    params.entitlementsOverride?.[params.featureKey];

  // Fallback to static Loyalty catalog only when product is `loyalty` and plan is a known Loyalty plan
  const catalogPlan =
    productCode === "loyalty" && isLoyaltyPlanCode(params.planCode)
      ? PLAN_CATALOG[params.planCode]
      : null;

  if (!rule && catalogPlan && canonicalKey in catalogPlan.entitlements) {
    rule = catalogPlan.entitlements[canonicalKey as CanonicalLoyaltyFeatureKey];
  }

  const displayPlanName = params.planName ?? catalogPlan?.name ?? params.planCode;

  if (!rule || !rule.enabled) {
    const required = getRequiredPlanForFeature(canonicalKey);
    const requiredName =
      required && isLoyaltyPlanCode(required) ? PLAN_CATALOG[required].name : required;
    return {
      allowed: false,
      reasonCode: "PLAN_UPGRADE_REQUIRED",
      productCode,
      message: requiredName
        ? `Tu plan ${displayPlanName} no incluye esta funcionalidad. Actualiza al plan ${requiredName}.`
        : `Tu plan ${displayPlanName} no incluye la funcionalidad ${canonicalKey}.`,
      requiredPlan: required,
      limit: rule?.limit ?? 0,
    };
  }

  if (rule.limit !== null) {
    const used = params.currentUsage ?? 0;
    const inc = params.requestedIncrement ?? 1;
    if (used + inc > rule.limit) {
      const nextPlan =
        productCode === "loyalty"
          ? params.planCode === "ESSENTIAL"
            ? "GROWTH"
            : "ENTERPRISE"
          : undefined;
      return {
        allowed: false,
        reasonCode: "QUOTA_EXCEEDED",
        productCode,
        message: `Alcanzaste el límite de tu plan ${displayPlanName} (${used}/${rule.limit}). Actualiza tu plan en Facturación para ampliar tu capacidad.`,
        requiredPlan: nextPlan,
        limit: rule.limit,
        currentUsage: used,
        remaining: Math.max(0, rule.limit - used),
      };
    }
  }

  return {
    allowed: true,
    reasonCode: "ALLOWED",
    productCode,
    message: "Acceso autorizado.",
    limit: rule.limit,
    currentUsage: params.currentUsage,
    remaining:
      rule.limit !== null
        ? Math.max(0, rule.limit - (params.currentUsage ?? 0))
        : null,
  };
}
