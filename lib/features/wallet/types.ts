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
  latestCampaignMessage?: {
    id: string;
    title: string | null;
    message: string;
    updatedAt: string;
  } | null;
}

export type WalletDeliveryStage =
  | "ENQUEUED_ONLY"
  | "APNS_DISABLED"
  | "APNS_CONFIGURATION_ERROR"
  | "APNS_ACCEPTED"
  | "WALLET_DOWNLOADED"
  | "NO_DEVICES_REGISTERED"
  | "APNS_FAILED";

export type WalletFailureCategory =
  | "DISABLED"
  | "INVALID_CONFIGURATION"
  | "TRANSIENT"
  | "NON_TRANSIENT";

export interface WalletSyncOutcome {
  platform: "GOOGLE" | "APPLE";
  status:
    | "SYNCED"
    | "NO_ISSUED_PASS"
    | "APNS_ACCEPTED"
    | "NO_REGISTERED_DEVICES"
    | "INVALID_TOKENS_REMOVED"
    | "SKIPPED_STALE"
    | "SKIPPED_ENVIRONMENT_MISMATCH"
    | "DISABLED"
    | "INVALID_CONFIGURATION"
    | "PENDING_CONFIGURATION"
    | "FAILED";
  deliveryStage?: WalletDeliveryStage;
  failureCategory?: WalletFailureCategory;
  externalId?: string;
  addToWalletUrl?: string;
  syncedVersion?: number;
  registeredDevicesCount?: number;
  eligibleDevicesCount?: number;
  apnsAcceptedCount?: number;
  invalidTokensRemovedCount?: number;
  stale410PreservedCount?: number;
  failedCount?: number;
  retryableFailure?: boolean;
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
