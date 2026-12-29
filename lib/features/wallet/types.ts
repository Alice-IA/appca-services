import type { LoyaltyProgramType } from "@/lib/types/domain";

export interface WalletPassRenderContext {
  businessId: string;
  businessName: string;
  programId: string;
  programName: string;
  programType: LoyaltyProgramType;
  loyaltyAccountId: string;
  customerId: string;
  customerName: string;
  balance: number;
  balanceVersion: number;
  targetValue: number | null; // stampsRequired for VISITS, required_balance for POINTS
  rewardName?: string | null; // active reward name when configured
  currency: string;
  qrCardToken: string; // opaque 256-bit token (NEVER PII/PIN/balance)
  serialNumber: string;
  authToken?: string; // Apple PassKit auth token (hashed in DB)
  design: {
    backgroundColor: string;
    foregroundColor: string;
    labelColor: string;
    logoUrl: string | null;
    stripImageUrl: string | null;
    iconUrl: string | null;
    terms?: string | null;
    links?: Array<{ label: string; url: string }>;
    extraSections?: Array<{ title: string; content: string }>;
  };
  active: boolean;
}

export interface WalletSyncOutcome {
  platform: "GOOGLE" | "APPLE";
  status: "SYNCED" | "SKIPPED_STALE" | "PENDING_CONFIGURATION" | "FAILED";
  externalId?: string;
  addToWalletUrl?: string;
  syncedVersion?: number;
  reason?: string;
}

/**
 * Ensures older out-of-order Outbox events never overwrite newer Wallet state.
 */
export function shouldSyncWalletVersion(
  incomingBalanceVersion: number,
  lastSyncedVersion: number
): boolean {
  return incomingBalanceVersion > lastSyncedVersion;
}
