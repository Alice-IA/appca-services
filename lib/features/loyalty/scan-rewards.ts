import type { LoyaltyProgramType } from "@/lib/types/domain";

export interface ScanRewardItem {
  id: string;
  name: string;
  requiredBalance: number;
}

export interface ScanEntitlementItem {
  id: string;
  rewardId?: string;
  rewardName: string;
  unlockedAt: string;
}

export interface ScannedCardSummary {
  loyaltyAccountId: string;
  customerId: string;
  customerName: string;
  programId: string;
  programName: string;
  programType: LoyaltyProgramType;
  balance: number;
  balanceVersion: number;
  availableEntitlements: ScanEntitlementItem[];
  activeRewards: ScanRewardItem[];
  eligibleRewards: ScanRewardItem[];
}

/**
 * Strictly determines which catalog rewards are directly redeemable right now
 * via `rewardId` (matching `public.rpc_loyalty_redeem`):
 * - `POINTS`: redeemable only when `balance >= requiredBalance` (> 0).
 * - `VISITS`: redemptions happen strictly via `availableEntitlements`, never catalog `rewards`.
 * - `CASHBACK`: redemptions happen strictly via `cashbackAmountMinor`, never catalog `rewards`.
 *
 * Defensive against undefined/null/malformed arrays so Scan never crashes.
 */
export function filterEligibleScanRewards(params: {
  programType: LoyaltyProgramType;
  balance: number;
  rewards?: ReadonlyArray<ScanRewardItem> | null;
}): ScanRewardItem[] {
  if (params.programType !== "POINTS") return [];
  if (!Array.isArray(params.rewards) || params.rewards.length === 0) return [];

  const numericBalance = Number(params.balance ?? 0);
  if (!Number.isFinite(numericBalance)) return [];

  return params.rewards.filter((rew) => {
    if (!rew || typeof rew.id !== "string" || !rew.id.trim()) return false;
    const required = Number(rew.requiredBalance);
    return Number.isFinite(required) && required > 0 && numericBalance >= required;
  });
}

/**
 * Defensive client resolver for `POST /api/loyalty/scan` payloads:
 * - Prefers `eligibleRewards` when sent by the API, still enforcing eligibility rules.
 * - Falls back to filtering `activeRewards` if an older API omits `eligibleRewards`.
 * - Returns empty arrays cleanly when lists are missing or empty (zero runtime crash).
 */
export function resolveScanCardRedeemables(card: {
  programType: LoyaltyProgramType;
  balance: number;
  availableEntitlements?: ReadonlyArray<ScanEntitlementItem> | null;
  eligibleRewards?: ReadonlyArray<ScanRewardItem> | null;
  activeRewards?: ReadonlyArray<ScanRewardItem> | null;
}): {
  availableEntitlements: ScanEntitlementItem[];
  eligibleRewards: ScanRewardItem[];
} {
  const availableEntitlements = Array.isArray(card.availableEntitlements)
    ? card.availableEntitlements
    : [];
  const sourceRewards = Array.isArray(card.eligibleRewards)
    ? card.eligibleRewards
    : card.activeRewards;
  const eligibleRewards = filterEligibleScanRewards({
    programType: card.programType,
    balance: card.balance,
    rewards: sourceRewards,
  });

  return { availableEntitlements, eligibleRewards };
}
