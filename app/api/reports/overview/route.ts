import { cookies } from "next/headers";
import { listUserBusinesses } from "@/lib/features/identity/business-service";
import {
  fetchLiveReportsOverview,
} from "@/lib/features/reports/reports-service";
import { resolveReportPeriodWindow } from "@/lib/features/reports/period-window";
import type {
  ReportComparisonMode,
  ReportDatePreset,
  ReportsOverviewPayload,
} from "@/lib/features/reports/types";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { isInsForgePublicConfigured } from "@/lib/insforge/env";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
  requireBusinessRole,
} from "@/lib/security/tenant-auth";
import {
  reportComparisonModeSchema,
  reportDatePresetSchema,
  uuidSchema,
} from "@/lib/validation/pulso-schemas";

function buildUnconfiguredEmptyPayload(params: {
  preset: ReportDatePreset;
  comparison: ReportComparisonMode;
  timezone: string;
}): ReportsOverviewPayload {
  const period = resolveReportPeriodWindow({
    preset: params.preset,
    comparison: params.comparison,
    timezone: params.timezone,
  });

  return {
    source: "unconfigured",
    businessId: null,
    businessName: "Sin conexión a InsForge",
    period,
    filters: {
      branchId: null,
      programId: null,
      comparison: params.comparison,
      branches: [],
      programs: [],
    },
    hasEnoughData: false,
    summary: {
      headline: "Conecta InsForge para consultar tus informes reales.",
      subheadline:
        "No se muestran cifras ficticias: configura NEXT_PUBLIC_INSFORGE_URL y las migraciones SQL para activar la analítica comercial.",
      returningDeltaPp: null,
      avgTicketDeltaPct: null,
      activityTrend: "INSUFFICIENT_DATA",
    },
    kpis: {
      current: {
        activeAccounts: 0,
        newCustomers: 0,
        rewardsIssued: { visits: 0, points: 0, cashbackMinor: 0 },
        redemptionsCount: 0,
        cashbackRedeemedMinor: 0,
        returningAvgTicketMinor: null,
        returningEligiblePurchases: 0,
        totalCompletedVisits: 0,
        purchaseAmountCoveragePct: null,
      },
      previous: null,
      deltas: {
        activeAccounts: null,
        newCustomers: null,
        redemptionsCount: null,
        returningAvgTicket: null,
        visitsIssued: null,
        pointsIssued: null,
        cashbackIssued: null,
      },
    },
    retention: {
      current: { returningCustomers: 0, activeCustomers: 0, returningSharePct: null },
      previous: null,
      deltaPercentagePoints: null,
      trend: [],
    },
    highlights: [],
    employeeActivity: [],
    inactiveCustomers: {
      thresholdDays: 21,
      calculatedAt: new Date().toISOString(),
      totalCount: 0,
      items: [],
    },
    nearRewardCustomers: {
      pointsThresholdPct: 80,
      totalCount: 0,
      items: [],
    },
  };
}

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const preset = reportDatePresetSchema.parse(
      url.searchParams.get("preset") ?? "THIS_WEEK"
    );
    const comparison = reportComparisonModeSchema.parse(
      url.searchParams.get("comparison") ?? "PREVIOUS_PERIOD"
    );
    const customStartAt = url.searchParams.get("startDate") ?? undefined;
    const customEndAt = url.searchParams.get("endDate") ?? undefined;
    const rawBranchId = url.searchParams.get("branchId");
    const rawProgramId = url.searchParams.get("programId");
    const requestedBusinessId = url.searchParams.get("businessId");

    const branchId = rawBranchId ? uuidSchema.parse(rawBranchId) : null;
    const programId = rawProgramId ? uuidSchema.parse(rawProgramId) : null;

    if (!isInsForgePublicConfigured()) {
      return jsonSuccess(
        buildUnconfiguredEmptyPayload({
          preset,
          comparison,
          timezone: "America/Mexico_City",
        }),
        200,
        correlationId
      );
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });

    const user = await requireAuthenticatedUser(userClient, correlationId);
    const businesses = await listUserBusinesses({
      userClient,
      userId: user.userId,
      correlationId,
    });

    const activeBiz =
      businesses.find((b) => b.business.id === requestedBusinessId) ??
      businesses[0] ??
      null;

    if (!activeBiz) {
      throw new PulsoBackendError({
        code: "NOT_FOUND",
        message: "No tienes un negocio registrado para consultar informes.",
        correlationId,
      });
    }

    await requireBusinessRole({
      client: userClient,
      userId: user.userId,
      businessId: activeBiz.business.id,
      allowedRoles: ["OWNER", "ADMIN"],
      correlationId,
    });

    const [branchesRes, programsRes] = await Promise.all([
      userClient.database
        .from("branches")
        .select("id, name")
        .eq("business_id", activeBiz.business.id)
        .neq("status", "ARCHIVED")
        .order("name", { ascending: true }),
      userClient.database
        .from("loyalty_programs")
        .select("id, name, type")
        .eq("business_id", activeBiz.business.id)
        .neq("status", "ARCHIVED")
        .order("name", { ascending: true }),
    ]);

    const overview = await fetchLiveReportsOverview({
      userClient,
      correlationId,
      query: {
        businessId: activeBiz.business.id,
        businessName: activeBiz.business.name,
        preset,
        timezone: activeBiz.business.timezone || "America/Mexico_City",
        comparison,
        branchId,
        programId,
        customStartAt,
        customEndAt,
        inactivityDays: activeBiz.business.settings?.inactivity_days ?? 21,
        pointsNearRewardPct:
          activeBiz.business.settings?.points_near_reward_pct ?? 80,
        branches: (branchesRes.data ?? []).map((b) => ({
          id: String(b.id),
          name: String(b.name),
        })),
        programs: (programsRes.data ?? []).map((p) => ({
          id: String(p.id),
          name: String(p.name),
          type: p.type as "POINTS" | "CASHBACK" | "VISITS",
        })),
      },
    });

    return jsonSuccess(overview, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible generar el informe analítico.",
      correlationId
    );
  }
}
