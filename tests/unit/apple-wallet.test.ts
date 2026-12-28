import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  APPLE_WALLET_GENERATION_ERROR_MESSAGE,
  APPLE_WALLET_NOT_CONFIGURED_MESSAGE,
  APPLE_WALLET_READY_MESSAGE,
  parseAttachmentFilename,
  requestAppleWalletPassBlob,
} from "@/lib/api/apple-wallet-client";
import {
  buildApplePassJson,
  buildPassKitManifest,
  deriveStableApplePassAuthToken,
  extractApplePassAuthToken,
  getAppleWalletConfig,
  isValidPngBuffer,
  normalizeAppleWebServiceUrl,
  parsePassKitRoute,
  sanitizePkpassFilename,
  signAndPackageApplePass,
  verifyApplePassTokenHash,
} from "@/lib/features/wallet/apple-wallet";
import { readPkpassZip } from "@/lib/features/wallet/pkpass-zip";
import type { WalletPassRenderContext } from "@/lib/features/wallet/types";
import { sha256Hex } from "@/lib/security/pin";

// Mock InsForge admin client only for route handler tests below
const mockAdminClient = {
  database: {
    from: vi.fn(),
  },
};

vi.mock("@/lib/insforge/admin-client", () => ({
  createInsForgeAdminClient: () => mockAdminClient,
}));

const { POST: issueWalletPost } = await import("@/app/api/wallet/issue/route");

interface SyntheticCertFixture {
  tmpDir: string;
  p12Base64: string;
  p12Password: string;
  wwdrPemBase64: string;
  env: Record<string, string>;
}

/**
 * Generates ephemeral synthetic X.509 fixtures using OpenSSL solely for automated unit tests.
 * Never uses or commits real Apple Developer certificates or private keys.
 */
function createSyntheticOpenSslFixture(): SyntheticCertFixture {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-test-certs-"));
  const p12Password = "synthetic-test-only-pass";

  const wwdrKey = path.join(tmpDir, "wwdr-test.key");
  const wwdrCert = path.join(tmpDir, "wwdr-test.pem");
  const signerKey = path.join(tmpDir, "signer-test.key");
  const signerCsr = path.join(tmpDir, "signer-test.csr");
  const signerCert = path.join(tmpDir, "signer-test.pem");
  const signerP12 = path.join(tmpDir, "signer-test.p12");
  const opensslConf = path.join(tmpDir, "openssl-test.cnf");

  // Minimal self-contained OpenSSL config so `openssl req` works identically on Windows & Linux
  fs.writeFileSync(
    opensslConf,
    [
      "[req]",
      "distinguished_name = req_dn",
      "prompt = no",
      "[req_dn]",
      "CN = Appca Synthetic Fixture",
      "",
    ].join("\n"),
    "utf8"
  );

  // 1. Synthetic WWDR intermediate CA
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
    "/CN=Synthetic Test WWDR CA/O=Appca Test Fixture",
  ]);

  // 2. Synthetic Pass Type ID leaf cert signed by synthetic WWDR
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
    "/UID=pass.appca.loyalty/CN=Synthetic Test Pass Signer/OU=TESTTEAM01/O=Appca Test Fixture",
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

  // 3. Export PKCS#12 bundle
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

  const p12Base64 = fs.readFileSync(signerP12).toString("base64");
  const wwdrPemBase64 = fs.readFileSync(wwdrCert).toString("base64");

  return {
    tmpDir,
    p12Base64,
    p12Password,
    wwdrPemBase64,
    env: {
      APPLE_WALLET_TEAM_ID: "TESTTEAM01",
      APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
      APPLE_WALLET_SIGNER_CERT_P12_BASE64: p12Base64,
      APPLE_WALLET_SIGNER_CERT_PASSWORD: p12Password,
      APPLE_WALLET_WWDR_CERT_PEM_BASE64: wwdrPemBase64,
      APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard.appca.app/api/wallet/apple/v1",
    },
  };
}

function makeSampleContext(
  overrides?: Partial<WalletPassRenderContext>
): WalletPassRenderContext {
  return {
    businessId: "11111111-1111-4111-8111-111111111111",
    businessName: "FonDue",
    programId: "22222222-2222-4222-8222-222222222222",
    programName: "Tarjeta de puntos",
    programType: "POINTS",
    loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
    customerId: "44444444-4444-4444-8444-444444444444",
    customerName: "Ana Sofía López",
    balance: 240,
    balanceVersion: 3,
    targetValue: null,
    currency: "MXN",
    qrCardToken: "opaque_256bit_card_token_for_testing_only_123456",
    serialNumber: "PULSO-333333333333",
    design: {
      backgroundColor: "#17171D",
      foregroundColor: "#FFFFFF",
      labelColor: "#F59F7F",
      logoUrl: null,
      stripImageUrl: null,
      iconUrl: null,
    },
    active: true,
    ...overrides,
  };
}

describe("Apple Wallet `.pkpass` generation, signing & PassKit compatibility", () => {
  let fixture: SyntheticCertFixture;

  beforeAll(() => {
    fixture = createSyntheticOpenSslFixture();
  });

  afterAll(() => {
    if (fixture?.tmpDir) {
      fs.rmSync(fixture.tmpDir, { recursive: true, force: true });
    }
  });

  it("1. buildApplePassJson() produces all required PassKit fields without PII in QR", () => {
    const ctx = makeSampleContext();
    const passJson = buildApplePassJson({
      context: ctx,
      passTypeIdentifier: "pass.appca.loyalty",
      teamIdentifier: "TESTTEAM01",
      webServiceUrl: "https://dashboard.appca.app//api/wallet/apple/v1/",
      authenticationToken: "auth_token_at_least_16_chars_long_abcdef",
    });

    expect(passJson.formatVersion).toBe(1);
    expect(passJson.passTypeIdentifier).toBe("pass.appca.loyalty");
    expect(passJson.teamIdentifier).toBe("TESTTEAM01");
    expect(passJson.serialNumber).toBe(ctx.serialNumber);
    expect(passJson.organizationName).toBe("FonDue");
    expect(passJson.description).toBe("Tarjeta de puntos");
    expect(passJson.webServiceURL).toBe("https://dashboard.appca.app/api/wallet/apple/v1");
    expect(String(passJson.webServiceURL)).not.toMatch(/https:\/\/.*\/\//);
    expect(passJson.authenticationToken).toBe("auth_token_at_least_16_chars_long_abcdef");
    expect(passJson.backgroundColor).toBe("rgb(23, 23, 29)");
    expect(passJson.foregroundColor).toBe("rgb(255, 255, 255)");
    expect(passJson.labelColor).toBe("rgb(245, 159, 127)");

    const barcodes = passJson.barcodes as Array<{ format: string; message: string }>;
    expect(barcodes).toHaveLength(1);
    expect(barcodes[0].format).toBe("PKBarcodeFormatQR");
    expect(barcodes[0].message).toBe(ctx.qrCardToken);
    expect(barcodes[0].message).not.toContain(ctx.customerName);

    const storeCard = passJson.storeCard as {
      primaryFields: Array<{ key: string; value: unknown }>;
    };
    expect(storeCard.primaryFields[0].key).toBe("balance");
    expect(storeCard.primaryFields[0].value).toBe(240);
  });

  it("2. rejects incomplete Apple Wallet configuration with 503 and hides secret names", () => {
    try {
      getAppleWalletConfig({ APPLE_WALLET_TEAM_ID: "ONLY_TEAM" });
      expect.unreachable("Should have thrown CONFIGURATION_ERROR");
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string; details?: unknown };
      expect(e.status).toBe(503);
      expect(e.code).toBe("CONFIGURATION_ERROR");
      expect(e.message).toBe(APPLE_WALLET_NOT_CONFIGURED_MESSAGE);
      expect(e.message).not.toContain("APPLE_WALLET_");
      expect(JSON.stringify(e.details ?? {})).not.toContain("APPLE_WALLET_");
    }
  });

  it("3-6. signs and packages a valid `.pkpass` ZIP with required PNG assets, SHA-1 manifest, and verifiable DER PKCS#7 signature", async () => {
    const ctx = makeSampleContext({ programType: "VISITS", balance: 4, targetValue: 5 });
    const packaged = await signAndPackageApplePass({
      context: ctx,
      env: fixture.env,
    });

    expect(Buffer.isBuffer(packaged.pkpassBuffer)).toBe(true);
    expect(packaged.pkpassBuffer.length).toBeGreaterThan(500);
    expect(packaged.filename).toBe("appca-loyalty-pulso-333333333333.pkpass");
    expect(packaged.authenticationToken.length).toBeGreaterThanOrEqual(32);

    // 4. Verify ZIP structure & required files
    const entries = readPkpassZip(packaged.pkpassBuffer);
    expect(Object.keys(entries)).toEqual(
      expect.arrayContaining([
        "pass.json",
        "manifest.json",
        "signature",
        "icon.png",
        "icon@2x.png",
        "logo.png",
        "logo@2x.png",
      ])
    );

    expect(isValidPngBuffer(entries["icon.png"])).toBe(true);
    expect(isValidPngBuffer(entries["icon@2x.png"])).toBe(true);
    expect(isValidPngBuffer(entries["logo.png"])).toBe(true);
    expect(isValidPngBuffer(entries["logo@2x.png"])).toBe(true);

    // 5. Verify manifest.json SHA-1 hashes match every pass file
    const manifest = JSON.parse(entries["manifest.json"].toString("utf8")) as Record<
      string,
      string
    >;
    expect(manifest["manifest.json"]).toBeUndefined();
    expect(manifest["signature"]).toBeUndefined();

    const expectedManifest = buildPassKitManifest({
      "pass.json": entries["pass.json"],
      "icon.png": entries["icon.png"],
      "icon@2x.png": entries["icon@2x.png"],
      "logo.png": entries["logo.png"],
      "logo@2x.png": entries["logo@2x.png"],
    });
    expect(manifest).toEqual(expectedManifest);

    for (const [name, sha1Hex] of Object.entries(manifest)) {
      const actualSha1 = createHash("sha1").update(entries[name]).digest("hex");
      expect(sha1Hex).toBe(actualSha1);
    }

    // 6. Verify signature is valid binary DER PKCS#7 detached over manifest.json
    const sigBuf = entries["signature"];
    expect(sigBuf.length).toBeGreaterThan(100);
    expect(sigBuf[0]).toBe(0x30); // ASN.1 DER SEQUENCE tag

    const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-verify-sig-"));
    try {
      const sigFile = path.join(verifyDir, "signature");
      const manFile = path.join(verifyDir, "manifest.json");
      fs.writeFileSync(sigFile, sigBuf);
      fs.writeFileSync(manFile, entries["manifest.json"]);

      // Verifies detached PKCS#7 signature integrity cryptographically against manifest.json
      const verifiedOut = execFileSync("openssl", [
        "smime",
        "-verify",
        "-binary",
        "-inform",
        "DER",
        "-in",
        sigFile,
        "-content",
        manFile,
        "-noverify",
      ]);
      expect(verifiedOut.equals(entries["manifest.json"])).toBe(true);
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }
  });

  it("7-9. `/api/wallet/issue` returns `.pkpass` only after confirmed persistence, rejects invalid token, handles retries/concurrency, protects legacy hashes, and keeps Google Wallet JSON intact", async () => {
    const savedEnv = { ...process.env };
    Object.assign(process.env, fixture.env);
    process.env.PULSO_OPERATOR_SESSION_SECRET = "synthetic-stable-secret-for-apple-tests";

    const validQrToken = "valid_opaque_256bit_qr_token_for_endpoint_test";
    const validTokenHash = sha256Hex(validQrToken);
    const businessId = "11111111-1111-4111-8111-111111111111";
    const accountId = "33333333-3333-4333-8333-333333333333";

    interface StoredPassRow {
      id: string;
      business_id: string;
      loyalty_account_id: string;
      platform: string;
      external_identifier: string | null;
      serial_number: string | null;
      auth_token_hash: string | null;
      status: string;
      last_synced_version: number;
      last_synced_at: string;
    }

    const setupMockDb = (opts: {
      tokenMatches: boolean;
      initialAppleRow?: StoredPassRow | null;
      readError?: { message: string } | null;
      insertError?: { code?: string; message: string } | null;
      updateError?: { message: string } | null;
      corruptWriteConfirmation?: boolean;
    }) => {
      const storedRows: StoredPassRow[] = opts.initialAppleRow
        ? [{ ...opts.initialAppleRow }]
        : [];
      const counts = { inserts: 0, updates: 0 };

      mockAdminClient.database.from.mockImplementation((table: string) => {
        if (table === "loyalty_card_tokens") {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                eq: () => ({
                  eq: () => ({
                    maybeSingle: async () =>
                      opts.tokenMatches && val === validTokenHash
                        ? {
                            data: {
                              id: "tok-1",
                              business_id: businessId,
                              loyalty_account_id: accountId,
                              status: "ACTIVE",
                            },
                            error: null,
                          }
                        : { data: null, error: null },
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "loyalty_accounts") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: accountId,
                      business_id: businessId,
                      customer_id: "44444444-4444-4444-8444-444444444444",
                      program_id: "22222222-2222-4222-8222-222222222222",
                      status: "ACTIVE",
                      balance: 150,
                      balance_version: 2,
                      businesses: { name: "FonDue", currency: "MXN", logo_url: null },
                      customers: { full_name: "Ana Sofía" },
                      loyalty_programs: {
                        name: "Tarjeta de puntos",
                        type: "POINTS",
                        status: "ACTIVE",
                        card_designs: [
                          {
                            background_color: "#17171D",
                            foreground_color: "#FFFFFF",
                            label_color: "#F59F7F",
                            logo_url: null,
                            strip_image_url: null,
                            icon_url: null,
                            is_current: true,
                          },
                        ],
                        loyalty_program_versions: [{ rules: {}, effective_until: null }],
                      },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "wallet_passes") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    if (opts.readError) {
                      return { data: null, error: opts.readError };
                    }
                    const found = storedRows.find((r) => r.platform === "APPLE") ?? null;
                    return { data: found ? { ...found } : null, error: null };
                  },
                }),
              }),
            }),
            insert: (rows: Array<Omit<StoredPassRow, "id">>) => ({
              select: () => ({
                single: async () => {
                  counts.inserts += 1;
                  if (opts.insertError) {
                    return { data: null, error: opts.insertError };
                  }
                  const created: StoredPassRow = {
                    id: `wp-${storedRows.length + 1}`,
                    ...rows[0],
                  };
                  storedRows.push(created);
                  if (opts.corruptWriteConfirmation) {
                    return {
                      data: { ...created, auth_token_hash: "00".repeat(32) },
                      error: null,
                    };
                  }
                  return { data: { ...created }, error: null };
                },
              }),
            }),
            update: (patch: Partial<StoredPassRow>) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  single: async () => {
                    counts.updates += 1;
                    if (opts.updateError) {
                      return { data: null, error: opts.updateError };
                    }
                    const idx = storedRows.findIndex((r) => r.id === id);
                    if (idx < 0) {
                      return { data: null, error: { message: "row not found" } };
                    }
                    storedRows[idx] = { ...storedRows[idx], ...patch };
                    return { data: { ...storedRows[idx] }, error: null };
                  },
                }),
              }),
            }),
          };
        }

        throw new Error(`Unexpected mock table: ${table}`);
      });

      return { storedRows, counts };
    };

    const makeAppleReq = (ip: string, qrToken = validQrToken) =>
      new Request("https://dashboard.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": ip,
        },
        body: JSON.stringify({
          loyaltyAccountId: accountId,
          qrCardToken: qrToken,
          platform: "APPLE",
        }),
      });

    try {
      // A. Read error on wallet_passes -> sanitized 500 JSON with correlationId, NO .pkpass
      setupMockDb({
        tokenMatches: true,
        readError: { message: "pg_internal_secret_table_error" },
      });
      const readErrResp = await issueWalletPost(makeAppleReq("10.0.1.1"));
      expect(readErrResp.status).toBe(500);
      expect(readErrResp.headers.get("content-type")).toContain("application/json");
      const readErrJson = (await readErrResp.json()) as {
        ok: boolean;
        correlationId?: string;
        error?: { message?: string };
      };
      expect(readErrJson.ok).toBe(false);
      expect(readErrJson.correlationId).toBeTruthy();
      expect(readErrJson.error?.message).toBe(APPLE_WALLET_GENERATION_ERROR_MESSAGE);
      expect(JSON.stringify(readErrJson)).not.toContain("pg_internal_secret");

      // B. Write (insert) error on wallet_passes -> sanitized 500 JSON, NO .pkpass
      setupMockDb({
        tokenMatches: true,
        insertError: { message: "disk full on internal replica" },
      });
      const writeErrResp = await issueWalletPost(makeAppleReq("10.0.1.2"));
      expect(writeErrResp.status).toBe(500);
      expect(writeErrResp.headers.get("content-type")).toContain("application/json");
      const writeErrJson = (await writeErrResp.json()) as {
        ok: boolean;
        correlationId?: string;
        error?: { message?: string };
      };
      expect(writeErrJson.ok).toBe(false);
      expect(writeErrJson.correlationId).toBeTruthy();
      expect(JSON.stringify(writeErrJson)).not.toContain("disk full");

      // B2. Write (update) error on existing matching wallet_passes row -> sanitized 500 JSON, NO .pkpass
      const accountSerial = `PULSO-${accountId.slice(0, 12).toUpperCase()}`;
      const expectedDerivedHash = deriveStableApplePassAuthToken({
        businessId,
        loyaltyAccountId: accountId,
        serialNumber: accountSerial,
        env: process.env,
      }).tokenHash;
      setupMockDb({
        tokenMatches: true,
        initialAppleRow: {
          id: "wp-existing",
          business_id: businessId,
          loyalty_account_id: accountId,
          platform: "APPLE",
          external_identifier: "pass.appca.loyalty",
          serial_number: accountSerial,
          auth_token_hash: expectedDerivedHash,
          status: "ACTIVE",
          last_synced_version: 1,
          last_synced_at: new Date().toISOString(),
        },
        updateError: { message: "write timeout on internal db" },
      });
      const updateErrResp = await issueWalletPost(makeAppleReq("10.0.1.9"));
      expect(updateErrResp.status).toBe(500);
      expect(updateErrResp.headers.get("content-type")).toContain("application/json");
      const updateErrJson = (await updateErrResp.json()) as {
        ok: boolean;
        correlationId?: string;
      };
      expect(updateErrJson.ok).toBe(false);
      expect(updateErrJson.correlationId).toBeTruthy();
      expect(JSON.stringify(updateErrJson)).not.toContain("write timeout");

      // C. Unconfirmed write (mismatched hash returned) -> 500 JSON, NO .pkpass
      setupMockDb({
        tokenMatches: true,
        corruptWriteConfirmation: true,
      });
      const corruptResp = await issueWalletPost(makeAppleReq("10.0.1.3"));
      expect(corruptResp.status).toBe(500);
      expect(corruptResp.headers.get("content-type")).toContain("application/json");

      // D. Confirmed persistence + retry + concurrent requests -> single DB row, same authToken
      const state = setupMockDb({ tokenMatches: true });
      const [resp1, resp2] = await Promise.all([
        issueWalletPost(makeAppleReq("10.0.1.4")),
        issueWalletPost(makeAppleReq("10.0.1.5")),
      ]);

      expect(resp1.status).toBe(200);
      expect(resp2.status).toBe(200);
      expect(resp1.headers.get("content-type")).toBe("application/vnd.apple.pkpass");
      expect(resp1.headers.get("content-disposition")).toMatch(
        /^attachment; filename="appca-loyalty-[a-z0-9_-]+\.pkpass"$/
      );
      expect(resp1.headers.get("cache-control")).toBe("no-store");

      // Only 1 row created despite concurrent issuance (serialized + update on 2nd)
      expect(state.storedRows).toHaveLength(1);
      expect(state.counts.inserts).toBe(1);
      expect(state.counts.updates).toBe(1);

      const entries1 = readPkpassZip(Buffer.from(await resp1.arrayBuffer()));
      const entries2 = readPkpassZip(Buffer.from(await resp2.arrayBuffer()));
      const passJson1 = JSON.parse(entries1["pass.json"].toString("utf8")) as {
        authenticationToken: string;
        passTypeIdentifier: string;
        serialNumber: string;
      };
      const passJson2 = JSON.parse(entries2["pass.json"].toString("utf8")) as {
        authenticationToken: string;
      };
      expect(passJson1.authenticationToken).toBe(passJson2.authenticationToken);
      expect(state.storedRows[0].auth_token_hash).toBe(
        sha256Hex(passJson1.authenticationToken)
      );
      expect(state.storedRows[0].external_identifier).toBe(passJson1.passTypeIdentifier);
      expect(state.storedRows[0].serial_number).toBe(passJson1.serialNumber);

      // E. Legacy/rotated different auth_token_hash -> 409 CONFLICT, existing hash stays intact!
      const legacyHash = sha256Hex("legacy-random-token-already-installed-on-iphone");
      const legacyState = setupMockDb({
        tokenMatches: true,
        initialAppleRow: {
          id: "wp-legacy",
          business_id: businessId,
          loyalty_account_id: accountId,
          platform: "APPLE",
          external_identifier: "pass.appca.loyalty",
          serial_number: "PULSO-333333333333",
          auth_token_hash: legacyHash,
          status: "ACTIVE",
          last_synced_version: 1,
          last_synced_at: new Date().toISOString(),
        },
      });
      const legacyResp = await issueWalletPost(makeAppleReq("10.0.1.6"));
      expect(legacyResp.status).toBe(409);
      expect(legacyResp.headers.get("content-type")).toContain("application/json");
      const legacyJson = (await legacyResp.json()) as {
        ok: boolean;
        correlationId?: string;
        error?: { code?: string; message?: string };
      };
      expect(legacyJson.ok).toBe(false);
      expect(legacyJson.error?.code).toBe("CONFLICT");
      expect(legacyJson.correlationId).toBeTruthy();
      expect(legacyState.counts.updates).toBe(0);
      expect(legacyState.counts.inserts).toBe(0);
      expect(legacyState.storedRows[0].auth_token_hash).toBe(legacyHash);

      // F. Invalid QR token is rejected with 401
      setupMockDb({ tokenMatches: false });
      const invalidResp = await issueWalletPost(
        makeAppleReq("10.0.1.7", "invalid_token_that_does_not_exist_12345")
      );
      expect(invalidResp.status).toBe(401);

      // G. Google Wallet keeps its existing JSON behavior
      setupMockDb({ tokenMatches: true });
      delete process.env.GOOGLE_WALLET_ISSUER_ID;
      delete process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL;
      delete process.env.GOOGLE_WALLET_PRIVATE_KEY;

      const googleReq = new Request("https://dashboard.appca.app/api/wallet/issue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.0.1.8",
        },
        body: JSON.stringify({
          loyaltyAccountId: accountId,
          qrCardToken: validQrToken,
          platform: "GOOGLE",
        }),
      });
      const googleResp = await issueWalletPost(googleReq);
      expect(googleResp.headers.get("content-type")).toContain("application/json");
      expect(googleResp.status).toBe(503);
    } finally {
      process.env = savedEnv;
    }
  });

  it("10. frontend Apple Wallet client handles binary Blob responses and sanitized errors", async () => {
    const fakeZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);

    const okOutcome = await requestAppleWalletPassBlob({
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      fetchImpl: async () =>
        new Response(fakeZipBytes, {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.apple.pkpass",
            "Content-Disposition":
              'attachment; filename="appca-loyalty-pulso-3333.pkpass"',
          },
        }),
    });
    expect(okOutcome.ok).toBe(true);
    if (okOutcome.ok) {
      expect(okOutcome.filename).toBe("appca-loyalty-pulso-3333.pkpass");
      expect(okOutcome.blob.size).toBe(fakeZipBytes.length);
      expect(okOutcome.message).toBe(APPLE_WALLET_READY_MESSAGE);
    }

    const pendingOutcome = await requestAppleWalletPassBlob({
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: false }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
    });
    expect(pendingOutcome).toEqual({
      ok: false,
      status: 503,
      message: APPLE_WALLET_NOT_CONFIGURED_MESSAGE,
    });

    const serverErrOutcome = await requestAppleWalletPassBlob({
      loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
      qrCardToken: "opaque_token_1234567890abcdef",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: { message: "OpenSSL internal stack trace" },
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }
        ),
    });
    expect(serverErrOutcome).toEqual({
      ok: false,
      status: 500,
      message: APPLE_WALLET_GENERATION_ERROR_MESSAGE,
    });

    expect(parseAttachmentFilename('attachment; filename="../evil.exe"')).toBe(
      "appca-loyalty.pkpass"
    );
  });

  it("11. PassKit Web Service route parser & constant-time auth token helpers", () => {
    expect(
      parsePassKitRoute(["devices", "dev1", "registrations", "pass.appca.loyalty", "SER-1"])
    ).toEqual({
      kind: "register_or_unregister_device",
      deviceLibraryIdentifier: "dev1",
      passTypeIdentifier: "pass.appca.loyalty",
      serialNumber: "SER-1",
    });

    // Also supports double `/v1` when webServiceURL ends with `/api/wallet/apple/v1`
    expect(
      parsePassKitRoute(["v1", "passes", "pass.appca.loyalty", "SER-1"])
    ).toEqual({
      kind: "get_latest_pass",
      passTypeIdentifier: "pass.appca.loyalty",
      serialNumber: "SER-1",
    });

    const headers = new Headers({ Authorization: "ApplePass secret-token-123456" });
    expect(extractApplePassAuthToken(headers)).toBe("secret-token-123456");

    const h = sha256Hex("secret-token-123456");
    expect(verifyApplePassTokenHash(h, h)).toBe(true);
    expect(verifyApplePassTokenHash(h, sha256Hex("wrong-token"))).toBe(false);
    expect(normalizeAppleWebServiceUrl("https://dashboard.appca.app//api/wallet/apple/v1///")).toBe(
      "https://dashboard.appca.app/api/wallet/apple/v1"
    );
    expect(sanitizePkpassFilename("Juan Pérez / 123!")).toBe(
      "appca-loyalty-juan-p-rez-123.pkpass"
    );
  });
});
