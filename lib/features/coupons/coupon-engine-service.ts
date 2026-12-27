import type { InsForgeClient } from "@insforge/sdk";
import { z } from "zod";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { generateOpaqueToken, sha256Hex } from "@/lib/security/pin";
import {
  requireVerifiedOperatorSession,
  type VerifiedOperatorContext,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

export const PROMOTION_BENEFIT_TYPES = [
  "PERCENT_DISCOUNT",
  "FIXED_DISCOUNT",
  "FREE_PRODUCT",
  "BOGO_2X1",
  "POINTS_MULTIPLIER",
  "CASHBACK_MULTIPLIER",
  "BONUS_STAMPS",
  "CUSTOM_REWARD",
] as const;

export type PromotionBenefitType = (typeof PROMOTION_BENEFIT_TYPES)[number];
export type CouponAllocationMode = "FIRST_TO_REDEEM" | "FIRST_TO_CLAIM";

export const promotionConfigSchema = z.object({
  name: z.string().trim().min(2).max(140),
  description: z.string().trim().max(400).optional().nullable(),
  benefitType: z.enum(PROMOTION_BENEFIT_TYPES),
  benefitConfig: z
    .object({
      percentOff: z.number().min(1).max(100).optional(),
      fixedAmountMinor: z.number().int().min(100).optional(),
      productName: z.string().trim().max(120).optional(),
      multiplier: z.number().min(1.5).max(10).optional(),
      bonusStamps: z.number().int().min(1).max(20).optional(),
      customDescription: z.string().trim().max(240).optional(),
    })
    .default({}),
  eligibilityConfig: z
    .object({
      minPurchaseMinor: z.number().int().min(0).nullable().optional(),
      applicableProducts: z.string().trim().max(240).nullable().optional(),
      allowedHours: z.string().trim().max(80).nullable().optional(),
      requiredTier: z.enum(["ANY", "SILVER", "GOLD"]).default("ANY"),
      stackable: z.boolean().default(false),
    })
    .default({ requiredTier: "ANY", stackable: false }),
  startsAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  totalLimit: z.number().int().min(1).max(100_000).nullable().optional(),
  perCustomerLimit: z.number().int().min(1).max(50).default(1),
  allocationMode: z
    .enum(["FIRST_TO_REDEEM", "FIRST_TO_CLAIM"])
    .default("FIRST_TO_REDEEM"),
  claimReservationMinutes: z.number().int().min(5).max(43_200).nullable().optional(),
  branchIds: z.array(uuidSchema).default([]),
});

export const claimCouponRequestSchema = z.object({
  businessId: uuidSchema,
  promotionId: uuidSchema,
  customerId: uuidSchema,
});

export const validateCouponRequestSchema = z.object({
  couponToken: z.string().trim().min(16).max(256),
});

export const redeemCouponRequestSchema = z
  .object({
    couponToken: z.string().trim().min(16).max(256).optional(),
    promotionId: uuidSchema.optional(),
    customerId: uuidSchema.optional(),
    commercialOperationId: uuidSchema.nullable().optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
  })
  .refine(
    (d) => Boolean(d.couponToken || (d.promotionId && d.customerId)),
    {
      message: "Indica un token de cupón QR o la combinación de promoción y cliente.",
    }
  );

export interface ValidatedCouponSummary {
  couponId: string | null;
  promotionId: string;
  promotionName: string;
  benefitType: PromotionBenefitType;
  benefitSummary: string;
  allocationMode: CouponAllocationMode;
  customerId: string;
  customerName: string;
  status: string;
  expiresAt: string;
  remainingGlobal: number | null;
  conditions: {
    minPurchaseMinor: number | null;
    applicableProducts: string | null;
    allowedHours: string | null;
    manualPosCheckNote: string;
  };
}

export function formatBenefitSummary(
  benefitType: PromotionBenefitType,
  config: Record<string, unknown>
): string {
  switch (benefitType) {
    case "PERCENT_DISCOUNT":
      return `${Number(config.percentOff ?? 10)}% de descuento`;
    case "FIXED_DISCOUNT":
      return `$${(Number(config.fixedAmountMinor ?? 0) / 100).toFixed(2)} MXN de descuento`;
    case "FREE_PRODUCT":
      return `Producto gratis: ${String(config.productName ?? "Cortesía")}`;
    case "BOGO_2X1":
      return `Promoción 2x1${config.productName ? ` en ${String(config.productName)}` : ""}`;
    case "POINTS_MULTIPLIER":
      return `Multiplicador x${Number(config.multiplier ?? 2)} en puntos`;
    case "CASHBACK_MULTIPLIER":
      return `Multiplicador x${Number(config.multiplier ?? 2)} en cashback`;
    case "BONUS_STAMPS":
      return `+${Number(config.bonusStamps ?? 1)} sello(s) adicional(es)`;
    case "CUSTOM_REWARD":
    default:
      return String(config.customDescription ?? "Beneficio promocional");
  }
}

export async function claimPromotionCoupon(params: {
  adminClient: InsForgeClient;
  input: unknown;
  correlationId?: string;
}): Promise<{
  couponId: string;
  promotionId: string;
  qrCouponToken: string;
  expiresAt: string;
  remaining: number | null;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = claimCouponRequestSchema.parse(params.input);

  const { rawToken, tokenHash } = generateOpaqueToken();

  const rpcResp = await params.adminClient.database.rpc("rpc_claim_coupon", {
    p_business_id: parsed.businessId,
    p_promotion_id: parsed.promotionId,
    p_customer_id: parsed.customerId,
    p_token_hash: tokenHash,
  });

  if (rpcResp.error || !rpcResp.data) {
    const msg = String(rpcResp.error?.message ?? "No fue posible reclamar el cupón.");
    const isConflict =
      msg.includes("PROMOTION_EXHAUSTED") ||
      msg.includes("CUSTOMER_LIMIT_REACHED") ||
      msg.includes("PROMOTION_INACTIVE");
    throw new PulsoBackendError({
      code: isConflict ? "CONFLICT" : "VALIDATION_ERROR",
      status: isConflict ? 409 : 400,
      message: msg.replace(/^[A-Z_]+:\s*/, ""),
      correlationId,
      cause: rpcResp.error,
    });
  }

  const data = rpcResp.data as {
    couponId: string;
    promotionId: string;
    expiresAt: string;
    remaining: number | null;
  };

  return {
    couponId: data.couponId,
    promotionId: data.promotionId,
    qrCouponToken: rawToken,
    expiresAt: data.expiresAt,
    remaining: data.remaining ?? null,
  };
}

export async function validateScannedCoupon(params: {
  adminClient: InsForgeClient;
  operatorToken: string;
  input: unknown;
  correlationId?: string;
}): Promise<{
  operator: VerifiedOperatorContext;
  coupon: ValidatedCouponSummary;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = validateCouponRequestSchema.parse(params.input);

  const operator = await requireVerifiedOperatorSession({
    adminClient: params.adminClient,
    rawToken: params.operatorToken,
    requiredScope: "loyalty:redeem",
    correlationId,
  });

  const tokenHash = sha256Hex(parsed.couponToken);

  const couponResp = await params.adminClient.database
    .from("coupons")
    .select(
      "id, promotion_id, customer_id, status, expires_at, customers(full_name), promotions(id, name, benefit_type, benefit_config, eligibility_config, allocation_mode, status, starts_at, expires_at, total_limit, redeemed_count)"
    )
    .eq("business_id", operator.businessId)
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (couponResp.error || !couponResp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: "Cupón QR no encontrado o pertenece a otro negocio.",
      correlationId,
    });
  }

  const row = couponResp.data as Record<string, unknown>;
  const promo = row.promotions as Record<string, unknown> | null;
  const customer = row.customers as { full_name?: string } | null;

  if (!promo) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "La promoción asociada a este cupón ya no está disponible.",
      correlationId,
    });
  }

  // Check branch eligibility if promotion restricts branches
  const branchLinks = await params.adminClient.database
    .from("promotion_branches")
    .select("branch_id")
    .eq("business_id", operator.businessId)
    .eq("promotion_id", String(promo.id));

  const allowedBranchIds = (
    (branchLinks.data ?? []) as Array<{ branch_id: string }>
  ).map((b) => b.branch_id);

  if (allowedBranchIds.length > 0 && !allowedBranchIds.includes(operator.branchId)) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: "Este cupón promocional no aplica en esta sucursal.",
      correlationId,
    });
  }

  const benefitType = String(promo.benefit_type ?? "CUSTOM_REWARD") as PromotionBenefitType;
  const benefitConfig = (promo.benefit_config as Record<string, unknown>) ?? {};
  const eligibilityConfig =
    (promo.eligibility_config as Record<string, unknown>) ?? {};
  const totalLimit =
    typeof promo.total_limit === "number" ? promo.total_limit : null;
  const redeemedCount = Number(promo.redeemed_count ?? 0);

  return {
    operator,
    coupon: {
      couponId: String(row.id),
      promotionId: String(promo.id),
      promotionName: String(promo.name ?? "Promoción"),
      benefitType,
      benefitSummary: formatBenefitSummary(benefitType, benefitConfig),
      allocationMode: String(
        promo.allocation_mode ?? "FIRST_TO_CLAIM"
      ) as CouponAllocationMode,
      customerId: String(row.customer_id),
      customerName: customer?.full_name ?? "Cliente",
      status: String(row.status),
      expiresAt: String(row.expires_at),
      remainingGlobal:
        totalLimit === null ? null : Math.max(0, totalLimit - redeemedCount),
      conditions: {
        minPurchaseMinor:
          typeof eligibilityConfig.minPurchaseMinor === "number"
            ? eligibilityConfig.minPurchaseMinor
            : null,
        applicableProducts:
          typeof eligibilityConfig.applicableProducts === "string"
            ? eligibilityConfig.applicableProducts
            : null,
        allowedHours:
          typeof eligibilityConfig.allowedHours === "string"
            ? eligibilityConfig.allowedHours
            : null,
        manualPosCheckNote:
          "Sin integración POS activa: verifica manualmente en caja los productos aplicables y el importe mínimo antes de confirmar el canje.",
      },
    },
  };
}

export async function redeemPromotionOrCoupon(params: {
  adminClient: InsForgeClient;
  operatorToken: string;
  input: unknown;
  correlationId?: string;
}): Promise<{
  redemptionId: string;
  promotionId: string;
  couponId: string | null;
  redeemedCount: number;
  remaining: number | null;
  idempotentReplay: boolean;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = redeemCouponRequestSchema.parse(params.input);

  const operator = await requireVerifiedOperatorSession({
    adminClient: params.adminClient,
    rawToken: params.operatorToken,
    requiredScope: "loyalty:redeem",
    correlationId,
  });

  const tokenHash = parsed.couponToken ? sha256Hex(parsed.couponToken) : null;

  const rpcResp = await params.adminClient.database.rpc("rpc_redeem_coupon", {
    p_business_id: operator.businessId,
    p_branch_id: operator.branchId,
    p_employee_id: operator.employeeId,
    p_idempotency_key: parsed.idempotencyKey,
    p_coupon_token_hash: tokenHash,
    p_promotion_id: parsed.promotionId ?? null,
    p_customer_id: parsed.customerId ?? null,
    p_commercial_operation_id: parsed.commercialOperationId ?? null,
  });

  if (rpcResp.error || !rpcResp.data) {
    const rawMsg = String(
      rpcResp.error?.message ?? "No fue posible canjear el cupón."
    );
    const isConflict =
      rawMsg.includes("PROMOTION_EXHAUSTED") ||
      rawMsg.includes("ALREADY_REDEEMED") ||
      rawMsg.includes("CUSTOMER_LIMIT_REACHED") ||
      rawMsg.includes("COUPON_EXPIRED") ||
      rawMsg.includes("PROMOTION_INACTIVE");
    const isForbidden = rawMsg.includes("BRANCH_NOT_ELIGIBLE");
    throw new PulsoBackendError({
      code: isForbidden ? "FORBIDDEN" : isConflict ? "CONFLICT" : "VALIDATION_ERROR",
      status: isForbidden ? 403 : isConflict ? 409 : 400,
      message: rawMsg.replace(/^[A-Z_]+:\s*/, ""),
      correlationId,
      cause: rpcResp.error,
    });
  }

  return rpcResp.data as {
    redemptionId: string;
    promotionId: string;
    couponId: string | null;
    redeemedCount: number;
    remaining: number | null;
    idempotentReplay: boolean;
  };
}

export async function getPublicCouponByToken(params: {
  adminClient: InsForgeClient;
  rawToken: string;
  correlationId?: string;
}): Promise<{
  status: string;
  expiresAt: string;
  businessName: string;
  promotionName: string;
  benefitSummary: string;
  conditions: {
    applicableProducts: string | null;
    allowedHours: string | null;
    minPurchaseMinor: number | null;
  };
  remainingGlobal: number | null;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const tokenHash = sha256Hex(params.rawToken.trim());

  const resp = await params.adminClient.database
    .from("coupons")
    .select(
      "status, expires_at, businesses(name), promotions(name, benefit_type, benefit_config, eligibility_config, total_limit, redeemed_count, status)"
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (resp.error || !resp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: "Cupón no encontrado o enlace inválido.",
      correlationId,
    });
  }

  const row = resp.data as Record<string, unknown>;
  const biz = row.businesses as { name?: string } | null;
  const promo = row.promotions as Record<string, unknown> | null;
  if (!promo) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      status: 404,
      message: "Promoción asociada no disponible.",
      correlationId,
    });
  }

  const benefitType = String(promo.benefit_type ?? "CUSTOM_REWARD") as PromotionBenefitType;
  const benefitConfig = (promo.benefit_config as Record<string, unknown>) ?? {};
  const elig = (promo.eligibility_config as Record<string, unknown>) ?? {};
  const totalLimit =
    typeof promo.total_limit === "number" ? promo.total_limit : null;
  const redeemed = Number(promo.redeemed_count ?? 0);

  return {
    status: String(row.status),
    expiresAt: String(row.expires_at),
    businessName: biz?.name ?? "Negocio Pulso",
    promotionName: String(promo.name ?? "Promoción"),
    benefitSummary: formatBenefitSummary(benefitType, benefitConfig),
    conditions: {
      applicableProducts:
        typeof elig.applicableProducts === "string" ? elig.applicableProducts : null,
      allowedHours: typeof elig.allowedHours === "string" ? elig.allowedHours : null,
      minPurchaseMinor:
        typeof elig.minPurchaseMinor === "number" ? elig.minPurchaseMinor : null,
    },
    remainingGlobal:
      totalLimit === null ? null : Math.max(0, totalLimit - redeemed),
  };
}
