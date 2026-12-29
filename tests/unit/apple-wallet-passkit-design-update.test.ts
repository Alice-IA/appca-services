import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { updateLoyaltyProgramDetails } from "@/lib/features/loyalty/program-service";
import { isValidPngBuffer } from "@/lib/features/wallet/apple-wallet";
import { readPkpassZip } from "@/lib/features/wallet/pkpass-zip";
import {
  computeEffectivePassUpdatedAtIso,
  isPassUnmodifiedSince,
  issueAppleWalletPass,
} from "@/lib/features/wallet/wallet-sync-service";
import { sha256Hex } from "@/lib/security/pin";

class PassKitTestDb {
  businesses: Array<Record<string, unknown>> = [];
  business_memberships: Array<Record<string, unknown>> = [];
  customers: Array<Record<string, unknown>> = [];
  loyalty_programs: Array<Record<string, unknown>> = [];
  loyalty_program_versions: Array<Record<string, unknown>> = [];
  card_designs: Array<Record<string, unknown>> = [];
  rewards: Array<Record<string, unknown>> = [];
  loyalty_accounts: Array<Record<string, unknown>> = [];
  loyalty_card_tokens: Array<Record<string, unknown>> = [];
  wallet_passes: Array<Record<string, unknown>> = [];
  wallet_device_registrations: Array<Record<string, unknown>> = [];
  audit_logs: Array<Record<string, unknown>> = [];
  nowIso = "2026-12-29T03:24:53.450+00:00";

  createAdminClient(): InsForgeClient {
    const getTable = (name: string): Array<Record<string, unknown>> => {
      const table = (this as unknown as Record<string, Array<Record<string, unknown>>>)[name];
      if (!Array.isArray(table)) {
        throw new Error(`Unknown mock table: ${name}`);
      }
      return table;
    };

    const hydrateRow = (tableName: string, row: Record<string, unknown>) => {
      const copy: Record<string, unknown> = { ...row };
      if (tableName === "wallet_device_registrations") {
        copy.wallet_passes =
          this.wallet_passes.find((wp) => wp.id === row.wallet_pass_id) ?? null;
      }
      if (tableName === "loyalty_accounts") {
        copy.businesses =
          this.businesses.find((b) => b.id === row.business_id) ?? null;
        copy.customers =
          this.customers.find((c) => c.id === row.customer_id) ?? null;
        const prog = this.loyalty_programs.find((p) => p.id === row.program_id);
        copy.loyalty_programs = prog
          ? {
              ...prog,
              card_designs: this.card_designs.filter((d) => d.program_id === prog.id),
              loyalty_program_versions: this.loyalty_program_versions.filter(
                (v) => v.program_id === prog.id
              ),
              rewards: this.rewards.filter((r) => r.program_id === prog.id),
            }
          : null;
      }
      return copy;
    };

    const makeBuilder = (tableName: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let pendingOp: "select" | "insert" | "update" | "delete" = "select";
      let insertRows: Array<Record<string, unknown>> = [];
      let updatePatch: Record<string, unknown> = {};

      const applyFilters = () =>
        getTable(tableName).filter((r) => filters.every((fn) => fn(r)));

      const execute = () => {
        if (pendingOp === "insert") {
          const created = insertRows.map((raw) => {
            const row: Record<string, unknown> = {
              id: raw.id ?? randomUUID(),
              created_at: raw.created_at ?? this.nowIso,
              updated_at: raw.updated_at ?? this.nowIso,
              ...raw,
            };
            getTable(tableName).push(row);
            return hydrateRow(tableName, row);
          });
          return { data: created, error: null };
        }

        if (pendingOp === "update") {
          const matched = applyFilters();
          const updated = matched.map((row) => {
            Object.assign(row, updatePatch, { updated_at: this.nowIso });
            return hydrateRow(tableName, row);
          });
          return { data: updated, error: null };
        }

        if (pendingOp === "delete") {
          const tbl = getTable(tableName);
          const remaining = tbl.filter((r) => !filters.every((fn) => fn(r)));
          tbl.splice(0, tbl.length, ...remaining);
          return { data: [], error: null };
        }

        return {
          data: applyFilters().map((r) => hydrateRow(tableName, r)),
          error: null,
        };
      };

      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return builder;
        },
        is: (col: string, val: unknown) => {
          filters.push((r) => (r[col] ?? null) === val);
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        insert: (rows: Array<Record<string, unknown>>) => {
          pendingOp = "insert";
          insertRows = rows;
          return builder;
        },
        update: (patch: Record<string, unknown>) => {
          pendingOp = "update";
          updatePatch = patch;
          return builder;
        },
        delete: () => {
          pendingOp = "delete";
          return builder;
        },
        maybeSingle: async () => {
          const res = execute();
          const arr = Array.isArray(res.data) ? res.data : [];
          return { data: arr[0] ?? null, error: null };
        },
        single: async () => {
          const res = execute();
          const arr = Array.isArray(res.data) ? res.data : [];
          if (!arr[0]) {
            return { data: null, error: { code: "PGRST116", message: "Not found" } };
          }
          return { data: arr[0], error: null };
        },
        then: (
          onFulfilled?: (val: { data: unknown; error: null }) => unknown,
          onRejected?: (err: unknown) => unknown
        ) => Promise.resolve(execute()).then(onFulfilled, onRejected),
      };

      return builder;
    };

    return {
      database: {
        from: (table: string) => makeBuilder(table),
      },
    } as unknown as InsForgeClient;
  }
}

let activeDb = new PassKitTestDb();

vi.mock("@/lib/insforge/admin-client", () => ({
  createInsForgeAdminClient: () => activeDb.createAdminClient(),
}));

const { GET: passkitGet, POST: passkitPost } = await import(
  "@/app/api/wallet/apple/v1/[...passkit]/route"
);

function createSyntheticOpenSslEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-passkit-color-"));
  const p12Password = "synthetic-test-only-pass";

  const wwdrKey = path.join(tmpDir, "wwdr-test.key");
  const wwdrCert = path.join(tmpDir, "wwdr-test.pem");
  const signerKey = path.join(tmpDir, "signer-test.key");
  const signerCsr = path.join(tmpDir, "signer-test.csr");
  const signerCert = path.join(tmpDir, "signer-test.pem");
  const signerP12 = path.join(tmpDir, "signer-test.p12");
  const opensslConf = path.join(tmpDir, "openssl-test.cnf");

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
    "1",
    "-subj",
    "/CN=Synthetic Test WWDR CA/O=Appca Test",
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
    "/UID=pass.appca.loyalty/CN=Synthetic Pass Signer/OU=TESTTEAM01/O=Appca Test",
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
    "1",
  ]);
  execFileSync(
    "openssl",
    [
      "pkcs12",
      "-export",
      "-out",
      signerP12,
      "-inkey",
      signerKey,
      "-in",
      signerCert,
      "-passout",
      "env:SYNTH_P12_PASS",
    ],
    { env: { ...process.env, SYNTH_P12_PASS: p12Password } }
  );

  return {
    tmpDir,
    env: {
      NEXT_PUBLIC_INSFORGE_URL: "https://wallet.argus-ai.dev",
      NEXT_PUBLIC_INSFORGE_ANON_KEY: "synthetic-test-only-anon-key",
      INSFORGE_API_KEY: "synthetic-test-only-admin-key",
      APPLE_WALLET_TEAM_ID: "TESTTEAM01",
      APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
      APPLE_WALLET_SIGNER_CERT_P12_BASE64: fs.readFileSync(signerP12).toString("base64"),
      APPLE_WALLET_SIGNER_CERT_PASSWORD: p12Password,
      APPLE_WALLET_WWDR_CERT_PEM_BASE64: fs.readFileSync(wwdrCert).toString("base64"),
      APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard.appca.app/api/wallet/apple/v1",
      PULSO_OPERATOR_SESSION_SECRET: "synthetic-test-only-hmac-secret",
    },
  };
}

describe("Apple Wallet PassKit design-change invalidation & 304 caching", () => {
  let fixture: ReturnType<typeof createSyntheticOpenSslEnv>;
  const savedEnv: Record<string, string | undefined> = {};
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    fixture = createSyntheticOpenSslEnv();
    for (const [key, val] of Object.entries(fixture.env)) {
      savedEnv[key] = process.env[key];
      process.env[key] = val;
    }
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    for (const [key, prev] of Object.entries(savedEnv)) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
    if (fixture?.tmpDir) {
      fs.rmSync(fixture.tmpDir, { recursive: true, force: true });
    }
  });

  it("returns 200 with updated backgroundColor on PassKit after color-only design edit while preserving 304 when unchanged, plus serial, QR, balance & assets", async () => {
    activeDb = new PassKitTestDb();
    const adminClient = activeDb.createAdminClient();

    const businessId = randomUUID();
    const actorUserId = randomUUID();
    const programId = randomUUID();
    const customerId = randomUUID();
    const accountId = randomUUID();
    const deviceId = "iphone-staging-device-001";

    const iconUrl = "https://wallet.argus-ai.dev/storage/color-icon.png";
    const logoUrl = "https://wallet.argus-ai.dev/storage/color-logo.jpg";
    const stripUrl = "https://wallet.argus-ai.dev/storage/color-strip.jpg";

    const [iconBuf, logoBuf, stripBuf] = await Promise.all([
      sharp({ create: { width: 120, height: 120, channels: 4, background: { r: 24, g: 66, b: 52, alpha: 1 } } })
        .png()
        .toBuffer(),
      sharp({ create: { width: 220, height: 100, channels: 3, background: { r: 217, g: 79, b: 38 } } })
        .jpeg({ quality: 90 })
        .toBuffer(),
      sharp({ create: { width: 900, height: 300, channels: 3, background: { r: 16, g: 120, b: 85 } } })
        .jpeg({ quality: 90 })
        .toBuffer(),
    ]);

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === iconUrl) return new Response(new Uint8Array(iconBuf), { status: 200 });
      if (url === logoUrl) return new Response(new Uint8Array(logoBuf), { status: 200 });
      if (url === stripUrl) return new Response(new Uint8Array(stripBuf), { status: 200 });
      return new Response("not found", { status: 404 });
    });
    globalThis.fetch = mockFetch;

    // Seed published cashback program at T0 = 03:20:00Z
    activeDb.nowIso = "2026-12-29T03:20:00.200+00:00";
    activeDb.businesses.push({
      id: businessId,
      name: "FonDue",
      currency: "MXN",
      logo_url: logoUrl,
      updated_at: activeDb.nowIso,
    });
    activeDb.business_memberships.push({
      id: randomUUID(),
      business_id: businessId,
      user_id: actorUserId,
      role: "OWNER",
      status: "ACTIVE",
    });
    activeDb.loyalty_programs.push({
      id: programId,
      business_id: businessId,
      name: "Tarjeta de cashback",
      type: "CASHBACK",
      status: "ACTIVE",
      enrollment_slug: "tarjeta-cashback-color",
      updated_at: activeDb.nowIso,
    });
    activeDb.loyalty_program_versions.push({
      id: randomUUID(),
      business_id: businessId,
      program_id: programId,
      version: 1,
      effective_until: null,
      created_at: activeDb.nowIso,
      rules: {
        programType: "CASHBACK",
        cashbackBps: 100,
        rounding: "ROUND_HALF_UP",
        minPurchaseMinor: null,
        minRedeemMinor: null,
        maxEarnPerOperationMinor: null,
      },
    });
    activeDb.card_designs.push({
      id: randomUUID(),
      business_id: businessId,
      program_id: programId,
      version: 1,
      background_color: "#184234",
      foreground_color: "#FFFFFF",
      label_color: "#D94F26",
      logo_url: logoUrl,
      icon_url: iconUrl,
      strip_image_url: stripUrl,
      design_config: {
        businessName: "Café Central",
        terms: "Términos vigentes.",
        links: [],
        extraSections: [],
      },
      is_current: true,
      created_at: activeDb.nowIso,
      updated_at: activeDb.nowIso,
    });
    activeDb.customers.push({
      id: customerId,
      business_id: businessId,
      full_name: "Sofía Morales",
      email: "sofia@example.com",
      status: "ACTIVE",
      updated_at: activeDb.nowIso,
    });
    activeDb.loyalty_accounts.push({
      id: accountId,
      business_id: businessId,
      customer_id: customerId,
      program_id: programId,
      status: "ACTIVE",
      balance: 12550, // $125.50 MXN
      lifetime_earned: 12550,
      lifetime_redeemed: 0,
      balance_version: 2,
      welcome_bonus_status: "NOT_APPLICABLE",
      welcome_bonus_amount: 0,
      updated_at: activeDb.nowIso,
    });
    const initialQr = "cashback_color_regression_initial_qr_token_256bit_0001";
    activeDb.loyalty_card_tokens.push({
      id: randomUUID(),
      business_id: businessId,
      loyalty_account_id: accountId,
      token_hash: sha256Hex(initialQr),
      status: "ACTIVE",
      created_at: activeDb.nowIso,
    });

    // 1. Issue initial .pkpass at T1 = 03:24:53.450Z on staging
    const t1Iso = "2026-12-29T03:24:53.450+00:00";
    activeDb.nowIso = t1Iso;
    const initialIssued = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: accountId,
      qrCardToken: initialQr,
      env: fixture.env,
      requestOrigin: "https://dashboard-staging.appca.app",
      fetchImpl: mockFetch,
    });
    const initialEntries = readPkpassZip(initialIssued.pkpassBuffer);
    const initialPass = JSON.parse(initialEntries["pass.json"].toString("utf8")) as {
      serialNumber: string;
      passTypeIdentifier: string;
      webServiceURL: string;
      authenticationToken: string;
      backgroundColor: string;
      organizationName: string;
      barcodes: Array<{ format: string; message: string; altText: string }>;
      storeCard: {
        headerFields?: Array<Record<string, unknown>>;
        primaryFields?: Array<Record<string, unknown>>;
      };
    };

    expect(initialPass.backgroundColor).toBe("rgb(24, 66, 52)");
    expect(initialPass.webServiceURL).toBe("https://dashboard-staging.appca.app/api/wallet/apple/v1");

    const serial = initialPass.serialNumber;
    const passTypeId = initialPass.passTypeIdentifier;
    const authToken = initialPass.authenticationToken;

    // 2. Register device on staging PassKit
    activeDb.nowIso = "2026-12-29T03:25:00.120+00:00";
    const regResp = await passkitPost(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/devices/${deviceId}/registrations/${passTypeId}/${serial}`,
        {
          method: "POST",
          headers: {
            "x-forwarded-proto": "https",
            "x-forwarded-host": "dashboard-staging.appca.app",
            authorization: `ApplePass ${authToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ pushToken: "synthetic-device-push-token" }),
        }
      ),
      { params: Promise.resolve({ passkit: ["devices", deviceId, "registrations", passTypeId, serial] }) }
    );
    expect(regResp.status).toBe(201);

    // 3. Initial PassKit list + GET (baseline)
    activeDb.nowIso = "2026-12-29T03:25:02.894+00:00";
    const listBaselineResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/devices/${deviceId}/registrations/${passTypeId}`
      ),
      { params: Promise.resolve({ passkit: ["devices", deviceId, "registrations", passTypeId] }) }
    );
    expect(listBaselineResp.status).toBe(200);
    const listBaseline = (await listBaselineResp.json()) as {
      serialNumbers: string[];
      lastUpdated: string;
    };
    expect(listBaseline.serialNumbers).toEqual([serial]);
    expect(listBaseline.lastUpdated).toBe(t1Iso);

    const getBaselineResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/passes/${passTypeId}/${serial}`,
        {
          headers: {
            "x-forwarded-proto": "https",
            "x-forwarded-host": "dashboard-staging.appca.app",
            authorization: `ApplePass ${authToken}`,
          },
        }
      ),
      { params: Promise.resolve({ passkit: ["passes", passTypeId, serial] }) }
    );
    expect(getBaselineResp.status).toBe(200);
    const baselineLastModified = getBaselineResp.headers.get("last-modified");
    expect(baselineLastModified).toBe(new Date(t1Iso).toUTCString());

    // 4. Unchanged pass still gets 204 on list and 304 on conditional GET (even though
    //    buildLatestAppleWalletPass updated wallet_passes.updated_at to 03:25:02.894Z!)
    const listUnchangedResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/devices/${deviceId}/registrations/${passTypeId}?passesUpdatedSince=${encodeURIComponent(listBaseline.lastUpdated)}`
      ),
      { params: Promise.resolve({ passkit: ["devices", deviceId, "registrations", passTypeId] }) }
    );
    expect(listUnchangedResp.status).toBe(204);

    const getUnchangedResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/passes/${passTypeId}/${serial}`,
        {
          headers: {
            authorization: `ApplePass ${authToken}`,
            "if-modified-since": baselineLastModified!,
          },
        }
      ),
      { params: Promise.resolve({ passkit: ["passes", passTypeId, serial] }) }
    );
    expect(getUnchangedResp.status).toBe(304);

    // 5. Edit ONLY background_color (#184234 -> #6B21A8) in Dashboard at T2 = 03:25:58.526Z
    //    Notice wallet_passes.updated_at is NOT touched!
    const t2Iso = "2026-12-29T03:25:58.526+00:00";
    activeDb.nowIso = t2Iso;
    const prevPassUpdatedAt = activeDb.wallet_passes[0].updated_at;

    await updateLoyaltyProgramDetails({
      adminClient,
      actorUserId,
      businessId,
      programId,
      design: {
        backgroundColor: "#6B21A8",
        foregroundColor: "#FFFFFF",
        labelColor: "#D94F26",
        logoUrl,
        iconUrl,
        stripImageUrl: stripUrl,
        designConfig: {
          businessName: "Café Central",
          terms: "Términos vigentes.",
          links: [],
          extraSections: [],
        },
      },
    });

    // Verify published card_designs has new color and wallet_passes.updated_at remained older
    const currentDesign = activeDb.card_designs.find((d) => d.is_current === true);
    expect(currentDesign?.background_color).toBe("#6B21A8");
    expect(activeDb.wallet_passes[0].updated_at).toBe(prevPassUpdatedAt);

    // 6. PassKit list_updated_passes MUST include the same serial with updated lastUpdated
    const listAfterColorResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/devices/${deviceId}/registrations/${passTypeId}?passesUpdatedSince=${encodeURIComponent(listBaseline.lastUpdated)}`
      ),
      { params: Promise.resolve({ passkit: ["devices", deviceId, "registrations", passTypeId] }) }
    );
    expect(listAfterColorResp.status).toBe(200);
    const listAfterColor = (await listAfterColorResp.json()) as {
      serialNumbers: string[];
      lastUpdated: string;
    };
    expect(listAfterColor.serialNumbers).toEqual([serial]);
    expect(listAfterColor.lastUpdated).toBe(t2Iso);

    // 7. Conditional GET with previous If-Modified-Since MUST return 200 with new backgroundColor
    activeDb.nowIso = "2026-12-29T03:26:05.100+00:00";
    const getAfterColorResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/passes/${passTypeId}/${serial}`,
        {
          headers: {
            "x-forwarded-proto": "https",
            "x-forwarded-host": "dashboard-staging.appca.app",
            authorization: `ApplePass ${authToken}`,
            "if-modified-since": baselineLastModified!,
          },
        }
      ),
      { params: Promise.resolve({ passkit: ["passes", passTypeId, serial] }) }
    );
    expect(getAfterColorResp.status).toBe(200);
    const updatedLastModified = getAfterColorResp.headers.get("last-modified");
    expect(updatedLastModified).toBe(new Date(t2Iso).toUTCString());

    const updatedBuf = Buffer.from(await getAfterColorResp.arrayBuffer());
    const updatedEntries = readPkpassZip(updatedBuf);
    const updatedPass = JSON.parse(updatedEntries["pass.json"].toString("utf8")) as typeof initialPass;

    // Color updated to #6B21A8 -> rgb(107, 33, 168)
    expect(updatedPass.backgroundColor).toBe("rgb(107, 33, 168)");

    // Serial, passTypeIdentifier, webServiceURL (staging), auth, balance, QR & assets preserved
    expect(updatedPass.serialNumber).toBe(serial);
    expect(updatedPass.passTypeIdentifier).toBe(passTypeId);
    expect(updatedPass.authenticationToken).toBe(authToken);
    expect(updatedPass.webServiceURL).toBe("https://dashboard-staging.appca.app/api/wallet/apple/v1");
    expect(updatedPass.organizationName).toBe("Café Central");
    expect(updatedPass.storeCard.headerFields).toEqual(initialPass.storeCard.headerFields);
    expect(updatedPass.storeCard.primaryFields).toEqual([]);
    expect(updatedPass.barcodes[0]).toMatchObject({
      format: "PKBarcodeFormatQR",
      altText: serial,
    });
    expect(
      activeDb.loyalty_card_tokens.some(
        (t) => t.token_hash === sha256Hex(updatedPass.barcodes[0].message) && t.status === "ACTIVE"
      )
    ).toBe(true);
    expect(activeDb.loyalty_accounts[0].balance).toBe(12550);

    for (const assetName of [
      "icon.png",
      "icon@2x.png",
      "logo.png",
      "logo@2x.png",
      "strip.png",
      "strip@2x.png",
    ]) {
      expect(isValidPngBuffer(updatedEntries[assetName])).toBe(true);
      const initSha = createHash("sha256").update(initialEntries[assetName]).digest("hex");
      const updSha = createHash("sha256").update(updatedEntries[assetName]).digest("hex");
      expect(updSha).toBe(initSha);
    }

    // 8. After receiving the updated pass, subsequent unchanged requests return 204 and 304 again
    const listSettledResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/devices/${deviceId}/registrations/${passTypeId}?passesUpdatedSince=${encodeURIComponent(listAfterColor.lastUpdated)}`
      ),
      { params: Promise.resolve({ passkit: ["devices", deviceId, "registrations", passTypeId] }) }
    );
    expect(listSettledResp.status).toBe(204);

    const getSettledResp = await passkitGet(
      new Request(
        `https://dashboard-staging.appca.app/api/wallet/apple/v1/passes/${passTypeId}/${serial}`,
        {
          headers: {
            authorization: `ApplePass ${authToken}`,
            "if-modified-since": updatedLastModified!,
          },
        }
      ),
      { params: Promise.resolve({ passkit: ["passes", passTypeId, serial] }) }
    );
    expect(getSettledResp.status).toBe(304);
  });

  it("timestamp helpers handle sub-second HTTP dates and mixed ISO formats accurately", () => {
    expect(
      computeEffectivePassUpdatedAtIso([
        "2026-12-29T03:25:02.894405+00:00",
        "2026-12-29T03:25:58.526195+00:00",
        null,
        undefined,
        "not-a-date",
      ])
    ).toBe("2026-12-29T03:25:58.526195+00:00");

    // Same second with sub-second ms -> unmodified (304)
    expect(
      isPassUnmodifiedSince("2026-12-29T03:25:02.894405+00:00", "Tue, 29 Dec 2026 03:25:02 GMT")
    ).toBe(true);
    // Newer second -> modified (200)
    expect(
      isPassUnmodifiedSince("2026-12-29T03:25:58.526195+00:00", "Tue, 29 Dec 2026 03:25:02 GMT")
    ).toBe(false);
  });
});
