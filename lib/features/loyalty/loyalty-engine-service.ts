import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { sha256Hex } from "@/lib/security/pin";
import {
  requireBusinessRole,
  type VerifiedOperatorContext,
} from "@/lib/security/tenant-auth";
import type { LoyaltyProgramType } from "@/lib/types/domain";
import {
  loyaltyAdjustSchema,
  loyaltyEarnSchema,
  loyaltyRedeemSchema,
  loyaltyReverseSchema,
  loyaltyScanSchema,
} from "@/lib/validation/loyalty-schemas";
import { computeOperationFingerprint } from "./rules-calculator";

export interface ScannedCardSummary {
  loyaltyAccountId: string;
  customerId: string;
  customerName: string;
  programId: string;
  programName: string;
  programType: LoyaltyProgramType;
  balance: number;
  balanceVersion: number;
  availableEntitlements: Array<{
    id: string;
    rewardId: string;
    rewardName: string;
    unlockedAt: string;
  }>;
  activeRewards: Array<{
    id: string;
    name: string;
    requiredBalance: number;
  }>;
}

/**
 * Read-only QR card validation (Step 20.3).
 * Never credits points, stamps, or cashback automatically.
 */
export async function scanLoyaltyCard(params: {
  adminClient: InsForgeClient;
  operator: VerifiedOperatorContext;
  input: unknown;
  correlationId?: string;
}): Promise<ScannedCardSummary> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = loyaltyScanSchema.parse(params.input);
  const tokenHash = sha256Hex(parsed.cardToken);

  const tokenResp = await params.adminClient.database
    .from("loyalty_card_tokens")
    .select("loyalty_account_id, status")
    .eq("business_id", params.operator.businessId)
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (tokenResp.error || !tokenResp.data || tokenResp.data.status !== "ACTIVE") {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Tarjeta QR inválida, revocada o no pertenece a este negocio.",
      correlationId,
    });
  }

  const accountId = String(tokenResp.data.loyalty_account_id);

  const accResp = await params.adminClient.database
    .from("loyalty_accounts")
    .select("id, customer_id, program_id, status, balance, balance_version")
    .eq("business_id", params.operator.businessId)
    .eq("id", accountId)
    .maybeSingle();

  if (accResp.error || !accResp.data || accResp.data.status !== "ACTIVE") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "La cuenta de fidelización no se encuentra activa.",
      correlationId,
    });
  }

  const programId = String(accResp.data.program_id);
  const customerId = String(accResp.data.customer_id);

  const progResp = await params.adminClient.database
    .from("loyalty_programs")
    .select("id, name, type, status")
    .eq("business_id", params.operator.businessId)
    .eq("id", programId)
    .maybeSingle();

  if (progResp.error || !progResp.data || progResp.data.status !== "ACTIVE") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "El programa de fidelización no está activo.",
      correlationId,
    });
  }

  // Verify program is available in operator's branch
  const branchLink = await params.adminClient.database
    .from("loyalty_program_branches")
    .select("program_id")
    .eq("business_id", params.operator.businessId)
    .eq("program_id", programId)
    .eq("branch_id", params.operator.branchId)
    .maybeSingle();

  if (branchLink.error || !branchLink.data) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "Esta tarjeta no está habilitada para operar en esta sucursal.",
      correlationId,
    });
  }

  const [custResp, entitlementsResp, rewardsResp] = await Promise.all([
    params.adminClient.database
      .from("customers")
      .select("full_name")
      .eq("business_id", params.operator.businessId)
      .eq("id", customerId)
      .maybeSingle(),
    params.adminClient.database
      .from("reward_entitlements")
      .select("id, reward_id, reward_snapshot, unlocked_at")
      .eq("business_id", params.operator.businessId)
      .eq("loyalty_account_id", accountId)
      .eq("status", "AVAILABLE"),
    params.adminClient.database
      .from("rewards")
      .select("id, name, required_balance")
      .eq("business_id", params.operator.businessId)
      .eq("program_id", programId)
      .eq("status", "ACTIVE")
      .order("required_balance", { ascending: true }),
  ]);

  return {
    loyaltyAccountId: accountId,
    customerId,
    customerName: String(custResp.data?.full_name ?? "Cliente"),
    programId,
    programName: String(progResp.data.name),
    programType: progResp.data.type as LoyaltyProgramType,
    balance: Number(accResp.data.balance ?? 0),
    balanceVersion: Number(accResp.data.balance_version ?? 0),
    availableEntitlements: (entitlementsResp.data ?? []).map((row) => ({
      id: String(row.id),
      rewardId: String(row.reward_id),
      rewardName: String(
        (row.reward_snapshot as { name?: string } | null)?.name ?? "Recompensa"
      ),
      unlockedAt: String(row.unlocked_at),
    })),
    activeRewards: (rewardsResp.data ?? []).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      requiredBalance: Number(row.required_balance),
    })),
  };
}

/**
 * Atomic earn via `public.rpc_loyalty_earn`.
 */
export async function earnLoyaltyReward(params: {
  adminClient: InsForgeClient;
  operator: VerifiedOperatorContext;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = loyaltyEarnSchema.parse(params.input);
  const cardTokenHash = sha256Hex(parsed.cardToken);

  const fingerprint = computeOperationFingerprint({
    action: "earn",
    branchId: params.operator.branchId,
    cardTokenHash,
    operationType: parsed.operationType,
    purchaseAmountMinor: parsed.purchaseAmountMinor ?? null,
    receiptReference: parsed.receiptReference ?? null,
  });

  const resp = await params.adminClient.database.rpc("rpc_loyalty_earn", {
    p_business_id: params.operator.businessId,
    p_branch_id: params.operator.branchId,
    p_employee_id: params.operator.employeeId,
    p_card_token_hash: cardTokenHash,
    p_operation_type: parsed.operationType,
    p_purchase_amount_minor: parsed.purchaseAmountMinor ?? null,
    p_receipt_reference: parsed.receiptReference ?? null,
    p_idempotency_key: parsed.idempotencyKey,
    p_request_fingerprint: fingerprint,
    p_commercial_group_id: parsed.commercialGroupId ?? null,
    p_correlation_id: correlationId,
  });

  if (resp.error && String((resp.error as { code?: string }).code) === "40001") {
    throw new PulsoBackendError({
      code: "IDEMPOTENCY_CONFLICT",
      message: "La clave de idempotencia ya se usó con parámetros diferentes.",
      correlationId,
      cause: resp.error,
    });
  }

  return unwrapSdkResponse<Record<string, unknown>>(
    resp,
    "No fue posible registrar la acumulación de recompensa.",
    correlationId
  );
}

/**
 * Atomic redeem via `public.rpc_loyalty_redeem`.
 */
export async function redeemLoyaltyReward(params: {
  adminClient: InsForgeClient;
  operator: VerifiedOperatorContext;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = loyaltyRedeemSchema.parse(params.input);
  const cardTokenHash = sha256Hex(parsed.cardToken);

  const fingerprint = computeOperationFingerprint({
    action: "redeem",
    branchId: params.operator.branchId,
    cardTokenHash,
    rewardId: parsed.rewardId ?? null,
    entitlementId: parsed.entitlementId ?? null,
    cashbackAmountMinor: parsed.cashbackAmountMinor ?? null,
  });

  const resp = await params.adminClient.database.rpc("rpc_loyalty_redeem", {
    p_business_id: params.operator.businessId,
    p_branch_id: params.operator.branchId,
    p_employee_id: params.operator.employeeId,
    p_card_token_hash: cardTokenHash,
    p_reward_id: parsed.rewardId ?? null,
    p_entitlement_id: parsed.entitlementId ?? null,
    p_cashback_amount_minor: parsed.cashbackAmountMinor ?? null,
    p_idempotency_key: parsed.idempotencyKey,
    p_request_fingerprint: fingerprint,
    p_correlation_id: correlationId,
  });

  if (resp.error && String((resp.error as { code?: string }).code) === "40001") {
    throw new PulsoBackendError({
      code: "IDEMPOTENCY_CONFLICT",
      message: "La clave de idempotencia ya se usó con parámetros diferentes.",
      correlationId,
      cause: resp.error,
    });
  }

  return unwrapSdkResponse<Record<string, unknown>>(
    resp,
    "No fue posible procesar el canje de la recompensa.",
    correlationId
  );
}

/**
 * Audited reversal via `public.rpc_loyalty_reverse` (OWNER/ADMIN only).
 */
export async function reverseLoyaltyOperation(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = loyaltyReverseSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const fingerprint = computeOperationFingerprint({
    action: "reverse",
    businessId: parsed.businessId,
    originalOperationId: parsed.originalOperationId,
    reason: parsed.reason,
  });

  const resp = await params.adminClient.database.rpc("rpc_loyalty_reverse", {
    p_business_id: parsed.businessId,
    p_actor_user_id: params.actorUserId,
    p_original_operation_id: parsed.originalOperationId,
    p_reason: parsed.reason,
    p_idempotency_key: parsed.idempotencyKey,
    p_request_fingerprint: fingerprint,
    p_correlation_id: correlationId,
  });

  if (resp.error) {
    if (String((resp.error as { code?: string }).code) === "40001") {
      throw new PulsoBackendError({
        code: "IDEMPOTENCY_CONFLICT",
        message: "La clave de idempotencia ya se usó con parámetros diferentes.",
        correlationId,
        cause: resp.error,
      });
    }
    throw normalizeInsForgeError(
      resp.error,
      "No fue posible revertir la operación.",
      correlationId
    );
  }

  return unwrapSdkResponse<Record<string, unknown>>(
    resp,
    "No fue posible revertir la operación.",
    correlationId
  );
}

/**
 * Manual audited balance adjustment via `public.rpc_loyalty_adjust` (OWNER/ADMIN only).
 */
export async function adjustLoyaltyBalance(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = loyaltyAdjustSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const fingerprint = computeOperationFingerprint({
    action: "adjust",
    businessId: parsed.businessId,
    loyaltyAccountId: parsed.loyaltyAccountId,
    deltaAmount: parsed.deltaAmount,
    reason: parsed.reason,
  });

  const resp = await params.adminClient.database.rpc("rpc_loyalty_adjust", {
    p_business_id: parsed.businessId,
    p_actor_user_id: params.actorUserId,
    p_branch_id: parsed.branchId,
    p_employee_id: parsed.employeeId,
    p_loyalty_account_id: parsed.loyaltyAccountId,
    p_delta_amount: parsed.deltaAmount,
    p_reason: parsed.reason,
    p_idempotency_key: parsed.idempotencyKey,
    p_request_fingerprint: fingerprint,
    p_correlation_id: correlationId,
  });

  if (resp.error && String((resp.error as { code?: string }).code) === "40001") {
    throw new PulsoBackendError({
      code: "IDEMPOTENCY_CONFLICT",
      message: "La clave de idempotencia ya se usó con parámetros diferentes.",
      correlationId,
      cause: resp.error,
    });
  }

  return unwrapSdkResponse<Record<string, unknown>>(
    resp,
    "No fue posible aplicar el ajuste de saldo.",
    correlationId
  );
}
