import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD,
  classifyApnsResponse,
  getAppleApnsConfig,
  getAppleApnsReadiness,
  sendApplePassUpdatePushes,
  shouldDeleteRegistrationForApns410,
  validateApnsCredentialForPassTypeId,
  type ApnsTransportFn,
} from "@/lib/features/wallet/apple-apns";
import {
  processAppleWalletPushBatch,
  type AppleWalletPushJobRow,
} from "@/lib/features/wallet/apple-apns-worker";
import {
  buildApplePassJson,
  extractP12CertAndKeyPem,
} from "@/lib/features/wallet/apple-wallet";
import { readPkpassZip } from "@/lib/features/wallet/pkpass-zip";
import type { WalletPassRenderContext } from "@/lib/features/wallet/types";
import {
  buildLatestAppleWalletPass,
  issueAppleWalletPass,
  syncAccountWallets,
} from "@/lib/features/wallet/wallet-sync-service";
import {
  computeOutboxBackoffSeconds,
  processOutboxBatch,
  type OutboxEventRow,
} from "@/lib/features/outbox/outbox-processor";
import { sha256Hex } from "@/lib/security/pin";

interface EphemeralMtlsFixtures {
  tmpDir: string;
  caCertPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  p12Base64: string;
  otherTopicP12Base64: string;
  p12Password: string;
  wwdrPemBase64: string;
}

function createEphemeralMtlsFixtures(): EphemeralMtlsFixtures {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-apns-v2-test-"));
  const p12Password = "synthetic-apns-test-secret-pass";

  const caKey = path.join(tmpDir, "ca.key");
  const caCert = path.join(tmpDir, "ca.pem");
  const serverKey = path.join(tmpDir, "server.key");
  const serverCsr = path.join(tmpDir, "server.csr");
  const serverCert = path.join(tmpDir, "server.pem");
  const serverExt = path.join(tmpDir, "server-ext.cnf");
  const clientKey = path.join(tmpDir, "pass-client.key");
  const clientCsr = path.join(tmpDir, "pass-client.csr");
  const clientCert = path.join(tmpDir, "pass-client.pem");
  const clientP12 = path.join(tmpDir, "pass-client.p12");
  const otherKey = path.join(tmpDir, "other-client.key");
  const otherCsr = path.join(tmpDir, "other-client.csr");
  const otherCert = path.join(tmpDir, "other-client.pem");
  const otherP12 = path.join(tmpDir, "other-client.p12");
  const opensslConf = path.join(tmpDir, "openssl.cnf");

  fs.writeFileSync(
    opensslConf,
    [
      "[req]",
      "distinguished_name = req_dn",
      "prompt = no",
      "[req_dn]",
      "CN = Appca Synthetic APNs Fixture",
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
    "/CN=Synthetic Appca Test CA/O=Appca Test",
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
    "/CN=127.0.0.1/O=Appca Test APNs",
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
    "/UID=pass.appca.loyalty/CN=Pass Type ID: pass.appca.loyalty/OU=TESTTEAM01/O=Appca Test",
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
    "-out",
    clientP12,
    "-inkey",
    clientKey,
    "-in",
    clientCert,
    "-passout",
    `pass:${p12Password}`,
  ]);

  execFileSync("openssl", [
    "req",
    "-config",
    opensslConf,
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    otherKey,
    "-out",
    otherCsr,
    "-subj",
    "/UID=pass.appca.loyalty.staging/CN=Pass Type ID: pass.appca.loyalty.staging/OU=TESTTEAM01/O=Appca Test",
  ]);
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    otherCsr,
    "-CA",
    caCert,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    otherCert,
    "-days",
    "1",
  ]);
  execFileSync("openssl", [
    "pkcs12",
    "-export",
    "-out",
    otherP12,
    "-inkey",
    otherKey,
    "-in",
    otherCert,
    "-passout",
    `pass:${p12Password}`,
  ]);

  return {
    tmpDir,
    caCertPem: fs.readFileSync(caCert, "utf8"),
    serverCertPem: fs.readFileSync(serverCert, "utf8"),
    serverKeyPem: fs.readFileSync(serverKey, "utf8"),
    p12Base64: fs.readFileSync(clientP12).toString("base64"),
    otherTopicP12Base64: fs.readFileSync(otherP12).toString("base64"),
    p12Password,
    wwdrPemBase64: fs.readFileSync(caCert).toString("base64"),
  };
}

/**
 * In-memory PostgreSQL simulation matching BOTH:
 * - Unchanged existing `outbox_events` RPCs (2-arg claim, 1-arg complete, 3-arg fail)
 * - New additive `apple_wallet_push_jobs` queue + transactional trigger + 4 fenced RPCs
 */
class AdditiveAppleQueueTestDb {
  businesses: Array<Record<string, unknown>> = [];
  customers: Array<Record<string, unknown>> = [];
  loyalty_programs: Array<Record<string, unknown>> = [];
  loyalty_program_versions: Array<Record<string, unknown>> = [];
  card_designs: Array<Record<string, unknown>> = [];
  rewards: Array<Record<string, unknown>> = [];
  loyalty_accounts: Array<Record<string, unknown>> = [];
  loyalty_ledger: Array<Record<string, unknown>> = [];
  commercial_operations: Array<Record<string, unknown>> = [];
  loyalty_card_tokens: Array<Record<string, unknown>> = [];
  wallet_passes: Array<Record<string, unknown>> = [];
  wallet_device_registrations: Array<Record<string, unknown>> = [];
  outbox_events: Array<Record<string, unknown>> = [];
  apple_wallet_push_jobs: Array<Record<string, unknown>> = [];

  legacyOutboxRpcLog: Array<{ rpc: string; argKeys: string[] }> = [];
  appleJobFailedCalls: Array<{
    jobId: string;
    backoffSeconds: number;
    resultingStatus: string | null;
    updated: boolean;
  }> = [];

  nowMs = Date.now();
  get nowIso(): string {
    return new Date(this.nowMs).toISOString();
  }

  /**
   * Simulates `rpc_loyalty_earn` + the additive `AFTER INSERT` trigger on `outbox_events`
   * enqueuing BOTH `outbox_events` AND `apple_wallet_push_jobs` in the same transaction.
   */
  commitConfirmedEarn(params: {
    businessId: string;
    loyaltyAccountId: string;
    delta: number;
    idempotencyKey: string;
  }): {
    balance: number;
    balanceVersion: number;
    outboxEventId: string;
    appleJobId: string;
  } {
    const acc = this.loyalty_accounts.find(
      (a) => a.id === params.loyaltyAccountId && a.business_id === params.businessId
    );
    if (!acc) throw new Error("Account not found");

    const nextBalance = Number(acc.balance ?? 0) + params.delta;
    const nextVersion = Number(acc.balance_version ?? 0) + 1;
    acc.balance = nextBalance;
    acc.balance_version = nextVersion;
    acc.updated_at = this.nowIso;

    const opId = randomUUID();
    const correlationId = randomUUID();
    this.commercial_operations.push({
      id: opId,
      business_id: params.businessId,
      loyalty_account_id: params.loyaltyAccountId,
      idempotency_key: params.idempotencyKey,
      status: "COMPLETED",
      created_at: this.nowIso,
    });
    this.loyalty_ledger.push({
      id: randomUUID(),
      business_id: params.businessId,
      loyalty_account_id: params.loyaltyAccountId,
      commercial_operation_id: opId,
      amount: params.delta,
      balance_before: nextBalance - params.delta,
      balance_after: nextBalance,
      created_at: this.nowIso,
    });

    const outboxId = randomUUID();
    this.outbox_events.push({
      id: outboxId,
      business_id: params.businessId,
      event_type: "loyalty.balance.updated",
      aggregate_type: "loyalty_account",
      aggregate_id: params.loyaltyAccountId,
      aggregate_version: nextVersion,
      correlation_id: correlationId,
      payload: {
        loyalty_account_id: params.loyaltyAccountId,
        balance: nextBalance,
        balance_version: nextVersion,
      },
      status: "PENDING",
      attempts: 0,
      max_attempts: 8,
      next_attempt_at: this.nowIso,
      locked_until: null,
      last_error: null,
      processed_at: null,
      created_at: this.nowIso,
    });

    // Additive trigger `trg_outbox_enqueue_apple_wallet_push` fires inside the same TX
    const appleJobId = randomUUID();
    this.apple_wallet_push_jobs.push({
      id: appleJobId,
      business_id: params.businessId,
      loyalty_account_id: params.loyaltyAccountId,
      source_outbox_event_id: outboxId,
      balance_version: nextVersion,
      correlation_id: correlationId,
      status: "PENDING",
      attempts: 0,
      max_attempts: 8,
      next_attempt_at: this.nowIso,
      locked_until: null,
      lease_token: null,
      last_error: null,
      created_at: this.nowIso,
      processed_at: null,
    });

    return {
      balance: nextBalance,
      balanceVersion: nextVersion,
      outboxEventId: outboxId,
      appleJobId,
    };
  }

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
          const deleted = tbl.filter((r) => filters.every((fn) => fn(r)));
          const remaining = tbl.filter((r) => !filters.every((fn) => fn(r)));
          tbl.splice(0, tbl.length, ...remaining);
          return { data: deleted.map((r) => hydrateRow(tableName, r)), error: null };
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
        lt: (col: string, val: unknown) => {
          filters.push((r) => Number(r[col] ?? 0) < Number(val));
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return builder;
        },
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

    const rpc = async (name: string, args: Record<string, unknown>) => {
      // --- UNCHANGED LEGACY OUTBOX RPCs (exact original signatures!) ---
      if (name === "rpc_claim_outbox_events") {
        this.legacyOutboxRpcLog.push({ rpc: name, argKeys: Object.keys(args).sort() });
        const batchSize = Number(args.p_batch_size ?? 25);
        const lockSeconds = Number(args.p_lock_seconds ?? 120);
        const claimable = this.outbox_events
          .filter(
            (e) =>
              (e.status === "PENDING" &&
                Date.parse(String(e.next_attempt_at)) <= this.nowMs) ||
              (e.status === "PROCESSING" &&
                typeof e.locked_until === "string" &&
                Date.parse(e.locked_until) < this.nowMs)
          )
          .slice(0, batchSize);
        const claimed: OutboxEventRow[] = [];
        for (const e of claimable) {
          e.status = "PROCESSING";
          e.attempts = Number(e.attempts ?? 0) + 1;
          e.locked_until = new Date(this.nowMs + lockSeconds * 1000).toISOString();
          claimed.push({ ...(e as unknown as OutboxEventRow) });
        }
        return { data: claimed, error: null };
      }

      if (name === "rpc_complete_outbox_event") {
        this.legacyOutboxRpcLog.push({ rpc: name, argKeys: Object.keys(args).sort() });
        const row = this.outbox_events.find((e) => e.id === args.p_event_id);
        if (row) {
          row.status = "COMPLETED";
          row.locked_until = null;
          row.processed_at = this.nowIso;
          row.last_error = null;
        }
        return { data: null, error: null };
      }

      if (name === "rpc_fail_outbox_event") {
        this.legacyOutboxRpcLog.push({ rpc: name, argKeys: Object.keys(args).sort() });
        const row = this.outbox_events.find((e) => e.id === args.p_event_id);
        const backoff = Number(args.p_backoff_seconds ?? 60);
        let status = "PENDING";
        if (row) {
          status = Number(row.attempts) >= Number(row.max_attempts) ? "FAILED" : "PENDING";
          row.status = status;
          row.locked_until = null;
          row.last_error = String(args.p_error_message ?? "");
          if (status === "PENDING") {
            row.next_attempt_at = new Date(this.nowMs + backoff * 1000).toISOString();
          }
        }
        return { data: { status }, error: null };
      }

      // --- NEW ADDITIVE APPLE WALLET PUSH QUEUE RPCs ---
      if (name === "rpc_claim_apple_wallet_push_jobs") {
        const batchSize = Number(args.p_batch_size ?? 25);
        const lockSeconds = Number(args.p_lock_seconds ?? 120);
        const leaseToken =
          typeof args.p_lease_token === "string" && args.p_lease_token
            ? args.p_lease_token
            : randomUUID();
        const claimable = this.apple_wallet_push_jobs
          .filter(
            (j) =>
              (j.status === "PENDING" &&
                Date.parse(String(j.next_attempt_at)) <= this.nowMs) ||
              (j.status === "PROCESSING" &&
                typeof j.locked_until === "string" &&
                Date.parse(j.locked_until) <= this.nowMs)
          )
          .slice(0, batchSize);
        const claimed: AppleWalletPushJobRow[] = [];
        for (const j of claimable) {
          j.status = "PROCESSING";
          j.attempts = Number(j.attempts ?? 0) + 1;
          j.lease_token = leaseToken;
          j.locked_until = new Date(this.nowMs + lockSeconds * 1000).toISOString();
          claimed.push({ ...(j as unknown as AppleWalletPushJobRow) });
        }
        return { data: claimed, error: null };
      }

      if (name === "rpc_renew_apple_wallet_push_lease") {
        const jobId = String(args.p_job_id);
        const leaseToken = String(args.p_lease_token ?? "");
        const lockSeconds = Number(args.p_lock_seconds ?? 120);
        const row = this.apple_wallet_push_jobs.find(
          (j) =>
            j.id === jobId &&
            j.status === "PROCESSING" &&
            j.lease_token === leaseToken &&
            typeof j.locked_until === "string" &&
            Date.parse(j.locked_until) > this.nowMs
        );
        if (!row) {
          return { data: { renewed: false, reason: "LEASE_LOST" }, error: null };
        }
        const lockedUntil = new Date(this.nowMs + lockSeconds * 1000).toISOString();
        row.locked_until = lockedUntil;
        return { data: { renewed: true, jobId, lockedUntil }, error: null };
      }

      if (name === "rpc_complete_apple_wallet_push_job") {
        const jobId = String(args.p_job_id);
        const leaseToken = String(args.p_lease_token ?? "");
        const row = this.apple_wallet_push_jobs.find(
          (j) =>
            j.id === jobId &&
            j.status === "PROCESSING" &&
            j.lease_token === leaseToken &&
            typeof j.locked_until === "string" &&
            Date.parse(j.locked_until) > this.nowMs
        );
        if (!row) {
          return { data: { updated: false, reason: "LEASE_LOST" }, error: null };
        }
        row.status = "COMPLETED";
        row.locked_until = null;
        row.lease_token = null;
        row.last_error = null;
        row.processed_at = this.nowIso;
        return { data: { updated: true, jobId, status: "COMPLETED" }, error: null };
      }

      if (name === "rpc_fail_apple_wallet_push_job") {
        const jobId = String(args.p_job_id);
        const leaseToken = String(args.p_lease_token ?? "");
        const backoff = Number(args.p_backoff_seconds ?? 60);
        const row = this.apple_wallet_push_jobs.find(
          (j) =>
            j.id === jobId &&
            j.status === "PROCESSING" &&
            j.lease_token === leaseToken &&
            typeof j.locked_until === "string" &&
            Date.parse(j.locked_until) > this.nowMs
        );
        if (!row) {
          this.appleJobFailedCalls.push({
            jobId,
            backoffSeconds: backoff,
            resultingStatus: null,
            updated: false,
          });
          return { data: { updated: false, reason: "LEASE_LOST" }, error: null };
        }
        const status = Number(row.attempts) >= Number(row.max_attempts) ? "FAILED" : "PENDING";
        row.status = status;
        row.locked_until = null;
        row.lease_token = null;
        row.last_error = String(args.p_error_message ?? "");
        if (status === "PENDING") {
          row.next_attempt_at = new Date(this.nowMs + backoff * 1000).toISOString();
        }
        this.appleJobFailedCalls.push({
          jobId,
          backoffSeconds: backoff,
          resultingStatus: status,
          updated: true,
        });
        return { data: { updated: true, jobId, status }, error: null };
      }

      throw new Error(`Unexpected RPC: ${name}`);
    };

    return {
      database: {
        from: (table: string) => makeBuilder(table),
        rpc,
      },
    } as unknown as InsForgeClient;
  }
}

function seedFixtures(db: AdditiveAppleQueueTestDb) {
  const businessId = randomUUID();
  const programId = randomUUID();
  const customerId = randomUUID();
  const accountId = randomUUID();

  db.businesses.push({
    id: businessId,
    name: "Café Appca QA",
    currency: "MXN",
    logo_url: null,
    updated_at: db.nowIso,
  });
  db.loyalty_programs.push({
    id: programId,
    business_id: businessId,
    name: "Club Puntos QA",
    type: "POINTS",
    status: "ACTIVE",
    updated_at: db.nowIso,
  });
  db.loyalty_program_versions.push({
    id: randomUUID(),
    program_id: programId,
    rules: { pointsPerUnit: 1, currencyUnitMinor: 100 },
    effective_until: null,
    created_at: db.nowIso,
  });
  db.card_designs.push({
    id: randomUUID(),
    program_id: programId,
    background_color: "#1E293B",
    foreground_color: "#FFFFFF",
    label_color: "#CBD5E1",
    logo_url: null,
    strip_image_url: null,
    icon_url: null,
    design_config: { terms: "Términos QA" },
    is_current: true,
    updated_at: db.nowIso,
  });
  db.rewards.push({
    id: randomUUID(),
    program_id: programId,
    name: "Café gratis",
    required_balance: 200,
    status: "ACTIVE",
    updated_at: db.nowIso,
  });
  db.customers.push({
    id: customerId,
    business_id: businessId,
    full_name: "Ana Pérez",
    status: "ACTIVE",
    updated_at: db.nowIso,
  });
  db.loyalty_accounts.push({
    id: accountId,
    business_id: businessId,
    customer_id: customerId,
    program_id: programId,
    status: "ACTIVE",
    balance: 50,
    balance_version: 1,
    welcome_bonus_status: "CREDITED",
    updated_at: db.nowIso,
  });

  return { businessId, programId, customerId, accountId };
}

describe("Additive Apple Wallet APNs queue (0016) & existing Outbox preservation", () => {
  let certs: EphemeralMtlsFixtures;

  beforeAll(() => {
    certs = createEphemeralMtlsFixtures();
  });

  afterAll(() => {
    fs.rmSync(certs.tmpDir, { recursive: true, force: true });
  });

  it("produces a single +25 credit, retries temporary APNs failure cleanly, preserves pass identity, and keeps existing Outbox claiming/completing unchanged", async () => {
    const server = http2.createSecureServer({
      cert: certs.serverCertPem,
      key: certs.serverKeyPem,
      ca: certs.caCertPem,
      requestCert: true,
      rejectUnauthorized: true,
    });

    let apnsCallCount = 0;
    const receivedBodies: string[] = [];
    server.on("stream", (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        apnsCallCount += 1;
        receivedBodies.push(Buffer.concat(chunks).toString("utf8"));
        expect(headers["apns-topic"]).toBe("pass.appca.loyalty");
        expect(headers["apns-push-type"]).toBe("background");
        expect(headers["apns-priority"]).toBe("5");
        if (apnsCallCount === 1) {
          stream.respond({ ":status": 503 });
          stream.end(JSON.stringify({ reason: "ServiceUnavailable" }));
          return;
        }
        stream.respond({ ":status": 200, "apns-id": "ok-after-retry" });
        stream.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const db = new AdditiveAppleQueueTestDb();
      const adminClient = db.createAdminClient();
      const { businessId, accountId } = seedFixtures(db);

      const env = {
        NODE_ENV: "test",
        PULSO_OPERATOR_SESSION_SECRET: "test-session-secret-v2",
        APPLE_WALLET_TEAM_ID: "TESTTEAM01",
        APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
        APPLE_WALLET_SIGNER_CERT_P12_BASE64: certs.p12Base64,
        APPLE_WALLET_SIGNER_CERT_PASSWORD: certs.p12Password,
        APPLE_WALLET_WWDR_CERT_PEM_BASE64: certs.wwdrPemBase64,
        APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard.appca.app/api/wallet/apple/v1",
        APPLE_WALLET_APNS_ENABLED: "true",
        APPLE_WALLET_APNS_ENVIRONMENT: "test",
        APPLE_WALLET_APNS_HOST: `https://127.0.0.1:${port}`,
      };

      // 1. Issue pass (balance=50, version=1) and register iPhone
      const issued = await issueAppleWalletPass({
        adminClient,
        businessId,
        loyaltyAccountId: accountId,
        qrCardToken: "opaque_qr_token_v2_initial_0001",
        env,
      });
      const initialPass = JSON.parse(
        readPkpassZip(issued.pkpassBuffer)["pass.json"].toString("utf8")
      ) as {
        serialNumber: string;
        authenticationToken: string;
        barcodes: Array<{ format: string; message: string; altText: string }>;
        storeCard: { primaryFields: Array<{ key: string; value: number; changeMessage?: string }> };
      };
      const passRow = db.wallet_passes[0];
      db.wallet_device_registrations.push({
        id: randomUUID(),
        business_id: businessId,
        wallet_pass_id: passRow.id,
        device_library_identifier: "iphone-qa-25",
        push_token: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
        updated_at: db.nowIso,
        last_apns_accepted_version: 1,
      });

      // 2. Confirmed +25 purchase -> exactly 1 ledger movement, balance 75, 1 outbox event, 1 apple push job
      const earn = db.commitConfirmedEarn({
        businessId,
        loyaltyAccountId: accountId,
        delta: 25,
        idempotencyKey: "purchase-plus-25",
      });
      expect(earn.balance).toBe(75);
      expect(db.loyalty_ledger).toHaveLength(1);
      expect(db.loyalty_ledger[0].amount).toBe(25);
      expect(db.outbox_events).toHaveLength(1);
      expect(db.apple_wallet_push_jobs).toHaveLength(1);

      // 3. Dedicated Apple APNs worker attempt 1 -> APNs returns temporary 503 -> schedules retry, ZERO rollback or double-credit
      const run1 = await processAppleWalletPushBatch({
        adminClient,
        env,
        apnsCaPem: certs.caCertPem,
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(run1.completed).toBe(0);
      expect(run1.retried).toBe(1);
      expect(db.appleJobFailedCalls[0].backoffSeconds).toBe(computeOutboxBackoffSeconds(1));
      expect(db.loyalty_accounts[0].balance).toBe(75);
      expect(db.loyalty_ledger).toHaveLength(1);

      // 4. Existing general Outbox worker STILL claims and completes `outbox_events` with original 2-arg/1-arg RPCs!
      const generalOutboxSummary = await processOutboxBatch({ adminClient });
      expect(generalOutboxSummary.claimed).toBe(1);
      expect(generalOutboxSummary.completed).toBe(1);
      expect(db.outbox_events[0].status).toBe("COMPLETED");
      expect(db.legacyOutboxRpcLog).toEqual([
        { rpc: "rpc_claim_outbox_events", argKeys: ["p_batch_size", "p_lock_seconds"] },
        { rpc: "rpc_complete_outbox_event", argKeys: ["p_event_id"] },
      ]);

      // 5. Dedicated Apple APNs worker retry -> succeeds (200), body strictly "{}", pass download preserves serial/QR/auth/changeMessage
      db.nowMs += 60_000;
      const run2 = await processAppleWalletPushBatch({
        adminClient,
        env,
        apnsCaPem: certs.caCertPem,
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(run2.completed).toBe(1);
      expect(run2.applePushStats.apnsAccepted).toBe(1);
      expect(receivedBodies).toEqual([
        APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD,
        APPLE_PASSKIT_EMPTY_PUSH_PAYLOAD,
      ]);
      // Still strictly 1 ledger movement of +25 and balance 75
      expect(db.loyalty_accounts[0].balance).toBe(75);
      expect(db.loyalty_ledger).toHaveLength(1);
      // APNs accepted (device version=2), pass download still at version=1 until Wallet fetches it
      expect(db.wallet_device_registrations[0].last_apns_accepted_version).toBe(2);
      expect(db.wallet_passes[0].last_synced_version).toBe(1);

      const latest = await buildLatestAppleWalletPass({
        adminClient,
        walletPassId: String(passRow.id),
        businessId,
        loyaltyAccountId: accountId,
        authenticationToken: initialPass.authenticationToken,
        env,
      });
      const updatedPass = JSON.parse(
        readPkpassZip(latest.pkpassBuffer)["pass.json"].toString("utf8")
      ) as typeof initialPass;
      expect(updatedPass.serialNumber).toBe(initialPass.serialNumber);
      expect(updatedPass.authenticationToken).toBe(initialPass.authenticationToken);
      expect(updatedPass.barcodes[0]).toMatchObject({
        format: "PKBarcodeFormatQR",
        altText: initialPass.serialNumber,
      });
      expect(
        db.loyalty_card_tokens.some(
          (t) =>
            t.token_hash === sha256Hex(updatedPass.barcodes[0].message) &&
            t.status === "ACTIVE"
        )
      ).toBe(true);
      const balanceField = updatedPass.storeCard.primaryFields.find((f) => f.key === "balance");
      expect(balanceField?.value).toBe(75);
      expect(balanceField?.changeMessage).toContain("%@");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps Device B eligible for retry after Device A downloads the pass, re-evaluates on token rotation, prevents monotonic regression, and blocks writes on expired leases", async () => {
    const env = {
      NODE_ENV: "test",
      PULSO_OPERATOR_SESSION_SECRET: "test-secret-devices",
      APPLE_WALLET_TEAM_ID: "TESTTEAM01",
      APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
      APPLE_WALLET_SIGNER_CERT_P12_BASE64: certs.p12Base64,
      APPLE_WALLET_SIGNER_CERT_PASSWORD: certs.p12Password,
      APPLE_WALLET_WWDR_CERT_PEM_BASE64: certs.wwdrPemBase64,
      APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard.appca.app/api/wallet/apple/v1",
      APPLE_WALLET_APNS_ENABLED: "true",
      APPLE_WALLET_APNS_ENVIRONMENT: "test",
    };

    // A. Two devices partial result: A succeeds & downloads pass, B retries without re-pushing A
    {
      const db = new AdditiveAppleQueueTestDb();
      const adminClient = db.createAdminClient();
      const { businessId, accountId } = seedFixtures(db);
      const issued = await issueAppleWalletPass({
        adminClient,
        businessId,
        loyaltyAccountId: accountId,
        qrCardToken: "opaque_multi_dev_v2_qr_001",
        env,
      });
      const authToken = (
        JSON.parse(readPkpassZip(issued.pkpassBuffer)["pass.json"].toString("utf8")) as {
          authenticationToken: string;
        }
      ).authenticationToken;
      const passId = String(db.wallet_passes[0].id);
      const tokA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const tokB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

      db.wallet_device_registrations.push(
        {
          id: randomUUID(),
          business_id: businessId,
          wallet_pass_id: passId,
          device_library_identifier: "dev-A",
          push_token: tokA,
          updated_at: db.nowIso,
          last_apns_accepted_version: 1,
        },
        {
          id: randomUUID(),
          business_id: businessId,
          wallet_pass_id: passId,
          device_library_identifier: "dev-B",
          push_token: tokB,
          updated_at: db.nowIso,
          last_apns_accepted_version: 1,
        }
      );
      db.commitConfirmedEarn({
        businessId,
        loyaltyAccountId: accountId,
        delta: 25,
        idempotencyKey: "earn-2-devices-v2",
      });

      let failB = true;
      const pushed: string[] = [];
      const transport = vi.fn<ApnsTransportFn>().mockImplementation(async ({ pushToken }) => {
        pushed.push(pushToken);
        if (pushToken === tokA) return { statusCode: 200, apnsId: "ok-A", rawBody: "" };
        return failB
          ? { statusCode: 503, apnsId: null, rawBody: JSON.stringify({ reason: "ServiceUnavailable" }) }
          : { statusCode: 200, apnsId: "ok-B", rawBody: "" };
      });

      const r1 = await processAppleWalletPushBatch({
        adminClient,
        env,
        apnsTransport: transport,
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(r1.retried).toBe(1);
      // Device A downloads updated pass before retry
      await buildLatestAppleWalletPass({
        adminClient,
        walletPassId: passId,
        businessId,
        loyaltyAccountId: accountId,
        authenticationToken: authToken,
        env,
      });
      expect(db.wallet_passes[0].last_synced_version).toBe(2);

      failB = false;
      pushed.length = 0;
      db.nowMs += 60_000;
      const r2 = await processAppleWalletPushBatch({
        adminClient,
        env,
        apnsTransport: transport,
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(pushed).toEqual([tokB]);
      expect(r2.completed).toBe(1);
      expect(db.wallet_device_registrations[1].last_apns_accepted_version).toBe(2);
    }

    // B. Token rotation during APNs send -> conditional write affects 0 rows -> re-evaluates -> retries new token
    {
      const db = new AdditiveAppleQueueTestDb();
      const adminClient = db.createAdminClient();
      const { businessId, accountId } = seedFixtures(db);
      const passId = randomUUID();
      const oldTok = "1111222233334444555566667777888811112222333344445555666677778888";
      const newTok = "9999888877776666555544443333222299998888777766665555444433332222";
      db.wallet_passes.push({
        id: passId,
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "APPLE",
        external_identifier: "pass.appca.loyalty",
        serial_number: `PULSO-${accountId.slice(0, 12).toUpperCase()}`,
        last_synced_version: 1,
        status: "ACTIVE",
      });
      db.wallet_device_registrations.push({
        id: randomUUID(),
        business_id: businessId,
        wallet_pass_id: passId,
        device_library_identifier: "dev-rot",
        push_token: oldTok,
        updated_at: db.nowIso,
        last_apns_accepted_version: 1,
      });
      db.commitConfirmedEarn({
        businessId,
        loyaltyAccountId: accountId,
        delta: 25,
        idempotencyKey: "earn-rot-v2",
      });

      const pushed: string[] = [];
      const transport = vi.fn<ApnsTransportFn>().mockImplementation(async ({ pushToken }) => {
        pushed.push(pushToken);
        if (pushToken === oldTok) {
          db.wallet_device_registrations[0].push_token = newTok;
          db.wallet_device_registrations[0].updated_at = new Date(db.nowMs + 1000).toISOString();
          db.wallet_device_registrations[0].last_apns_accepted_version = 0;
        }
        return { statusCode: 200, apnsId: "ok-rot", rawBody: "" };
      });

      const r1 = await processAppleWalletPushBatch({
        adminClient,
        env,
        apnsTransport: transport,
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(r1.completed).toBe(0);
      expect(r1.retried).toBe(1);

      db.nowMs += 60_000;
      const r2 = await processAppleWalletPushBatch({
        adminClient,
        env,
        apnsTransport: transport,
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(pushed).toEqual([oldTok, newTok]);
      expect(r2.completed).toBe(1);
      expect(db.wallet_device_registrations[0].last_apns_accepted_version).toBe(2);
    }

    // C. Expired lease before persisting results -> ZERO writes to wallet_device_registrations
    {
      const db = new AdditiveAppleQueueTestDb();
      const adminClient = db.createAdminClient();
      const { businessId, accountId } = seedFixtures(db);
      const passId = randomUUID();
      db.wallet_passes.push({
        id: passId,
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "APPLE",
        external_identifier: "pass.appca.loyalty",
        serial_number: `PULSO-${accountId.slice(0, 12).toUpperCase()}`,
        last_synced_version: 1,
        status: "ACTIVE",
      });
      db.wallet_device_registrations.push({
        id: randomUUID(),
        business_id: businessId,
        wallet_pass_id: passId,
        device_library_identifier: "dev-lease-exp",
        push_token: "abababababababababababababababababababababababababababababababab",
        updated_at: db.nowIso,
        last_apns_accepted_version: 1,
      });
      db.commitConfirmedEarn({
        businessId,
        loyaltyAccountId: accountId,
        delta: 25,
        idempotencyKey: "earn-lease-exp-v2",
      });

      const summary = await processAppleWalletPushBatch({
        adminClient,
        lockSeconds: 30,
        leaseToken: "worker-1",
        env,
        apnsTransport: vi.fn<ApnsTransportFn>().mockImplementation(async () => {
          db.nowMs += 35_000;
          await adminClient.database.rpc("rpc_claim_apple_wallet_push_jobs", {
            p_batch_size: 10,
            p_lock_seconds: 60,
            p_lease_token: "worker-2",
          });
          return { statusCode: 200, apnsId: "late-ok", rawBody: "" };
        }),
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });

      expect(summary.leaseLost).toBe(1);
      expect(summary.completed).toBe(0);
      expect(db.wallet_device_registrations[0].last_apns_accepted_version).toBe(1);
      expect(db.apple_wallet_push_jobs[0].lease_token).toBe("worker-2");
    }

    // D. Monotonic acceptance version never regresses (3 -> 2 blocked)
    {
      const db = new AdditiveAppleQueueTestDb();
      const adminClient = db.createAdminClient();
      const { businessId, accountId } = seedFixtures(db);
      const passId = randomUUID();
      db.wallet_passes.push({
        id: passId,
        business_id: businessId,
        loyalty_account_id: accountId,
        platform: "APPLE",
        external_identifier: "pass.appca.loyalty",
        serial_number: `PULSO-${accountId.slice(0, 12).toUpperCase()}`,
        last_synced_version: 1,
        status: "ACTIVE",
      });
      db.wallet_device_registrations.push({
        id: randomUUID(),
        business_id: businessId,
        wallet_pass_id: passId,
        device_library_identifier: "dev-mono",
        push_token: "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd",
        updated_at: db.nowIso,
        last_apns_accepted_version: 1,
      });
      db.loyalty_accounts[0].balance_version = 2;

      await syncAccountWallets({
        adminClient,
        businessId,
        loyaltyAccountId: accountId,
        eventBalanceVersion: 2,
        platforms: ["APPLE"],
        env,
        apnsTransport: vi.fn<ApnsTransportFn>().mockImplementation(async () => {
          db.wallet_device_registrations[0].last_apns_accepted_version = 3;
          return { statusCode: 200, apnsId: "late-v2", rawBody: "" };
        }),
        apnsMaxAttempts: 1,
        apnsRetryBaseDelayMs: 0,
        now: () => db.nowMs,
      });
      expect(db.wallet_device_registrations[0].last_apns_accepted_version).toBe(3);
    }
  });

  it("enforces host restriction, X.509 Pass Type ID validation, strict 410 timestamps, and verifies 0016 is strictly additive", async () => {
    // 1. Migration 0016 is strictly additive (does NOT drop/alter/replace existing outbox RPCs)
    const sql0016 = fs.readFileSync(
      path.join(process.cwd(), "docs", "migrations", "0016_apple_wallet_push_queue.sql"),
      "utf8"
    );
    expect(sql0016).toContain("CREATE TABLE IF NOT EXISTS public.apple_wallet_push_jobs");
    expect(sql0016).toContain("trg_outbox_enqueue_apple_wallet_push");
    expect(sql0016).toContain("rpc_claim_apple_wallet_push_jobs");
    expect(sql0016).toContain("rpc_renew_apple_wallet_push_lease");
    expect(sql0016).toContain("rpc_complete_apple_wallet_push_job");
    expect(sql0016).toContain("rpc_fail_apple_wallet_push_job");
    expect(sql0016).not.toMatch(/DROP\s+FUNCTION[^;]*rpc_claim_outbox_events/i);
    expect(sql0016).not.toMatch(/CREATE(\s+OR\s+REPLACE)?\s+FUNCTION[^;]*rpc_claim_outbox_events/i);
    expect(sql0016).not.toMatch(/CREATE(\s+OR\s+REPLACE)?\s+FUNCTION[^;]*rpc_complete_outbox_event/i);
    expect(sql0016).not.toMatch(/CREATE(\s+OR\s+REPLACE)?\s+FUNCTION[^;]*rpc_fail_outbox_event/i);
    expect(sql0016).not.toMatch(/ALTER\s+TABLE[^;]*outbox_events/i);

    // 2. Deployed hosts restricted to api.push.apple.com + DISABLED vs INVALID_CONFIGURATION
    expect(
      getAppleApnsReadiness({
        NODE_ENV: "production",
        APPLE_WALLET_APNS_ENABLED: "false",
        APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
      }).status
    ).toBe("DISABLED");

    expect(
      getAppleApnsReadiness({
        NODE_ENV: "production",
        APPLE_WALLET_APNS_ENABLED: "true",
        APPLE_WALLET_APNS_ENVIRONMENT: "staging",
        APPLE_WALLET_APNS_HOST: "https://evil.example.com",
        APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
        APPLE_WALLET_SIGNER_CERT_P12_BASE64: certs.p12Base64,
        APPLE_WALLET_SIGNER_CERT_PASSWORD: certs.p12Password,
      }).status
    ).toBe("INVALID_CONFIGURATION");

    // 3. X.509 Pass Type ID mismatch rejected before contacting APNs
    const mismatchCfg = getAppleApnsConfig({
      NODE_ENV: "test",
      APPLE_WALLET_APNS_ENABLED: "true",
      APPLE_WALLET_APNS_ENVIRONMENT: "test",
      APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
      APPLE_WALLET_SIGNER_CERT_P12_BASE64: certs.otherTopicP12Base64,
      APPLE_WALLET_SIGNER_CERT_PASSWORD: certs.p12Password,
    });
    const validation = await validateApnsCredentialForPassTypeId(mismatchCfg!);
    expect(validation.valid).toBe(false);

    // 4. 410 without valid timestamp & DeviceTokenNotForTopic never delete
    expect(shouldDeleteRegistrationForApns410(null, "2026-12-29T12:00:00.000Z")).toBe(false);
    expect(
      classifyApnsResponse({
        statusCode: 400,
        rawBody: JSON.stringify({ reason: "DeviceTokenNotForTopic" }),
      })
    ).toMatchObject({ kind: "CONFIGURATION_ERROR", shouldDeleteRegistration: false });

    // 5. Bounded retries + P12 extraction + changeMessage %@
    const validCfg = getAppleApnsConfig({
      NODE_ENV: "test",
      APPLE_WALLET_APNS_ENABLED: "true",
      APPLE_WALLET_APNS_ENVIRONMENT: "test",
      APPLE_WALLET_PASS_TYPE_ID: "pass.appca.loyalty",
      APPLE_WALLET_SIGNER_CERT_P12_BASE64: certs.p12Base64,
      APPLE_WALLET_SIGNER_CERT_PASSWORD: certs.p12Password,
    });
    const batch = await sendApplePassUpdatePushes({
      config: validCfg!,
      registrations: [
        {
          id: "r1",
          deviceLibraryIdentifier: "d1",
          pushToken: "deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567",
        },
      ],
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      transport: vi
        .fn<ApnsTransportFn>()
        .mockResolvedValueOnce({ statusCode: 503, apnsId: null, rawBody: "" })
        .mockResolvedValueOnce({ statusCode: 200, apnsId: "ok", rawBody: "" }),
    });
    expect(batch.apnsAcceptedCount).toBe(1);

    const pem = await extractP12CertAndKeyPem({
      signerCertP12Buffer: Buffer.from(certs.p12Base64, "base64"),
      signerCertPassword: certs.p12Password,
    });
    expect(pem.certPem).toContain("-----BEGIN CERTIFICATE-----");

    const ctx: WalletPassRenderContext = {
      businessId: "b1",
      businessName: "Appca",
      programId: "p1",
      programName: "Club",
      programType: "POINTS",
      loyaltyAccountId: "a1",
      customerId: "c1",
      customerName: "Ana",
      balance: 75,
      balanceVersion: 2,
      targetValue: 200,
      rewardName: "Café",
      currency: "MXN",
      qrCardToken: "opaque_qr_xyz",
      serialNumber: "PULSO-A1",
      design: {
        backgroundColor: "#111827",
        foregroundColor: "#FFFFFF",
        labelColor: "#CBD5E1",
        logoUrl: null,
        stripImageUrl: null,
        iconUrl: null,
      },
      active: true,
    };
    for (const programType of ["POINTS", "VISITS", "CASHBACK"] as const) {
      const pass = buildApplePassJson({
        context: { ...ctx, programType },
        passTypeIdentifier: "pass.appca.loyalty",
        teamIdentifier: "TESTTEAM01",
        webServiceUrl: "https://dashboard.appca.app/api/wallet/apple/v1",
        authenticationToken: "auth-tok-1234567890",
      }) as { storeCard: { primaryFields: Array<{ key: string; changeMessage?: string }> } };
      expect(
        pass.storeCard.primaryFields.find((f) => f.key === "balance")?.changeMessage
      ).toContain("%@");
    }
  });
});
