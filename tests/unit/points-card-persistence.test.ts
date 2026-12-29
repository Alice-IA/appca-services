import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultCardDraft } from "@/lib/card-builder-types";
import {
  buildCreateProgramPayloadFromDraft,
  mapProgramRowToCardDraft,
} from "@/lib/api/card-program-mapper";
import { buildApplePassJson } from "@/lib/features/wallet/apple-wallet";
import {
  buildGoogleLoyaltyClassPayload,
  buildGoogleLoyaltyObjectPayload,
} from "@/lib/features/wallet/google-wallet";
import { loadPassRenderContext } from "@/lib/features/wallet/wallet-sync-service";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const BRANCH_1_ID = "33333333-3333-4333-8333-333333333333";
const BRANCH_2_ID = "44444444-4444-4444-8444-444444444444";
const PROGRAM_ID = "55555555-5555-4555-8555-555555555555";
const ACCOUNT_ID = "66666666-6666-4666-8666-666666666666";
const CUSTOMER_ID = "77777777-7777-4777-8777-777777777777";

interface DbStore {
  programs: Array<Record<string, unknown>>;
  versions: Array<Record<string, unknown>>;
  branches: Array<Record<string, unknown>>;
  programBranches: Array<Record<string, unknown>>;
  designs: Array<Record<string, unknown>>;
  rewards: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  nextIdCounter: number;
}

const dbState = vi.hoisted(
  (): DbStore => ({
    programs: [],
    versions: [],
    branches: [],
    programBranches: [],
    designs: [],
    rewards: [],
    accounts: [],
    auditLogs: [],
    nextIdCounter: 1,
  })
);

function resetStore() {
  dbState.programs = [];
  dbState.versions = [];
  dbState.branches = [
    { id: BRANCH_1_ID, business_id: BUSINESS_ID, name: "Sucursal Norte", status: "ACTIVE" },
    { id: BRANCH_2_ID, business_id: BUSINESS_ID, name: "Sucursal Sur", status: "ACTIVE" },
  ];
  dbState.programBranches = [];
  dbState.designs = [];
  dbState.rewards = [];
  dbState.accounts = [];
  dbState.auditLogs = [];
  dbState.nextIdCounter = 1;
}

function getTableRows(table: string): Array<Record<string, unknown>> {
  switch (table) {
    case "loyalty_programs":
      return dbState.programs;
    case "loyalty_program_versions":
      return dbState.versions;
    case "branches":
      return dbState.branches;
    case "loyalty_program_branches":
      return dbState.programBranches;
    case "card_designs":
      return dbState.designs;
    case "rewards":
      return dbState.rewards;
    case "loyalty_accounts":
      return dbState.accounts;
    case "audit_logs":
      return dbState.auditLogs;
    default:
      throw new Error(`Unexpected table in points persistence test: ${table}`);
  }
}

function hydrateProgramRow(program: Record<string, unknown>): Record<string, unknown> {
  const pid = String(program.id);
  return {
    ...program,
    businesses: { name: "Café Prueba", currency: "MXN", logo_url: null },
    card_designs: dbState.designs.filter((d) => d.program_id === pid),
    rewards: dbState.rewards.filter((r) => r.program_id === pid),
    loyalty_program_versions: dbState.versions.filter((v) => v.program_id === pid),
    loyalty_program_branches: dbState.programBranches.filter((b) => b.program_id === pid),
  };
}

function createFakeAdminClient() {
  return {
    database: {
      from: (table: string) => {
        const filters: Array<(row: Record<string, unknown>) => boolean> = [];
        let orderCol: string | null = null;
        let orderAsc = true;
        let limitCount: number | null = null;

        const applyQuery = () => {
          let rows = getTableRows(table).filter((r) => filters.every((fn) => fn(r)));
          if (orderCol) {
            const col = orderCol;
            rows = [...rows].sort((a, b) => {
              const av = Number(a[col] ?? 0);
              const bv = Number(b[col] ?? 0);
              return orderAsc ? av - bv : bv - av;
            });
          }
          if (limitCount !== null) {
            rows = rows.slice(0, limitCount);
          }
          if (table === "loyalty_programs") {
            return rows.map(hydrateProgramRow);
          }
          if (table === "loyalty_accounts") {
            return rows.map((acc) => {
              const prog = dbState.programs.find((p) => p.id === acc.program_id);
              return {
                ...acc,
                businesses: { name: "Café Prueba", currency: "MXN", logo_url: null },
                customers: { full_name: "Cliente Demo" },
                loyalty_programs: prog ? hydrateProgramRow(prog) : null,
              };
            });
          }
          return rows;
        };

        const builder = {
          select: () => builder,
          eq: (col: string, val: unknown) => {
            filters.push((r) => r[col] === val);
            return builder;
          },
          in: (col: string, vals: unknown[]) => {
            filters.push((r) => vals.includes(r[col]));
            return builder;
          },
          is: (col: string, val: unknown) => {
            filters.push((r) => (val === null ? r[col] == null : r[col] === val));
            return builder;
          },
          order: (col: string, opts?: { ascending?: boolean }) => {
            orderCol = col;
            orderAsc = opts?.ascending ?? true;
            return builder;
          },
          limit: (n: number) => {
            limitCount = n;
            return builder;
          },
          maybeSingle: async () => {
            const rows = applyQuery();
            return { data: rows[0] ?? null, error: null };
          },
          single: async () => {
            const rows = applyQuery();
            if (!rows[0]) {
              return { data: null, error: { message: "Not found" } };
            }
            return { data: rows[0], error: null };
          },
          insert: (rowsToInsert: Array<Record<string, unknown>>) => {
            const target = getTableRows(table);
            const inserted = rowsToInsert.map((item) => {
              const id =
                item.id ??
                (table === "loyalty_programs"
                  ? PROGRAM_ID
                  : `00000000-0000-4000-8000-${String(dbState.nextIdCounter++).padStart(12, "0")}`);
              const full = {
                effective_until: null,
                ...item,
                id,
              };
              target.push(full);
              return full;
            });
            const insertChain = {
              select: () => insertChain,
              single: async () => ({ data: inserted[0], error: null }),
              then: (resolve: (val: { data: unknown[]; error: null }) => void) =>
                resolve({ data: inserted, error: null }),
            };
            return insertChain;
          },
          update: (patch: Record<string, unknown>) => {
            const updateFilters: Array<(row: Record<string, unknown>) => boolean> = [];
            const updateChain = {
              eq: (col: string, val: unknown) => {
                updateFilters.push((r) => r[col] === val);
                return updateChain;
              },
              select: () => updateChain,
              single: async () => {
                const matched = getTableRows(table).filter((r) =>
                  updateFilters.every((fn) => fn(r))
                );
                for (const row of matched) Object.assign(row, patch);
                return { data: matched[0] ?? null, error: null };
              },
              then: (resolve: (val: { data: unknown[]; error: null }) => void) => {
                const matched = getTableRows(table).filter((r) =>
                  updateFilters.every((fn) => fn(r))
                );
                for (const row of matched) Object.assign(row, patch);
                resolve({ data: matched, error: null });
              },
            };
            return updateChain;
          },
          delete: () => {
            const delFilters: Array<(row: Record<string, unknown>) => boolean> = [];
            const delChain = {
              eq: (col: string, val: unknown) => {
                delFilters.push((r) => r[col] === val);
                return delChain;
              },
              then: (resolve: (val: { data: null; error: null }) => void) => {
                const target = getTableRows(table);
                for (let i = target.length - 1; i >= 0; i -= 1) {
                  if (delFilters.every((fn) => fn(target[i]))) {
                    target.splice(i, 1);
                  }
                }
                resolve({ data: null, error: null });
              },
            };
            return delChain;
          },
          then: (resolve: (val: { data: unknown[]; error: null }) => void) =>
            resolve({ data: applyQuery(), error: null }),
        };
        return builder;
      },
    },
  };
}

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({})),
}));

vi.mock("@/lib/insforge/env", () => ({
  isInsForgeAdminConfigured: () => true,
}));

vi.mock("@/lib/insforge/admin-client", () => ({
  createInsForgeAdminClient: () => createFakeAdminClient(),
}));

vi.mock("@/lib/insforge/server-client", () => ({
  createInsForgeServerClient: () => ({}),
}));

vi.mock("@/lib/security/tenant-auth", () => ({
  extractBearerToken: () => "test-token",
  requireAuthenticatedUser: vi.fn(async () => ({ userId: USER_ID })),
  requireBusinessRole: vi.fn(async () => ({ role: "OWNER" })),
  requireActiveBranchesInBusiness: vi.fn(async () => {}),
}));

vi.mock("@/src/core/permissions", () => ({
  requirePermission: vi.fn(async () => {}),
}));

vi.mock("@/src/billing/entitlements", () => ({
  assertActiveSubscriptionForPublish: vi.fn(async () => {}),
  assertBranchEnabledForProduct: vi.fn(async () => {}),
  requireFeature: vi.fn(async () => {}),
}));

import { createLoyaltyProgram } from "@/lib/features/loyalty/program-service";
import { PATCH as patchProgramRoute } from "@/app/api/loyalty/programs/[programId]/route";
import { GET as getPublicEnrollProgram } from "@/app/api/loyalty/enroll/[slug]/route";

beforeEach(() => {
  resetStore();
});

describe("Points card persistence, editing, reload rehydration & Wallet consumption", () => {
  it("persists a custom points reward (distinct from 'Un postre de regalo'), updates it on PATCH without touching balances, reloads it cleanly, and exposes latest published config to Wallet", async () => {
    const adminClient = createFakeAdminClient() as unknown as Parameters<
      typeof createLoyaltyProgram
    >[0]["adminClient"];

    // 1. CREATE: points card with custom reward text (NOT "Un postre de regalo")
    const initialDraft = {
      ...createDefaultCardDraft("puntos", "draft-new"),
      active: true,
      cardName: "Club Puntos Especial",
      businessName: "Café Prueba",
      branchIds: [BRANCH_1_ID],
      spendPerPoint: 20,
      pointsPerUnit: 2,
      pointsOnDownload: 50,
      pointsGoal: 250,
      pointsReward: "Bebida artesanal gratis",
      primaryColor: "#243447",
      secondaryColor: "#F59E0B",
      textColor: "#FFFFFF",
      expiryMode: "fixed_term" as const,
      expiryTermAmount: 6,
      expiryTermUnit: "months" as const,
      terms: "Válido solo en sucursal participante.",
    };

    const createPayload = buildCreateProgramPayloadFromDraft({
      businessId: BUSINESS_ID,
      branchIds: [BRANCH_1_ID],
      draft: initialDraft,
    });

    // Verify exact create payload includes custom reward & welcomePoints
    expect(createPayload.rewards).toEqual([
      { name: "Bebida artesanal gratis", requiredBalance: 250 },
    ]);
    expect(createPayload.rules).toMatchObject({
      programType: "POINTS",
      pointsPerUnit: 2,
      currencyUnitMinor: 2000,
      welcomePoints: 50,
    });

    const created = await createLoyaltyProgram({
      adminClient,
      actorUserId: USER_ID,
      input: createPayload,
    });

    expect(created.program.id).toBe(PROGRAM_ID);
    expect(created.program.status).toBe("ACTIVE");
    expect(dbState.rewards).toHaveLength(1);
    expect(dbState.rewards[0]).toMatchObject({
      program_id: PROGRAM_ID,
      name: "Bebida artesanal gratis",
      required_balance: 250,
      status: "ACTIVE",
    });

    // 2. REOPEN / RELOAD: verify editor receives persisted reward (NOT "Un postre de regalo")
    const reloadedAfterCreate = mapProgramRowToCardDraft(
      hydrateProgramRow(dbState.programs[0])
    );
    expect(reloadedAfterCreate.pointsReward).toBe("Bebida artesanal gratis");
    expect(reloadedAfterCreate.pointsReward).not.toBe("Un postre de regalo");
    expect(reloadedAfterCreate.pointsGoal).toBe(250);
    expect(reloadedAfterCreate.pointsOnDownload).toBe(50);
    expect(reloadedAfterCreate.spendPerPoint).toBe(20);
    expect(reloadedAfterCreate.pointsPerUnit).toBe(2);
    expect(reloadedAfterCreate.branchIds).toEqual([BRANCH_1_ID]);
    expect(reloadedAfterCreate.primaryColor).toBe("#243447");
    expect(reloadedAfterCreate.expiryMode).toBe("fixed_term");
    expect(reloadedAfterCreate.expiryTermAmount).toBe(6);
    expect(reloadedAfterCreate.terms).toBe("Válido solo en sucursal participante.");

    // Seed an existing enrolled customer account with a real balance (must NOT be modified by card edit)
    dbState.accounts.push({
      id: ACCOUNT_ID,
      business_id: BUSINESS_ID,
      customer_id: CUSTOMER_ID,
      program_id: PROGRAM_ID,
      status: "ACTIVE",
      balance: 180,
      balance_version: 3,
    });

    // 3. EDIT via real PATCH /api/loyalty/programs/[programId] with a SECOND distinct reward text
    const editedDraft = {
      ...reloadedAfterCreate,
      cardName: "Club Puntos VIP",
      pointsGoal: 450,
      pointsReward: "Combo desayuno ejecutivo",
      pointsOnDownload: 25,
      primaryColor: "#14532D",
      secondaryColor: "#FBBF24",
    };

    const editPayload = buildCreateProgramPayloadFromDraft({
      businessId: BUSINESS_ID,
      branchIds: [BRANCH_1_ID],
      draft: editedDraft,
    });

    const patchReq = new Request(
      `https://dashboard.appca.app/api/loyalty/programs/${PROGRAM_ID}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId: BUSINESS_ID,
          name: editPayload.name,
          description: editPayload.description,
          status: "ACTIVE",
          rules: editPayload.rules,
          design: editPayload.design,
          rewards: editPayload.rewards,
          branchIds: [BRANCH_1_ID],
        }),
      }
    );

    const patchResp = await patchProgramRoute(patchReq, {
      params: Promise.resolve({ programId: PROGRAM_ID }),
    });
    expect(patchResp.status).toBe(200);

    // Verify persisted reward updated in-place & existing account balance is untouched
    expect(dbState.rewards).toHaveLength(1);
    expect(dbState.rewards[0]).toMatchObject({
      name: "Combo desayuno ejecutivo",
      required_balance: 450,
      status: "ACTIVE",
    });
    expect(dbState.accounts[0].balance).toBe(180);

    // 4. REOPEN / RELOAD after edit: must load the edited reward, goal, welcomePoints & design
    const reloadedAfterEdit = mapProgramRowToCardDraft(
      hydrateProgramRow(dbState.programs[0])
    );
    expect(reloadedAfterEdit.cardName).toBe("Club Puntos VIP");
    expect(reloadedAfterEdit.pointsReward).toBe("Combo desayuno ejecutivo");
    expect(reloadedAfterEdit.pointsGoal).toBe(450);
    expect(reloadedAfterEdit.pointsOnDownload).toBe(25);
    expect(reloadedAfterEdit.primaryColor).toBe("#14532D");
    expect(reloadedAfterEdit.secondaryColor).toBe("#FBBF24");

    // 5. Public enrollment endpoint reflects updated reward & current design
    const enrollSlug = String(dbState.programs[0].enrollment_slug);
    const enrollResp = await getPublicEnrollProgram(
      new Request(`https://dashboard.appca.app/api/loyalty/enroll/${enrollSlug}`),
      { params: Promise.resolve({ slug: enrollSlug }) }
    );
    expect(enrollResp.status).toBe(200);
    const enrollBody = (await enrollResp.json()) as {
      ok: boolean;
      data: {
        programName: string;
        design: { backgroundColor: string; labelColor: string };
        rewards: Array<{ name: string; requiredBalance: number }>;
      };
    };
    expect(enrollBody.ok).toBe(true);
    expect(enrollBody.data.programName).toBe("Club Puntos VIP");
    expect(enrollBody.data.design.backgroundColor).toBe("#14532D");
    expect(enrollBody.data.rewards).toEqual([
      { name: "Combo desayuno ejecutivo", requiredBalance: 450 },
    ]);

    // 6. Published Wallet pass context consumes latest program name, published reward, current design colors, terms & account balance
    const walletCtx = await loadPassRenderContext({
      adminClient,
      businessId: BUSINESS_ID,
      loyaltyAccountId: ACCOUNT_ID,
      qrCardToken: "opaque_wallet_token_for_points_test_1234",
    });

    expect(walletCtx.programName).toBe("Club Puntos VIP");
    expect(walletCtx.programType).toBe("POINTS");
    expect(walletCtx.balance).toBe(180);
    expect(walletCtx.rewardName).toBe("Combo desayuno ejecutivo");
    expect(walletCtx.targetValue).toBe(450);
    expect(walletCtx.design.backgroundColor).toBe("#14532D");
    expect(walletCtx.design.labelColor).toBe("#FBBF24");
    expect(walletCtx.design.terms).toBe("Válido solo en sucursal participante.");
    expect(walletCtx.active).toBe(true);

    const applePass = buildApplePassJson({
      context: walletCtx,
      passTypeIdentifier: "pass.appca.loyalty",
      teamIdentifier: "TEAM123456",
      webServiceUrl: "https://dashboard.appca.app/api/wallet/apple/v1",
      authenticationToken: "a".repeat(32),
    }) as {
      description: string;
      backgroundColor: string;
      labelColor: string;
      storeCard: {
        secondaryFields: Array<{ key: string; label: string; value: unknown }>;
        backFields: Array<{ key: string; label: string; value: unknown }>;
      };
    };
    expect(applePass.description).toBe("Club Puntos VIP");
    expect(applePass.backgroundColor).toBe("rgb(20, 83, 45)");
    expect(applePass.labelColor).toBe("rgb(251, 191, 36)");
    expect(applePass.storeCard.secondaryFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "reward",
          label: "FALTAN 270 PTS",
          value: "Combo desayuno ejecutivo",
        }),
      ])
    );
    expect(applePass.storeCard.backFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "reward_back",
          value: "Combo desayuno ejecutivo (450 pts)",
        }),
        expect.objectContaining({
          key: "terms",
          value: "Válido solo en sucursal participante.",
        }),
      ])
    );

    const googleClass = buildGoogleLoyaltyClassPayload("3388000000012345678", walletCtx);
    const googleObj = buildGoogleLoyaltyObjectPayload("3388000000012345678", walletCtx);
    expect(googleClass.programName).toBe("Club Puntos VIP");
    expect(googleClass.hexBackgroundColor).toBe("#14532D");
    expect(googleObj.loyaltyPoints).toEqual({
      label: "Puntos",
      balance: { int: 180 },
    });
  });
});
