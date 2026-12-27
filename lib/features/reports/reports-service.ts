import type { InsForgeClient } from "@insforge/sdk";
import { createCorrelationId, unwrapSdkResponse } from "@/lib/insforge/errors";
import type {
  EmployeeStatus,
  LoyaltyProgramRules,
  LoyaltyProgramType,
} from "@/lib/types/domain";
import {
  calculatePercentagePointDelta,
  calculateRelativeDeltaPct,
  generateExecutiveSummary,
  generatePeriodHighlights,
} from "./metrics-math";
import { resolveReportPeriodWindow } from "./period-window";
import type {
  EmployeeActivityRow,
  InactiveCustomerRow,
  NearRewardCustomerRow,
  ReportComparisonMode,
  ReportDatePreset,
  ReportKpisSnapshot,
  ReportsFilterOption,
  ReportsOverviewPayload,
  RetentionSnapshot,
  RetentionTrendPoint,
} from "./types";

export interface ReportsQueryParams {
  businessId: string;
  businessName: string;
  preset: ReportDatePreset;
  timezone: string;
  comparison: ReportComparisonMode;
  branchId?: string | null;
  programId?: string | null;
  customStartAt?: string;
  customEndAt?: string;
  inactivityDays?: number;
  pointsNearRewardPct?: number;
  branches: ReportsFilterOption[];
  programs: ReportsFilterOption[];
  now?: Date;
}

/**
 * Fetches live reports strictly via aggregated PostgreSQL RPCs in InsForge.
 */
export async function fetchLiveReportsOverview(params: {
  userClient: InsForgeClient;
  query: ReportsQueryParams;
  correlationId?: string;
}): Promise<ReportsOverviewPayload> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const q = params.query;
  const inactivityDays = q.inactivityDays ?? 21;
  const pointsThresholdPct = q.pointsNearRewardPct ?? 80;

  const period = resolveReportPeriodWindow({
    preset: q.preset,
    timezone: q.timezone,
    comparison: q.comparison,
    customStartAt: q.customStartAt,
    customEndAt: q.customEndAt,
    now: q.now,
  });

  // Always show 8-week trend window ending at period.endAt for meaningful trend chart
  const trendEndMs = new Date(period.endAt).getTime();
  const trendStartAt = new Date(trendEndMs - 56 * 86_400_000).toISOString();

  const baseFilter = {
    p_business_id: q.businessId,
    p_branch_id: q.branchId ?? null,
    p_program_id: q.programId ?? null,
  };

  const [
    currKpiRes,
    prevKpiRes,
    currRetRes,
    prevRetRes,
    trendRes,
    empRes,
    inactiveRes,
    nearRes,
  ] = await Promise.all([
    params.userClient.database.rpc("get_report_kpis", {
      ...baseFilter,
      p_start_at: period.startAt,
      p_end_at: period.endAt,
    }),
    period.comparison
      ? params.userClient.database.rpc("get_report_kpis", {
          ...baseFilter,
          p_start_at: period.comparison.startAt,
          p_end_at: period.comparison.endAt,
        })
      : Promise.resolve({ data: null, error: null }),
    params.userClient.database.rpc("get_retention_metrics", {
      ...baseFilter,
      p_start_at: period.startAt,
      p_end_at: period.endAt,
    }),
    period.comparison
      ? params.userClient.database.rpc("get_retention_metrics", {
          ...baseFilter,
          p_start_at: period.comparison.startAt,
          p_end_at: period.comparison.endAt,
        })
      : Promise.resolve({ data: null, error: null }),
    params.userClient.database.rpc("get_retention_trend", {
      ...baseFilter,
      p_start_at: trendStartAt,
      p_end_at: period.endAt,
      p_timezone: period.timezone,
    }),
    params.userClient.database.rpc("get_employee_activity", {
      ...baseFilter,
      p_start_at: period.startAt,
      p_end_at: period.endAt,
    }),
    params.userClient.database.rpc("get_inactive_customers", {
      ...baseFilter,
      p_inactivity_days: inactivityDays,
      p_limit: 50,
      p_offset: 0,
    }),
    params.userClient.database.rpc("get_near_reward_customers", {
      ...baseFilter,
      p_points_threshold_pct: pointsThresholdPct,
      p_limit: 50,
      p_offset: 0,
    }),
  ]);

  const currentKpis = unwrapSdkResponse<ReportKpisSnapshot>(
    currKpiRes,
    "No se pudieron calcular los indicadores del periodo.",
    correlationId
  );
  const previousKpis = period.comparison
    ? unwrapSdkResponse<ReportKpisSnapshot>(
        prevKpiRes,
        "No se pudo calcular el periodo de comparación.",
        correlationId
      )
    : null;
  const currentRetention = unwrapSdkResponse<RetentionSnapshot>(
    currRetRes,
    "No se pudo calcular la retención de clientes.",
    correlationId
  );
  const previousRetention = period.comparison
    ? unwrapSdkResponse<RetentionSnapshot>(
        prevRetRes,
        "No se pudo calcular la retención previa.",
        correlationId
      )
    : null;
  const trend = unwrapSdkResponse<RetentionTrendPoint[]>(
    trendRes,
    "No se pudo obtener la tendencia semanal.",
    correlationId
  );
  const employeeActivity = unwrapSdkResponse<EmployeeActivityRow[]>(
    empRes,
    "No se pudo obtener la actividad por empleado.",
    correlationId
  );
  const inactiveCustomers = unwrapSdkResponse<{
    thresholdDays: number;
    calculatedAt: string;
    totalCount: number;
    items: InactiveCustomerRow[];
  }>(inactiveRes, "No se pudieron consultar los clientes inactivos.", correlationId);

  const nearRewardCustomers = unwrapSdkResponse<{
    pointsThresholdPct: number;
    totalCount: number;
    items: NearRewardCustomerRow[];
  }>(
    nearRes,
    "No se pudieron consultar los clientes cerca del premio.",
    correlationId
  );

  return assembleReportsOverview({
    source: "live",
    query: q,
    period,
    currentKpis,
    previousKpis,
    currentRetention,
    previousRetention,
    trend,
    employeeActivity,
    inactiveCustomers,
    nearRewardCustomers,
  });
}

export function assembleReportsOverview(params: {
  source: "live" | "unconfigured";
  query: ReportsQueryParams;
  period: ReturnType<typeof resolveReportPeriodWindow>;
  currentKpis: ReportKpisSnapshot;
  previousKpis: ReportKpisSnapshot | null;
  currentRetention: RetentionSnapshot;
  previousRetention: RetentionSnapshot | null;
  trend: RetentionTrendPoint[];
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
}): ReportsOverviewPayload {
  const {
    source,
    query,
    period,
    currentKpis,
    previousKpis,
    currentRetention,
    previousRetention,
    trend,
    employeeActivity,
    inactiveCustomers,
    nearRewardCustomers,
  } = params;

  const hasEnoughData =
    currentKpis.totalCompletedVisits > 0 ||
    currentKpis.redemptionsCount > 0 ||
    currentKpis.newCustomers > 0 ||
    currentKpis.activeAccounts > 0;

  const summary = generateExecutiveSummary({
    preset: query.preset,
    currentKpis,
    previousKpis,
    currentRetention,
    previousRetention,
  });

  const highlights = generatePeriodHighlights({
    currentKpis,
    previousKpis,
    currentRetention,
    previousRetention,
    inactiveTotalCount: inactiveCustomers.totalCount,
    inactiveThresholdDays: inactiveCustomers.thresholdDays,
    nearRewardTotalCount: nearRewardCustomers.totalCount,
  });

  const deltaPercentagePoints = calculatePercentagePointDelta(
    currentRetention.returningSharePct,
    previousRetention?.returningSharePct ?? null
  );

  return {
    source,
    businessId: query.businessId,
    businessName: query.businessName,
    period,
    filters: {
      branchId: query.branchId ?? null,
      programId: query.programId ?? null,
      comparison: query.comparison,
      branches: query.branches,
      programs: query.programs,
    },
    hasEnoughData,
    summary,
    kpis: {
      current: currentKpis,
      previous: previousKpis,
      deltas: {
        activeAccounts: calculateRelativeDeltaPct(
          currentKpis.activeAccounts,
          previousKpis?.activeAccounts ?? null
        ),
        newCustomers: calculateRelativeDeltaPct(
          currentKpis.newCustomers,
          previousKpis?.newCustomers ?? null
        ),
        redemptionsCount: calculateRelativeDeltaPct(
          currentKpis.redemptionsCount,
          previousKpis?.redemptionsCount ?? null
        ),
        returningAvgTicket: calculateRelativeDeltaPct(
          currentKpis.returningAvgTicketMinor,
          previousKpis?.returningAvgTicketMinor ?? null
        ),
        visitsIssued: calculateRelativeDeltaPct(
          currentKpis.rewardsIssued.visits,
          previousKpis?.rewardsIssued.visits ?? null
        ),
        pointsIssued: calculateRelativeDeltaPct(
          currentKpis.rewardsIssued.points,
          previousKpis?.rewardsIssued.points ?? null
        ),
        cashbackIssued: calculateRelativeDeltaPct(
          currentKpis.rewardsIssued.cashbackMinor,
          previousKpis?.rewardsIssued.cashbackMinor ?? null
        ),
      },
    },
    retention: {
      current: currentRetention,
      previous: previousRetention,
      deltaPercentagePoints,
      trend,
    },
    highlights,
    employeeActivity,
    inactiveCustomers,
    nearRewardCustomers,
  };
}

// ============================================================================
// Pure In-Memory Analytical Reference Evaluator (for unit/integration tests
// and deterministic verification against the 8-week dev seed dataset)
// ============================================================================

export interface ReportDataset {
  businessId: string;
  businessName: string;
  branches: Array<{ id: string; name: string }>;
  employees: Array<{ id: string; fullName: string; status: EmployeeStatus; branchId: string }>;
  programs: Array<{
    id: string;
    name: string;
    type: LoyaltyProgramType;
    branchIds: string[];
    rules: LoyaltyProgramRules;
    rewards: Array<{ id: string; name: string; requiredBalance: number }>;
  }>;
  customers: Array<{ id: string; fullName: string; email: string | null }>;
  accounts: Array<{
    id: string;
    customerId: string;
    programId: string;
    status: "ACTIVE" | "SUSPENDED" | "CLOSED";
    balance: number;
    enrolledAt: string;
    closedAt?: string | null;
  }>;
  operations: Array<{
    id: string;
    branchId: string;
    employeeId: string;
    customerId: string;
    loyaltyAccountId: string;
    programId: string;
    commercialGroupId?: string | null;
    operationType: "PURCHASE" | "VISIT" | "REDEMPTION" | "ADJUSTMENT" | "REVERSAL";
    purchaseAmountMinor: number | null;
    status: "COMPLETED" | "REVERSED" | "FAILED";
    occurredAt: string;
    earnedAmount?: number;
  }>;
}

export function computeReportsOverviewFromDataset(
  dataset: ReportDataset,
  options: {
    preset: ReportDatePreset;
    timezone?: string;
    comparison?: ReportComparisonMode;
    branchId?: string | null;
    programId?: string | null;
    customStartAt?: string;
    customEndAt?: string;
    inactivityDays?: number;
    pointsNearRewardPct?: number;
    now?: Date;
  }
): ReportsOverviewPayload {
  const now = options.now ?? new Date();
  const timezone = options.timezone ?? "America/Mexico_City";
  const comparison = options.comparison ?? "PREVIOUS_PERIOD";
  const branchId = options.branchId ?? null;
  const programId = options.programId ?? null;
  const inactivityDays = options.inactivityDays ?? 21;
  const pointsThresholdPct = options.pointsNearRewardPct ?? 80;

  const period = resolveReportPeriodWindow({
    preset: options.preset,
    timezone,
    comparison,
    customStartAt: options.customStartAt,
    customEndAt: options.customEndAt,
    now,
  });

  const programMap = new Map(dataset.programs.map((p) => [p.id, p]));
  const branchMap = new Map(dataset.branches.map((b) => [b.id, b]));
  const employeeMap = new Map(dataset.employees.map((e) => [e.id, e]));
  const customerMap = new Map(dataset.customers.map((c) => [c.id, c]));

  const matchesProgramAndBranch = (pId: string, bId?: string): boolean => {
    if (programId && pId !== programId) return false;
    if (bId && branchId && bId !== branchId) return false;
    if (!bId && branchId) {
      const prog = programMap.get(pId);
      if (!prog || !prog.branchIds.includes(branchId)) return false;
    }
    return true;
  };

  const computeKpis = (startIso: string, endIso: string): ReportKpisSnapshot => {
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();

    const activeAccounts = dataset.accounts.filter((a) => {
      if (!matchesProgramAndBranch(a.programId)) return false;
      const enrolledMs = new Date(a.enrolledAt).getTime();
      const closedMs = a.closedAt ? new Date(a.closedAt).getTime() : Infinity;
      return enrolledMs < endMs && a.status === "ACTIVE" && closedMs >= endMs;
    }).length;

    // Unique new customers by earliest enrollment
    const earliestByCustomer = new Map<string, number>();
    for (const acc of dataset.accounts) {
      if (!matchesProgramAndBranch(acc.programId)) continue;
      const ms = new Date(acc.enrolledAt).getTime();
      const prev = earliestByCustomer.get(acc.customerId);
      if (prev === undefined || ms < prev) earliestByCustomer.set(acc.customerId, ms);
    }
    let newCustomers = 0;
    for (const ms of earliestByCustomer.values()) {
      if (ms >= startMs && ms < endMs) newCustomers += 1;
    }

    let visits = 0;
    let points = 0;
    let cashbackMinor = 0;
    let redemptionsCount = 0;
    let cashbackRedeemedMinor = 0;

    const priorVisitors = new Set<string>();
    const dedupPurchases = new Map<
      string,
      { customerId: string; amount: number | null }
    >();

    for (const op of dataset.operations) {
      if (op.status !== "COMPLETED") continue;
      if (!matchesProgramAndBranch(op.programId, op.branchId)) continue;
      const ms = new Date(op.occurredAt).getTime();

      if ((op.operationType === "PURCHASE" || op.operationType === "VISIT") && ms < startMs) {
        priorVisitors.add(op.customerId);
      }

      if (ms < startMs || ms >= endMs) continue;

      const prog = programMap.get(op.programId);
      if (op.operationType === "PURCHASE" || op.operationType === "VISIT") {
        const earned = op.earnedAmount ?? 0;
        if (prog?.type === "VISITS") visits += earned;
        else if (prog?.type === "POINTS") points += earned;
        else if (prog?.type === "CASHBACK") cashbackMinor += earned;

        const key = op.commercialGroupId ?? op.id;
        const existing = dedupPurchases.get(key);
        const amt = op.purchaseAmountMinor ?? null;
        if (!existing || (amt !== null && (existing.amount === null || amt > existing.amount))) {
          dedupPurchases.set(key, { customerId: op.customerId, amount: amt });
        }
      } else if (op.operationType === "REDEMPTION") {
        redemptionsCount += 1;
        if (prog?.type === "CASHBACK" && op.purchaseAmountMinor) {
          cashbackRedeemedMinor += op.purchaseAmountMinor;
        }
      }
    }

    let totalCompletedVisits = 0;
    let visitsWithAmount = 0;
    let returningEligiblePurchases = 0;
    let returningAmountSum = 0;

    for (const entry of dedupPurchases.values()) {
      totalCompletedVisits += 1;
      if (entry.amount !== null && entry.amount > 0) {
        visitsWithAmount += 1;
        if (priorVisitors.has(entry.customerId)) {
          returningEligiblePurchases += 1;
          returningAmountSum += entry.amount;
        }
      }
    }

    return {
      activeAccounts,
      newCustomers,
      rewardsIssued: { visits, points, cashbackMinor },
      redemptionsCount,
      cashbackRedeemedMinor,
      returningAvgTicketMinor:
        returningEligiblePurchases > 0
          ? Math.round(returningAmountSum / returningEligiblePurchases)
          : null,
      returningEligiblePurchases,
      totalCompletedVisits,
      purchaseAmountCoveragePct:
        totalCompletedVisits > 0
          ? Math.round((visitsWithAmount / totalCompletedVisits) * 1000) / 10
          : null,
    };
  };

  const computeRetention = (startIso: string, endIso: string): RetentionSnapshot => {
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();

    const prior = new Set<string>();
    const active = new Set<string>();

    for (const op of dataset.operations) {
      if (op.status !== "COMPLETED") continue;
      if (op.operationType !== "PURCHASE" && op.operationType !== "VISIT") continue;
      if (!matchesProgramAndBranch(op.programId, op.branchId)) continue;
      const ms = new Date(op.occurredAt).getTime();
      if (ms < startMs) prior.add(op.customerId);
      else if (ms >= startMs && ms < endMs) active.add(op.customerId);
    }

    let returningCustomers = 0;
    for (const cId of active) {
      if (prior.has(cId)) returningCustomers += 1;
    }

    return {
      returningCustomers,
      activeCustomers: active.size,
      returningSharePct:
        active.size > 0
          ? Math.round((returningCustomers / active.size) * 1000) / 10
          : null,
    };
  };

  const currentKpis = computeKpis(period.startAt, period.endAt);
  const previousKpis = period.comparison
    ? computeKpis(period.comparison.startAt, period.comparison.endAt)
    : null;
  const currentRetention = computeRetention(period.startAt, period.endAt);
  const previousRetention = period.comparison
    ? computeRetention(period.comparison.startAt, period.comparison.endAt)
    : null;

  // 8-week retention trend ending at period.endAt
  const endMs = new Date(period.endAt).getTime();
  const trend: RetentionTrendPoint[] = [];
  for (let w = 7; w >= 0; w -= 1) {
    const bucketEnd = new Date(endMs - w * 7 * 86_400_000);
    const bucketStart = new Date(bucketEnd.getTime() - 7 * 86_400_000);
    const ret = computeRetention(bucketStart.toISOString(), bucketEnd.toISOString());
    trend.push({
      periodStart: bucketStart.toISOString(),
      label: bucketStart.toLocaleDateString("es-MX", { day: "2-digit", month: "short" }),
      activeCustomers: ret.activeCustomers,
      returningCustomers: ret.returningCustomers,
      returningSharePct: ret.returningSharePct,
    });
  }

  // Employee activity in period
  const startMs = new Date(period.startAt).getTime();
  const empAgg = new Map<
    string,
    EmployeeActivityRow & { seenGroups: Set<string>; salesTotal: number; hasSales: boolean }
  >();
  for (const op of dataset.operations) {
    if (op.status !== "COMPLETED") continue;
    if (!["PURCHASE", "VISIT", "REDEMPTION"].includes(op.operationType)) continue;
    if (!matchesProgramAndBranch(op.programId, op.branchId)) continue;
    const ms = new Date(op.occurredAt).getTime();
    if (ms < startMs || ms >= endMs) continue;

    const emp = employeeMap.get(op.employeeId);
    if (!emp) continue;
    let entry = empAgg.get(emp.id);
    if (!entry) {
      entry = {
        employeeId: emp.id,
        fullName: emp.fullName,
        status: emp.status,
        branchName: branchMap.get(op.branchId)?.name ?? "Sucursal",
        operationsCount: 0,
        redemptionsCount: 0,
        emitted: { visits: 0, points: 0, cashbackMinor: 0 },
        registeredSalesMinor: null,
        seenGroups: new Set<string>(),
        salesTotal: 0,
        hasSales: false,
      };
      empAgg.set(emp.id, entry);
    }

    entry.operationsCount += 1;
    const prog = programMap.get(op.programId);
    if (op.operationType === "REDEMPTION") {
      entry.redemptionsCount += 1;
    } else {
      const earned = op.earnedAmount ?? 0;
      if (prog?.type === "VISITS") entry.emitted.visits += earned;
      else if (prog?.type === "POINTS") entry.emitted.points += earned;
      else if (prog?.type === "CASHBACK") entry.emitted.cashbackMinor += earned;

      const grpKey = op.commercialGroupId ?? op.id;
      if (!entry.seenGroups.has(grpKey) && op.purchaseAmountMinor && op.purchaseAmountMinor > 0) {
        entry.seenGroups.add(grpKey);
        entry.salesTotal += op.purchaseAmountMinor;
        entry.hasSales = true;
      }
    }
  }

  const employeeActivity: EmployeeActivityRow[] = Array.from(empAgg.values())
    .map((e) => ({
      employeeId: e.employeeId,
      fullName: e.fullName,
      status: e.status,
      branchName: e.branchName,
      operationsCount: e.operationsCount,
      redemptionsCount: e.redemptionsCount,
      emitted: e.emitted,
      registeredSalesMinor: e.hasSales ? e.salesTotal : null,
    }))
    .sort((a, b) => b.operationsCount - a.operationsCount);

  // Inactive customers relative to NOW (> inactivityDays)
  const lastVisitByAccount = new Map<string, number>();
  for (const op of dataset.operations) {
    if (op.status !== "COMPLETED") continue;
    if (op.operationType !== "PURCHASE" && op.operationType !== "VISIT") continue;
    if (!matchesProgramAndBranch(op.programId, op.branchId)) continue;
    const ms = new Date(op.occurredAt).getTime();
    const prev = lastVisitByAccount.get(op.loyaltyAccountId);
    if (prev === undefined || ms > prev) lastVisitByAccount.set(op.loyaltyAccountId, ms);
  }

  const cutoffMs = now.getTime() - inactivityDays * 86_400_000;
  const inactiveItems: InactiveCustomerRow[] = [];
  for (const acc of dataset.accounts) {
    if (acc.status !== "ACTIVE") continue;
    const lastMs = lastVisitByAccount.get(acc.id);
    if (lastMs === undefined || lastMs >= cutoffMs) continue;
    const cust = customerMap.get(acc.customerId);
    const prog = programMap.get(acc.programId);
    if (!cust || !prog) continue;
    inactiveItems.push({
      customerId: cust.id,
      fullName: cust.fullName,
      email: cust.email,
      loyaltyAccountId: acc.id,
      programId: prog.id,
      programName: prog.name,
      programType: prog.type,
      balance: acc.balance,
      lastVisitAt: new Date(lastMs).toISOString(),
      daysInactive: Math.floor((now.getTime() - lastMs) / 86_400_000),
    });
  }
  inactiveItems.sort((a, b) => b.daysInactive - a.daysInactive);

  // Near-reward customers relative to current balance
  const nearItems: NearRewardCustomerRow[] = [];
  for (const acc of dataset.accounts) {
    if (acc.status !== "ACTIVE") continue;
    if (!matchesProgramAndBranch(acc.programId)) continue;
    const cust = customerMap.get(acc.customerId);
    const prog = programMap.get(acc.programId);
    if (!cust || !prog) continue;

    if (prog.rules.programType === "VISITS") {
      const remaining = prog.rules.stampsRequired - acc.balance;
      if (remaining === 1 || remaining === 2) {
        nearItems.push({
          customerId: cust.id,
          fullName: cust.fullName,
          email: cust.email,
          loyaltyAccountId: acc.id,
          programId: prog.id,
          programName: prog.name,
          programType: "VISITS",
          segmentKind: "NEAR_REWARD",
          currentProgress: acc.balance,
          targetValue: prog.rules.stampsRequired,
          remainingValue: remaining,
          rewardLabel: prog.rules.rewardName,
          completionPct: Math.round((acc.balance / prog.rules.stampsRequired) * 1000) / 10,
        });
      }
    } else if (prog.rules.programType === "POINTS") {
      const nextReward = [...prog.rewards]
        .filter((r) => r.requiredBalance > acc.balance)
        .sort((a, b) => a.requiredBalance - b.requiredBalance)[0];
      if (nextReward && acc.balance * 100 >= nextReward.requiredBalance * pointsThresholdPct) {
        nearItems.push({
          customerId: cust.id,
          fullName: cust.fullName,
          email: cust.email,
          loyaltyAccountId: acc.id,
          programId: prog.id,
          programName: prog.name,
          programType: "POINTS",
          segmentKind: "NEAR_REWARD",
          currentProgress: acc.balance,
          targetValue: nextReward.requiredBalance,
          remainingValue: nextReward.requiredBalance - acc.balance,
          rewardLabel: nextReward.name,
          completionPct: Math.round((acc.balance / nextReward.requiredBalance) * 1000) / 10,
        });
      }
    } else if (prog.rules.programType === "CASHBACK" && acc.balance > 0) {
      const minRedeem = prog.rules.minRedeemMinor;
      if (minRedeem && minRedeem > 0) {
        if (acc.balance < minRedeem && acc.balance * 100 >= minRedeem * 80) {
          nearItems.push({
            customerId: cust.id,
            fullName: cust.fullName,
            email: cust.email,
            loyaltyAccountId: acc.id,
            programId: prog.id,
            programName: prog.name,
            programType: "CASHBACK",
            segmentKind: "NEAR_REWARD",
            currentProgress: acc.balance,
            targetValue: minRedeem,
            remainingValue: minRedeem - acc.balance,
            rewardLabel: "Mínimo de canje",
            completionPct: Math.round((acc.balance / minRedeem) * 1000) / 10,
          });
        }
      } else {
        nearItems.push({
          customerId: cust.id,
          fullName: cust.fullName,
          email: cust.email,
          loyaltyAccountId: acc.id,
          programId: prog.id,
          programName: prog.name,
          programType: "CASHBACK",
          segmentKind: "CASHBACK_AVAILABLE",
          currentProgress: acc.balance,
          targetValue: null,
          remainingValue: 0,
          rewardLabel: "Cashback disponible",
          completionPct: 100,
        });
      }
    }
  }
  nearItems.sort((a, b) => b.completionPct - a.completionPct || a.remainingValue - b.remainingValue);

  return assembleReportsOverview({
    source: "live",
    query: {
      businessId: dataset.businessId,
      businessName: dataset.businessName,
      preset: options.preset,
      timezone,
      comparison,
      branchId,
      programId,
      branches: dataset.branches,
      programs: dataset.programs.map((p) => ({ id: p.id, name: p.name, type: p.type })),
      inactivityDays,
      pointsNearRewardPct: pointsThresholdPct,
      now,
    },
    period,
    currentKpis,
    previousKpis,
    currentRetention,
    previousRetention,
    trend,
    employeeActivity,
    inactiveCustomers: {
      thresholdDays: inactivityDays,
      calculatedAt: now.toISOString(),
      totalCount: inactiveItems.length,
      items: inactiveItems,
    },
    nearRewardCustomers: {
      pointsThresholdPct,
      totalCount: nearItems.length,
      items: nearItems,
    },
  });
}
