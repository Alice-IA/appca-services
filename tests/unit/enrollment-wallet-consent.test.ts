import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { formatWalletPromotionalConsentLabel } from "@/components/public-enroll-form";
import { requestAppleWalletPassBlob } from "@/lib/api/apple-wallet-client";
import { resolveEligibleAudienceCustomers } from "@/lib/features/campaigns/campaign-center-service";
import {
  signWalletPromotionalConsentToken,
  verifyWalletPromotionalConsentToken,
} from "@/lib/features/loyalty/wallet-promotional-consent";
import {
  evaluateNotificationEligibility,
  resolveConsentPurpose,
} from "@/lib/features/notifications/notification-guards";
import { sha256Hex } from "@/lib/security/pin";
import { customerEnrollmentSchema } from "@/lib/validation/pulso-schemas";
import { createWalletIssuanceController } from "@/lib/wallet/device-wallet";

type Row = Record<string, unknown>;

class InMemoryEnrollmentConsentDb {
  businesses: Row[] = [];
  branches: Row[] = [];
  loyalty_programs: Row[] = [];
  loyalty_program_versions: Row[] = [];
  loyalty_program_branches: Row[] = [];
  card_designs: Row[] = [];
  rewards: Row[] = [];
  customers: Row[] = [];
  loyalty_accounts: Row[] = [];
  loyalty_card_tokens: Row[] = [];
  customer_consents: Row[] = [];
  wallet_passes: Row[] = [];
  outbox_events: Row[] = [];
  notification_deliveries: Row[] = [];
  notifications: Row[] = [];

  reset() {
    this.businesses = [];
    this.branches = [];
    this.loyalty_programs = [];
    this.loyalty_program_versions = [];
    this.loyalty_program_branches = [];
    this.card_designs = [];
    this.rewards = [];
    this.customers = [];
    this.loyalty_accounts = [];
    this.loyalty_card_tokens = [];
    this.customer_consents = [];
    this.wallet_passes = [];
    this.outbox_events = [];
    this.notification_deliveries = [];
    this.notifications = [];
  }

  private getTable(name: string): Row[] {
    const map: Record<string, Row[]> = {
      businesses: this.businesses,
      branches: this.branches,
      loyalty_programs: this.loyalty_programs,
      loyalty_program_versions: this.loyalty_program_versions,
      loyalty_program_branches: this.loyalty_program_branches,
      card_designs: this.card_designs,
      rewards: this.rewards,
      customers: this.customers,
      loyalty_accounts: this.loyalty_accounts,
      loyalty_card_tokens: this.loyalty_card_tokens,
      customer_consents: this.customer_consents,
      wallet_passes: this.wallet_passes,
      outbox_events: this.outbox_events,
      notification_deliveries: this.notification_deliveries,
      notifications: this.notifications,
    };
    const arr = map[name];
    if (!arr) throw new Error(`Unexpected table in test DB: ${name}`);
    return arr;
  }

  private hydrateRow(table: string, row: Row): Row {
    if (table === "loyalty_programs") {
      const biz = this.businesses.find((b) => b.id === row.business_id) ?? null;
      const designs = this.card_designs.filter((d) => d.program_id === row.id);
      const versions = this.loyalty_program_versions.filter(
        (v) => v.program_id === row.id
      );
      const rewards = this.rewards.filter((r) => r.program_id === row.id);
      return {
        ...row,
        businesses: biz,
        card_designs: designs,
        loyalty_program_versions: versions,
        rewards,
      };
    }

    if (table === "loyalty_accounts") {
      const biz = this.businesses.find((b) => b.id === row.business_id) ?? null;
      const cust = this.customers.find((c) => c.id === row.customer_id) ?? null;
      const rawProg =
        this.loyalty_programs.find((p) => p.id === row.program_id) ?? null;
      const prog = rawProg ? this.hydrateRow("loyalty_programs", rawProg) : null;
      return {
        ...row,
        businesses: biz,
        customers: cust,
        loyalty_programs: prog,
      };
    }

    return { ...row };
  }

  createClient(): InsForgeClient {
    const makeQuery = (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let limitCount: number | null = null;
      let orderSpec: { col: string; asc: boolean } | null = null;
      let pendingOp: "select" | "insert" | "update" | "upsert" = "select";
      let insertRows: Row[] = [];
      let updatePatch: Row | null = null;
      let upsertConflictCols: string[] = [];

      const applyFilters = (rows: Row[]) => {
        let out = rows.filter((r) => filters.every((fn) => fn(r)));
        if (orderSpec) {
          const { col, asc } = orderSpec;
          out = [...out].sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return asc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (limitCount !== null) {
          out = out.slice(0, limitCount);
        }
        return out;
      };

      const execute = async (): Promise<{ data: unknown; error: unknown }> => {
        const rows = this.getTable(table);

        if (pendingOp === "insert") {
          const created = insertRows.map((item) => {
            const nowIso = new Date().toISOString();
            const record: Row = {
              id: item.id ?? randomUUID(),
              created_at: nowIso,
              updated_at: nowIso,
              ...item,
            };
            if (table === "customers" && record.email) {
              record.email_normalized = String(record.email).trim().toLowerCase();
            }
            if (table === "loyalty_accounts" && !record.enrolled_at) {
              record.enrolled_at = nowIso;
            }
            rows.push(record);
            return this.hydrateRow(table, record);
          });
          return { data: created, error: null };
        }

        if (pendingOp === "upsert") {
          const createdOrUpdated = insertRows.map((item) => {
            const nowIso = new Date().toISOString();
            const existingIdx =
              upsertConflictCols.length > 0
                ? rows.findIndex((r) =>
                    upsertConflictCols.every((c) => r[c] === item[c])
                  )
                : -1;

            if (existingIdx >= 0) {
              rows[existingIdx] = {
                ...rows[existingIdx],
                ...item,
                updated_at: nowIso,
              };
              return { ...rows[existingIdx] };
            }

            const record: Row = {
              id: item.id ?? randomUUID(),
              created_at: nowIso,
              updated_at: nowIso,
              ...item,
            };
            rows.push(record);
            return { ...record };
          });
          return { data: createdOrUpdated, error: null };
        }

        if (pendingOp === "update") {
          const matched = applyFilters(rows);
          const nowIso = new Date().toISOString();
          for (const target of matched) {
            const idx = rows.findIndex((r) => r.id === target.id);
            if (idx >= 0 && updatePatch) {
              rows[idx] = { ...rows[idx], ...updatePatch, updated_at: nowIso };
            }
          }
          return {
            data: matched.map((m) => {
              const latest = rows.find((r) => r.id === m.id) ?? m;
              return this.hydrateRow(table, latest);
            }),
            error: null,
          };
        }

        const matched = applyFilters(rows).map((r) => this.hydrateRow(table, r));
        return { data: matched, error: null };
      };

      const builder: Record<string, unknown> = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        neq(col: string, val: unknown) {
          filters.push((r) => r[col] !== val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return builder;
        },
        is(col: string, val: unknown) {
          filters.push((r) => (val === null ? r[col] == null : r[col] === val));
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderSpec = { col, asc: opts?.ascending ?? true };
          return builder;
        },
        limit(n: number) {
          limitCount = n;
          return builder;
        },
        insert(items: Row[]) {
          pendingOp = "insert";
          insertRows = items;
          return builder;
        },
        upsert(items: Row[], opts?: { onConflict?: string }) {
          pendingOp = "upsert";
          insertRows = items;
          upsertConflictCols = (opts?.onConflict ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          return builder;
        },
        update(patch: Row) {
          pendingOp = "update";
          updatePatch = patch;
          return builder;
        },
        async maybeSingle() {
          const res = await execute();
          const list = Array.isArray(res.data) ? res.data : [];
          return { data: list[0] ?? null, error: res.error };
        },
        async single() {
          const res = await execute();
          const list = Array.isArray(res.data) ? res.data : [];
          if (!list[0]) {
            return { data: null, error: { message: "Row not found" } };
          }
          return { data: list[0], error: res.error };
        },
        then(
          resolve: (val: { data: unknown; error: unknown }) => void,
          reject?: (err: unknown) => void
        ) {
          return execute().then(resolve, reject);
        },
      };

      return builder;
    };

    return {
      database: {
        from: (table: string) => makeQuery(table),
        rpc: async (fnName: string) => {
          if (fnName === "rpc_enroll_account_with_welcome_bonus") {
            return {
              data: null,
              error: {
                code: "PGRST202",
                message: "Could not find the function rpc_enroll_account_with_welcome_bonus",
              },
            };
          }
          return { data: null, error: { message: `Unexpected RPC: ${fnName}` } };
        },
      },
    } as unknown as InsForgeClient;
  }
}

const testDb = new InMemoryEnrollmentConsentDb();

vi.mock("@/lib/insforge/admin-client", () => ({
  createInsForgeAdminClient: () => testDb.createClient(),
}));

const { GET: publicProgramGet } = await import(
  "@/app/api/loyalty/enroll/[slug]/route"
);
const { POST: enrollPost } = await import("@/app/api/loyalty/enroll/route");
const { POST: issueWalletPost } = await import("@/app/api/wallet/issue/route");

interface SyntheticWalletFixture {
  tmpDir: string;
  appleEnv: Record<string, string>;
  googleEnv: Record<string, string>;
}

function createSyntheticWalletFixture(): SyntheticWalletFixture {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-consent-test-"));
  const p12Password = "synthetic-consent-pass";
  const wwdrKey = path.join(tmpDir, "wwdr.key");
  const wwdrCert = path.join(tmpDir, "wwdr.pem");
  const signerKey = path.join(tmpDir, "signer.key");
  const signerCsr = path.join(tmpDir, "signer.csr");
  const signerCert = path.join(tmpDir, "signer.pem");
  const signerP12 = path.join(tmpDir, "signer.p12");
  const opensslConf = path.join(tmpDir, "openssl.cnf");

  fs.writeFileSync(
    opensslConf,
    ["[req]", "distinguished_name = req_dn", "prompt = no", "[req_dn]", "CN = Appca Test", ""].join(
      "\n"
    ),
    "utf8"
  );

  execFileSync("openssl", [
    "req",
    "-config",
    opensslConf,
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    wwdrKey,
    "-out",
    wwdrCert,
    "-days",
    "30",
    "-subj",
    "/CN=Synthetic WWDR CA",
  ]);
  execFileSync("openssl", [
    "req",
    "-config",
    opensslConf,
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    signerKey,
    "-out",
    signerCsr,
    "-subj",
    "/CN=Pass Type ID: pass.appca.consent.test",
  ]);
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    signerCsr,
    "-CA",
    wwdrCert,
    "-CAkey",
    wwdrKey,
    "-CAcreateserial",
    "-out",
    signerCert,
    "-days",
    "30",
  ]);
  execFileSync("openssl", [
    "pkcs12",
    "-export",
    "-out",
    signerP12,
    "-inkey",
    signerKey,
    "-in",
    signerCert,
    "-certfile",
    wwdrCert,
    "-passout",
    `pass:${p12Password}`,
  ]);

  const { privateKey: googlePrivateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  return {
    tmpDir,
    appleEnv: {
      APPLE_WALLET_TEAM_ID: "TEAMTEST99",
      APPLE_WALLET_PASS_TYPE_ID: "pass.appca.consent.test",
      APPLE_WALLET_SIGNER_CERT_P12_BASE64: fs.readFileSync(signerP12).toString("base64"),
      APPLE_WALLET_SIGNER_CERT_PASSWORD: p12Password,
      APPLE_WALLET_WWDR_CERT_PEM_BASE64: fs.readFileSync(wwdrCert).toString("base64"),
      APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard-staging.appca.app/api/wallet/apple",
    },
    googleEnv: {
      GOOGLE_WALLET_ISSUER_ID: "3388000000022999999",
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet-test@appca-staging.iam.gserviceaccount.com",
      GOOGLE_WALLET_PRIVATE_KEY: googlePrivateKey,
    },
  };
}

let walletFixture: SyntheticWalletFixture;
const savedEnv = { ...process.env };

function seedBusinessProgram(params: {
  businessName: string;
  slug: string;
  programName: string;
  terms?: string | null;
}) {
  const businessId = randomUUID();
  const branchId = randomUUID();
  const programId = randomUUID();

  testDb.businesses.push({
    id: businessId,
    name: params.businessName,
    currency: "MXN",
    logo_url: null,
  });
  testDb.branches.push({
    id: branchId,
    business_id: businessId,
    name: "Sucursal Centro",
    status: "ACTIVE",
  });
  testDb.loyalty_programs.push({
    id: programId,
    business_id: businessId,
    name: params.programName,
    description: `Programa de ${params.businessName}`,
    type: "VISITS",
    status: "ACTIVE",
    enrollment_slug: params.slug,
  });
  testDb.loyalty_program_branches.push({
    business_id: businessId,
    program_id: programId,
    branch_id: branchId,
  });
  testDb.loyalty_program_versions.push({
    id: randomUUID(),
    business_id: businessId,
    program_id: programId,
    version: 1,
    effective_until: null,
    rules: {
      programType: "VISITS",
      stampsRequired: 8,
      stampsPerVisit: 1,
      welcomeStamps: 0,
      minPurchaseMinor: null,
      rewardName: "Café gratis",
      cooldownMinutes: 60,
      allowSurplusRollover: true,
    },
  });
  testDb.card_designs.push({
    id: randomUUID(),
    business_id: businessId,
    program_id: programId,
    background_color: "#D94F26",
    foreground_color: "#FFFFFF",
    label_color: "#FFE7DC",
    logo_url: null,
    strip_image_url: null,
    icon_url: null,
    is_current: true,
    design_config: {
      terms: params.terms ?? "Aplican términos y condiciones del programa.",
    },
  });
  testDb.rewards.push({
    id: randomUUID(),
    business_id: businessId,
    program_id: programId,
    name: "Café gratis",
    required_balance: 8,
    status: "ACTIVE",
  });

  return { businessId, branchId, programId };
}

beforeAll(() => {
  walletFixture = createSyntheticWalletFixture();
});

afterAll(() => {
  process.env = { ...savedEnv };
  fs.rmSync(walletFixture.tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  testDb.reset();
  process.env = {
    ...savedEnv,
    NEXT_PUBLIC_INSFORGE_URL: "https://example.insforge.app",
    NEXT_PUBLIC_INSFORGE_ANON_KEY: "test-anon-key",
    INSFORGE_API_KEY: "test-insforge-api-key",
    PULSO_OPERATOR_SESSION_SECRET: "test-enrollment-consent-signing-secret",
    ...walletFixture.appleEnv,
    ...walletFixture.googleEnv,
  };
});

describe("Enrollment Wallet promotional consent — single optional checkbox & platform-scoped opt-in", () => {
  it("1. PublicEnrollForm renders ONE optional unchecked-by-default Wallet checkbox, dynamic per business, separate from terms", async () => {
    seedBusinessProgram({
      businessName: "Café Aurora",
      slug: "cafe-aurora-club",
      programName: "Club Aurora",
      terms: "Términos de Café Aurora.",
    });
    seedBusinessProgram({
      businessName: "Panadería Sol",
      slug: "panaderia-sol-sellos",
      programName: "Sellos Sol",
      terms: "Términos de Panadería Sol.",
    });

    // Verify public enrollment API returns distinct businessName for two businesses
    const resA = await publicProgramGet(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll/cafe-aurora-club"),
      { params: Promise.resolve({ slug: "cafe-aurora-club" }) }
    );
    const resB = await publicProgramGet(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll/panaderia-sol-sellos"),
      { params: Promise.resolve({ slug: "panaderia-sol-sellos" }) }
    );

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const bodyA = (await resA.json()) as {
      ok: true;
      data: { businessName: string; design: { terms: string | null } | null };
    };
    const bodyB = (await resB.json()) as {
      ok: true;
      data: { businessName: string; design: { terms: string | null } | null };
    };

    expect(bodyA.data.businessName).toBe("Café Aurora");
    expect(bodyB.data.businessName).toBe("Panadería Sol");

    // Verify exact Spanish checkbox text changes across both businesses
    const labelA = formatWalletPromotionalConsentLabel(bodyA.data.businessName);
    const labelB = formatWalletPromotionalConsentLabel(bodyB.data.businessName);
    expect(labelA).toBe(
      "Quiero recibir promociones y cupones de Café Aurora en mi Wallet"
    );
    expect(labelB).toBe(
      "Quiero recibir promociones y cupones de Panadería Sol en mi Wallet"
    );
    expect(labelA).not.toBe(labelB);

    // Inspect PublicEnrollForm component guarantees directly
    const formSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "public-enroll-form.tsx"),
      "utf8"
    );

    // Strictly ONE checkbox in the entire enrollment form
    const checkboxMatches = formSrc.match(/type="checkbox"/g) ?? [];
    expect(checkboxMatches).toHaveLength(1);

    // Unchecked by default, optional (not required), does not disable submit
    expect(formSrc).toContain("const [walletPromotional, setWalletPromotional] = useState(false)");
    expect(formSrc).toContain("formatWalletPromotionalConsentLabel(program.businessName)");
    expect(formSrc).toContain("disabled={submitting || (!email.trim() && !phone.trim())}");
    expect(formSrc).not.toContain("emailPromotional");
    expect(formSrc).not.toContain("walletUpdates");
    expect(formSrc).not.toContain("por correo");

    // Checkbox input has no `required` attribute and is separate from `program.design?.terms`
    const checkboxBlock = formSrc.slice(
      formSrc.indexOf('id="enroll-wallet-promotional"'),
      formSrc.indexOf('id="enroll-wallet-promotional"') + 260
    );
    expect(checkboxBlock).not.toContain("required");
    expect(formSrc).toContain("{program.design?.terms && (");
    expect(formSrc.indexOf("{program.design?.terms && (")).toBeGreaterThan(
      formSrc.indexOf('type="submit"')
    );
  });

  it("2. Enrollment with checkbox UNCHECKED succeeds, preserves balance updates, and grants zero PROMOTIONAL consents even after issuing passes", async () => {
    const { businessId } = seedBusinessProgram({
      businessName: "Café Aurora",
      slug: "cafe-aurora-unchecked",
      programName: "Club Aurora",
    });

    const enrollResp = await enrollPost(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.1.1",
        },
        body: JSON.stringify({
          enrollmentSlug: "cafe-aurora-unchecked",
          fullName: "Carlos Sin Promo",
          email: "carlos@example.com",
          consents: { walletPromotional: false },
        }),
      })
    );

    expect(enrollResp.status).toBe(201);
    const enrollJson = (await enrollResp.json()) as {
      ok: true;
      data: {
        customerId: string;
        loyaltyAccount: { id: string; business_id: string };
        qrCardToken: string;
        walletPromotionalConsentToken: string | null;
      };
    };

    expect(enrollJson.data.walletPromotionalConsentToken).toBeNull();

    // Operational balance consents are preserved; NO promotional consents exist
    const consentsAfterEnroll = testDb.customer_consents.filter(
      (c) => c.customer_id === enrollJson.data.customerId
    );
    expect(
      consentsAfterEnroll.find(
        (c) => c.channel === "APPLE_WALLET" && c.purpose === "OPERATIONAL"
      )?.consent_status
    ).toBe("GRANTED");
    expect(
      consentsAfterEnroll.find(
        (c) => c.channel === "GOOGLE_WALLET" && c.purpose === "OPERATIONAL"
      )?.consent_status
    ).toBe("GRANTED");
    expect(
      consentsAfterEnroll.find((c) => c.purpose === "PROMOTIONAL")
    ).toBeUndefined();

    // Issuing Apple Wallet AND Google Wallet (even with a forged token attempt!) must NOT grant PROMOTIONAL
    const appleResp = await issueWalletPost(
      new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.1.2",
        },
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: enrollJson.data.loyaltyAccount.id,
          qrCardToken: enrollJson.data.qrCardToken,
          platform: "APPLE",
          walletPromotionalConsentToken: `v1.9999999999.${"a".repeat(64)}`,
        }),
      })
    );
    expect(appleResp.status).toBe(200);

    const googleResp = await issueWalletPost(
      new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.1.3",
        },
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: enrollJson.data.loyaltyAccount.id,
          qrCardToken: enrollJson.data.qrCardToken,
          platform: "GOOGLE",
        }),
      })
    );
    expect(googleResp.status).toBe(200);

    const promoRows = testDb.customer_consents.filter(
      (c) =>
        c.customer_id === enrollJson.data.customerId &&
        c.purpose === "PROMOTIONAL" &&
        c.consent_status === "GRANTED"
    );
    expect(promoRows).toHaveLength(0);

    // Read-only campaign eligibility excludes customer on all channels (no campaigns sent)
    const adminClient = testDb.createClient();
    const eligibleAny = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { email: true, appleWallet: true, googleWallet: true },
    });
    expect(eligibleAny.eligibleCustomerIds).toEqual([]);
    expect(eligibleAny.excludedNoConsent).toBe(1);

    // Operational balance notifications remain eligible
    const operationalPurpose = resolveConsentPurpose("REWARD_EARNED");
    expect(operationalPurpose).toBe("OPERATIONAL");
    expect(
      evaluateNotificationEligibility({
        channel: "APPLE_WALLET",
        purpose: operationalPurpose,
        consentStatus: "GRANTED",
        hasValidDestination: true,
        recentPromotionalCount: 0,
      })
    ).toEqual({ eligible: true });
  });

  it("3. Enrollment with checkbox CHECKED grants PROMOTIONAL ONLY for Apple Wallet when customer chooses Apple (not Google, not Email)", async () => {
    const { businessId } = seedBusinessProgram({
      businessName: "Café Aurora",
      slug: "cafe-aurora-apple-optin",
      programName: "Club Aurora",
    });

    const enrollResp = await enrollPost(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.2.1",
        },
        body: JSON.stringify({
          enrollmentSlug: "cafe-aurora-apple-optin",
          fullName: "Ana Apple Opt-In",
          email: "ana-apple@example.com",
          consents: { walletPromotional: true },
        }),
      })
    );

    expect(enrollResp.status).toBe(201);
    const enrollJson = (await enrollResp.json()) as {
      ok: true;
      data: {
        customerId: string;
        loyaltyAccount: { id: string };
        qrCardToken: string;
        walletPromotionalConsentToken: string | null;
      };
    };

    expect(enrollJson.data.walletPromotionalConsentToken).toBeTruthy();

    // BEFORE issuing any Wallet pass: NO promotional consent is granted yet
    expect(
      testDb.customer_consents.filter(
        (c) =>
          c.customer_id === enrollJson.data.customerId &&
          c.purpose === "PROMOTIONAL"
      )
    ).toHaveLength(0);

    // Customer chooses Apple Wallet
    const appleResp = await issueWalletPost(
      new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.2.2",
        },
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: enrollJson.data.loyaltyAccount.id,
          qrCardToken: enrollJson.data.qrCardToken,
          platform: "APPLE",
          walletPromotionalConsentToken:
            enrollJson.data.walletPromotionalConsentToken,
        }),
      })
    );
    expect(appleResp.status).toBe(200);
    expect(appleResp.headers.get("content-type")).toBe(
      "application/vnd.apple.pkpass"
    );

    const customerConsents = testDb.customer_consents.filter(
      (c) => c.customer_id === enrollJson.data.customerId
    );

    // ONLY APPLE_WALLET/PROMOTIONAL is GRANTED
    expect(
      customerConsents.find(
        (c) => c.channel === "APPLE_WALLET" && c.purpose === "PROMOTIONAL"
      )
    ).toMatchObject({
      consent_status: "GRANTED",
      source: "enrollment_form",
      revoked_at: null,
    });
    expect(
      customerConsents.find(
        (c) => c.channel === "GOOGLE_WALLET" && c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();
    expect(
      customerConsents.find(
        (c) => c.channel === "EMAIL" && c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();

    // Balance updates (OPERATIONAL) remain preserved
    expect(
      customerConsents.find(
        (c) => c.channel === "APPLE_WALLET" && c.purpose === "OPERATIONAL"
      )?.consent_status
    ).toBe("GRANTED");
    expect(
      customerConsents.find(
        (c) => c.channel === "GOOGLE_WALLET" && c.purpose === "OPERATIONAL"
      )?.consent_status
    ).toBe("GRANTED");

    // Read-only eligibility: eligible ONLY for Apple Wallet, NOT Google Wallet or Email
    const adminClient = testDb.createClient();
    const appleEligible = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { appleWallet: true },
    });
    const googleEligible = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { googleWallet: true },
    });
    const emailEligible = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { email: true },
    });

    expect(appleEligible.eligibleCustomerIds).toEqual([enrollJson.data.customerId]);
    expect(googleEligible.eligibleCustomerIds).toEqual([]);
    expect(emailEligible.eligibleCustomerIds).toEqual([]);
  });

  it("4. Enrollment with checkbox CHECKED grants PROMOTIONAL ONLY for Google Wallet when customer chooses Google (not Apple, not Email)", async () => {
    const { businessId } = seedBusinessProgram({
      businessName: "Panadería Sol",
      slug: "panaderia-sol-google-optin",
      programName: "Sellos Sol",
    });

    const enrollResp = await enrollPost(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.3.1",
        },
        body: JSON.stringify({
          enrollmentSlug: "panaderia-sol-google-optin",
          fullName: "Diego Google Opt-In",
          email: "diego-google@example.com",
          consents: { walletPromotional: true },
        }),
      })
    );

    expect(enrollResp.status).toBe(201);
    const enrollJson = (await enrollResp.json()) as {
      ok: true;
      data: {
        customerId: string;
        loyaltyAccount: { id: string };
        qrCardToken: string;
        walletPromotionalConsentToken: string | null;
      };
    };

    expect(enrollJson.data.walletPromotionalConsentToken).toBeTruthy();

    // Customer chooses Google Wallet
    const googleResp = await issueWalletPost(
      new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.3.2",
        },
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: enrollJson.data.loyaltyAccount.id,
          qrCardToken: enrollJson.data.qrCardToken,
          platform: "GOOGLE",
          walletPromotionalConsentToken:
            enrollJson.data.walletPromotionalConsentToken,
        }),
      })
    );
    expect(googleResp.status).toBe(200);

    const customerConsents = testDb.customer_consents.filter(
      (c) => c.customer_id === enrollJson.data.customerId
    );

    // ONLY GOOGLE_WALLET/PROMOTIONAL is GRANTED
    expect(
      customerConsents.find(
        (c) => c.channel === "GOOGLE_WALLET" && c.purpose === "PROMOTIONAL"
      )
    ).toMatchObject({
      consent_status: "GRANTED",
      source: "enrollment_form",
      revoked_at: null,
    });
    expect(
      customerConsents.find(
        (c) => c.channel === "APPLE_WALLET" && c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();
    expect(
      customerConsents.find(
        (c) => c.channel === "EMAIL" && c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();

    const adminClient = testDb.createClient();
    const googleEligible = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { googleWallet: true },
    });
    const appleEligible = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { appleWallet: true },
    });
    const emailEligible = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "ALL",
      channels: { email: true },
    });

    expect(googleEligible.eligibleCustomerIds).toEqual([enrollJson.data.customerId]);
    expect(appleEligible.eligibleCustomerIds).toEqual([]);
    expect(emailEligible.eligibleCustomerIds).toEqual([]);
  });

  it("5. Does NOT enable email promotions or convert prior operational/email permissions into Wallet promotional consent", async () => {
    const { businessId, programId } = seedBusinessProgram({
      businessName: "Café Aurora",
      slug: "cafe-aurora-legacy",
      programName: "Club Aurora",
    });

    // A. Legacy API payload sending `emailPromotional: true, walletUpdates: true`
    const legacyPayloadParsed = customerEnrollmentSchema.parse({
      enrollmentSlug: "cafe-aurora-legacy",
      fullName: "Legacy Payload",
      email: "legacy-payload@example.com",
      consents: { emailPromotional: true, walletUpdates: true },
    });
    expect(legacyPayloadParsed.consents.walletPromotional).toBe(false);

    const legacyEnrollResp = await enrollPost(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.4.1",
        },
        body: JSON.stringify({
          enrollmentSlug: "cafe-aurora-legacy",
          fullName: "Legacy Payload",
          email: "legacy-payload@example.com",
          consents: { emailPromotional: true, walletUpdates: true },
        }),
      })
    );
    expect(legacyEnrollResp.status).toBe(201);
    const legacyJson = (await legacyEnrollResp.json()) as {
      ok: true;
      data: {
        customerId: string;
        walletPromotionalConsentToken: string | null;
      };
    };
    expect(legacyJson.data.walletPromotionalConsentToken).toBeNull();
    expect(
      testDb.customer_consents.filter(
        (c) =>
          c.customer_id === legacyJson.data.customerId &&
          c.purpose === "PROMOTIONAL" &&
          c.consent_status === "GRANTED"
      )
    ).toHaveLength(0);

    // B. Pre-existing customer with old OPERATIONAL + EMAIL/PROMOTIONAL consents
    const existingCustomerId = randomUUID();
    const existingAccountId = randomUUID();
    testDb.customers.push({
      id: existingCustomerId,
      business_id: businessId,
      full_name: "Cliente Anterior",
      email: "anterior@example.com",
      email_normalized: "anterior@example.com",
      status: "ACTIVE",
    });
    testDb.loyalty_accounts.push({
      id: existingAccountId,
      business_id: businessId,
      customer_id: existingCustomerId,
      program_id: programId,
      status: "ACTIVE",
      balance: 3,
      lifetime_earned: 3,
      lifetime_redeemed: 0,
      balance_version: 3,
      welcome_bonus_status: "NOT_APPLICABLE",
      welcome_bonus_amount: 0,
    });
    testDb.customer_consents.push(
      {
        id: randomUUID(),
        business_id: businessId,
        customer_id: existingCustomerId,
        channel: "EMAIL",
        purpose: "PROMOTIONAL",
        consent_status: "GRANTED",
        source: "legacy_enrollment",
      },
      {
        id: randomUUID(),
        business_id: businessId,
        customer_id: existingCustomerId,
        channel: "APPLE_WALLET",
        purpose: "OPERATIONAL",
        consent_status: "GRANTED",
        source: "legacy_enrollment",
      },
      {
        id: randomUUID(),
        business_id: businessId,
        customer_id: existingCustomerId,
        channel: "GOOGLE_WALLET",
        purpose: "OPERATIONAL",
        consent_status: "GRANTED",
        source: "legacy_enrollment",
      }
    );

    // Re-enrolling unchecked & emitting Apple pass must NOT convert old permissions into APPLE_WALLET/PROMOTIONAL
    const reEnrollResp = await enrollPost(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.4.2",
        },
        body: JSON.stringify({
          enrollmentSlug: "cafe-aurora-legacy",
          fullName: "Cliente Anterior",
          email: "anterior@example.com",
          consents: { walletPromotional: false },
        }),
      })
    );
    expect(reEnrollResp.status).toBe(200);
    const reEnrollJson = (await reEnrollResp.json()) as {
      ok: true;
      data: {
        loyaltyAccount: { id: string };
        qrCardToken: string;
        walletPromotionalConsentToken: string | null;
      };
    };
    expect(reEnrollJson.data.walletPromotionalConsentToken).toBeNull();

    const reissueAppleResp = await issueWalletPost(
      new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.4.3",
        },
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: reEnrollJson.data.loyaltyAccount.id,
          qrCardToken: reEnrollJson.data.qrCardToken,
          platform: "APPLE",
        }),
      })
    );
    expect(reissueAppleResp.status).toBe(200);

    expect(
      testDb.customer_consents.find(
        (c) =>
          c.customer_id === existingCustomerId &&
          c.channel === "APPLE_WALLET" &&
          c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();
    expect(
      testDb.customer_consents.find(
        (c) =>
          c.customer_id === existingCustomerId &&
          c.channel === "GOOGLE_WALLET" &&
          c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();
  });

  it("6. Consent token security: rejects expired, cross-account, wrong-token, failed-issuance, and unconfigured-env attempts", async () => {
    const bizId = randomUUID();
    const custId = randomUUID();
    const accId = randomUUID();
    const qrHash = sha256Hex("opaque_token_security_1234567890");
    const env = { PULSO_OPERATOR_SESSION_SECRET: "secret-a" };

    // Fail closed when production has no signing secret
    expect(
      signWalletPromotionalConsentToken({
        businessId: bizId,
        customerId: custId,
        loyaltyAccountId: accId,
        qrCardTokenHash: qrHash,
        env: { NODE_ENV: "production" },
      })
    ).toBeNull();

    const nowMs = Date.UTC(2026, 11, 30, 12, 0, 0);
    const token = signWalletPromotionalConsentToken({
      businessId: bizId,
      customerId: custId,
      loyaltyAccountId: accId,
      qrCardTokenHash: qrHash,
      nowMs,
      ttlSeconds: 300,
      env,
    });
    expect(token).toBeTruthy();

    // Valid within TTL for exact tuple
    expect(
      verifyWalletPromotionalConsentToken({
        token,
        businessId: bizId,
        customerId: custId,
        loyaltyAccountId: accId,
        qrCardTokenHash: qrHash,
        nowMs: nowMs + 60_000,
        env,
      })
    ).toBe(true);

    // Expired -> rejected
    expect(
      verifyWalletPromotionalConsentToken({
        token,
        businessId: bizId,
        customerId: custId,
        loyaltyAccountId: accId,
        qrCardTokenHash: qrHash,
        nowMs: nowMs + 400_000,
        env,
      })
    ).toBe(false);

    // Different customer -> rejected
    expect(
      verifyWalletPromotionalConsentToken({
        token,
        businessId: bizId,
        customerId: randomUUID(),
        loyaltyAccountId: accId,
        qrCardTokenHash: qrHash,
        nowMs: nowMs + 60_000,
        env,
      })
    ).toBe(false);

    // Different QR token -> rejected
    expect(
      verifyWalletPromotionalConsentToken({
        token,
        businessId: bizId,
        customerId: custId,
        loyaltyAccountId: accId,
        qrCardTokenHash: sha256Hex("other_qr_token_1234567890"),
        nowMs: nowMs + 60_000,
        env,
      })
    ).toBe(false);

    // Failed Wallet issuance (503 unconfigured) must NOT record promotional consent
    const { businessId } = seedBusinessProgram({
      businessName: "Panadería Sol",
      slug: "panaderia-sol-503",
      programName: "Sellos Sol",
    });

    const enrollResp = await enrollPost(
      new Request("https://dashboard-staging.appca.app/api/loyalty/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.5.1",
        },
        body: JSON.stringify({
          enrollmentSlug: "panaderia-sol-503",
          fullName: "Elena Error 503",
          email: "elena-503@example.com",
          consents: { walletPromotional: true },
        }),
      })
    );
    const enrollJson = (await enrollResp.json()) as {
      ok: true;
      data: {
        customerId: string;
        loyaltyAccount: { id: string };
        qrCardToken: string;
        walletPromotionalConsentToken: string | null;
      };
    };

    delete process.env.GOOGLE_WALLET_ISSUER_ID;
    const failedGoogleResp = await issueWalletPost(
      new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.20.5.2",
        },
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: enrollJson.data.loyaltyAccount.id,
          qrCardToken: enrollJson.data.qrCardToken,
          platform: "GOOGLE",
          walletPromotionalConsentToken:
            enrollJson.data.walletPromotionalConsentToken,
        }),
      })
    );
    expect(failedGoogleResp.status).toBe(503);
    expect(
      testDb.customer_consents.find(
        (c) =>
          c.customer_id === enrollJson.data.customerId &&
          c.purpose === "PROMOTIONAL"
      )
    ).toBeUndefined();
  });

  it("7. Client Wallet helpers forward walletPromotionalConsentToken only when present", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];

    const fakeFetch: typeof fetch = async (_input, init) => {
      capturedBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      );
      return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.pkpass",
          "Content-Disposition": 'attachment; filename="appca-test.pkpass"',
        },
      });
    };

    await requestAppleWalletPassBlob({
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      walletPromotionalConsentToken: "v1.123456.abcdef",
      fetchImpl: fakeFetch,
    });
    await requestAppleWalletPassBlob({
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      fetchImpl: fakeFetch,
    });

    expect(capturedBodies[0]).toMatchObject({
      platform: "APPLE",
      walletPromotionalConsentToken: "v1.123456.abcdef",
    });
    expect("walletPromotionalConsentToken" in capturedBodies[1]).toBe(false);

    const appleSpy = vi.fn(async () => ({
      ok: true as const,
      blob: new Blob([new Uint8Array([1, 2, 3])]),
      filename: "appca.pkpass",
      message: "ok",
    }));
    const controller = createWalletIssuanceController({
      requestApplePass: appleSpy,
    });
    await controller.issue("APPLE", {
      businessId: "11111111-1111-4111-8111-111111111111",
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      walletPromotionalConsentToken: "v1.999999.signed",
    });
    expect(appleSpy).toHaveBeenCalledWith({
      businessId: "11111111-1111-4111-8111-111111111111",
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      walletPromotionalConsentToken: "v1.999999.signed",
    });
  });
});
