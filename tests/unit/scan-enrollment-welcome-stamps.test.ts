import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCreateProgramPayloadFromDraft,
  mapProgramRowToCardDraft,
} from "@/lib/api/card-program-mapper";
import { createDefaultCardDraft } from "@/lib/card-builder-types";
import { enrollCustomerInProgram } from "@/lib/features/loyalty/enrollment-service";
import {
  earnLoyaltyReward,
  scanLoyaltyCard,
} from "@/lib/features/loyalty/loyalty-engine-service";
import {
  filterEligibleScanRewards,
  resolveScanCardRedeemables,
} from "@/lib/features/loyalty/scan-rewards";
import { buildApplePassJson } from "@/lib/features/wallet/apple-wallet";
import { loadPassRenderContext } from "@/lib/features/wallet/wallet-sync-service";
import { sha256Hex } from "@/lib/security/pin";
import type { VerifiedOperatorContext } from "@/lib/security/tenant-auth";
import { customerEnrollmentSchema } from "@/lib/validation/pulso-schemas";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE_ID = "33333333-3333-4333-8333-333333333333";

const operatorCtx: VerifiedOperatorContext = {
  sessionId: "55555555-5555-4555-8555-555555555555",
  businessId: BUSINESS_ID,
  branchId: BRANCH_ID,
  employeeId: EMPLOYEE_ID,
  employeeName: "Operador QA",
  branchName: "Sucursal Principal",
  allowedScopes: ["loyalty:scan", "loyalty:earn", "loyalty:redeem"],
  expiresAt: "2026-12-30T00:00:00.000Z",
};

class MiniLoyaltyDb {
  businesses: Array<Record<string, unknown>> = [
    { id: BUSINESS_ID, name: "FonDue QA", currency: "MXN", logo_url: null },
  ];
  branches: Array<Record<string, unknown>> = [
    { id: BRANCH_ID, business_id: BUSINESS_ID, name: "Sucursal Principal", status: "ACTIVE" },
  ];
  employees: Array<Record<string, unknown>> = [
    { id: EMPLOYEE_ID, business_id: BUSINESS_ID, full_name: "Operador QA", username: "opqa", status: "ACTIVE" },
  ];
  loyalty_programs: Array<Record<string, unknown>> = [];
  loyalty_program_versions: Array<Record<string, unknown>> = [];
  loyalty_program_branches: Array<Record<string, unknown>> = [];
  card_designs: Array<Record<string, unknown>> = [];
  rewards: Array<Record<string, unknown>> = [];
  reward_entitlements: Array<Record<string, unknown>> = [];
  customers: Array<Record<string, unknown>> = [];
  loyalty_accounts: Array<Record<string, unknown>> = [];
  loyalty_card_tokens: Array<Record<string, unknown>> = [];
  customer_consents: Array<Record<string, unknown>> = [];
  commercial_operations: Array<Record<string, unknown>> = [];
  loyalty_ledger: Array<Record<string, unknown>> = [];
  audit_logs: Array<Record<string, unknown>> = [];
  outbox_events: Array<Record<string, unknown>> = [];

  createClient(): InsForgeClient {
    const getTable = (name: string) => {
      const tbl = (this as unknown as Record<string, Array<Record<string, unknown>>>)[name];
      if (!Array.isArray(tbl)) throw new Error(`Unknown table ${name}`);
      return tbl;
    };

    const hydrate = (table: string, row: Record<string, unknown>) => {
      if (table !== "loyalty_accounts") return { ...row };
      const prog = this.loyalty_programs.find((p) => p.id === row.program_id);
      return {
        ...row,
        businesses: this.businesses.find((b) => b.id === row.business_id) ?? null,
        customers: this.customers.find((c) => c.id === row.customer_id) ?? null,
        loyalty_programs: prog
          ? {
              ...prog,
              card_designs: this.card_designs.filter((d) => d.program_id === prog.id),
              loyalty_program_versions: this.loyalty_program_versions.filter(
                (v) => v.program_id === prog.id
              ),
              rewards: this.rewards.filter((r) => r.program_id === prog.id),
            }
          : null,
      };
    };

    const makeBuilder = (table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitN: number | null = null;
      let op: "select" | "insert" | "update" | "upsert" = "select";
      let payloadRows: Array<Record<string, unknown>> = [];
      let patchObj: Record<string, unknown> = {};

      const run = () => {
        const tbl = getTable(table);
        if (op === "insert" || op === "upsert") {
          const inserted = payloadRows.map((item) => {
            const full: Record<string, unknown> = {
              id: item.id ?? randomUUID(),
              created_at: new Date().toISOString(),
              ...item,
            };
            if (table === "customers" && typeof full.email === "string" && !full.email_normalized) {
              full.email_normalized = full.email.trim().toLowerCase();
            }
            tbl.push(full);
            return hydrate(table, full);
          });
          return { data: inserted, error: null };
        }
        if (op === "update") {
          const matched = tbl.filter((r) => filters.every((f) => f(r)));
          for (const row of matched) Object.assign(row, patchObj);
          return { data: matched.map((r) => hydrate(table, r)), error: null };
        }
        let rows = tbl.filter((r) => filters.every((f) => f(r)));
        if (orderCol) {
          const col = orderCol;
          rows = [...rows].sort((a, b) => {
            const av = Number(a[col] ?? 0);
            const bv = Number(b[col] ?? 0);
            return orderAsc ? av - bv : bv - av;
          });
        }
        if (limitN !== null) rows = rows.slice(0, limitN);
        return { data: rows.map((r) => hydrate(table, r)), error: null };
      };

      const b = {
        select: () => b,
        eq: (c: string, v: unknown) => {
          filters.push((r) => r[c] === v);
          return b;
        },
        neq: (c: string, v: unknown) => {
          filters.push((r) => r[c] !== v);
          return b;
        },
        is: (c: string, v: unknown) => {
          filters.push((r) => (r[c] ?? null) === v);
          return b;
        },
        order: (c: string, opts?: { ascending?: boolean }) => {
          orderCol = c;
          orderAsc = opts?.ascending ?? true;
          return b;
        },
        limit: (n: number) => {
          limitN = n;
          return b;
        },
        insert: (rows: Array<Record<string, unknown>>) => {
          op = "insert";
          payloadRows = rows;
          return b;
        },
        upsert: (rows: Array<Record<string, unknown>>) => {
          op = "upsert";
          payloadRows = rows;
          return b;
        },
        update: (p: Record<string, unknown>) => {
          op = "update";
          patchObj = p;
          return b;
        },
        maybeSingle: async () => {
          const res = run();
          return { data: res.data[0] ?? null, error: null };
        },
        single: async () => {
          const res = run();
          if (!res.data[0]) return { data: null, error: { message: "Not found" } };
          return { data: res.data[0], error: null };
        },
        then: (
          onFulfilled?: (val: { data: unknown[]; error: null }) => unknown,
          onRejected?: (err: unknown) => unknown
        ) => Promise.resolve(run()).then(onFulfilled, onRejected),
      };
      return b;
    };

    return {
      database: {
        from: (t: string) => makeBuilder(t),
        rpc: async (fn: string, args: Record<string, unknown>) => {
          if (fn === "rpc_enroll_account_with_welcome_bonus") {
            const bizId = String(args.p_business_id);
            const custId = String(args.p_customer_id);
            const progId = String(args.p_program_id);
            const welcome = Number(args.p_welcome_bonus ?? 0);
            let acc = this.loyalty_accounts.find(
              (a) => a.business_id === bizId && a.customer_id === custId && a.program_id === progId
            );
            let created = false;
            if (!acc) {
              created = true;
              acc = {
                id: randomUUID(),
                business_id: bizId,
                customer_id: custId,
                program_id: progId,
                status: "ACTIVE",
                balance: 0,
                lifetime_earned: 0,
                lifetime_redeemed: 0,
                balance_version: 0,
                welcome_bonus_status: welcome > 0 ? "PENDING" : "NOT_APPLICABLE",
                welcome_bonus_amount: welcome,
                welcome_bonus_program_version_id: welcome > 0 ? args.p_program_version_id : null,
              };
              this.loyalty_accounts.push(acc);
            }
            let applied = false;
            if (acc.welcome_bonus_status === "PENDING" && Number(acc.welcome_bonus_amount) > 0) {
              const idemp = `welcome-bonus:${String(acc.id)}`;
              const existingOp = this.commercial_operations.find((o) => o.idempotency_key === idemp);
              if (!existingOp) {
                const amt = Number(acc.welcome_bonus_amount);
                const prog = this.loyalty_programs.find((p) => p.id === progId);
                const unit = prog?.type === "VISITS" ? "VISITS" : "POINTS";
                const opId = randomUUID();
                this.commercial_operations.push({
                  id: opId,
                  business_id: bizId,
                  loyalty_account_id: acc.id,
                  operation_type: "ADJUSTMENT",
                  idempotency_key: idemp,
                  status: "COMPLETED",
                });
                const before = Number(acc.balance);
                acc.balance = before + amt;
                acc.lifetime_earned = Number(acc.lifetime_earned) + amt;
                acc.balance_version = Number(acc.balance_version) + 1;
                acc.welcome_bonus_status = "CREDITED";
                this.loyalty_ledger.push({
                  id: randomUUID(),
                  business_id: bizId,
                  loyalty_account_id: acc.id,
                  commercial_operation_id: opId,
                  movement_type: "ADJUSTMENT",
                  unit_type: unit,
                  amount: amt,
                  balance_before: before,
                  balance_after: acc.balance,
                });
                applied = true;
              }
            }
            return {
              data: {
                alreadyEnrolled: !created,
                welcomeBonusApplied: applied,
                account: { ...acc },
              },
              error: null,
            };
          }

          if (fn === "rpc_loyalty_earn") {
            const tokenRow = this.loyalty_card_tokens.find(
              (t) => t.token_hash === args.p_card_token_hash && t.status === "ACTIVE"
            );
            if (!tokenRow) return { data: null, error: { message: "Invalid token" } };
            const acc = this.loyalty_accounts.find((a) => a.id === tokenRow.loyalty_account_id)!;
            const before = Number(acc.balance);
            acc.balance = before + 1;
            acc.lifetime_earned = Number(acc.lifetime_earned) + 1;
            acc.balance_version = Number(acc.balance_version) + 1;
            const opId = randomUUID();
            this.commercial_operations.push({
              id: opId,
              business_id: args.p_business_id,
              loyalty_account_id: acc.id,
              operation_type: args.p_operation_type,
              idempotency_key: args.p_idempotency_key,
              status: "COMPLETED",
            });
            this.loyalty_ledger.push({
              id: randomUUID(),
              business_id: args.p_business_id,
              loyalty_account_id: acc.id,
              commercial_operation_id: opId,
              movement_type: "EARN",
              unit_type: "VISITS",
              amount: 1,
              balance_before: before,
              balance_after: acc.balance,
            });
            return {
              data: { idempotentReplay: false, account: { ...acc }, earnedAmount: 1 },
              error: null,
            };
          }

          throw new Error(`Unexpected RPC ${fn}`);
        },
      },
    } as unknown as InsForgeClient;
  }
}

let testDb: MiniLoyaltyDb;

vi.mock("@/lib/insforge/admin-client", () => ({
  createInsForgeAdminClient: () => testDb.createClient(),
}));

const { POST: enrollPostRoute } = await import("@/app/api/loyalty/enroll/route");

beforeEach(() => {
  testDb = new MiniLoyaltyDb();
});

describe("1. SCAN — contract alignment (activeRewards vs eligibleRewards) & crash safety", () => {
  it("returns eligibleRewards strictly for redeemable POINTS rewards, never marks ineligible or VISITS rewards as redeemable, and handles 0 rewards + missing lists safely", async () => {
    const adminClient = testDb.createClient();

    // Case A: 0 rewards (CASHBACK program with balance 5000)
    const progCashbackId = randomUUID();
    const custId = randomUUID();
    const accCashbackId = randomUUID();
    const tokenCashback = "scan_token_cashback_zero_rewards_256bit_0001";

    testDb.customers.push({ id: custId, business_id: BUSINESS_ID, full_name: "Ana QA", status: "ACTIVE" });
    testDb.loyalty_programs.push({ id: progCashbackId, business_id: BUSINESS_ID, name: "Cashback QA", type: "CASHBACK", status: "ACTIVE" });
    testDb.loyalty_program_branches.push({ business_id: BUSINESS_ID, program_id: progCashbackId, branch_id: BRANCH_ID });
    testDb.loyalty_accounts.push({ id: accCashbackId, business_id: BUSINESS_ID, customer_id: custId, program_id: progCashbackId, status: "ACTIVE", balance: 5000, balance_version: 1 });
    testDb.loyalty_card_tokens.push({ business_id: BUSINESS_ID, loyalty_account_id: accCashbackId, token_hash: sha256Hex(tokenCashback), status: "ACTIVE" });

    const scanZero = await scanLoyaltyCard({
      adminClient,
      operator: operatorCtx,
      input: { cardToken: tokenCashback },
    });
    expect(scanZero.activeRewards).toEqual([]);
    expect(scanZero.eligibleRewards).toEqual([]);
    expect(scanZero.availableEntitlements).toEqual([]);

    // Case B: POINTS program with active reward NOT eligible yet (balance 100 < required 300)
    const progPointsId = randomUUID();
    const accPointsId = randomUUID();
    const tokenPoints = "scan_token_points_rewards_256bit_0002";
    const reward300Id = randomUUID();
    const reward500Id = randomUUID();

    testDb.loyalty_programs.push({ id: progPointsId, business_id: BUSINESS_ID, name: "Puntos QA", type: "POINTS", status: "ACTIVE" });
    testDb.loyalty_program_branches.push({ business_id: BUSINESS_ID, program_id: progPointsId, branch_id: BRANCH_ID });
    testDb.rewards.push(
      { id: reward300Id, business_id: BUSINESS_ID, program_id: progPointsId, name: "Bebida 300", required_balance: 300, status: "ACTIVE" },
      { id: reward500Id, business_id: BUSINESS_ID, program_id: progPointsId, name: "Combo 500", required_balance: 500, status: "ACTIVE" }
    );
    testDb.loyalty_accounts.push({ id: accPointsId, business_id: BUSINESS_ID, customer_id: custId, program_id: progPointsId, status: "ACTIVE", balance: 100, balance_version: 1 });
    testDb.loyalty_card_tokens.push({ business_id: BUSINESS_ID, loyalty_account_id: accPointsId, token_hash: sha256Hex(tokenPoints), status: "ACTIVE" });

    const scanIneligible = await scanLoyaltyCard({
      adminClient,
      operator: operatorCtx,
      input: { cardToken: tokenPoints },
    });
    expect(scanIneligible.activeRewards).toHaveLength(2);
    expect(scanIneligible.eligibleRewards).toEqual([]);

    // Case C: Same POINTS account reaches 350 -> ONLY reward300 is eligible, NOT reward500
    testDb.loyalty_accounts.find((a) => a.id === accPointsId)!.balance = 350;
    const scanEligible = await scanLoyaltyCard({
      adminClient,
      operator: operatorCtx,
      input: { cardToken: tokenPoints },
    });
    expect(scanEligible.activeRewards).toHaveLength(2);
    expect(scanEligible.eligibleRewards).toEqual([
      { id: reward300Id, name: "Bebida 300", requiredBalance: 300 },
    ]);

    // Case D: VISITS card with active reward (10 stamps) & balance=1 -> eligibleRewards MUST be [], earn +1 updates balance to 2
    const progVisitsId = randomUUID();
    const accVisitsId = randomUUID();
    const tokenVisits = "scan_token_visits_earn_256bit_0003";
    testDb.loyalty_programs.push({ id: progVisitsId, business_id: BUSINESS_ID, name: "Visitas QA", type: "VISITS", status: "ACTIVE" });
    testDb.loyalty_program_branches.push({ business_id: BUSINESS_ID, program_id: progVisitsId, branch_id: BRANCH_ID });
    testDb.rewards.push({ id: randomUUID(), business_id: BUSINESS_ID, program_id: progVisitsId, name: "Café gratis", required_balance: 10, status: "ACTIVE" });
    testDb.loyalty_accounts.push({ id: accVisitsId, business_id: BUSINESS_ID, customer_id: custId, program_id: progVisitsId, status: "ACTIVE", balance: 1, lifetime_earned: 1, balance_version: 1 });
    testDb.loyalty_card_tokens.push({ business_id: BUSINESS_ID, loyalty_account_id: accVisitsId, token_hash: sha256Hex(tokenVisits), status: "ACTIVE" });

    const scanVisitsBefore = await scanLoyaltyCard({
      adminClient,
      operator: operatorCtx,
      input: { cardToken: tokenVisits },
    });
    expect(scanVisitsBefore.activeRewards).toHaveLength(1);
    expect(scanVisitsBefore.eligibleRewards).toEqual([]);
    expect(scanVisitsBefore.balance).toBe(1);

    await earnLoyaltyReward({
      adminClient,
      operator: operatorCtx,
      input: {
        cardToken: tokenVisits,
        operationType: "VISIT",
        purchaseAmountMinor: null,
        receiptReference: "QA-VISIT-1",
        idempotencyKey: "earn-qa-visit-0001",
      },
    });

    const scanVisitsAfter = await scanLoyaltyCard({
      adminClient,
      operator: operatorCtx,
      input: { cardToken: tokenVisits },
    });
    expect(scanVisitsAfter.balance).toBe(2);

    // Case E: Defensive client resolver never crashes when lists are omitted or undefined
    expect(
      resolveScanCardRedeemables({
        programType: "VISITS",
        balance: 1,
        // Both eligibleRewards and availableEntitlements omitted (older API shape)
        activeRewards: [{ id: "r1", name: "Café", requiredBalance: 10 }],
      })
    ).toEqual({ availableEntitlements: [], eligibleRewards: [] });

    expect(
      resolveScanCardRedeemables({
        programType: "POINTS",
        balance: 400,
        // Older API that only sends activeRewards
        activeRewards: [
          { id: "r1", name: "Bebida", requiredBalance: 300 },
          { id: "r2", name: "Cena", requiredBalance: 600 },
        ],
      })
    ).toEqual({
      availableEntitlements: [],
      eligibleRewards: [{ id: "r1", name: "Bebida", requiredBalance: 300 }],
    });

    expect(
      filterEligibleScanRewards({ programType: "POINTS", balance: 500, rewards: undefined })
    ).toEqual([]);

    // Source guard: ScanPortal must never access `.eligibleRewards.length` unguarded
    const scanPortalSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "scan", "scan-portal.tsx"),
      "utf8"
    );
    expect(scanPortalSrc).toContain("resolveScanCardRedeemables(scannedCard)");
    expect(scanPortalSrc).not.toContain("scannedCard.eligibleRewards.length");
  });
});

describe("2. ENROLLMENT — optional birthDate (null, omitted, empty, invalid) & empty phone", () => {
  it("accepts birthDate omitted, null, or empty string alongside empty phone, and returns Spanish validation error for invalid dates", async () => {
    const progId = randomUUID();
    testDb.loyalty_programs.push({
      id: progId,
      business_id: BUSINESS_ID,
      name: "Tarjeta QA Cumpleaños",
      type: "POINTS",
      status: "ACTIVE",
      enrollment_slug: "qa-cumple-opcional",
    });
    testDb.loyalty_program_versions.push({
      id: randomUUID(),
      business_id: BUSINESS_ID,
      program_id: progId,
      version: 1,
      effective_until: null,
      rules: { programType: "POINTS", pointsPerUnit: 1, currencyUnitMinor: 1000, welcomePoints: 0 },
    });

    // 1. birthDate: null + phone: "" (the exact payload PublicEnrollForm sent that used to return 400)
    const respNull = await enrollPostRoute(
      new Request("https://dashboard.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentSlug: "qa-cumple-opcional",
          fullName: "Lucía Sin Cumple",
          email: "lucia-null@example.com",
          phone: "",
          birthDate: null,
          consents: { emailPromotional: false, walletUpdates: true },
        }),
      })
    );
    expect(respNull.status).toBe(201);
    expect(testDb.customers.find((c) => c.email === "lucia-null@example.com")).toMatchObject({
      birth_date: null,
      phone: null,
      phone_e164: null,
    });

    // 2. birthDate omitted + phone omitted
    const respOmitted = await enrollPostRoute(
      new Request("https://dashboard.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentSlug: "qa-cumple-opcional",
          fullName: "Mateo Omitido",
          email: "mateo-omitted@example.com",
        }),
      })
    );
    expect(respOmitted.status).toBe(201);

    // 3. Valid birthDate + empty phone
    const respValidDate = await enrollPostRoute(
      new Request("https://dashboard.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentSlug: "qa-cumple-opcional",
          fullName: "Sofía Con Cumple",
          email: "sofia-date@example.com",
          phone: null,
          birthDate: "1995-08-21",
        }),
      })
    );
    expect(respValidDate.status).toBe(201);
    expect(testDb.customers.find((c) => c.email === "sofia-date@example.com")?.birth_date).toBe(
      "1995-08-21"
    );

    // 4. Non-existent calendar date (2026-02-30) -> 400 with clear Spanish error
    const respBadCalendar = await enrollPostRoute(
      new Request("https://dashboard.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentSlug: "qa-cumple-opcional",
          fullName: "Fecha Imposible",
          email: "imposible@example.com",
          birthDate: "2026-02-30",
        }),
      })
    );
    expect(respBadCalendar.status).toBe(400);
    const badCalBody = (await respBadCalendar.json()) as { ok: false; error: { message: string } };
    expect(badCalBody.ok).toBe(false);
    expect(badCalBody.error.message).toContain("fecha de cumpleaños válida");

    // 5. Malformed date string -> 400 with clear Spanish error
    const parsedBadFmt = customerEnrollmentSchema.safeParse({
      enrollmentSlug: "qa-cumple-opcional",
      fullName: "Formato Malo",
      email: "formato@example.com",
      birthDate: "21/08/1995",
    });
    expect(parsedBadFmt.success).toBe(false);
    if (!parsedBadFmt.success) {
      expect(parsedBadFmt.error.issues[0].message).toContain("fecha de cumpleaños válida");
    }

    // 6. Form omits blank birthDate cleanly
    const formSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "public-enroll-form.tsx"),
      "utf8"
    );
    expect(formSrc).toContain("birthDate: birthDate.trim() || undefined");
  });
});

describe("3. WELCOME STAMP (= 1) — form persistence, atomic credit, first pass & no duplication", () => {
  it("persists Sellos al descargar = 1, reloads it, credits exactly 1 stamp on enrollment, reflects 1/10 in first pass, never duplicates on re-enroll, and never credits legacy 0-balance accounts", async () => {
    const adminClient = testDb.createClient();
    const progId = randomUUID();
    const versionId = randomUUID();

    // 1. Form draft -> create payload
    const draft = {
      ...createDefaultCardDraft("visitas", "new-visits"),
      active: true,
      cardName: "QA Sellos Bienvenida 1",
      businessName: "FonDue QA",
      branchIds: [BRANCH_ID],
      stampCount: 10,
      stampsOnDownload: 1,
      stampReward: "Café QA Bienvenida",
    };

    const payload = buildCreateProgramPayloadFromDraft({
      businessId: BUSINESS_ID,
      branchIds: [BRANCH_ID],
      draft,
    });
    expect((payload.rules as Record<string, unknown>).welcomeStamps).toBe(1);

    // 2. Persist program + rules + design + branch
    testDb.loyalty_programs.push({
      id: progId,
      business_id: BUSINESS_ID,
      name: payload.name,
      description: payload.description,
      type: "VISITS",
      status: "ACTIVE",
      enrollment_slug: "qa-sellos-bienvenida-unit",
    });
    testDb.loyalty_program_versions.push({
      id: versionId,
      business_id: BUSINESS_ID,
      program_id: progId,
      version: 1,
      rules: payload.rules,
      effective_until: null,
    });
    testDb.loyalty_program_branches.push({
      business_id: BUSINESS_ID,
      program_id: progId,
      branch_id: BRANCH_ID,
    });
    testDb.card_designs.push({
      id: randomUUID(),
      business_id: BUSINESS_ID,
      program_id: progId,
      version: 1,
      background_color: "#184234",
      foreground_color: "#FFFFFF",
      label_color: "#D94F26",
      design_config: { businessName: "FonDue QA" },
      is_current: true,
    });

    // 3. Reload editor draft -> stampsOnDownload MUST be 1
    const reloaded = mapProgramRowToCardDraft({
      ...testDb.loyalty_programs[0],
      loyalty_program_versions: testDb.loyalty_program_versions,
      card_designs: testDb.card_designs,
      loyalty_program_branches: testDb.loyalty_program_branches,
      rewards: [],
    });
    expect(reloaded.stampsOnDownload).toBe(1);
    expect(reloaded.stampCount).toBe(10);

    // Seed a legacy 0-balance account (must NEVER receive retroactive stamp)
    const legacyCustId = randomUUID();
    const legacyAccId = randomUUID();
    testDb.customers.push({
      id: legacyCustId,
      business_id: BUSINESS_ID,
      full_name: "Cliente Antiguo",
      email: "antiguo@example.com",
      email_normalized: "antiguo@example.com",
      status: "ACTIVE",
    });
    testDb.loyalty_accounts.push({
      id: legacyAccId,
      business_id: BUSINESS_ID,
      customer_id: legacyCustId,
      program_id: progId,
      status: "ACTIVE",
      balance: 0,
      lifetime_earned: 0,
      lifetime_redeemed: 0,
      balance_version: 0,
      welcome_bonus_status: "NOT_APPLICABLE",
      welcome_bonus_amount: 0,
    });

    // 4. Enroll brand-new customer (also with birthDate: null and empty phone!)
    const enroll1 = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "qa-sellos-bienvenida-unit",
        fullName: "Elena Nueva",
        email: "elena-stamp@example.com",
        phone: "",
        birthDate: null,
        consents: { emailPromotional: false, walletUpdates: true },
      },
    });
    expect(enroll1.alreadyEnrolled).toBe(false);
    expect(enroll1.loyaltyAccount.balance).toBe(1);
    expect(enroll1.loyaltyAccount.welcome_bonus_status).toBe("CREDITED");
    expect(enroll1.loyaltyAccount.welcome_bonus_amount).toBe(1);
    expect(testDb.loyalty_ledger).toHaveLength(1);
    expect(testDb.loyalty_ledger[0]).toMatchObject({
      unit_type: "VISITS",
      amount: 1,
      balance_before: 0,
      balance_after: 1,
    });

    // 5. First Wallet pass shows 1 / 10 stamps
    const ctx = await loadPassRenderContext({
      adminClient,
      businessId: BUSINESS_ID,
      loyaltyAccountId: enroll1.loyaltyAccount.id,
      qrCardToken: enroll1.qrCardToken,
    });
    expect(ctx.balance).toBe(1);
    expect(ctx.targetValue).toBe(10);

    const passJson = buildApplePassJson({
      context: ctx,
      passTypeIdentifier: "pass.appca.loyalty",
      teamIdentifier: "TESTTEAM01",
      webServiceUrl: "https://dashboard.appca.app/api/wallet/apple/v1",
      authenticationToken: "a".repeat(32),
    }) as { storeCard: { primaryFields: Array<{ key: string; label: string; value: unknown }> } };
    expect(passJson.storeCard.primaryFields[0]).toMatchObject({
      key: "balance",
      label: "SELLOS",
      value: "1 / 10",
    });

    // 6. Re-enrollment does NOT duplicate welcome stamp
    const enroll2 = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "qa-sellos-bienvenida-unit",
        fullName: "Elena Nueva",
        email: "elena-stamp@example.com",
      },
    });
    expect(enroll2.alreadyEnrolled).toBe(true);
    expect(enroll2.loyaltyAccount.balance).toBe(1);
    expect(testDb.loyalty_ledger).toHaveLength(1);

    // 7. Legacy 0-balance account stays untouched at 0
    const legacyRetry = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "qa-sellos-bienvenida-unit",
        fullName: "Cliente Antiguo",
        email: "antiguo@example.com",
      },
    });
    expect(legacyRetry.alreadyEnrolled).toBe(true);
    expect(legacyRetry.loyaltyAccount.balance).toBe(0);
    expect(testDb.loyalty_ledger).toHaveLength(1);
  });
});
