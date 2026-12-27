import type { EmployeeStatus, LoyaltyProgramType } from "@/lib/types/domain";

export type ReportDatePreset =
  | "TODAY"
  | "YESTERDAY"
  | "THIS_WEEK"
  | "LAST_WEEK"
  | "LAST_7_DAYS"
  | "LAST_30_DAYS"
  | "THIS_MONTH"
  | "LAST_MONTH"
  | "CUSTOM";

export type ReportComparisonMode = "PREVIOUS_PERIOD" | "NONE";
export type DeltaTone = "positive" | "negative" | "neutral";

export interface ResolvedPeriodWindow {
  preset: ReportDatePreset;
  timezone: string;
  startAt: string; // inclusive UTC ISO
  endAt: string; // exclusive UTC ISO
  isPartial: boolean;
  label: string;
  comparison: {
    startAt: string;
    endAt: string;
    label: string;
    matchedElapsedMs: boolean;
  } | null;
}

export interface RewardsIssuedByUnit {
  visits: number;
  points: number;
  cashbackMinor: number;
}

export interface ReportKpisSnapshot {
  activeAccounts: number;
  newCustomers: number;
  rewardsIssued: RewardsIssuedByUnit;
  redemptionsCount: number;
  cashbackRedeemedMinor: number;
  returningAvgTicketMinor: number | null;
  returningEligiblePurchases: number;
  totalCompletedVisits: number;
  purchaseAmountCoveragePct: number | null;
}

export interface RelativeDelta {
  deltaPct: number | null;
  noPreviousReference: boolean;
  tone: DeltaTone;
}

export interface RetentionSnapshot {
  returningCustomers: number;
  activeCustomers: number;
  returningSharePct: number | null;
}

export interface RetentionTrendPoint {
  periodStart: string;
  label: string;
  activeCustomers: number;
  returningCustomers: number;
  returningSharePct: number | null;
}

export interface EmployeeActivityRow {
  employeeId: string;
  fullName: string;
  status: EmployeeStatus;
  branchName: string;
  operationsCount: number;
  redemptionsCount: number;
  emitted: RewardsIssuedByUnit;
  registeredSalesMinor: number | null;
}

export interface InactiveCustomerRow {
  customerId: string;
  fullName: string;
  email: string | null;
  loyaltyAccountId: string;
  programId: string;
  programName: string;
  programType: LoyaltyProgramType;
  balance: number;
  lastVisitAt: string;
  daysInactive: number;
}

export interface NearRewardCustomerRow {
  customerId: string;
  fullName: string;
  email: string | null;
  loyaltyAccountId: string;
  programId: string;
  programName: string;
  programType: LoyaltyProgramType;
  segmentKind: "NEAR_REWARD" | "CASHBACK_AVAILABLE";
  currentProgress: number;
  targetValue: number | null;
  remainingValue: number;
  rewardLabel: string;
  completionPct: number;
}

export interface ExecutiveSummary {
  headline: string;
  subheadline: string;
  returningDeltaPp: number | null;
  avgTicketDeltaPct: number | null;
  activityTrend: "UP" | "DOWN" | "FLAT" | "INSUFFICIENT_DATA";
}

export interface PeriodHighlight {
  id: string;
  text: string;
  tone: DeltaTone;
}

export interface ReportsFilterOption {
  id: string;
  name: string;
  type?: LoyaltyProgramType;
}

export interface ReportsOverviewPayload {
  source: "live" | "unconfigured";
  businessId: string | null;
  businessName: string;
  period: ResolvedPeriodWindow;
  filters: {
    branchId: string | null;
    programId: string | null;
    comparison: ReportComparisonMode;
    branches: ReportsFilterOption[];
    programs: ReportsFilterOption[];
  };
  hasEnoughData: boolean;
  summary: ExecutiveSummary;
  kpis: {
    current: ReportKpisSnapshot;
    previous: ReportKpisSnapshot | null;
    deltas: {
      activeAccounts: RelativeDelta | null;
      newCustomers: RelativeDelta | null;
      redemptionsCount: RelativeDelta | null;
      returningAvgTicket: RelativeDelta | null;
      visitsIssued: RelativeDelta | null;
      pointsIssued: RelativeDelta | null;
      cashbackIssued: RelativeDelta | null;
    };
  };
  retention: {
    current: RetentionSnapshot;
    previous: RetentionSnapshot | null;
    deltaPercentagePoints: number | null;
    trend: RetentionTrendPoint[];
  };
  highlights: PeriodHighlight[];
  employeeActivity: EmployeeActivityRow[];
  inactiveCustomers: {
    thresholdDays: number;
    calculatedAt: string;
    totalCount: number;
    items: InactiveCustomerRow[];
  };
  nearRewardCustomers: {
    pointsThresholdPct: number;
    totalCount: number;
    items: NearRewardCustomerRow[];
  };
}
