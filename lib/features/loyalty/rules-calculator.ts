import { PulsoBackendError } from "@/lib/insforge/errors";
import { sha256Hex } from "@/lib/security/pin";
import type {
  LedgerUnitType,
  LoyaltyProgramRules,
  LoyaltyProgramType,
  RoundingStrategy,
} from "@/lib/types/domain";

/**
 * Resolves the published welcome bonus configured in `loyalty_program_versions.rules`.
 * Returns 0 when no welcome bonus rule is configured or when the rule is 0.
 * Never hardcodes a fallback bonus amount.
 */
export function resolvePublishedWelcomeBonus(
  programType: LoyaltyProgramType,
  rules: Record<string, unknown> | null | undefined
): number {
  if (!rules || typeof rules !== "object") return 0;

  if (programType === "POINTS") {
    const raw =
      rules.welcomePoints !== undefined
        ? rules.welcomePoints
        : rules.pointsOnDownload;
    const numeric = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    return Math.min(1_000_000, Math.floor(numeric));
  }

  if (programType === "VISITS") {
    const raw =
      rules.welcomeStamps !== undefined
        ? rules.welcomeStamps
        : rules.stampsOnDownload;
    const numeric = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    const stampsRequiredRaw = Number(rules.stampsRequired ?? 0);
    const maxAllowed =
      Number.isFinite(stampsRequiredRaw) && stampsRequiredRaw > 1
        ? Math.floor(stampsRequiredRaw) - 1
        : 49;
    return Math.min(maxAllowed, Math.floor(numeric));
  }

  return 0;
}

/**
 * Deterministic integer division rounding matching `public.pulso_apply_rounding` in PostgreSQL.
 */
export function applyIntegerRounding(
  numerator: number,
  denominator: number,
  strategy: RoundingStrategy
): number {
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || denominator <= 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "Parámetros de redondeo enteros inválidos.",
    });
  }
  if (numerator <= 0) return 0;

  const quotient = Math.floor(numerator / denominator);
  const remainder = numerator % denominator;

  if (strategy === "CEIL") {
    return remainder > 0 ? quotient + 1 : quotient;
  }
  if (strategy === "ROUND_HALF_UP") {
    return remainder * 2 >= denominator ? quotient + 1 : quotient;
  }
  return quotient;
}

export interface EarnCalculationResult {
  unitType: LedgerUnitType;
  earnedAmount: number;
  balanceBefore: number;
  balanceAfterEarn: number;
  finalBalance: number;
  unlockedRewardsCount: number;
}

/**
 * Pure server-side reward calculation mirroring `public.rpc_loyalty_earn`.
 */
export function calculateEarnOutcome(params: {
  rules: LoyaltyProgramRules;
  currentBalance: number;
  purchaseAmountMinor: number | null;
}): EarnCalculationResult {
  const { rules, currentBalance, purchaseAmountMinor } = params;

  if (!Number.isInteger(currentBalance) || currentBalance < 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "El saldo actual debe ser un entero no negativo.",
    });
  }

  if (rules.programType === "VISITS") {
    if (
      rules.minPurchaseMinor !== null &&
      rules.minPurchaseMinor > 0 &&
      (purchaseAmountMinor === null || purchaseAmountMinor < rules.minPurchaseMinor)
    ) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "El importe de compra no alcanza el mínimo requerido para sellar.",
      });
    }

    const earned = rules.stampsPerVisit;
    const afterEarn = currentBalance + earned;
    const unlocked = Math.floor(afterEarn / rules.stampsRequired);
    const finalBalance =
      unlocked > 0
        ? rules.allowSurplusRollover
          ? afterEarn - unlocked * rules.stampsRequired
          : 0
        : afterEarn;

    return {
      unitType: "VISITS",
      earnedAmount: earned,
      balanceBefore: currentBalance,
      balanceAfterEarn: afterEarn,
      finalBalance,
      unlockedRewardsCount: unlocked,
    };
  }

  if (rules.programType === "POINTS") {
    if (purchaseAmountMinor === null || purchaseAmountMinor <= 0) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "El importe de compra es obligatorio para programas de puntos.",
      });
    }
    if (rules.minPurchaseMinor !== null && purchaseAmountMinor < rules.minPurchaseMinor) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "El importe de compra es menor al mínimo configurado.",
      });
    }

    let earned = applyIntegerRounding(
      purchaseAmountMinor * rules.pointsPerUnit,
      rules.currencyUnitMinor,
      rules.rounding
    );

    if (rules.maxPointsPerOperation !== null && earned > rules.maxPointsPerOperation) {
      earned = rules.maxPointsPerOperation;
    }

    if (earned <= 0) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "La compra no genera puntos con las reglas actuales.",
      });
    }

    const afterEarn = currentBalance + earned;
    return {
      unitType: "POINTS",
      earnedAmount: earned,
      balanceBefore: currentBalance,
      balanceAfterEarn: afterEarn,
      finalBalance: afterEarn,
      unlockedRewardsCount: 0,
    };
  }

  // CASHBACK (stored strictly in minor units / centavos)
  if (purchaseAmountMinor === null || purchaseAmountMinor <= 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "El importe de compra es obligatorio para programas de cashback.",
    });
  }
  if (rules.minPurchaseMinor !== null && purchaseAmountMinor < rules.minPurchaseMinor) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "El importe de compra es menor al mínimo configurado.",
    });
  }

  let earned = applyIntegerRounding(
    purchaseAmountMinor * rules.cashbackBps,
    10_000,
    rules.rounding
  );

  if (rules.maxEarnPerOperationMinor !== null && earned > rules.maxEarnPerOperationMinor) {
    earned = rules.maxEarnPerOperationMinor;
  }

  if (earned <= 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "La compra no genera cashback con las reglas actuales.",
    });
  }

  const afterEarn = currentBalance + earned;
  return {
    unitType: "CASHBACK_MINOR",
    earnedAmount: earned,
    balanceBefore: currentBalance,
    balanceAfterEarn: afterEarn,
    finalBalance: afterEarn,
    unlockedRewardsCount: 0,
  };
}

/**
 * Deterministic SHA-256 fingerprint for idempotency conflict detection.
 * Reusing the same idempotencyKey with a different payload produces a different fingerprint.
 */
export function computeOperationFingerprint(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        const val = payload[key];
        acc[key] = val === undefined ? null : val;
        return acc;
      }, {})
  );
  return sha256Hex(canonical);
}
