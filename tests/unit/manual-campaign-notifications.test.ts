import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/src/billing/entitlements", () => ({
  consumeUsage: vi.fn(async () => ({ allowed: true })),
  getProductEntitlements: vi.fn(async () => ({ campaignsUsed: 0, entitlements: {} })),
  requireFeature: vi.fn(async () => undefined),
}));
import {
  handleCampaignAction,
  resolveEligibleAudienceCustomers,
} from "@/lib/features/campaigns/campaign-center-service";
import { processCampaignDispatchOutboxEvent } from "@/lib/features/notifications/batch-campaign-dispatcher";
import {
  createAndDispatchCampaign,
  processNotificationOutboxEvent,
} from "@/lib/features/notifications/campaign-notification-service";
import { getChannelProviderReadiness } from "@/lib/features/notifications/notification-guards";
import {
  APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD,
  type ApnsTransportFn,
} from "@/lib/features/wallet/apple-apns";
import { readPkpassZip } from "@/lib/features/wallet/pkpass-zip";
import {
  buildLatestAppleWalletPass,
  isPassUnmodifiedSince,
  issueAppleWalletPass,
  issueGoogleWalletSaveLink,
  resolveApplePassesEffectiveUpdatedAt,
  syncAccountWallets,
} from "@/lib/features/wallet/wallet-sync-service";
import {
  processOutboxBatch,
  processSingleCampaignOutboxEvent,
} from "@/lib/features/outbox/outbox-processor";

const TEST_PASS_TYPE_ID = "pass.app.appca.test";
const TEST_TEAM_ID = "TEAMTEST99";

interface EphemeralFixtures {
  tmpDir: string;
  caCertPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  p12Base64: string;
  p12Password: string;
  wwdrPemBase64: string;
  googlePrivateKeyPem: string;
}

function createEphemeralFixtures(): EphemeralFixtures {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-manual-camp-"));
  const p12Password = "synthetic-manual-campaign-pass";
  const caKey = path.join(tmpDir, "ca.key");
  const caCert = path.join(tmpDir, "ca.pem");
  const serverKey = path.join(tmpDir, "server.key");
  const serverCsr = path.join(tmpDir, "server.csr");
  const serverCert = path.join(tmpDir, "server.pem");
  const serverExt = path.join(tmpDir, "server-ext.cnf");
  const clientKey = path.join(tmpDir, "client.key");
  const clientCsr = path.join(tmpDir, "client.csr");
  const clientCert = path.join(tmpDir, "client.pem");
  const clientP12 = path.join(tmpDir, "client.p12");
  const opensslConf = path.join(tmpDir, "openssl.cnf");

  fs.writeFileSync(
    opensslConf,
    [
      "[req]",
      "distinguished_name = req_dn",
      "prompt = no",
      "[req_dn]",
      "CN = Appca Manual Campaign Fixture",
      "",
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    serverExt,
    [
      "subjectAltName = IP:127.0.0.1,DNS:localhost",
      "extendedKeyUsage = serverAuth",
      "",
    ].join("\n"),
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
    caKey,
    "-out",
    caCert,
    "-days",
    "1",
    "-subj",
    "/CN=Synthetic Manual Campaign CA/O=Appca Test",
  ]);

  execFileSync("openssl", [
    "req",
    "-config",
    opensslConf,
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    serverKey,
    "-out",
    serverCsr,
    "-subj",
    "/CN=127.0.0.1/O=Appca Mock APNs",
  ]);
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    serverCsr,
    "-CA",
    caCert,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    serverCert,
    "-days",
    "1",
    "-extfile",
    serverExt,
  ]);

  execFileSync("openssl", [
    "req",
    "-config",
    opensslConf,
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    clientKey,
    "-out",
    clientCsr,
    "-subj",
    `/UID=${TEST_PASS_TYPE_ID}/CN=Pass Type ID: ${TEST_PASS_TYPE_ID}/O=Appca Test`,
  ]);
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    clientCsr,
    "-CA",
    caCert,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    clientCert,
    "-days",
    "1",
  ]);
  execFileSync("openssl", [
    "pkcs12",
    "-export",
    "-inkey",
    clientKey,
    "-in",
    clientCert,
    "-out",
    clientP12,
    "-passout",
    `pass:${p12Password}`,
  ]);

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  return {
    tmpDir,
    caCertPem: fs.readFileSync(caCert, "utf8"),
    serverCertPem: fs.readFileSync(serverCert, "utf8"),
    serverKeyPem: fs.readFileSync(serverKey, "utf8"),
    p12Base64: fs.readFileSync(clientP12).toString("base64"),
    p12Password,
    wwdrPemBase64: Buffer.from(fs.readFileSync(caCert, "utf8"), "utf8").toString(
      "base64"
    ),
    googlePrivateKeyPem: privateKey,
  };
}

class CampaignTestDb {
  businesses: Array<Record<string, unknown>> = [];
  business_memberships: Array<Record<string, unknown>> = [];
  products: Array<Record<string, unknown>> = [];
  membership_permission_grants: Array<Record<string, unknown>> = [];
  customers: Array<Record<string, unknown>> = [];
  customer_consents: Array<Record<string, unknown>> = [];
  loyalty_programs: Array<Record<string, unknown>> = [];
  loyalty_program_versions: Array<Record<string, unknown>> = [];
  card_designs: Array<Record<string, unknown>> = [];
  rewards: Array<Record<string, unknown>> = [];
  loyalty_accounts: Array<Record<string, unknown>> = [];
  loyalty_card_tokens: Array<Record<string, unknown>> = [];
  wallet_passes: Array<Record<string, unknown>> = [];
  wallet_device_registrations: Array<Record<string, unknown>> = [];
  campaigns: Array<Record<string, unknown>> = [];
  campaign_recipients: Array<Record<string, unknown>> = [];
  notification_deliveries: Array<Record<string, unknown>> = [];
  notifications: Array<Record<string, unknown>> = [];
  promotions: Array<Record<string, unknown>> = [];
  outbox_events: Array<Record<string, unknown>> = [];
  audit_logs: Array<Record<string, unknown>> = [];
  nowIso = "2026-12-29T10:00:00.000Z";

  createAdminClient(): InsForgeClient {
    const getTable = (name: string): Array<Record<string, unknown>> => {
      const tbl = (this as unknown as Record<string, Array<Record<string, unknown>>>)[name];
      if (!Array.isArray(tbl)) {
        throw new Error(`Unknown table in CampaignTestDb: ${name}`);
      }
      return tbl;
    };

    const hydrate = (tableName: string, row: Record<string, unknown>) => {
      const copy: Record<string, unknown> = { ...row };
      if (tableName === "campaigns") {
        copy.businesses =
          this.businesses.find((b) => b.id === row.business_id) ?? null;
      }
      if (tableName === "campaign_recipients") {
        copy.customers =
          this.customers.find((c) => c.id === row.customer_id) ?? null;
      }
      if (tableName === "notification_deliveries") {
        copy.campaigns =
          this.campaigns.find((c) => c.id === row.campaign_id) ?? null;
      }
      if (tableName === "notifications") {
        copy.customers =
          this.customers.find((c) => c.id === row.customer_id) ?? null;
        copy.businesses =
          this.businesses.find((b) => b.id === row.business_id) ?? null;
        copy.campaigns =
          this.campaigns.find((c) => c.id === row.campaign_id) ?? null;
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
              card_designs: this.card_designs.filter(
                (d) => d.program_id === prog.id
              ),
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
            return hydrate(tableName, row);
          });
          return { data: created, error: null };
        }
        if (pendingOp === "update") {
          const matched = applyFilters();
          const updated = matched.map((row) => {
            Object.assign(row, updatePatch, { updated_at: this.nowIso });
            return hydrate(tableName, row);
          });
          return { data: updated, error: null };
        }
        if (pendingOp === "delete") {
          const tbl = getTable(tableName);
          const removed: Array<Record<string, unknown>> = [];
          const kept: Array<Record<string, unknown>> = [];
          for (const row of tbl) {
            if (filters.every((fn) => fn(row))) {
              removed.push(hydrate(tableName, row));
            } else {
              kept.push(row);
            }
          }
          tbl.splice(0, tbl.length, ...kept);
          return { data: removed, error: null };
        }
        return {
          data: applyFilters().map((r) => hydrate(tableName, r)),
          error: null,
        };
      };

      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push((r) => r[col] === val);
          return builder;
        },
        neq: (col: string, val: unknown) => {
          filters.push((r) => r[col] !== val);
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return builder;
        },
        gte: (col: string, val: string) => {
          filters.push((r) => String(r[col] ?? "") >= val);
          return builder;
        },
        lt: (col: string, val: number) => {
          filters.push((r) => Number(r[col] ?? 0) < val);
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
            return {
              data: null,
              error: { code: "PGRST116", message: "Not found" },
            };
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
        rpc: async (fnName: string, args?: Record<string, unknown>) => {
          if (fnName === "rpc_consume_usage") {
            return { data: { allowed: true }, error: null };
          }
          if (fnName === "rpc_launch_draft_campaign" && args) {
            const businessId = String(args.p_business_id);
            const campaignId = String(args.p_campaign_id);
            const camp = this.campaigns.find(
              (c) => c.business_id === businessId && c.id === campaignId
            );
            if (!camp) {
              return { data: null, error: { message: "NOT_FOUND: Campaña no encontrada." } };
            }
            if (camp.status !== "DRAFT") {
              return {
                data: null,
                error: { message: "CONFLICT: Solo pueden enviarse campañas en estado borrador." },
              };
            }
            const recipients = Array.from(
              new Set((args.p_recipient_ids as string[] | undefined) ?? [])
            );
            camp.status = recipients.length > 0 ? "DISPATCHING" : "COMPLETED";
            camp.started_at = this.nowIso;
            camp.audience_snapshot = {
              eligible_count: recipients.length,
              excluded_no_consent: Number(args.p_excluded_no_consent ?? 0),
              quota_consumed: recipients.length > 0,
            };
            for (const cid of recipients) {
              this.campaign_recipients.push({
                id: randomUUID(),
                business_id: businessId,
                campaign_id: campaignId,
                customer_id: cid,
                eligibility_status: "ELIGIBLE",
              });
            }
            if (recipients.length > 0) {
              this.outbox_events.push({
                id: randomUUID(),
                business_id: businessId,
                event_type: "campaign.dispatch.requested",
                aggregate_type: "campaign",
                aggregate_id: campaignId,
                aggregate_version: 1,
                status: "PENDING",
                attempts: 0,
                max_attempts: 8,
                payload: {
                  campaign_id: campaignId,
                  channels: args.p_channel_config,
                  recipient_count: recipients.length,
                  quota_confirmed: true,
                },
                created_at: this.nowIso,
              });
            }
            return {
              data: {
                idempotentReplay: false,
                campaign: { ...camp },
                quotaConsumed: recipients.length > 0,
              },
              error: null,
            };
          }
          if (fnName === "rpc_claim_outbox_events") {
            const batchSize = Number(args?.p_batch_size ?? 25);
            const claimable = this.outbox_events
              .filter((e) => e.status === "PENDING")
              .slice(0, batchSize);
            for (const ev of claimable) {
              ev.status = "PROCESSING";
              ev.attempts = Number(ev.attempts ?? 0) + 1;
            }
            return { data: claimable.map((e) => ({ ...e })), error: null };
          }
          if (fnName === "rpc_complete_outbox_event") {
            const target = this.outbox_events.find(
              (e) => e.id === args?.p_event_id
            );
            if (target) {
              target.status = "COMPLETED";
              target.processed_at = this.nowIso;
            }
            return { data: null, error: null };
          }
          if (fnName === "rpc_fail_outbox_event") {
            const target = this.outbox_events.find(
              (e) => e.id === args?.p_event_id
            );
            if (target) {
              target.status = "FAILED";
              target.last_error = args?.p_error_message ?? "error";
            }
            return { data: { status: "FAILED" }, error: null };
          }
          return { data: null, error: null };
        },
      },
    } as unknown as InsForgeClient;
  }
}

function seedSingleQaRecipient(
  db: CampaignTestDb,
  options?: {
    explicitApplePromotional?: boolean;
    explicitGooglePromotional?: boolean;
  }
) {
  const explicitApplePromotional = options?.explicitApplePromotional ?? true;
  const explicitGooglePromotional = options?.explicitGooglePromotional ?? true;
  const businessId = randomUUID();
  const actorUserId = randomUUID();
  const programId = randomUUID();
  const customerId = randomUUID();
  const accountId = randomUUID();

  db.businesses.push({
    id: businessId,
    name: "Café QA",
    currency: "MXN",
    updated_at: "2026-12-29T08:00:00.000Z",
  });
  db.business_memberships.push({
    id: randomUUID(),
    business_id: businessId,
    user_id: actorUserId,
    role: "OWNER",
    status: "ACTIVE",
  });
  db.products.push({
    id: randomUUID(),
    code: "loyalty",
    name: "Appca Loyalty",
  });
  db.loyalty_programs.push({
    id: programId,
    business_id: businessId,
    name: "Puntos QA",
    type: "POINTS",
    status: "ACTIVE",
    updated_at: "2026-12-29T08:00:00.000Z",
  });
  db.loyalty_program_versions.push({
    id: randomUUID(),
    program_id: programId,
    rules: { programType: "POINTS", pointsPerUnit: 1, currencyUnitMinor: 1000 },
    effective_until: null,
    created_at: "2026-12-29T08:00:00.000Z",
  });
  db.card_designs.push({
    id: randomUUID(),
    program_id: programId,
    background_color: "#17171D",
    foreground_color: "#FFFFFF",
    label_color: "#FFE7DC",
    is_current: true,
    design_config: { businessName: "Café QA" },
    updated_at: "2026-12-29T08:00:00.000Z",
  });
  db.rewards.push({
    id: randomUUID(),
    program_id: programId,
    name: "Café gratis",
    required_balance: 100,
    status: "ACTIVE",
    updated_at: "2026-12-29T08:00:00.000Z",
  });
  db.customers.push({
    id: customerId,
    business_id: businessId,
    full_name: "Cliente QA Único",
    email: "qa-single@example.com",
    status: "ACTIVE",
    created_at: "2026-12-29T08:00:00.000Z",
    updated_at: "2026-12-29T08:00:00.000Z",
  });
  // Base consents (OPERATIONAL + EMAIL PROMOTIONAL)
  db.customer_consents.push(
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "EMAIL",
      purpose: "OPERATIONAL",
      consent_status: "GRANTED",
    },
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    },
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "APPLE_WALLET",
      purpose: "OPERATIONAL",
      consent_status: "GRANTED",
    },
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "GOOGLE_WALLET",
      purpose: "OPERATIONAL",
      consent_status: "GRANTED",
    }
  );
  // Explicit per-channel PROMOTIONAL consent for Wallet QA tests
  if (explicitApplePromotional) {
    db.customer_consents.push({
      business_id: businessId,
      customer_id: customerId,
      channel: "APPLE_WALLET",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    });
  }
  if (explicitGooglePromotional) {
    db.customer_consents.push({
      business_id: businessId,
      customer_id: customerId,
      channel: "GOOGLE_WALLET",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    });
  }
  db.loyalty_accounts.push({
    id: accountId,
    business_id: businessId,
    customer_id: customerId,
    program_id: programId,
    status: "ACTIVE",
    balance: 50,
    balance_version: 4,
    lifetime_earned: 50,
    welcome_bonus_status: "CREDITED",
    updated_at: "2026-12-29T08:30:00.000Z",
  });

  return { businessId, actorUserId, programId, customerId, accountId };
}

describe("Manual Campaign Notifications — Single QA Recipient Regressions", () => {
  let fixtures: EphemeralFixtures;
  let mockApnsServer: http2.Http2SecureServer;
  let mockApnsOrigin: string;
  let apnsRequests: Array<{
    path: string;
    topic: string;
    pushType: string;
    body: string;
  }> = [];

  beforeAll(async () => {
    fixtures = createEphemeralFixtures();
    mockApnsServer = http2.createSecureServer({
      key: fixtures.serverKeyPem,
      cert: fixtures.serverCertPem,
      ca: fixtures.caCertPem,
      requestCert: true,
      rejectUnauthorized: true,
    });

    mockApnsServer.on("stream", (stream, headers) => {
      const reqPath = String(headers[":path"] ?? "");
      const topic = String(headers["apns-topic"] ?? "");
      const pushType = String(headers["apns-push-type"] ?? "");
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        apnsRequests.push({
          path: reqPath,
          topic,
          pushType,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        stream.respond({ ":status": 200, "apns-id": randomUUID() });
        stream.end();
      });
    });

    await new Promise<void>((resolve) => {
      mockApnsServer.listen(0, "127.0.0.1", () => {
        const addr = mockApnsServer.address() as AddressInfo;
        mockApnsOrigin = `https://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockApnsServer.close(() => resolve()));
    fs.rmSync(fixtures.tmpDir, { recursive: true, force: true });
  });

  const makeAppleEnv = (overrides: Record<string, string | undefined> = {}) => ({
    NODE_ENV: "test",
    APPLE_WALLET_TEAM_ID: TEST_TEAM_ID,
    APPLE_WALLET_PASS_TYPE_ID: TEST_PASS_TYPE_ID,
    APPLE_WALLET_SIGNER_CERT_P12_BASE64: fixtures.p12Base64,
    APPLE_WALLET_SIGNER_CERT_PASSWORD: fixtures.p12Password,
    APPLE_WALLET_WWDR_CERT_PEM_BASE64: fixtures.wwdrPemBase64,
    APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard-staging.appca.app/api/wallet/apple/v1",
    APPLE_WALLET_APNS_ENABLED: "true",
    APPLE_WALLET_APNS_ENVIRONMENT: "test",
    APPLE_WALLET_APNS_HOST: mockApnsOrigin,
    PULSO_OPERATOR_SESSION_SECRET: "test-session-secret-for-auth-token-derivation",
    ...overrides,
  });

  const makeGoogleEnv = (overrides: Record<string, string | undefined> = {}) => ({
    GOOGLE_WALLET_ISSUER_ID: "3388000000022999999",
    GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet-qa@appca-test.iam.gserviceaccount.com",
    GOOGLE_WALLET_PRIVATE_KEY: fixtures.googlePrivateKeyPem,
    ...overrides,
  });

  it("Apple Wallet manual campaign updates an installed pass WITHOUT changing balance, bypasses balance_version dedupe, sends real HTTP/2 mTLS APNs {}, and invalidates PassKit once (200 -> 304)", async () => {
    apnsRequests = [];
    const db = new CampaignTestDb();
    const { businessId, customerId, accountId } = seedSingleQaRecipient(db);
    const adminClient = db.createAdminClient();
    const env = makeAppleEnv();

    // 1. Issue initial Apple Wallet pass at balance=50, balance_version=4
    db.nowIso = "2026-12-29T09:00:00.000Z";
    const initialPass = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: accountId,
      qrCardToken: "qa-initial-qr-token",
      env,
    });
    const initialEntries = readPkpassZip(initialPass.pkpassBuffer);
    const initialPassJson = JSON.parse(initialEntries["pass.json"].toString("utf8"));
    const authToken = String(initialPassJson.authenticationToken);

    // 2. Register 1 QA iPhone device that ALREADY received balance_version=4 via balance APNs
    const wpRow = db.wallet_passes.find(
      (p) => p.loyalty_account_id === accountId && p.platform === "APPLE"
    )!;
    db.wallet_device_registrations.push({
      id: randomUUID(),
      business_id: businessId,
      wallet_pass_id: wpRow.id,
      device_library_identifier: "qa-iphone-device-1",
      push_token: "qa_device_push_token_001",
      last_apns_accepted_version: 4, // Same as loyalty_accounts.balance_version!
      created_at: "2026-12-29T09:01:00.000Z",
      updated_at: "2026-12-29T09:01:00.000Z",
    });

    // 3. Create a manual campaign targeting ONLY this single QA recipient via Apple Wallet
    // Use timestamps strictly inside the ephemeral X.509 cert validity window
    const campaignCreatedMs = Math.floor((Date.now() + 60_000) / 1000) * 1000;
    const campaignCreatedIso = new Date(campaignCreatedMs).toISOString();
    const beforeCampaignHttpDate = new Date(campaignCreatedMs - 300_000).toUTCString();
    const atCampaignHttpDate = new Date(campaignCreatedMs).toUTCString();

    const campaignId = randomUUID();
    db.nowIso = campaignCreatedIso;
    db.campaigns.push({
      id: campaignId,
      business_id: businessId,
      name: "Campaña Manual QA 1 Destinatario",
      title: "Hoy 2x1 en espresso",
      message: "Muestra tu tarjeta hoy antes de las 7 PM.",
      status: "DISPATCHING",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: false, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: campaignId,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });

    // 4. Process batch campaign dispatch -> sends REAL HTTP/2 mTLS APNs `{}` push!
    const dispatchRes = await processCampaignDispatchOutboxEvent({
      adminClient,
      businessId,
      campaignId,
      env,
      apnsCaPem: fixtures.caCertPem,
      now: () => campaignCreatedMs + 5_000,
    });

    expect(dispatchRes.accepted).toBe(1);
    expect(dispatchRes.failed).toBe(0);
    expect(dispatchRes.skipped).toBe(0);
    expect(dispatchRes.finalCampaignStatus).toBe("COMPLETED");

    // Verify APNs received an empty `{}` PassKit push (NO message text, NO balance, NO PII)
    expect(apnsRequests).toHaveLength(1);
    expect(apnsRequests[0].path).toBe("/3/device/qa_device_push_token_001");
    expect(apnsRequests[0].topic).toBe(TEST_PASS_TYPE_ID);
    expect(apnsRequests[0].pushType).toBe("background");
    expect(apnsRequests[0].body).toBe(APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD);

    // Verify balance and balance-APNs version tracking remained 100% untouched!
    expect(db.loyalty_accounts[0].balance).toBe(50);
    expect(db.loyalty_accounts[0].balance_version).toBe(4);
    expect(db.wallet_device_registrations[0].last_apns_accepted_version).toBe(4);

    // Verify delivery row records honest provider acceptance (not falsely delivered/seen)
    expect(db.notification_deliveries).toHaveLength(1);
    expect(db.notification_deliveries[0].status).toBe("ACCEPTED");
    expect(db.notification_deliveries[0].provider_reference).toBe(
      `apns:${TEST_PASS_TYPE_ID}:1dev`
    );

    // 5. Verify PassKit invalidates the pass even though balance & balance_version did NOT change
    const effectiveMap = await resolveApplePassesEffectiveUpdatedAt({
      adminClient,
      passes: [
        {
          loyaltyAccountId: accountId,
          createdAt: String(wpRow.created_at),
          updatedAt: String(wpRow.updated_at),
        },
      ],
    });
    const effectiveUpdatedAt = effectiveMap.get(accountId);
    expect(effectiveUpdatedAt).toBe(campaignCreatedIso);

    // Before campaign -> NOT unmodified -> PassKit returns 200!
    expect(
      isPassUnmodifiedSince(effectiveUpdatedAt, beforeCampaignHttpDate)
    ).toBe(false);
    // After campaign download -> unmodified -> PassKit returns 304 (no download loop)!
    expect(
      isPassUnmodifiedSince(effectiveUpdatedAt, atCampaignHttpDate)
    ).toBe(true);

    // 6. Verify updated .pkpass renders the campaign message with changeMessage: "%@"
    // while keeping serialNumber, passTypeIdentifier, auth token, balance, and QR intact
    const updatedPass = await buildLatestAppleWalletPass({
      adminClient,
      walletPassId: String(wpRow.id),
      businessId,
      loyaltyAccountId: accountId,
      authenticationToken: authToken,
      env,
    });
    const updatedEntries = readPkpassZip(updatedPass.pkpassBuffer);
    const updatedPassJson = JSON.parse(updatedEntries["pass.json"].toString("utf8"));

    expect(updatedPassJson.serialNumber).toBe(initialPassJson.serialNumber);
    expect(updatedPassJson.passTypeIdentifier).toBe(TEST_PASS_TYPE_ID);
    expect(updatedPassJson.authenticationToken).toBe(authToken);
    expect(updatedPassJson.storeCard.primaryFields[0].value).toBe(50);
    expect(updatedPassJson.storeCard.primaryFields[0].changeMessage).toBe(
      "Ahora tienes %@ puntos acumulados"
    );

    const backFields = updatedPassJson.storeCard.backFields as Array<
      Record<string, unknown>
    >;
    const campaignField = backFields.find((f) => f.key === "latest_campaign_message");
    expect(campaignField).toEqual({
      key: "latest_campaign_message",
      label: "NOVEDAD",
      value: "Hoy 2x1 en espresso — Muestra tu tarjeta hoy antes de las 7 PM.",
      changeMessage: "%@",
    });

    // 7. Record all 3 delivery stages strictly separately (never conflate provider
    // acceptance, pass download/update, and visible alert observed on the physical phone)
    const stagedEvidence = {
      providerAcceptance: {
        channel: "APPLE_WALLET",
        deliveryStatus: db.notification_deliveries[0].status,
        providerReference: db.notification_deliveries[0].provider_reference,
        apnsEmptyPayloadSent: apnsRequests[0].body === "{}",
      },
      passUpdate: {
        serialNumber: updatedPassJson.serialNumber,
        passkitInvalidatedAt: effectiveUpdatedAt,
        initialConditionalStatus: isPassUnmodifiedSince(
          effectiveUpdatedAt,
          beforeCampaignHttpDate
        )
          ? 304
          : 200,
        subsequentConditionalStatus: isPassUnmodifiedSince(
          effectiveUpdatedAt,
          atCampaignHttpDate
        )
          ? 304
          : 200,
        balanceBefore: 50,
        balanceAfter: db.loyalty_accounts[0].balance,
        balanceVersionBefore: 4,
        balanceVersionAfter: db.loyalty_accounts[0].balance_version,
        hasCampaignChangeMessage: campaignField?.changeMessage === "%@",
      },
      deviceVisibleAlert: {
        status: "PENDING_MANUAL_PHONE_VERIFICATION",
        confirmedByServer: false,
      },
    };
    expect(stagedEvidence.providerAcceptance.deliveryStatus).toBe("ACCEPTED");
    expect(stagedEvidence.passUpdate.initialConditionalStatus).toBe(200);
    expect(stagedEvidence.passUpdate.subsequentConditionalStatus).toBe(304);
    expect(stagedEvidence.passUpdate.balanceAfter).toBe(
      stagedEvidence.passUpdate.balanceBefore
    );
    expect(stagedEvidence.deviceVisibleAlert.confirmedByServer).toBe(false);
  });

  it("Explicit per-channel PROMOTIONAL consent required: EMAIL/PROMOTIONAL + Wallet/OPERATIONAL fallback is rejected at creation AND re-checked at dispatch", async () => {
    apnsRequests = [];
    const db = new CampaignTestDb();
    // Customer has EMAIL/PROMOTIONAL + APPLE_WALLET/OPERATIONAL + GOOGLE_WALLET/OPERATIONAL,
    // but NO explicit APPLE_WALLET/PROMOTIONAL or GOOGLE_WALLET/PROMOTIONAL!
    const { businessId, actorUserId, customerId, accountId } =
      seedSingleQaRecipient(db, {
        explicitApplePromotional: false,
        explicitGooglePromotional: false,
      });
    const adminClient = db.createAdminClient();

    db.wallet_passes.push(
      {
        id: "wp-apple-no-promo",
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "APPLE",
        external_identifier: TEST_PASS_TYPE_ID,
        status: "ACTIVE",
      },
      {
        id: "wp-google-no-promo",
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "GOOGLE",
        external_identifier: `3388000000022999999.pulso_account_${accountId}`,
        status: "ACTIVE",
      }
    );
    db.wallet_device_registrations.push({
      id: randomUUID(),
      business_id: businessId,
      wallet_pass_id: "wp-apple-no-promo",
      device_library_identifier: "qa-iphone-no-promo",
      push_token: "qa_token_no_promo",
      updated_at: "2026-12-29T09:00:00.000Z",
    });

    // 1. Campaign Center audience resolution rejects Apple-only & Google-only campaigns
    const appleAudience = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "MANUAL",
      manualCustomerIds: [customerId],
      channels: { email: false, googleWallet: false, appleWallet: true },
    });
    expect(appleAudience.eligibleCustomerIds).toEqual([]);
    expect(appleAudience.excludedNoConsent).toBe(1);

    const googleAudience = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "MANUAL",
      manualCustomerIds: [customerId],
      channels: { email: false, googleWallet: true, appleWallet: false },
    });
    expect(googleAudience.eligibleCustomerIds).toEqual([]);

    // 2. Pipeline B re-checks consent at dispatch time even if recipient row already existed
    const batchCampId = randomUUID();
    db.campaigns.push({
      id: batchCampId,
      business_id: businessId,
      name: "No Fallback Batch",
      title: "No debe salir",
      message: "Sin consentimiento promocional explícito en Wallet.",
      status: "DISPATCHING",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: true, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: batchCampId,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });

    let googleCalled = false;
    const batchRes = await processCampaignDispatchOutboxEvent({
      adminClient,
      businessId,
      campaignId: batchCampId,
      env: { ...makeAppleEnv(), ...makeGoogleEnv() },
      fetchImpl: async () => {
        googleCalled = true;
        return new Response("{}", { status: 200 });
      },
      apnsCaPem: fixtures.caCertPem,
    });
    expect(batchRes.accepted).toBe(0);
    expect(batchRes.skipped).toBe(2); // Both GOOGLE_WALLET and APPLE_WALLET skipped
    expect(apnsRequests).toHaveLength(0);
    expect(googleCalled).toBe(false);

    // 3. Pipeline A rejects at creation time for both APPLE_WALLET and GOOGLE_WALLET
    const appleLegacy = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: makeAppleEnv(),
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "APPLE_WALLET",
        title: "No fallback Apple",
        message: "Debe bloquearse por falta de APPLE_WALLET/PROMOTIONAL.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    expect(appleLegacy.eligibleCount).toBe(0);
    expect(appleLegacy.skippedNoConsentCount).toBe(1);
    expect(appleLegacy.queuedCount).toBe(0);

    const googleLegacy = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: makeGoogleEnv(),
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "GOOGLE_WALLET",
        title: "No fallback Google",
        message: "Debe bloquearse por falta de GOOGLE_WALLET/PROMOTIONAL.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    expect(googleLegacy.eligibleCount).toBe(0);
    expect(googleLegacy.skippedNoConsentCount).toBe(1);
    expect(googleLegacy.queuedCount).toBe(0);

    // 4. Pipeline A ALSO re-checks explicit consent at dispatch time (e.g. revoked between enqueue & worker run)
    db.customer_consents.push({
      business_id: businessId,
      customer_id: customerId,
      channel: "APPLE_WALLET",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    });
    const queuedThenRevoked = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: makeAppleEnv(),
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "APPLE_WALLET",
        title: "Revocado en vuelo",
        message: "Consentimiento revocado antes de que corra Outbox.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    expect(queuedThenRevoked.queuedCount).toBe(1);

    // Customer revokes APPLE_WALLET/PROMOTIONAL before worker executes
    const applePromoRow = db.customer_consents.find(
      (c) => c.channel === "APPLE_WALLET" && c.purpose === "PROMOTIONAL"
    )!;
    applePromoRow.consent_status = "REVOKED";

    const pendingNotif = db.notifications.find(
      (n) => n.campaign_id === queuedThenRevoked.campaignId && n.status === "PENDING"
    )!;
    const dispatchAfterRevoke = await processNotificationOutboxEvent({
      adminClient,
      businessId,
      notificationId: String(pendingNotif.id),
      env: makeAppleEnv(),
      apnsCaPem: fixtures.caCertPem,
    });
    expect(dispatchAfterRevoke.status).toBe("SKIPPED");
    expect(pendingNotif.status).toBe("SKIPPED_NO_CONSENT");
    expect(apnsRequests).toHaveLength(0);

    // 5. Cancelled campaign is skipped at dispatch time without deleting history
    applePromoRow.consent_status = "GRANTED";
    const queuedThenCancelled = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: makeAppleEnv(),
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "APPLE_WALLET",
        title: "Campaña cancelada",
        message: "Cancelada antes de correr cron Outbox.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    const campRow = db.campaigns.find((c) => c.id === queuedThenCancelled.campaignId)!;
    campRow.status = "CANCELLED";
    const cancelledNotif = db.notifications.find(
      (n) => n.campaign_id === queuedThenCancelled.campaignId && n.status === "PENDING"
    )!;
    const dispatchAfterCancel = await processNotificationOutboxEvent({
      adminClient,
      businessId,
      notificationId: String(cancelledNotif.id),
      env: makeAppleEnv(),
      apnsCaPem: fixtures.caCertPem,
    });
    expect(dispatchAfterCancel.status).toBe("SKIPPED");
    expect(apnsRequests).toHaveLength(0);
  });

  it("Honest Apple Wallet states: APNs DISABLED, 0 registered devices, and APNs 403 config error NEVER falsely report ACCEPTED or COMPLETED", async () => {
    const db = new CampaignTestDb();
    const { businessId, customerId, accountId } = seedSingleQaRecipient(db);
    const adminClient = db.createAdminClient();

    // A) APNs disabled -> getChannelProviderReadiness returns false & delivery is SKIPPED
    const disabledEnv = makeAppleEnv({ APPLE_WALLET_APNS_ENABLED: "false" });
    expect(getChannelProviderReadiness("APPLE_WALLET", disabledEnv).configured).toBe(
      false
    );

    const campDisabledId = randomUUID();
    db.campaigns.push({
      id: campDisabledId,
      business_id: businessId,
      name: "QA APNs Disabled",
      title: "Aviso",
      message: "Mensaje con APNs apagado",
      status: "DISPATCHING",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: false, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: campDisabledId,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });

    const disabledRes = await processCampaignDispatchOutboxEvent({
      adminClient,
      businessId,
      campaignId: campDisabledId,
      env: disabledEnv,
    });
    expect(disabledRes.accepted).toBe(0);
    expect(disabledRes.skipped).toBe(1);
    expect(db.notification_deliveries[0].status).toBe("SKIPPED");

    // B) APNs enabled but 0 registered devices -> SKIPPED (not ACCEPTED)
    const campNoDevId = randomUUID();
    db.campaigns.push({
      id: campNoDevId,
      business_id: businessId,
      name: "QA Sin Dispositivos",
      title: "Aviso",
      message: "Sin iPhone registrado",
      status: "DISPATCHING",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: false, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: campNoDevId,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });

    const noDevRes = await processCampaignDispatchOutboxEvent({
      adminClient,
      businessId,
      campaignId: campNoDevId,
      env: makeAppleEnv(),
    });
    expect(noDevRes.accepted).toBe(0);
    expect(noDevRes.skipped).toBe(1);

    // C) APNs 403 / DeviceTokenNotForTopic -> FAILED, registration preserved, campaign FAILED (NOT COMPLETED!)
    const wpId = randomUUID();
    db.wallet_passes.push({
      id: wpId,
      business_id: businessId,
      loyalty_account_id: accountId,
      platform: "APPLE",
      external_identifier: TEST_PASS_TYPE_ID,
      serial_number: `PULSO-${accountId.slice(0, 12).toUpperCase()}`,
      status: "ACTIVE",
    });
    db.wallet_device_registrations.push({
      id: randomUUID(),
      business_id: businessId,
      wallet_pass_id: wpId,
      device_library_identifier: "qa-dev-403",
      push_token: "qa_token_403",
      updated_at: "2026-12-29T09:00:00.000Z",
    });

    const camp403Id = randomUUID();
    db.campaigns.push({
      id: camp403Id,
      business_id: businessId,
      name: "QA Config Error",
      title: "Aviso",
      message: "Debe fallar honestamente",
      status: "DISPATCHING",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: false, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: camp403Id,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });

    const failingTransport: ApnsTransportFn = async () => ({
      statusCode: 400,
      apnsId: null,
      rawBody: JSON.stringify({ reason: "DeviceTokenNotForTopic" }),
    });

    const failRes = await processCampaignDispatchOutboxEvent({
      adminClient,
      businessId,
      campaignId: camp403Id,
      env: makeAppleEnv(),
      apnsTransport: failingTransport,
    });
    expect(failRes.accepted).toBe(0);
    expect(failRes.failed).toBe(1);
    expect(failRes.finalCampaignStatus).toBe("FAILED");
    expect(db.campaigns.find((c) => c.id === camp403Id)?.status).toBe("FAILED");
    // Must NEVER wipe device registration on topic misconfiguration
    expect(db.wallet_device_registrations).toHaveLength(1);
  });

  it("Pipeline A (campaign-notification-service) honors Wallet+Promotional consent, sends real Google Wallet addMessage (TEXT_AND_NOTIFY), and dispatches Apple Wallet APNs with retry preservation on 503", async () => {
    const db = new CampaignTestDb();
    const { businessId, actorUserId, customerId, accountId } =
      seedSingleQaRecipient(db);
    const adminClient = db.createAdminClient();

    // Seed active Google pass & active Apple pass + device for the single QA recipient
    db.wallet_passes.push(
      {
        id: randomUUID(),
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "GOOGLE",
        external_identifier: `3388000000022999999.pulso_account_${accountId}`,
        status: "ACTIVE",
      },
      {
        id: "wp-apple-qa-1",
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "APPLE",
        external_identifier: TEST_PASS_TYPE_ID,
        status: "ACTIVE",
      }
    );
    db.wallet_device_registrations.push({
      id: randomUUID(),
      business_id: businessId,
      wallet_pass_id: "wp-apple-qa-1",
      device_library_identifier: "qa-iphone-pipeline-a",
      push_token: "qa_token_pipeline_a",
      last_apns_accepted_version: 4,
      updated_at: "2026-12-29T09:00:00.000Z",
    });

    // 1. Google Wallet campaign via createAndDispatchCampaign -> eligible strictly because
    // QA recipient explicitly granted `(GOOGLE_WALLET, PROMOTIONAL) = GRANTED`
    const gEnv = makeGoogleEnv();
    const gCreated = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: gEnv,
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "GOOGLE_WALLET",
        title: "Promo Google QA",
        message: "Tu beneficio exclusivo te espera hoy.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    expect(gCreated.eligibleCount).toBe(1);
    expect(gCreated.queuedCount).toBe(1);

    const googleCalls: Array<{ url: string; method: string; body: string }> = [];
    const mockGoogleFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      googleCalls.push({ url, method, body });
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "mock-gw-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id: "msg-ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const gNotif = db.notifications.find((n) => n.channel === "GOOGLE_WALLET")!;
    const gProc = await processNotificationOutboxEvent({
      adminClient,
      businessId,
      notificationId: String(gNotif.id),
      env: gEnv,
      fetchImpl: mockGoogleFetch,
    });
    expect(gProc.status).toBe("ACCEPTED");

    // Confirm it called `loyaltyObject/{id}/addMessage` with `TEXT_AND_NOTIFY` (NOT balance PATCH!)
    const addMsgCall = googleCalls.find((c) => c.url.includes("/addMessage"));
    expect(addMsgCall).toBeDefined();
    expect(addMsgCall!.method).toBe("POST");
    const parsedMsg = JSON.parse(addMsgCall!.body);
    expect(parsedMsg.message.header).toBe("Promo Google QA");
    expect(parsedMsg.message.body).toBe("Tu beneficio exclusivo te espera hoy.");
    expect(parsedMsg.message.messageType).toBe("TEXT_AND_NOTIFY");
    expect(db.campaigns.find((c) => c.id === gCreated.campaignId)?.status).toBe(
      "COMPLETED"
    );

    // 2. Apple Wallet campaign via Pipeline A: transient 503 keeps notification PENDING for Outbox retry, then 200 completes it!
    const aEnv = makeAppleEnv();
    const aCreated = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: aEnv,
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "APPLE_WALLET",
        title: "Promo Apple QA",
        message: "Nuevo aviso directo en tu pase.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    expect(aCreated.eligibleCount).toBe(1);
    const aNotif = db.notifications.find((n) => n.channel === "APPLE_WALLET")!;

    // First attempt: APNs 503 transient failure -> throws AND leaves notification PENDING for retry
    const transientTransport: ApnsTransportFn = async () => ({
      statusCode: 503,
      apnsId: null,
      rawBody: JSON.stringify({ reason: "ServiceUnavailable" }),
    });
    await expect(
      processNotificationOutboxEvent({
        adminClient,
        businessId,
        notificationId: String(aNotif.id),
        env: aEnv,
        apnsTransport: transientTransport,
        apnsMaxAttempts: 1,
      })
    ).rejects.toThrow();
    expect(aNotif.status).toBe("PENDING");

    // Second attempt: APNs 200 -> marks ACCEPTED & completes campaign
    const okTransport: ApnsTransportFn = async () => ({
      statusCode: 200,
      apnsId: randomUUID(),
      rawBody: "",
    });
    const aProc = await processNotificationOutboxEvent({
      adminClient,
      businessId,
      notificationId: String(aNotif.id),
      env: aEnv,
      apnsTransport: okTransport,
    });
    expect(aProc.status).toBe("ACCEPTED");
    expect(aNotif.status).toBe("ACCEPTED");
    expect(db.campaigns.find((c) => c.id === aCreated.campaignId)?.status).toBe(
      "COMPLETED"
    );

    // 3. Revoking explicit APPLE_WALLET/PROMOTIONAL consent strictly blocks future Apple campaigns
    const applePromo = db.customer_consents.find(
      (c) => c.channel === "APPLE_WALLET" && c.purpose === "PROMOTIONAL"
    )!;
    applePromo.consent_status = "REVOKED";
    const blocked = await createAndDispatchCampaign({
      adminClient,
      actorUserId,
      env: aEnv,
      input: {
        businessId,
        audienceType: "MANUAL",
        channel: "APPLE_WALLET",
        title: "No debe enviarse",
        message: "Cliente revocó consentimiento promocional.",
        recipients: [{ customerId, loyaltyAccountId: accountId }],
      },
    });
    expect(blocked.eligibleCount).toBe(0);
    expect(blocked.skippedNoConsentCount).toBe(1);
    expect(blocked.queuedCount).toBe(0);
  });

  it("Safety guards: MANUAL segment without customer IDs never mass-sends, and LAUNCH_DRAFT populates campaign_recipients + outbox_events", async () => {
    const db = new CampaignTestDb();
    const { businessId, actorUserId, customerId } = seedSingleQaRecipient(db);
    const adminClient = db.createAdminClient();

    // MANUAL without manualCustomerIds -> 0 eligible (never defaults to all customers!)
    const emptyManual = await resolveEligibleAudienceCustomers({
      adminClient,
      businessId,
      segment: "MANUAL",
    });
    expect(emptyManual.eligibleCustomerIds).toEqual([]);

    // LAUNCH_DRAFT -> creates campaign_recipients & enqueues campaign.dispatch.requested
    const draftId = randomUUID();
    db.campaigns.push({
      id: draftId,
      business_id: businessId,
      name: "Borrador QA",
      title: "Título borrador",
      message: "Mensaje borrador para 1 cliente QA",
      status: "DRAFT",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: false, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });

    const launched = await handleCampaignAction({
      adminClient,
      actorUserId,
      input: {
        businessId,
        campaignId: draftId,
        action: "LAUNCH_DRAFT",
      },
    });

    expect(launched.status).toBe("DISPATCHING");
    expect(
      db.campaign_recipients.filter((r) => r.campaign_id === draftId)
    ).toHaveLength(1);
    expect(
      db.outbox_events.filter(
        (e) =>
          e.event_type === "campaign.dispatch.requested" &&
          e.aggregate_id === draftId
      )
    ).toHaveLength(1);
  });

  it("Google Wallet background sync: (1) omits accounts without an issued Google pass without failing or creating rows, (2) syncs existing issued Google passes, and (3) Add to Google Wallet still permits first issuance", async () => {
    const db = new CampaignTestDb();
    const { businessId, accountId } = seedSingleQaRecipient(db);
    const adminClient = db.createAdminClient();
    const gEnv = makeGoogleEnv();

    let googleApiCalls = 0;
    const mockGoogleFetch: typeof fetch = async (input, init) => {
      googleApiCalls += 1;
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "mock-gw-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (init?.method === "PATCH") {
        return new Response(JSON.stringify({ id: "ok" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    // Case 1: Account has NO issued Google Wallet pass (e.g. Apple-only or not added yet)
    // Background sync via syncAccountWallets AND processOutboxBatch must skip cleanly
    // with NO_ISSUED_PASS, 0 Google API calls, 0 inserted wallet_passes, and 0 failures.
    const outcomesNoPass = await syncAccountWallets({
      adminClient,
      businessId,
      loyaltyAccountId: accountId,
      eventBalanceVersion: 4,
      platforms: ["GOOGLE"],
      env: gEnv,
      fetchImpl: mockGoogleFetch,
    });
    expect(outcomesNoPass).toHaveLength(1);
    expect(outcomesNoPass[0].platform).toBe("GOOGLE");
    expect(outcomesNoPass[0].status).toBe("NO_ISSUED_PASS");
    expect(outcomesNoPass[0].reason).toMatch(/no tiene un pase de Google Wallet emitido/i);
    expect(googleApiCalls).toBe(0);
    expect(db.wallet_passes).toHaveLength(0);

    const outboxEventId = randomUUID();
    db.outbox_events.push({
      id: outboxEventId,
      business_id: businessId,
      event_type: "loyalty.balance.updated",
      aggregate_type: "loyalty_account",
      aggregate_id: accountId,
      aggregate_version: 4,
      correlation_id: randomUUID(),
      payload: { loyalty_account_id: accountId, balance_version: 4 },
      status: "PENDING",
      attempts: 0,
      max_attempts: 8,
    });
    const outboxRes = await processOutboxBatch({ adminClient, batchSize: 10 });
    expect(outboxRes.claimed).toBe(1);
    expect(outboxRes.completed).toBe(1);
    expect(outboxRes.retried).toBe(0);
    expect(outboxRes.deadLettered).toBe(0);
    expect(outboxRes.errors).toHaveLength(0);
    expect(db.wallet_passes).toHaveLength(0);

    // Case 2: Customer clicks "Añadir a Google Wallet" -> first issuance MUST work and create the GOOGLE pass row
    const issued = await issueGoogleWalletSaveLink({
      adminClient,
      businessId,
      loyaltyAccountId: accountId,
      qrCardToken: "qa-google-first-issuance-token-123456",
      origins: ["https://dashboard-staging.appca.app"],
      env: gEnv,
    });
    expect(issued.saveUrl).toMatch(/^https:\/\/pay\.google\.com\/gp\/v\/save\//);
    expect(issued.objectId).toContain(accountId);
    expect(db.wallet_passes).toHaveLength(1);
    expect(db.wallet_passes[0].platform).toBe("GOOGLE");
    expect(db.wallet_passes[0].last_synced_version).toBe(4);

    // Case 3: Balance advances to version 5 -> background sync MUST now sync the existing issued Google pass!
    db.loyalty_accounts[0].balance = 75;
    db.loyalty_accounts[0].balance_version = 5;

    const outcomesWithPass = await syncAccountWallets({
      adminClient,
      businessId,
      loyaltyAccountId: accountId,
      eventBalanceVersion: 5,
      platforms: ["GOOGLE"],
      env: gEnv,
      fetchImpl: mockGoogleFetch,
    });
    expect(outcomesWithPass).toHaveLength(1);
    expect(outcomesWithPass[0].platform).toBe("GOOGLE");
    expect(outcomesWithPass[0].status).toBe("SYNCED");
    expect(outcomesWithPass[0].syncedVersion).toBe(5);
    expect(googleApiCalls).toBeGreaterThan(0);
    expect(db.wallet_passes[0].last_synced_version).toBe(5);
  });

  it("Targeted single-campaign dispatch processes ONLY the target QA campaign without draining unrelated historical pending outbox events", async () => {
    apnsRequests = [];
    const db = new CampaignTestDb();
    const { businessId, customerId, accountId } = seedSingleQaRecipient(db);
    const adminClient = db.createAdminClient();
    const env = makeAppleEnv();

    // Seed an active Apple pass + device for the QA recipient
    const wpId = randomUUID();
    db.wallet_passes.push({
      id: wpId,
      business_id: businessId,
      loyalty_account_id: accountId,
      platform: "APPLE",
      external_identifier: TEST_PASS_TYPE_ID,
      serial_number: `PULSO-${accountId.slice(0, 12).toUpperCase()}`,
      status: "ACTIVE",
      last_synced_version: 4,
    });
    db.wallet_device_registrations.push({
      id: randomUUID(),
      business_id: businessId,
      wallet_pass_id: wpId,
      device_library_identifier: "qa-iphone-isolated",
      push_token: "qa_token_isolated_single",
      last_apns_accepted_version: 4,
      updated_at: "2026-12-29T09:00:00.000Z",
    });

    // Seed 2 unrelated historical pending outbox events (MUST NOT be touched!)
    const histNotifEventId = randomUUID();
    const histBalanceEventId = randomUUID();
    db.outbox_events.push(
      {
        id: histNotifEventId,
        business_id: businessId,
        event_type: "notification.requested",
        aggregate_type: "notification",
        aggregate_id: randomUUID(),
        aggregate_version: 1,
        correlation_id: randomUUID(),
        payload: { channel: "EMAIL" },
        status: "PENDING",
        attempts: 0,
        max_attempts: 8,
        created_at: "2026-12-26T07:24:23.000Z",
      },
      {
        id: histBalanceEventId,
        business_id: businessId,
        event_type: "loyalty.balance.updated",
        aggregate_type: "loyalty_account",
        aggregate_id: accountId,
        aggregate_version: 4,
        correlation_id: randomUUID(),
        payload: { loyalty_account_id: accountId },
        status: "PENDING",
        attempts: 0,
        max_attempts: 8,
        created_at: "2026-12-26T07:25:00.000Z",
      }
    );

    // Seed ONLY the controlled QA campaign + its pending outbox event
    const qaCampaignId = randomUUID();
    const qaOutboxId = randomUUID();
    db.campaigns.push({
      id: qaCampaignId,
      business_id: businessId,
      name: "Prueba Controlada QA 1 Pase",
      title: "Prueba QA sin cambio de saldo",
      message: "Mensaje manual dirigido exclusivamente a 1 pase QA.",
      status: "DISPATCHING",
      channel: "APPLE_WALLET",
      channel_config: { email: false, googleWallet: false, appleWallet: true },
      audience_config: { segment: "MANUAL", manualCustomerIds: [customerId] },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: qaCampaignId,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });
    db.outbox_events.push({
      id: qaOutboxId,
      business_id: businessId,
      event_type: "campaign.dispatch.requested",
      aggregate_type: "campaign",
      aggregate_id: qaCampaignId,
      aggregate_version: 1,
      correlation_id: randomUUID(),
      payload: { campaign_id: qaCampaignId },
      status: "PENDING",
      attempts: 0,
      max_attempts: 8,
      created_at: "2026-12-29T22:00:00.000Z",
    });

    // Execute ONLY the targeted QA campaign
    const res = await processSingleCampaignOutboxEvent({
      adminClient,
      campaignId: qaCampaignId,
      env,
      apnsCaPem: fixtures.caCertPem,
    });

    expect(res.claimed).toBe(1);
    expect(res.completed).toBe(1);
    expect(res.dispatchResult?.accepted).toBe(1);
    expect(apnsRequests).toHaveLength(1);
    expect(db.loyalty_accounts[0].balance).toBe(50);
    expect(db.loyalty_accounts[0].balance_version).toBe(4);

    // Historical events remain 100% untouched (status = PENDING, attempts = 0)
    const histNotif = db.outbox_events.find((e) => e.id === histNotifEventId)!;
    const histBal = db.outbox_events.find((e) => e.id === histBalanceEventId)!;
    const qaEv = db.outbox_events.find((e) => e.id === qaOutboxId)!;
    expect(histNotif.status).toBe("PENDING");
    expect(histNotif.attempts).toBe(0);
    expect(histBal.status).toBe("PENDING");
    expect(histBal.attempts).toBe(0);
    expect(qaEv.status).toBe("COMPLETED");
  });
});
