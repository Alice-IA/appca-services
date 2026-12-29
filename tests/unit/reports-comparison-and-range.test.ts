import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportsKpiGrid } from "@/components/reports/reports-view";
import {
  buildReportsOverviewRequestPath,
  resolveReportPeriodWindow,
  validateCustomDateRangeInput,
} from "@/lib/features/reports/period-window";
import {
  computeReportsOverviewFromDataset,
  type ReportDataset,
} from "@/lib/features/reports/reports-service";

const BIZ_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRANCH_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EMP_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PROG_VISITS_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function buildControlledComparisonDataset(): ReportDataset {
  // Current window: CUSTOM 2026-12-08T00:00:00Z -> 2026-12-15T00:00:00Z (7 days)
  // Previous window: 2026-12-01T00:00:00Z -> 2026-12-08T00:00:00Z (7 days)
  return {
    businessId: BIZ_ID,
    businessName: "Negocio Comparación",
    branches: [{ id: BRANCH_ID, name: "Sucursal Principal" }],
    employees: [
      { id: EMP_ID, fullName: "Operador Prueba", status: "ACTIVE", branchId: BRANCH_ID },
    ],
    programs: [
      {
        id: PROG_VISITS_ID,
        name: "Tarjeta Visitas",
        type: "VISITS",
        branchIds: [BRANCH_ID],
        rules: {
          programType: "VISITS",
          stampsRequired: 8,
          stampsPerVisit: 1,
          minPurchaseMinor: null,
          rewardName: "Café gratis",
          cooldownMinutes: 60,
          allowSurplusRollover: true,
        },
        rewards: [{ id: "r-1", name: "Café gratis", requiredBalance: 8 }],
      },
    ],
    customers: [
      { id: "c-base-1", fullName: "Cliente Base 1", email: "c1@test.mx" },
      { id: "c-base-2", fullName: "Cliente Base 2", email: "c2@test.mx" },
      { id: "c-prev-1", fullName: "Cliente Previo 1", email: "p1@test.mx" },
      { id: "c-prev-2", fullName: "Cliente Previo 2", email: "p2@test.mx" },
      { id: "c-curr-1", fullName: "Cliente Actual 1", email: "n1@test.mx" },
      { id: "c-curr-2", fullName: "Cliente Actual 2", email: "n2@test.mx" },
      { id: "c-curr-3", fullName: "Cliente Actual 3", email: "n3@test.mx" },
    ],
    accounts: [
      // Enrolled before previous period (2 active baseline)
      { id: "a-b1", customerId: "c-base-1", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 3, enrolledAt: "2026-11-10T12:00:00.000Z" },
      { id: "a-b2", customerId: "c-base-2", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 2, enrolledAt: "2026-11-15T12:00:00.000Z" },
      // Enrolled during PREVIOUS period (Dec 1 - Dec 7) => previous newCustomers = 2, previous activeAccounts = 4
      { id: "a-p1", customerId: "c-prev-1", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 2, enrolledAt: "2026-12-02T12:00:00.000Z" },
      { id: "a-p2", customerId: "c-prev-2", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 1, enrolledAt: "2026-12-04T12:00:00.000Z" },
      // Enrolled during CURRENT period (Dec 8 - Dec 14) => current newCustomers = 3 (+50%), current activeAccounts = 7 (+75%)
      { id: "a-c1", customerId: "c-curr-1", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 1, enrolledAt: "2026-12-09T12:00:00.000Z" },
      { id: "a-c2", customerId: "c-curr-2", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 1, enrolledAt: "2026-12-10T12:00:00.000Z" },
      { id: "a-c3", customerId: "c-curr-3", programId: PROG_VISITS_ID, status: "ACTIVE", balance: 1, enrolledAt: "2026-12-12T12:00:00.000Z" },
    ],
    operations: [
      // Historical visits before Dec 1 so c-base-1 and c-base-2 are returning customers in BOTH periods
      { id: "op-h1", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-1", loyaltyAccountId: "a-b1", programId: PROG_VISITS_ID, operationType: "VISIT", purchaseAmountMinor: 15000, status: "COMPLETED", occurredAt: "2026-11-20T15:00:00.000Z", earnedAmount: 1 },
      { id: "op-h2", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-2", loyaltyAccountId: "a-b2", programId: PROG_VISITS_ID, operationType: "VISIT", purchaseAmountMinor: 15000, status: "COMPLETED", occurredAt: "2026-11-22T15:00:00.000Z", earnedAmount: 1 },

      // PREVIOUS period (Dec 1 - Dec 7):
      // 4 stamps issued, 2 redemptions, returning avg ticket = $200.00 (20000 minor)
      { id: "op-p1", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-1", loyaltyAccountId: "a-b1", programId: PROG_VISITS_ID, operationType: "VISIT", purchaseAmountMinor: 20000, status: "COMPLETED", occurredAt: "2026-12-02T15:00:00.000Z", earnedAmount: 2 },
      { id: "op-p2", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-2", loyaltyAccountId: "a-b2", programId: PROG_VISITS_ID, operationType: "VISIT", purchaseAmountMinor: 20000, status: "COMPLETED", occurredAt: "2026-12-05T15:00:00.000Z", earnedAmount: 2 },
      { id: "op-pr1", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-1", loyaltyAccountId: "a-b1", programId: PROG_VISITS_ID, operationType: "REDEMPTION", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: "2026-12-06T15:00:00.000Z", earnedAmount: 0 },
      { id: "op-pr2", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-2", loyaltyAccountId: "a-b2", programId: PROG_VISITS_ID, operationType: "REDEMPTION", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: "2026-12-06T16:00:00.000Z", earnedAmount: 0 },

      // CURRENT period (Dec 8 - Dec 14):
      // 6 stamps issued (+50%), 1 redemption (-50%), returning avg ticket = $300.00 (+50%)
      { id: "op-c1", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-1", loyaltyAccountId: "a-b1", programId: PROG_VISITS_ID, operationType: "VISIT", purchaseAmountMinor: 30000, status: "COMPLETED", occurredAt: "2026-12-09T15:00:00.000Z", earnedAmount: 3 },
      { id: "op-c2", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-2", loyaltyAccountId: "a-b2", programId: PROG_VISITS_ID, operationType: "VISIT", purchaseAmountMinor: 30000, status: "COMPLETED", occurredAt: "2026-12-11T15:00:00.000Z", earnedAmount: 3 },
      { id: "op-cr1", branchId: BRANCH_ID, employeeId: EMP_ID, customerId: "c-base-1", loyaltyAccountId: "a-b1", programId: PROG_VISITS_ID, operationType: "REDEMPTION", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: "2026-12-12T15:00:00.000Z", earnedAmount: 0 },
    ],
  };
}

describe("Reports comparison KPIs (previous values + variation vs honest 'Sin referencia previa')", () => {
  it("shows both previous period value and percentage delta for all KPIs when comparable previous data exists", () => {
    const dataset = buildControlledComparisonDataset();
    const overview = computeReportsOverviewFromDataset(dataset, {
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      customStartAt: "2026-12-08T00:00:00.000Z",
      customEndAt: "2026-12-15T00:00:00.000Z",
      now: new Date("2026-12-16T18:00:00.000Z"),
    });

    expect(overview.kpis.current.activeAccounts).toBe(7);
    expect(overview.kpis.previous?.activeAccounts).toBe(4);
    expect(overview.kpis.deltas.activeAccounts?.deltaPct).toBe(75);

    expect(overview.kpis.current.newCustomers).toBe(3);
    expect(overview.kpis.previous?.newCustomers).toBe(2);
    expect(overview.kpis.deltas.newCustomers?.deltaPct).toBe(50);

    expect(overview.kpis.current.rewardsIssued.visits).toBe(6);
    expect(overview.kpis.previous?.rewardsIssued.visits).toBe(4);
    expect(overview.kpis.deltas.visitsIssued?.deltaPct).toBe(50);

    expect(overview.kpis.current.redemptionsCount).toBe(1);
    expect(overview.kpis.previous?.redemptionsCount).toBe(2);
    expect(overview.kpis.deltas.redemptionsCount?.deltaPct).toBe(-50);

    expect(overview.kpis.current.returningAvgTicketMinor).toBe(30000);
    expect(overview.kpis.previous?.returningAvgTicketMinor).toBe(20000);
    expect(overview.kpis.deltas.returningAvgTicket?.deltaPct).toBe(50);

    const html = renderToStaticMarkup(
      React.createElement(ReportsKpiGrid, {
        kpis: overview.kpis,
        comparisonEnabled: true,
      })
    );

    // Must display both previous period values AND deltas
    expect(html).toContain("Anterior:");
    expect(html).toContain("+75%");
    expect(html).toContain("+50%");
    expect(html).toContain("-50%");
    expect(html).toContain("4 sellos");
    expect(html).toContain("200.00");
    expect(html).toContain("300.00");
    expect(html).not.toContain("Sin referencia previa");
  });

  it("shows 'Sin referencia previa' honestly when previous period truly has no comparable baseline, and shows -100% when current drops to 0 from non-zero previous", () => {
    const dataset = buildControlledComparisonDataset();
    // Query a period right after first activity where the prior window has ZERO activity
    const noPrevOverview = computeReportsOverviewFromDataset(dataset, {
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      customStartAt: "2026-11-18T00:00:00.000Z",
      customEndAt: "2026-11-25T00:00:00.000Z",
      now: new Date("2026-12-16T18:00:00.000Z"),
    });

    expect(noPrevOverview.kpis.previous?.newCustomers).toBe(1);
    expect(noPrevOverview.kpis.previous?.rewardsIssued.visits).toBe(0);
    expect(noPrevOverview.kpis.deltas.visitsIssued?.noPreviousReference).toBe(true);

    const noPrevHtml = renderToStaticMarkup(
      React.createElement(ReportsKpiGrid, {
        kpis: noPrevOverview.kpis,
        comparisonEnabled: true,
      })
    );
    expect(noPrevHtml).toContain("Sin referencia previa");

    // Current period with 0 visits following a period with 6 visits => should still show 0 sellos, Anterior: 6 sellos, -100%
    const dropToZeroOverview = computeReportsOverviewFromDataset(dataset, {
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      customStartAt: "2026-12-15T00:00:00.000Z",
      customEndAt: "2026-12-22T00:00:00.000Z",
      now: new Date("2026-12-22T18:00:00.000Z"),
    });

    expect(dropToZeroOverview.kpis.current.rewardsIssued.visits).toBe(0);
    expect(dropToZeroOverview.kpis.previous?.rewardsIssued.visits).toBe(6);
    expect(dropToZeroOverview.kpis.deltas.visitsIssued?.deltaPct).toBe(-100);

    const dropHtml = renderToStaticMarkup(
      React.createElement(ReportsKpiGrid, {
        kpis: dropToZeroOverview.kpis,
        comparisonEnabled: true,
      })
    );
    expect(dropHtml).toContain("0 sellos");
    expect(dropHtml).toContain("6 sellos");
    expect(dropHtml).toContain("-100%");

    // When comparison is disabled ("NONE"), neither "Anterior:" nor "Sin referencia previa" is rendered
    const noCompareHtml = renderToStaticMarkup(
      React.createElement(ReportsKpiGrid, {
        kpis: noPrevOverview.kpis,
        comparisonEnabled: false,
      })
    );
    expect(noCompareHtml).not.toContain("Anterior:");
    expect(noCompareHtml).not.toContain("Sin referencia previa");
  });
});

describe("Reports invalid custom date range validation, fetch blocking & recovery", () => {
  it("blocks API fetching for reversed or malformed custom dates while preserving validation message, and resumes fetching on a valid range", () => {
    const invalid = validateCustomDateRangeInput("2026-12-20", "2026-12-10");
    expect(invalid.status).toBe("invalid");
    expect(invalid.errorMessage).toBe(
      "El rango personalizado es inválido (fin debe ser mayor que inicio)."
    );
    expect(invalid.startIso).toBeNull();
    expect(invalid.endIso).toBeNull();

    const invalidPlan = buildReportsOverviewRequestPath({
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      businessId: BIZ_ID,
      customStart: "2026-12-20",
      customEnd: "2026-12-10",
    });
    expect(invalidPlan.shouldFetch).toBe(false);
    expect(invalidPlan.path).toBeNull();
    expect(invalidPlan.validationError).toContain("inválido");

    // Incomplete range does not fetch and shows no premature error
    const incompletePlan = buildReportsOverviewRequestPath({
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      businessId: BIZ_ID,
      customStart: "2026-12-01",
      customEnd: "",
    });
    expect(incompletePlan.shouldFetch).toBe(false);
    expect(incompletePlan.path).toBeNull();
    expect(incompletePlan.validationError).toBeNull();

    // Valid single-day custom range fetches cleanly
    const sameDayPlan = buildReportsOverviewRequestPath({
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      businessId: BIZ_ID,
      customStart: "2026-12-15",
      customEnd: "2026-12-15",
    });
    expect(sameDayPlan.shouldFetch).toBe(true);
    expect(sameDayPlan.validationError).toBeNull();
    expect(sameDayPlan.path).toContain("/api/reports/overview?");
    expect(sameDayPlan.path).toContain("preset=CUSTOM");

    // Returning to a valid multi-day custom range or standard preset clears validation & builds query
    const recoveredPlan = buildReportsOverviewRequestPath({
      preset: "CUSTOM",
      comparison: "PREVIOUS_PERIOD",
      businessId: BIZ_ID,
      customStart: "2026-12-08",
      customEnd: "2026-12-14",
    });
    expect(recoveredPlan.shouldFetch).toBe(true);
    expect(recoveredPlan.validationError).toBeNull();
    expect(recoveredPlan.path).toContain("startDate=");
    expect(recoveredPlan.path).toContain("endDate=");

    // Backend window resolver also rejects reversed custom ranges
    expect(() =>
      resolveReportPeriodWindow({
        preset: "CUSTOM",
        customStartAt: "2026-12-20T00:00:00.000Z",
        customEndAt: "2026-12-10T23:59:59.000Z",
      })
    ).toThrow(/inválido/i);

    // Verify ReportsView hides stale KPIs while custom range is invalid and clears errors on valid fetch
    const reportsViewSource = fs.readFileSync(
      path.join(process.cwd(), "components", "reports", "reports-view.tsx"),
      "utf8"
    );
    expect(reportsViewSource).toContain("buildReportsOverviewRequestPath");
    expect(reportsViewSource).toContain("isCustomRangeInvalid");
    expect(reportsViewSource).toContain("Indicadores no aplicables para este rango de fechas");
    expect(reportsViewSource).toContain("data && !errorMessage");
  });
});
