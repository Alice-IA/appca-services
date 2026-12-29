// ============================================================================
// Pulso — Core Backend Domain Types (1:1 aligned with PostgreSQL migrations)
// ============================================================================

export type BusinessStatus = "ACTIVE" | "SUSPENDED" | "ARCHIVED";
export type MembershipRole = "OWNER" | "ADMIN" | "EMPLOYEE";
export type MembershipStatus = "ACTIVE" | "INVITED" | "SUSPENDED" | "REMOVED";
export type BranchStatus = "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type EmployeeStatus = "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type CustomerStatus = "ACTIVE" | "BLOCKED" | "MERGED" | "DELETED";

export type CommunicationChannel = "APPLE_WALLET" | "GOOGLE_WALLET" | "EMAIL";
export type ConsentPurpose = "OPERATIONAL" | "PROMOTIONAL";
export type ConsentStatus = "GRANTED" | "REVOKED";

export type LoyaltyProgramType = "POINTS" | "CASHBACK" | "VISITS";
export type LoyaltyProgramStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";
export type LoyaltyAccountStatus = "ACTIVE" | "SUSPENDED" | "CLOSED";
export type WelcomeBonusStatus = "NOT_APPLICABLE" | "PENDING" | "CREDITED";
export type CardTokenStatus = "ACTIVE" | "REVOKED";
export type RewardStatus = "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type RewardEntitlementStatus =
  | "AVAILABLE"
  | "REDEEMED"
  | "EXPIRED"
  | "REVOKED";

export type CommercialOperationType =
  | "PURCHASE"
  | "VISIT"
  | "REDEMPTION"
  | "ADJUSTMENT"
  | "REVERSAL";

export type CommercialOperationStatus = "COMPLETED" | "REVERSED" | "FAILED";
export type LedgerMovementType =
  | "EARN"
  | "REDEEM"
  | "ADJUSTMENT"
  | "EXPIRATION"
  | "REVERSAL";

export type LedgerUnitType = "POINTS" | "VISITS" | "CASHBACK_MINOR";
export type WalletPlatform = "APPLE" | "GOOGLE";
export type WalletPassStatus = "PENDING" | "ACTIVE" | "REVOKED" | "FAILED";
export type OutboxEventStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";

export type NotificationStatus =
  | "PENDING"
  | "SENT"
  | "ACCEPTED"
  | "FAILED"
  | "SKIPPED_NO_CONSENT"
  | "SKIPPED_RATE_LIMIT";

export type CampaignAudienceType = "INACTIVE" | "NEAR_REWARD" | "MANUAL";
export type CampaignStatus =
  | "DRAFT"
  | "SCHEDULED"
  | "DISPATCHING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export type RoundingStrategy = "FLOOR" | "ROUND_HALF_UP" | "CEIL";

export interface VisitsProgramRules {
  programType: "VISITS";
  stampsRequired: number;
  stampsPerVisit: number;
  welcomeStamps?: number;
  minPurchaseMinor: number | null;
  rewardName: string;
  cooldownMinutes: number;
  allowSurplusRollover: boolean;
}

export interface PointsProgramRules {
  programType: "POINTS";
  pointsPerUnit: number;
  currencyUnitMinor: number; // e.g. 1000 = $10.00 MXN
  welcomePoints?: number;
  rounding: RoundingStrategy;
  minPurchaseMinor: number | null;
  maxPointsPerOperation: number | null;
}

export interface CashbackProgramRules {
  programType: "CASHBACK";
  cashbackBps: number; // basis points: 500 = 5.00%
  rounding: RoundingStrategy;
  minPurchaseMinor: number | null;
  minRedeemMinor: number | null;
  maxEarnPerOperationMinor: number | null;
}

export type LoyaltyProgramRules =
  | VisitsProgramRules
  | PointsProgramRules
  | CashbackProgramRules;

export interface BusinessSettings {
  inactivity_days: number;
  points_near_reward_pct: number;
  operator_session_ttl_hours: number;
}

export interface BusinessRecord {
  id: string;
  name: string;
  slug: string;
  legal_name: string | null;
  industry: string | null;
  logo_url: string | null;
  email: string | null;
  phone: string | null;
  currency: string;
  locale: string;
  timezone: string;
  status: BusinessStatus;
  settings: BusinessSettings;
  created_at: string;
  updated_at: string;
}

export interface BranchRecord {
  id: string;
  business_id: string;
  name: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  phone: string | null;
  timezone: string | null;
  status: BranchStatus;
  created_at: string;
  updated_at: string;
}

export interface EmployeeRecord {
  id: string;
  business_id: string;
  membership_id: string | null;
  full_name: string;
  username: string | null;
  email: string | null;
  status: EmployeeStatus;
  deactivated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoyaltyProgramRecord {
  id: string;
  business_id: string;
  name: string;
  description: string | null;
  type: LoyaltyProgramType;
  status: LoyaltyProgramStatus;
  enrollment_slug: string;
  published_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoyaltyAccountRecord {
  id: string;
  business_id: string;
  customer_id: string;
  program_id: string;
  status: LoyaltyAccountStatus;
  balance: number;
  lifetime_earned: number;
  lifetime_redeemed: number;
  balance_version: number;
  welcome_bonus_status?: WelcomeBonusStatus;
  welcome_bonus_amount?: number;
  welcome_bonus_program_version_id?: string | null;
  enrolled_at: string;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type StorageBucketName = "public-brand-assets" | "private-business-files";
export type BrandAssetPurpose = "logos" | "cards" | "icons" | "avatars";
