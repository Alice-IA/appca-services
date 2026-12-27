import type { ReportDataset } from "./reports-service";

function daysAgoIso(now: Date, days: number, hourOffset = 14): string {
  const d = new Date(now.getTime() - days * 86_400_000);
  d.setUTCHours(hourOffset, 15, 0, 0);
  return d.toISOString();
}

/**
 * Deterministic 8-week development & testing dataset for Pulso's 3 reference businesses:
 * 1. Café Central (5% Cashback + 5-stamp Visits, 2 branches, 4 employees incl. 1 inactive, reversals & grouped purchases)
 * 2. Barbería Central (5 visits -> free haircut, visits without purchase amounts -> tests "Datos insuficientes")
 * 3. Hamburguesas La Central (Points program with tiered rewards & >=80% near-reward customers)
 *
 * Strictly for development & automated testing — NEVER auto-loaded in production.
 */
export function buildCafeCentralSeedDataset(now = new Date("2026-12-17T18:00:00.000Z")): ReportDataset {
  const bizId = "10000000-0000-4000-8000-000000000001";
  const brCentro = "10000000-0000-4000-8000-000000000011";
  const brRoma = "10000000-0000-4000-8000-000000000012";
  const empAna = "10000000-0000-4000-8000-000000000021";
  const empDiego = "10000000-0000-4000-8000-000000000022";
  const empLucia = "10000000-0000-4000-8000-000000000023";
  const empEx = "10000000-0000-4000-8000-000000000024";

  const progCashback = "10000000-0000-4000-8000-000000000031";
  const progVisits = "10000000-0000-4000-8000-000000000032";

  const c1 = "10000000-0000-4000-8000-000000000101"; // Sofia (returning, 4/5 stamps + cashback)
  const c2 = "10000000-0000-4000-8000-000000000102"; // Diego (returning, 3/5 stamps)
  const c3 = "10000000-0000-4000-8000-000000000103"; // Elena (new this week)
  const c4 = "10000000-0000-4000-8000-000000000104"; // Mateo (inactive 32 days)
  const c5 = "10000000-0000-4000-8000-000000000105"; // Valeria (inactive 25 days)
  const c6 = "10000000-0000-4000-8000-000000000106"; // Carlos (returning, cashback near min redeem)

  const a1c = "10000000-0000-4000-8000-000000000201";
  const a1v = "10000000-0000-4000-8000-000000000202";
  const a2v = "10000000-0000-4000-8000-000000000203";
  const a3c = "10000000-0000-4000-8000-000000000204";
  const a4c = "10000000-0000-4000-8000-000000000205";
  const a5v = "10000000-0000-4000-8000-000000000206";
  const a6c = "10000000-0000-4000-8000-000000000207";

  const sharedGroup = "10000000-0000-4000-8000-000000000999";

  return {
    businessId: bizId,
    businessName: "Café Central",
    branches: [
      { id: brCentro, name: "Sucursal Centro" },
      { id: brRoma, name: "Sucursal Roma Norte" },
    ],
    employees: [
      { id: empAna, fullName: "Ana Sofía Mendoza", status: "ACTIVE", branchId: brCentro },
      { id: empDiego, fullName: "Diego Hernández", status: "ACTIVE", branchId: brRoma },
      { id: empLucia, fullName: "Lucía Paredes", status: "ACTIVE", branchId: brCentro },
      { id: empEx, fullName: "Raúl Torres", status: "INACTIVE", branchId: brRoma },
    ],
    programs: [
      {
        id: progCashback,
        name: "Café Central · Cashback 5%",
        type: "CASHBACK",
        branchIds: [brCentro, brRoma],
        rules: {
          programType: "CASHBACK",
          cashbackBps: 500,
          rounding: "ROUND_HALF_UP",
          minPurchaseMinor: null,
          minRedeemMinor: 5000, // $50 MXN min redeem -> $42 MXN is >= 80%
          maxEarnPerOperationMinor: null,
        },
        rewards: [],
      },
      {
        id: progVisits,
        name: "Café Central · 5 Visitas",
        type: "VISITS",
        branchIds: [brCentro, brRoma],
        rules: {
          programType: "VISITS",
          stampsRequired: 5,
          stampsPerVisit: 1,
          minPurchaseMinor: null,
          rewardName: "Café americano o latte gratis",
          cooldownMinutes: 60,
          allowSurplusRollover: true,
        },
        rewards: [{ id: "r-cafe", name: "Café gratis", requiredBalance: 5 }],
      },
    ],
    customers: [
      { id: c1, fullName: "Sofía Ramírez", email: "sofia@ejemplo.mx" },
      { id: c2, fullName: "Diego Morales", email: "diego@ejemplo.mx" },
      { id: c3, fullName: "Elena Vázquez", email: "elena@ejemplo.mx" },
      { id: c4, fullName: "Mateo Silva", email: "mateo@ejemplo.mx" },
      { id: c5, fullName: "Valeria Cruz", email: "valeria@ejemplo.mx" },
      { id: c6, fullName: "Carlos Ruiz", email: "carlos@ejemplo.mx" },
    ],
    accounts: [
      { id: a1c, customerId: c1, programId: progCashback, status: "ACTIVE", balance: 3200, enrolledAt: daysAgoIso(now, 50) },
      { id: a1v, customerId: c1, programId: progVisits, status: "ACTIVE", balance: 4, enrolledAt: daysAgoIso(now, 50) },
      { id: a2v, customerId: c2, programId: progVisits, status: "ACTIVE", balance: 3, enrolledAt: daysAgoIso(now, 45) },
      { id: a3c, customerId: c3, programId: progCashback, status: "ACTIVE", balance: 1500, enrolledAt: daysAgoIso(now, 2) },
      { id: a4c, customerId: c4, programId: progCashback, status: "ACTIVE", balance: 2100, enrolledAt: daysAgoIso(now, 54) },
      { id: a5v, customerId: c5, programId: progVisits, status: "ACTIVE", balance: 2, enrolledAt: daysAgoIso(now, 48) },
      { id: a6c, customerId: c6, programId: progCashback, status: "ACTIVE", balance: 4400, enrolledAt: daysAgoIso(now, 40) },
    ],
    operations: [
      // Historical visits (weeks -7 to -2)
      { id: "op-h1", branchId: brCentro, employeeId: empAna, customerId: c1, loyaltyAccountId: a1c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 18000, status: "COMPLETED", occurredAt: daysAgoIso(now, 42), earnedAmount: 900 },
      { id: "op-h2", branchId: brRoma, employeeId: empEx, customerId: c2, loyaltyAccountId: a2v, programId: progVisits, operationType: "VISIT", purchaseAmountMinor: 14000, status: "COMPLETED", occurredAt: daysAgoIso(now, 35), earnedAmount: 1 },
      { id: "op-h3", branchId: brCentro, employeeId: empAna, customerId: c4, loyaltyAccountId: a4c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 21000, status: "COMPLETED", occurredAt: daysAgoIso(now, 32), earnedAmount: 1050 },
      { id: "op-h4", branchId: brRoma, employeeId: empDiego, customerId: c5, loyaltyAccountId: a5v, programId: progVisits, operationType: "VISIT", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: daysAgoIso(now, 25), earnedAmount: 1 },
      { id: "op-h5", branchId: brCentro, employeeId: empLucia, customerId: c6, loyaltyAccountId: a6c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 22000, status: "COMPLETED", occurredAt: daysAgoIso(now, 16), earnedAmount: 1100 },

      // Previous week equivalent (days 9-10 ago)
      { id: "op-p1", branchId: brCentro, employeeId: empAna, customerId: c1, loyaltyAccountId: a1c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 20000, status: "COMPLETED", occurredAt: daysAgoIso(now, 9), earnedAmount: 1000 },
      { id: "op-p2", branchId: brRoma, employeeId: empEx, customerId: c6, loyaltyAccountId: a6c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 18000, status: "COMPLETED", occurredAt: daysAgoIso(now, 8), earnedAmount: 900 },

      // Current week (THIS_WEEK: Mon Dec 14 -> Thu Dec 17)
      // Grouped purchase affecting BOTH Cashback and Visits for c1 (must count as ONE $260 MXN purchase!)
      { id: "op-c1a", branchId: brCentro, employeeId: empAna, customerId: c1, loyaltyAccountId: a1c, programId: progCashback, commercialGroupId: sharedGroup, operationType: "PURCHASE", purchaseAmountMinor: 26000, status: "COMPLETED", occurredAt: daysAgoIso(now, 2), earnedAmount: 1300 },
      { id: "op-c1b", branchId: brCentro, employeeId: empAna, customerId: c1, loyaltyAccountId: a1v, programId: progVisits, commercialGroupId: sharedGroup, operationType: "VISIT", purchaseAmountMinor: 26000, status: "COMPLETED", occurredAt: daysAgoIso(now, 2), earnedAmount: 1 },
      // Returning customer c2 at Roma (no amount)
      { id: "op-c2", branchId: brRoma, employeeId: empDiego, customerId: c2, loyaltyAccountId: a2v, programId: progVisits, operationType: "VISIT", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: daysAgoIso(now, 1), earnedAmount: 1 },
      // Returning customer c6 at Centro ($300 MXN)
      { id: "op-c3", branchId: brCentro, employeeId: empLucia, customerId: c6, loyaltyAccountId: a6c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 30000, status: "COMPLETED", occurredAt: daysAgoIso(now, 1), earnedAmount: 1500 },
      // New customer c3 this week ($150 MXN)
      { id: "op-c4", branchId: brCentro, employeeId: empAna, customerId: c3, loyaltyAccountId: a3c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 15000, status: "COMPLETED", occurredAt: daysAgoIso(now, 2), earnedAmount: 750 },
      // Cashback redemption by c1 ($20 MXN)
      { id: "op-c5", branchId: brCentro, employeeId: empAna, customerId: c1, loyaltyAccountId: a1c, programId: progCashback, operationType: "REDEMPTION", purchaseAmountMinor: 2000, status: "COMPLETED", occurredAt: daysAgoIso(now, 1), earnedAmount: 0 },
      // Reversed purchase (MUST be excluded from net KPIs & employee activity)
      { id: "op-c6-rev", branchId: brRoma, employeeId: empDiego, customerId: c6, loyaltyAccountId: a6c, programId: progCashback, operationType: "PURCHASE", purchaseAmountMinor: 99000, status: "REVERSED", occurredAt: daysAgoIso(now, 1), earnedAmount: 4950 },
      // Historical employee activity this week (inactive employee Raúl still shows badge)
      { id: "op-c7-inactive-emp", branchId: brRoma, employeeId: empEx, customerId: c2, loyaltyAccountId: a2v, programId: progVisits, operationType: "REDEMPTION", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: daysAgoIso(now, 2), earnedAmount: 0 },
    ],
  };
}

export function buildBarberiaCentralSeedDataset(now = new Date("2026-12-17T18:00:00.000Z")): ReportDataset {
  const bizId = "20000000-0000-4000-8000-000000000001";
  const branchId = "20000000-0000-4000-8000-000000000011";
  const empId = "20000000-0000-4000-8000-000000000021";
  const progId = "20000000-0000-4000-8000-000000000031";

  return {
    businessId: bizId,
    businessName: "Barbería Central",
    branches: [{ id: branchId, name: "Matriz" }],
    employees: [{ id: empId, fullName: "Héctor Navarro", status: "ACTIVE", branchId }],
    programs: [
      {
        id: progId,
        name: "5 Visitas · Corte Gratis",
        type: "VISITS",
        branchIds: [branchId],
        rules: {
          programType: "VISITS",
          stampsRequired: 5,
          stampsPerVisit: 1,
          minPurchaseMinor: null,
          rewardName: "Corte clásico gratis",
          cooldownMinutes: 120,
          allowSurplusRollover: true,
        },
        rewards: [{ id: "r-corte", name: "Corte gratis", requiredBalance: 5 }],
      },
    ],
    customers: [
      { id: "bc-c1", fullName: "Jorge Luis", email: "jorge@ejemplo.mx" },
      { id: "bc-c2", fullName: "Andrés Vega", email: "andres@ejemplo.mx" },
    ],
    accounts: [
      { id: "bc-a1", customerId: "bc-c1", programId: progId, status: "ACTIVE", balance: 4, enrolledAt: daysAgoIso(now, 40) },
      { id: "bc-a2", customerId: "bc-c2", programId: progId, status: "ACTIVE", balance: 3, enrolledAt: daysAgoIso(now, 30) },
    ],
    operations: [
      { id: "bc-op1", branchId, employeeId: empId, customerId: "bc-c1", loyaltyAccountId: "bc-a1", programId: progId, operationType: "VISIT", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: daysAgoIso(now, 20), earnedAmount: 1 },
      { id: "bc-op2", branchId, employeeId: empId, customerId: "bc-c1", loyaltyAccountId: "bc-a1", programId: progId, operationType: "VISIT", purchaseAmountMinor: null, status: "COMPLETED", occurredAt: daysAgoIso(now, 1), earnedAmount: 1 },
    ],
  };
}

export function buildHamburguesasSeedDataset(now = new Date("2026-12-17T18:00:00.000Z")): ReportDataset {
  const bizId = "30000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000011";
  const empId = "30000000-0000-4000-8000-000000000021";
  const progId = "30000000-0000-4000-8000-000000000031";

  return {
    businessId: bizId,
    businessName: "Hamburguesas La Central",
    branches: [{ id: branchId, name: "Sucursal Norte" }],
    employees: [{ id: empId, fullName: "Paola Salas", status: "ACTIVE", branchId }],
    programs: [
      {
        id: progId,
        name: "Club Puntos La Central",
        type: "POINTS",
        branchIds: [branchId],
        rules: {
          programType: "POINTS",
          pointsPerUnit: 1,
          currencyUnitMinor: 1000,
          rounding: "FLOOR",
          minPurchaseMinor: null,
          maxPointsPerOperation: null,
        },
        rewards: [
          { id: "r-papas", name: "Papas grandes", requiredBalance: 200 },
          { id: "r-combo", name: "Combo Doble", requiredBalance: 800 },
        ],
      },
    ],
    customers: [
      { id: "hl-c1", fullName: "Fernanda Díaz", email: "fer@ejemplo.mx" }, // 680/800 => 85% (near reward!)
      { id: "hl-c2", fullName: "Luis Ángel", email: "luis@ejemplo.mx" }, // 120/200 => 60% (NOT near reward)
    ],
    accounts: [
      { id: "hl-a1", customerId: "hl-c1", programId: progId, status: "ACTIVE", balance: 680, enrolledAt: daysAgoIso(now, 45) },
      { id: "hl-a2", customerId: "hl-c2", programId: progId, status: "ACTIVE", balance: 120, enrolledAt: daysAgoIso(now, 20) },
    ],
    operations: [
      { id: "hl-op1", branchId, employeeId: empId, customerId: "hl-c1", loyaltyAccountId: "hl-a1", programId: progId, operationType: "PURCHASE", purchaseAmountMinor: 34000, status: "COMPLETED", occurredAt: daysAgoIso(now, 18), earnedAmount: 34 },
      { id: "hl-op2", branchId, employeeId: empId, customerId: "hl-c1", loyaltyAccountId: "hl-a1", programId: progId, operationType: "PURCHASE", purchaseAmountMinor: 42000, status: "COMPLETED", occurredAt: daysAgoIso(now, 1), earnedAmount: 42 },
    ],
  };
}
