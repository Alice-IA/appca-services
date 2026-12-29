import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { PNG } from "pngjs";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildCreateProgramPayloadFromDraft,
  mapProgramRowToCardDraft,
} from "@/lib/api/card-program-mapper";
import { createDefaultCardDraft } from "@/lib/card-builder-types";
import { enrollCustomerInProgram } from "@/lib/features/loyalty/enrollment-service";
import { resolvePublishedWelcomeBonus } from "@/lib/features/loyalty/rules-calculator";
import {
  buildPassKitManifest,
  extractPublicHttpsOriginFromRequest,
  isValidPngBuffer,
  resolveAppleWebServiceUrl,
  signAndPackageApplePass,
} from "@/lib/features/wallet/apple-wallet";
import { generateAddToGoogleWalletLink } from "@/lib/features/wallet/google-wallet";
import { readPkpassZip } from "@/lib/features/wallet/pkpass-zip";
import {
  buildLatestAppleWalletPass,
  issueAppleWalletPass,
  loadPassRenderContext,
} from "@/lib/features/wallet/wallet-sync-service";
import { sha256Hex } from "@/lib/security/pin";
import { createLoyaltyProgramSchema } from "@/lib/validation/loyalty-schemas";

interface SyntheticCertFixture {
  tmpDir: string;
  env: Record<string, string>;
}

function createSyntheticOpenSslFixture(): SyntheticCertFixture {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "appca-design-bonus-"));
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

/**
 * In-memory relational simulator faithful to PostgreSQL migrations 0002–0008
 * (including unique constraints on customers, loyalty_accounts, employees,
 * commercial_operations.idempotency_key, and atomic rpc_loyalty_adjust).
 */
class InMemoryLoyaltyDb {
  businesses: Array<Record<string, unknown>> = [];
  branches: Array<Record<string, unknown>> = [];
  employees: Array<Record<string, unknown>> = [];
  loyalty_programs: Array<Record<string, unknown>> = [];
  loyalty_program_versions: Array<Record<string, unknown>> = [];
  loyalty_program_branches: Array<Record<string, unknown>> = [];
  card_designs: Array<Record<string, unknown>> = [];
  rewards: Array<Record<string, unknown>> = [];
  customers: Array<Record<string, unknown>> = [];
  loyalty_accounts: Array<Record<string, unknown>> = [];
  loyalty_card_tokens: Array<Record<string, unknown>> = [];
  customer_consents: Array<Record<string, unknown>> = [];
  commercial_operations: Array<Record<string, unknown>> = [];
  loyalty_ledger: Array<Record<string, unknown>> = [];
  wallet_passes: Array<Record<string, unknown>> = [];
  audit_logs: Array<Record<string, unknown>> = [];
  outbox_events: Array<Record<string, unknown>> = [];
  enableAtomicEnrollRpc = false;
  failNextAdjustCount = 0;
  failNextCreditMarkCount = 0;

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

    const makeQueryBuilder = (tableName: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let orderSpec: { col: string; ascending: boolean } | null = null;
      let limitCount: number | null = null;

      const execSelect = () => {
        let rows = getTable(tableName).filter((r) => filters.every((fn) => fn(r)));
        if (orderSpec) {
          const { col, ascending } = orderSpec;
          rows = [...rows].sort((a, b) => {
            const av = a[col];
            const bv = b[col];
            if (av === bv) return 0;
            const cmp = String(av ?? "") < String(bv ?? "") ? -1 : 1;
            return ascending ? cmp : -cmp;
          });
        }
        if (limitCount !== null) {
          rows = rows.slice(0, limitCount);
        }
        return rows.map((r) => hydrateRow(tableName, r));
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
        is: (col: string, val: unknown) => {
          filters.push((r) => (r[col] ?? null) === val);
          return builder;
        },
        order: (col: string, opts?: { ascending?: boolean }) => {
          orderSpec = { col, ascending: opts?.ascending ?? true };
          return builder;
        },
        limit: (n: number) => {
          limitCount = n;
          return builder;
        },
        maybeSingle: async () => {
          const rows = execSelect();
          return { data: rows[0] ?? null, error: null };
        },
        single: async () => {
          const rows = execSelect();
          if (!rows[0]) {
            return { data: null, error: { code: "PGRST116", message: "Row not found" } };
          }
          return { data: rows[0], error: null };
        },
        insert: (rowsToInsert: Array<Record<string, unknown>>) => {
          const table = getTable(tableName);
          const inserted: Array<Record<string, unknown>> = [];
          let insertErr: { code: string; message: string } | null = null;

          for (const raw of rowsToInsert) {
            const nowIso = new Date().toISOString();
            const record: Record<string, unknown> = {
              id: randomUUID(),
              created_at: nowIso,
              updated_at: nowIso,
              ...raw,
            };

            if (tableName === "customers") {
              const emailNorm =
                typeof record.email === "string" && record.email.trim()
                  ? record.email.trim().toLowerCase()
                  : null;
              record.email_normalized = emailNorm;
              const dupEmail =
                emailNorm &&
                table.some(
                  (c) =>
                    c.business_id === record.business_id &&
                    c.email_normalized === emailNorm &&
                    c.status !== "DELETED"
                );
              const dupPhone =
                record.phone_e164 &&
                table.some(
                  (c) =>
                    c.business_id === record.business_id &&
                    c.phone_e164 === record.phone_e164 &&
                    c.status !== "DELETED"
                );
              if (dupEmail || dupPhone) {
                insertErr = { code: "23505", message: "duplicate key on customers" };
                break;
              }
            }

            if (tableName === "loyalty_accounts") {
              const dupAcc = table.some(
                (a) =>
                  a.business_id === record.business_id &&
                  a.customer_id === record.customer_id &&
                  a.program_id === record.program_id
              );
              if (dupAcc) {
                insertErr = {
                  code: "23505",
                  message: "duplicate key on uq_loyalty_accounts_customer_program",
                };
                break;
              }
              record.enrolled_at = record.enrolled_at ?? nowIso;
            }

            if (tableName === "employees") {
              const uname =
                typeof record.username === "string"
                  ? record.username.toLowerCase()
                  : null;
              if (
                uname &&
                table.some(
                  (e) =>
                    e.business_id === record.business_id &&
                    typeof e.username === "string" &&
                    e.username.toLowerCase() === uname
                )
              ) {
                insertErr = {
                  code: "23505",
                  message: "duplicate key on uq_employees_business_username",
                };
                break;
              }
            }

            if (tableName === "wallet_passes") {
              const dupPass = table.some(
                (wp) =>
                  wp.loyalty_account_id === record.loyalty_account_id &&
                  wp.platform === record.platform
              );
              if (dupPass) {
                insertErr = {
                  code: "23505",
                  message: "duplicate key on uq_wallet_passes_account_platform",
                };
                break;
              }
            }

            table.push(record);
            inserted.push({ ...record });
          }

          const resultObj = {
            data: insertErr ? null : inserted,
            error: insertErr,
            select: () => ({
              single: async () =>
                insertErr
                  ? { data: null, error: insertErr }
                  : { data: inserted[0] ?? null, error: null },
            }),
            then: (
              resolve: (val: { data: unknown; error: unknown }) => void,
              reject?: (err: unknown) => void
            ) =>
              Promise.resolve({
                data: insertErr ? null : inserted,
                error: insertErr,
              }).then(resolve, reject),
          };
          return resultObj;
        },
        update: (patch: Record<string, unknown>) => {
          const updateFilters: Array<(r: Record<string, unknown>) => boolean> = [];
          const applyUpdate = () => {
            const table = getTable(tableName);
            const updated: Array<Record<string, unknown>> = [];
            for (let i = 0; i < table.length; i += 1) {
              if (updateFilters.every((fn) => fn(table[i]))) {
                table[i] = {
                  ...table[i],
                  ...patch,
                  updated_at: new Date().toISOString(),
                };
                updated.push({ ...table[i] });
              }
            }
            return updated;
          };

          const updateBuilder = {
            eq: (col: string, val: unknown) => {
              updateFilters.push((r) => r[col] === val);
              return updateBuilder;
            },
            select: () => ({
              single: async () => {
                if (
                  tableName === "loyalty_accounts" &&
                  patch.welcome_bonus_status === "CREDITED" &&
                  this.failNextCreditMarkCount > 0
                ) {
                  this.failNextCreditMarkCount -= 1;
                  return {
                    data: null,
                    error: {
                      code: "08006",
                      message: "Simulated connection drop while marking CREDITED",
                    },
                  };
                }
                const updated = applyUpdate();
                return updated[0]
                  ? { data: updated[0], error: null }
                  : { data: null, error: { message: "Row not found" } };
              },
            }),
            then: (
              resolve: (val: { data: unknown; error: null }) => void,
              reject?: (err: unknown) => void
            ) =>
              Promise.resolve({ data: applyUpdate(), error: null }).then(
                resolve,
                reject
              ),
          };
          return updateBuilder;
        },
        upsert: async (rowsToUpsert: Array<Record<string, unknown>>) => {
          const table = getTable(tableName);
          for (const row of rowsToUpsert) {
            const idx = table.findIndex(
              (existing) =>
                existing.business_id === row.business_id &&
                existing.customer_id === row.customer_id &&
                existing.channel === row.channel &&
                existing.purpose === row.purpose
            );
            if (idx >= 0) {
              table[idx] = { ...table[idx], ...row };
            } else {
              table.push({ id: randomUUID(), ...row });
            }
          }
          return { data: rowsToUpsert, error: null };
        },
      };

      return builder;
    };

    const rpc = async (
      name: string,
      args: Record<string, unknown>
    ): Promise<{ data: unknown; error: unknown }> => {
      if (name === "rpc_enroll_account_with_welcome_bonus") {
        if (!this.enableAtomicEnrollRpc) {
          return {
            data: null,
            error: {
              code: "PGRST202",
              message:
                "Could not find the function public.rpc_enroll_account_with_welcome_bonus",
            },
          };
        }

        // Snapshot tables so any error rolls back the entire single SQL transaction
        const snapshot = {
          loyalty_accounts: this.loyalty_accounts.map((r) => ({ ...r })),
          commercial_operations: this.commercial_operations.map((r) => ({ ...r })),
          loyalty_ledger: this.loyalty_ledger.map((r) => ({ ...r })),
          audit_logs: this.audit_logs.map((r) => ({ ...r })),
          outbox_events: this.outbox_events.map((r) => ({ ...r })),
        };
        const rollback = () => {
          this.loyalty_accounts = snapshot.loyalty_accounts;
          this.commercial_operations = snapshot.commercial_operations;
          this.loyalty_ledger = snapshot.loyalty_ledger;
          this.audit_logs = snapshot.audit_logs;
          this.outbox_events = snapshot.outbox_events;
        };

        const businessId = String(args.p_business_id);
        const customerId = String(args.p_customer_id);
        const programId = String(args.p_program_id);
        const branchId = args.p_branch_id ? String(args.p_branch_id) : null;
        const employeeId = args.p_employee_id ? String(args.p_employee_id) : null;
        const programVersionId = args.p_program_version_id
          ? String(args.p_program_version_id)
          : null;
        const welcomeBonus = Number(args.p_welcome_bonus ?? 0);
        const reason = String(args.p_reason ?? "Bono de bienvenida por inscripción");
        const correlationId = String(args.p_correlation_id ?? randomUUID());

        let acc = this.loyalty_accounts.find(
          (a) =>
            a.business_id === businessId &&
            a.customer_id === customerId &&
            a.program_id === programId
        );
        let created = false;
        if (!acc) {
          const nowIso = new Date().toISOString();
          acc = {
            id: randomUUID(),
            business_id: businessId,
            customer_id: customerId,
            program_id: programId,
            status: "ACTIVE",
            balance: 0,
            lifetime_earned: 0,
            lifetime_redeemed: 0,
            balance_version: 0,
            welcome_bonus_status: welcomeBonus > 0 ? "PENDING" : "NOT_APPLICABLE",
            welcome_bonus_amount: welcomeBonus > 0 ? welcomeBonus : 0,
            welcome_bonus_program_version_id: welcomeBonus > 0 ? programVersionId : null,
            enrolled_at: nowIso,
            created_at: nowIso,
            updated_at: nowIso,
          };
          this.loyalty_accounts.push(acc);
          created = true;
        }

        let welcomeBonusApplied = false;
        if (
          acc.welcome_bonus_status === "PENDING" &&
          Number(acc.welcome_bonus_amount ?? 0) > 0
        ) {
          const pendingAmount = Number(acc.welcome_bonus_amount);
          const idempotencyKey = `welcome-bonus:${String(acc.id)}`;
          const fingerprint = sha256Hex(
            `welcome-bonus:${businessId}:${String(acc.id)}:${programId}:${String(
              acc.welcome_bonus_program_version_id ?? ""
            )}:${pendingAmount}`
          );

          const adj = await rpc("rpc_loyalty_adjust", {
            p_business_id: businessId,
            p_actor_user_id: null,
            p_branch_id: branchId,
            p_employee_id: employeeId,
            p_loyalty_account_id: acc.id,
            p_delta_amount: pendingAmount,
            p_reason: reason,
            p_idempotency_key: idempotencyKey,
            p_request_fingerprint: fingerprint,
            p_correlation_id: correlationId,
          });

          if (adj.error) {
            rollback();
            return { data: null, error: adj.error };
          }

          const accIdx = this.loyalty_accounts.findIndex((a) => a.id === acc!.id);
          this.loyalty_accounts[accIdx] = {
            ...this.loyalty_accounts[accIdx],
            welcome_bonus_status: "CREDITED",
          };
          acc = this.loyalty_accounts[accIdx];
          welcomeBonusApplied = !Boolean(
            (adj.data as { idempotentReplay?: boolean } | null)?.idempotentReplay
          );
        }

        return {
          data: {
            alreadyEnrolled: !created,
            welcomeBonusApplied,
            account: { ...acc },
          },
          error: null,
        };
      }

      if (name !== "rpc_loyalty_adjust") {
        throw new Error(`Unexpected RPC in mock DB: ${name}`);
      }

      if (this.failNextAdjustCount > 0) {
        this.failNextAdjustCount -= 1;
        return {
          data: null,
          error: {
            code: "08006",
            message: "Simulated transient failure during rpc_loyalty_adjust",
          },
        };
      }

      const businessId = String(args.p_business_id);
      const branchId = String(args.p_branch_id);
      const employeeId = String(args.p_employee_id);
      const accountId = String(args.p_loyalty_account_id);
      const delta = Number(args.p_delta_amount);
      const reason = String(args.p_reason ?? "");
      const idempotencyKey = String(args.p_idempotency_key);
      const fingerprint = String(args.p_request_fingerprint);
      const correlationId = String(args.p_correlation_id ?? randomUUID());

      if (!Number.isInteger(delta) || delta === 0) {
        return { data: null, error: { code: "22023", message: "Delta must be non-zero" } };
      }

      // Enforce FK constraints on branch & employee just like PostgreSQL 0004
      if (!this.branches.some((b) => b.business_id === businessId && b.id === branchId)) {
        return { data: null, error: { code: "23503", message: "fk_commercial_operations_branch" } };
      }
      if (!this.employees.some((e) => e.business_id === businessId && e.id === employeeId)) {
        return { data: null, error: { code: "23503", message: "fk_commercial_operations_employee" } };
      }

      // Idempotency check matching rpc_loyalty_adjust in 0008_loyalty_engine_rpcs.sql
      const existingOp = this.commercial_operations.find(
        (op) => op.business_id === businessId && op.idempotency_key === idempotencyKey
      );
      if (existingOp) {
        if (existingOp.request_fingerprint !== fingerprint) {
          return {
            data: null,
            error: { code: "40001", message: "Idempotency fingerprint mismatch" },
          };
        }
        return {
          data: { idempotentReplay: true, operation: existingOp },
          error: null,
        };
      }

      const accIdx = this.loyalty_accounts.findIndex(
        (a) => a.business_id === businessId && a.id === accountId
      );
      if (accIdx < 0) {
        return { data: null, error: { code: "P0002", message: "Account not found" } };
      }

      const acc = this.loyalty_accounts[accIdx];
      const balanceBefore = Number(acc.balance ?? 0);
      const newBalance = balanceBefore + delta;
      if (newBalance < 0) {
        return { data: null, error: { code: "22023", message: "Negative balance" } };
      }

      const prog = this.loyalty_programs.find(
        (p) => p.business_id === businessId && p.id === acc.program_id
      );
      const activeVersion = this.loyalty_program_versions.find(
        (v) =>
          v.business_id === businessId &&
          v.program_id === acc.program_id &&
          v.effective_until == null
      );
      if (!prog || !activeVersion) {
        return { data: null, error: { code: "P0002", message: "Program/version missing" } };
      }

      const unitType =
        prog.type === "VISITS"
          ? "VISITS"
          : prog.type === "POINTS"
            ? "POINTS"
            : "CASHBACK_MINOR";

      const nowIso = new Date().toISOString();
      const op = {
        id: randomUUID(),
        business_id: businessId,
        branch_id: branchId,
        employee_id: employeeId,
        customer_id: acc.customer_id,
        loyalty_account_id: acc.id,
        program_id: prog.id,
        program_version_id: activeVersion.id,
        operation_type: "ADJUSTMENT",
        purchase_amount_minor: null,
        currency: "MXN",
        idempotency_key: idempotencyKey,
        request_fingerprint: fingerprint,
        status: "COMPLETED",
        reason: reason.trim(),
        correlation_id: correlationId,
        occurred_at: nowIso,
        created_at: nowIso,
      };
      this.commercial_operations.push(op);

      this.loyalty_ledger.push({
        id: randomUUID(),
        business_id: businessId,
        loyalty_account_id: acc.id,
        commercial_operation_id: op.id,
        program_version_id: activeVersion.id,
        movement_type: "ADJUSTMENT",
        unit_type: unitType,
        amount: delta,
        balance_before: balanceBefore,
        balance_after: newBalance,
        created_at: nowIso,
      });

      const newVersion = Number(acc.balance_version ?? 0) + 1;
      const updatedAcc = {
        ...acc,
        balance: newBalance,
        lifetime_earned:
          delta > 0 ? Number(acc.lifetime_earned ?? 0) + delta : Number(acc.lifetime_earned ?? 0),
        balance_version: newVersion,
        updated_at: nowIso,
      };
      this.loyalty_accounts[accIdx] = updatedAcc;

      this.audit_logs.push({
        id: randomUUID(),
        business_id: businessId,
        actor_user_id: args.p_actor_user_id ?? null,
        action: "loyalty.balance_adjusted",
        resource_type: "loyalty_account",
        resource_id: acc.id,
        correlation_id: correlationId,
        metadata: {
          operation_id: op.id,
          delta_amount: delta,
          unit_type: unitType,
          reason: reason.trim(),
        },
        created_at: nowIso,
      });

      this.outbox_events.push({
        id: randomUUID(),
        business_id: businessId,
        event_type: "loyalty.balance.updated",
        aggregate_type: "loyalty_account",
        aggregate_id: acc.id,
        aggregate_version: newVersion,
        correlation_id: correlationId,
        payload: {
          loyalty_account_id: acc.id,
          balance: newBalance,
          balance_version: newVersion,
          unit_type: unitType,
        },
      });

      return {
        data: {
          idempotentReplay: false,
          operation: op,
          account: updatedAcc,
        },
        error: null,
      };
    };

    return {
      database: {
        from: makeQueryBuilder,
        rpc,
      },
    } as unknown as InsForgeClient;
  }
}

async function createSyntheticMerchantAssets() {
  // Merchant square icon (PNG 256x256, solid vivid teal)
  const iconPng = await sharp({
    create: { width: 256, height: 256, channels: 4, background: { r: 16, g: 148, b: 136, alpha: 1 } },
  })
    .png()
    .toBuffer();

  // Merchant horizontal logo (WebP 640x160, solid golden amber)
  const logoWebp = await sharp({
    create: { width: 640, height: 160, channels: 4, background: { r: 234, g: 179, b: 8, alpha: 1 } },
  })
    .webp()
    .toBuffer();

  // Merchant strip banner (JPEG 1200x400, crimson-magenta gradient-like solid color)
  const stripJpeg = await sharp({
    create: { width: 1200, height: 400, channels: 3, background: { r: 159, g: 18, b: 57 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer();

  return { iconPng, logoWebp, stripJpeg };
}

function getPngInfo(buf: Buffer) {
  const png = PNG.sync.read(buf);
  const cx = Math.floor(png.width / 2);
  const cy = Math.floor(png.height / 2);
  const idx = (cy * png.width + cx) * 4;
  return {
    width: png.width,
    height: png.height,
    centerRgba: [png.data[idx], png.data[idx + 1], png.data[idx + 2], png.data[idx + 3]],
  };
}

function seedPointsProgram(
  db: InMemoryLoyaltyDb,
  opts: {
    slug: string;
    welcomePoints?: number;
    logoUrl?: string | null;
    iconUrl?: string | null;
    stripImageUrl?: string | null;
    rewardName?: string;
    rewardGoal?: number;
  }
) {
  const businessId = randomUUID();
  const branchId = randomUUID();
  const programId = randomUUID();
  const versionId = randomUUID();

  db.businesses.push({
    id: businessId,
    name: "Café FonDue",
    currency: "MXN",
    logo_url: null,
  });
  db.branches.push({
    id: branchId,
    business_id: businessId,
    name: "Sucursal Centro",
    status: "ACTIVE",
    created_at: new Date().toISOString(),
  });
  db.loyalty_programs.push({
    id: programId,
    business_id: businessId,
    name: "Club Puntos FonDue",
    description: "Café FonDue",
    type: "POINTS",
    status: "ACTIVE",
    enrollment_slug: opts.slug,
  });
  db.loyalty_program_branches.push({
    business_id: businessId,
    program_id: programId,
    branch_id: branchId,
  });
  db.loyalty_program_versions.push({
    id: versionId,
    business_id: businessId,
    program_id: programId,
    version: 1,
    rules: {
      programType: "POINTS",
      pointsPerUnit: 1,
      currencyUnitMinor: 1000,
      ...(opts.welcomePoints !== undefined ? { welcomePoints: opts.welcomePoints } : {}),
      rounding: "FLOOR",
      minPurchaseMinor: null,
      maxPointsPerOperation: null,
    },
    effective_until: null,
  });
  db.card_designs.push({
    id: randomUUID(),
    business_id: businessId,
    program_id: programId,
    version: 1,
    background_color: "#1B1E2B",
    foreground_color: "#FFFFFF",
    label_color: "#F59F7F",
    logo_url: opts.logoUrl ?? null,
    icon_url: opts.iconUrl ?? null,
    strip_image_url: opts.stripImageUrl ?? null,
    design_config: {
      businessName: "FonDue Bakery",
      terms: "Acumula puntos en cada visita.",
      links: [{ label: "Menú", url: "https://fondue.example.com/menu" }],
      extraSections: [{ title: "Horario", content: "Lun a Dom 8:00 - 21:00" }],
    },
    is_current: true,
  });
  db.rewards.push({
    id: randomUUID(),
    business_id: businessId,
    program_id: programId,
    name: opts.rewardName ?? "Un postre de regalo",
    required_balance: opts.rewardGoal ?? 300,
    status: "ACTIVE",
  });

  return { businessId, branchId, programId, versionId };
}

describe("Apple Wallet Pass Design + Welcome Bonus end-to-end verification", () => {
  let fixture: SyntheticCertFixture;
  let bundledIconBytes: Buffer;
  let bundledLogoBytes: Buffer;

  beforeAll(() => {
    fixture = createSyntheticOpenSslFixture();
    bundledIconBytes = fs.readFileSync(
      path.join(process.cwd(), "public", "wallet", "apple", "icon.png")
    );
    bundledLogoBytes = fs.readFileSync(
      path.join(process.cwd(), "public", "wallet", "apple", "logo.png")
    );
  });

  afterAll(() => {
    if (fixture?.tmpDir) {
      fs.rmSync(fixture.tmpDir, { recursive: true, force: true });
    }
  });

  it("1. Card Builder mapper preserves welcomePoints, welcomeStamps, design assets, and rewards without losing fields", () => {
    const draft = createDefaultCardDraft("puntos", "prog-1");
    draft.cardName = "Puntos FonDue";
    draft.businessName = "FonDue Bakery";
    draft.pointsOnDownload = 50;
    draft.pointsGoal = 300;
    draft.pointsReward = "Un postre de regalo";
    draft.logoHorizontal = "https://cdn.example.com/logo-h.webp";
    draft.logoSquare = "https://cdn.example.com/icon-sq.png";
    draft.mainImage = "https://cdn.example.com/strip-banner.jpg";
    draft.terms = "Válido en todas las sucursales.";

    const payload = buildCreateProgramPayloadFromDraft({
      businessId: "11111111-1111-4111-8111-111111111111",
      branchIds: ["22222222-2222-4222-8222-222222222222"],
      draft,
    });

    // Must validate cleanly against the backend Zod schema (not stripped!)
    const validated = createLoyaltyProgramSchema.parse(payload);
    expect(validated.rules.programType).toBe("POINTS");
    if (validated.rules.programType === "POINTS") {
      expect(validated.rules.welcomePoints).toBe(50);
    }
    expect(validated.design?.logoUrl).toBe("https://cdn.example.com/logo-h.webp");
    expect(validated.design?.iconUrl).toBe("https://cdn.example.com/icon-sq.png");
    expect(validated.design?.stripImageUrl).toBe("https://cdn.example.com/strip-banner.jpg");
    expect(validated.rewards).toEqual([
      { name: "Un postre de regalo", requiredBalance: 300 },
    ]);

    // Round-trip back from DB row into CardDraft preserves all configured fields
    const mappedBack = mapProgramRowToCardDraft({
      id: "prog-1",
      name: validated.name,
      description: validated.description,
      type: "POINTS",
      status: "ACTIVE",
      enrollment_slug: validated.enrollmentSlug,
      loyalty_program_versions: [{ rules: validated.rules, effective_until: null }],
      card_designs: [
        {
          background_color: validated.design?.backgroundColor,
          foreground_color: validated.design?.foregroundColor,
          label_color: validated.design?.labelColor,
          logo_url: validated.design?.logoUrl,
          icon_url: validated.design?.iconUrl,
          strip_image_url: validated.design?.stripImageUrl,
          design_config: validated.design?.designConfig,
          is_current: true,
        },
      ],
      rewards: [{ name: "Un postre de regalo", required_balance: 300, status: "ACTIVE" }],
    });

    expect(mappedBack.pointsOnDownload).toBe(50);
    expect(mappedBack.pointsGoal).toBe(300);
    expect(mappedBack.pointsReward).toBe("Un postre de regalo");
    expect(mappedBack.logoHorizontal).toBe("https://cdn.example.com/logo-h.webp");
    expect(mappedBack.logoSquare).toBe("https://cdn.example.com/icon-sq.png");
    expect(mappedBack.mainImage).toBe("https://cdn.example.com/strip-banner.jpg");
    expect(mappedBack.terms).toBe("Válido en todas las sucursales.");

    // A saved POINTS program with NO welcomePoints rule must map to 0 (never default to 50)
    const mappedWithoutBonus = mapProgramRowToCardDraft({
      id: "prog-no-bonus",
      name: "Sin bono",
      type: "POINTS",
      status: "ACTIVE",
      loyalty_program_versions: [
        {
          rules: {
            programType: "POINTS",
            pointsPerUnit: 1,
            currencyUnitMinor: 1000,
            rounding: "FLOOR",
            minPurchaseMinor: null,
            maxPointsPerOperation: null,
          },
          effective_until: null,
        },
      ],
      card_designs: [],
      rewards: [],
    });
    expect(mappedWithoutBonus.pointsOnDownload).toBe(0);
    expect(resolvePublishedWelcomeBonus("POINTS", { programType: "POINTS" })).toBe(0);
  });

  it("2. First enrollment on a 50-pt welcome-bonus POINTS program records ledger movement, persists balance=50, embeds merchant icon/logo/strip in first signed .pkpass, and keeps Google Wallet intact", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();
    const assets = await createSyntheticMerchantAssets();

    const logoUrl = "https://storage.example.com/fondue/logo-horizontal.webp";
    const iconUrl = "https://storage.example.com/fondue/icon-square.png";
    const stripUrl = "https://storage.example.com/fondue/strip-banner.jpg";

    const { businessId } = seedPointsProgram(db, {
      slug: "fondue-puntos-50",
      welcomePoints: 50,
      logoUrl,
      iconUrl,
      stripImageUrl: stripUrl,
      rewardName: "Un postre de regalo",
      rewardGoal: 300,
    });

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === iconUrl) {
        return new Response(new Uint8Array(assets.iconPng), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      if (url === logoUrl) {
        return new Response(new Uint8Array(assets.logoWebp), {
          status: 200,
          headers: { "Content-Type": "image/webp" },
        });
      }
      if (url === stripUrl) {
        return new Response(new Uint8Array(assets.stripJpeg), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    // Step 1: Real enrollment flow from enrollment QR
    const enrolled = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "fondue-puntos-50",
        fullName: "Ana Sofía López",
        email: "ana@example.com",
        consents: { emailPromotional: true, walletUpdates: true },
      },
    });

    expect(enrolled.alreadyEnrolled).toBe(false);

    // Check 1 (Ledger / Movement history): exactly 1 operation + 1 immutable ledger movement (+50 POINTS)
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.commercial_operations[0]).toMatchObject({
      business_id: businessId,
      loyalty_account_id: enrolled.loyaltyAccount.id,
      operation_type: "ADJUSTMENT",
      status: "COMPLETED",
      idempotency_key: `welcome-bonus:${enrolled.loyaltyAccount.id}`,
    });

    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_ledger[0]).toMatchObject({
      business_id: businessId,
      loyalty_account_id: enrolled.loyaltyAccount.id,
      commercial_operation_id: db.commercial_operations[0].id,
      movement_type: "ADJUSTMENT",
      unit_type: "POINTS",
      amount: 50,
      balance_before: 0,
      balance_after: 50,
    });

    // Check 2 (Persisted balance in DB): loyalty_accounts shows 50 pts & balance_version=1
    expect(enrolled.loyaltyAccount.balance).toBe(50);
    expect(enrolled.loyaltyAccount.lifetime_earned).toBe(50);
    expect(enrolled.loyaltyAccount.balance_version).toBe(1);
    expect(db.loyalty_accounts[0].balance).toBe(50);
    expect(db.loyalty_accounts[0].balance_version).toBe(1);

    // Check 3 (First signed Apple Wallet .pkpass): inspect ZIP, assets, pass.json, manifest & signature
    const issued = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: enrolled.loyaltyAccount.id,
      qrCardToken: enrolled.qrCardToken,
      env: fixture.env,
      fetchImpl: mockFetch,
    });

    const entries = readPkpassZip(issued.pkpassBuffer);
    expect(Object.keys(entries)).toEqual(
      expect.arrayContaining([
        "pass.json",
        "manifest.json",
        "signature",
        "icon.png",
        "icon@2x.png",
        "logo.png",
        "logo@2x.png",
        "strip.png",
        "strip@2x.png",
      ])
    );

    // Inspect PNG assets: must be merchant assets (NOT generic Appca icon/logo) with valid PassKit dimensions
    for (const assetName of [
      "icon.png",
      "icon@2x.png",
      "logo.png",
      "logo@2x.png",
      "strip.png",
      "strip@2x.png",
    ]) {
      expect(isValidPngBuffer(entries[assetName]), `${assetName} must be valid PNG`).toBe(true);
    }

    expect(entries["icon.png"].equals(bundledIconBytes)).toBe(false);
    expect(entries["logo.png"].equals(bundledLogoBytes)).toBe(false);

    const icon1x = getPngInfo(entries["icon.png"]);
    const icon2x = getPngInfo(entries["icon@2x.png"]);
    expect([icon1x.width, icon1x.height]).toEqual([29, 29]);
    expect([icon2x.width, icon2x.height]).toEqual([58, 58]);
    // Teal merchant icon color (16, 148, 136)
    expect(icon1x.centerRgba[0]).toBeLessThan(30);
    expect(icon1x.centerRgba[1]).toBeGreaterThan(130);

    const logo1x = getPngInfo(entries["logo.png"]);
    const logo2x = getPngInfo(entries["logo@2x.png"]);
    expect(logo1x.width).toBeLessThanOrEqual(160);
    expect(logo1x.height).toBeLessThanOrEqual(50);
    expect(logo2x.width).toBeLessThanOrEqual(320);
    expect(logo2x.height).toBeLessThanOrEqual(100);
    // Golden amber merchant logo converted from WebP
    expect(logo1x.centerRgba[0]).toBeGreaterThan(210);
    expect(logo1x.centerRgba[1]).toBeGreaterThan(150);

    const strip1x = getPngInfo(entries["strip.png"]);
    const strip2x = getPngInfo(entries["strip@2x.png"]);
    expect([strip1x.width, strip1x.height]).toEqual([375, 123]);
    expect([strip2x.width, strip2x.height]).toEqual([750, 246]);
    // Crimson merchant strip converted from JPEG
    expect(strip1x.centerRgba[0]).toBeGreaterThan(140);
    expect(strip1x.centerRgba[1]).toBeLessThan(40);

    // Inspect pass.json: balance=50 in headerFields (clean strip!), reward progress, functional QR
    const passJson = JSON.parse(entries["pass.json"].toString("utf8")) as {
      organizationName: string;
      description: string;
      logoText?: string;
      backgroundColor: string;
      foregroundColor: string;
      labelColor: string;
      authenticationToken: string;
      barcodes: Array<{ format: string; message: string }>;
      storeCard: {
        headerFields?: Array<{ key: string; label: string; value: unknown }>;
        primaryFields: Array<{ key: string; label: string; value: unknown }>;
        secondaryFields: Array<{ key: string; label: string; value: unknown }>;
        backFields: Array<{ key: string; label: string; value: unknown }>;
      };
    };

    expect(passJson.organizationName).toBe("FonDue Bakery");
    expect(passJson.description).toBe("Club Puntos FonDue");
    expect(passJson.logoText).toBeUndefined(); // Horizontal logo loaded -> no duplicate text
    expect(passJson.backgroundColor).toBe("rgb(27, 30, 43)");
    expect(passJson.foregroundColor).toBe("rgb(255, 255, 255)");
    expect(passJson.labelColor).toBe("rgb(245, 159, 127)");

    expect(passJson.storeCard.headerFields).toHaveLength(1);
    expect(passJson.storeCard.headerFields?.[0]).toMatchObject({
      key: "balance",
      label: "PUNTOS",
      value: 50,
    });
    expect(passJson.storeCard.primaryFields).toEqual([]);
    expect(passJson.storeCard.secondaryFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "reward",
          label: "FALTAN 250 PTS",
          value: "Un postre de regalo",
        }),
        expect.objectContaining({
          key: "customer",
          label: "TITULAR",
          value: "Ana Sofía López",
        }),
      ])
    );
    expect(passJson.storeCard.backFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "reward_back", value: "Un postre de regalo (300 pts)" }),
        expect.objectContaining({ key: "terms", value: "Acumula puntos en cada visita." }),
        expect.objectContaining({ key: "version", value: "v1" }),
      ])
    );
    expect(passJson.barcodes).toEqual([
      expect.objectContaining({
        format: "PKBarcodeFormatQR",
        message: enrolled.qrCardToken,
      }),
    ]);

    // Verify manifest.json covers every pass file including strip.png / strip@2x.png
    const manifest = JSON.parse(entries["manifest.json"].toString("utf8")) as Record<
      string,
      string
    >;
    const passFilesOnly = Object.fromEntries(
      Object.entries(entries).filter(([k]) => k !== "manifest.json" && k !== "signature")
    );
    expect(manifest).toEqual(buildPassKitManifest(passFilesOnly));
    for (const [k, expectedSha1] of Object.entries(manifest)) {
      expect(createHash("sha1").update(entries[k]).digest("hex")).toBe(expectedSha1);
    }

    // Check 4 (Pass recovery / PassKit GET /v1/passes/... refresh preserves merchant design, balance=50 & fresh QR)
    const walletPassRow = db.wallet_passes[0];
    const refreshed = await buildLatestAppleWalletPass({
      adminClient,
      walletPassId: String(walletPassRow.id),
      businessId,
      loyaltyAccountId: enrolled.loyaltyAccount.id,
      authenticationToken: passJson.authenticationToken,
      env: fixture.env,
      fetchImpl: mockFetch,
    });

    const refreshedEntries = readPkpassZip(refreshed.pkpassBuffer);
    expect(Object.keys(refreshedEntries)).toEqual(
      expect.arrayContaining(["icon.png", "logo.png", "strip.png", "strip@2x.png", "pass.json"])
    );
    expect(refreshedEntries["icon.png"].equals(bundledIconBytes)).toBe(false);
    expect(refreshedEntries["logo.png"].equals(bundledLogoBytes)).toBe(false);

    const refreshedPassJson = JSON.parse(refreshedEntries["pass.json"].toString("utf8")) as {
      barcodes: Array<{ message: string }>;
      storeCard: { headerFields?: Array<{ key: string; value: unknown }> };
    };
    expect(refreshedPassJson.storeCard.headerFields?.[0].value).toBe(50);
    // Fresh active QR token minted and stored in DB
    const refreshedQr = refreshedPassJson.barcodes[0].message;
    expect(refreshedQr).not.toBe(enrolled.qrCardToken);
    expect(
      db.loyalty_card_tokens.some(
        (t) => t.token_hash === sha256Hex(refreshedQr) && t.status === "ACTIVE"
      )
    ).toBe(true);

    // Still only 1 welcome bonus movement after recovery!
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_accounts[0].balance).toBe(50);

    // Check 5 (Google Wallet regression check): same context builds valid Save JWT with balance=50 & all merchant images
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const renderCtx = await loadPassRenderContext({
      adminClient,
      businessId,
      loyaltyAccountId: enrolled.loyaltyAccount.id,
      qrCardToken: enrolled.qrCardToken,
    });
    const googleSave = generateAddToGoogleWalletLink({
      config: {
        issuerId: "3388000000022222222",
        serviceAccountEmail: "wallet@test-project.iam.gserviceaccount.com",
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      },
      context: renderCtx,
    });
    const jwtPayload = JSON.parse(
      Buffer.from(googleSave.jwt.split(".")[1], "base64url").toString("utf8")
    ) as {
      payload: {
        loyaltyClasses: Array<{
          programLogo?: { sourceUri: { uri: string } };
          wideProgramLogo?: { sourceUri: { uri: string } };
          heroImage?: { sourceUri: { uri: string } };
        }>;
        loyaltyObjects: Array<{
          loyaltyPoints: { balance: { int: number } };
          barcode: { value: string };
        }>;
      };
    };
    expect(jwtPayload.payload.loyaltyClasses[0].programLogo?.sourceUri.uri).toBe(iconUrl);
    expect(jwtPayload.payload.loyaltyClasses[0].wideProgramLogo?.sourceUri.uri).toBe(logoUrl);
    expect(jwtPayload.payload.loyaltyClasses[0].heroImage?.sourceUri.uri).toBe(stripUrl);
    expect(jwtPayload.payload.loyaltyObjects[0].loyaltyPoints.balance.int).toBe(50);
    expect(jwtPayload.payload.loyaltyObjects[0].barcode.value).toBe(enrolled.qrCardToken);

    // Check 6 (Explicit retry on 50-pt welcome bonus): re-submitting enrollment must NOT duplicate balance or ledger rows
    const retried50 = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "fondue-puntos-50",
        fullName: "Ana Sofía López",
        email: "ana@example.com",
        consents: { emailPromotional: true, walletUpdates: true },
      },
    });
    expect(retried50.alreadyEnrolled).toBe(true);
    expect(retried50.loyaltyAccount.id).toBe(enrolled.loyaltyAccount.id);
    expect(retried50.loyaltyAccount.balance).toBe(50);
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_accounts[0].balance).toBe(50);
  });

  it("3. Concurrent enrollments, retries, and second-device recovery credit the welcome bonus EXACTLY ONCE (never double-credits)", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();
    const { businessId } = seedPointsProgram(db, {
      slug: "fondue-concurrent-bonus",
      welcomePoints: 75, // Proves welcome bonus is read from published rules, not hardcoded to 50
    });

    const enrollInput = {
      enrollmentSlug: "fondue-concurrent-bonus",
      fullName: "Carlos Méndez",
      email: "carlos@example.com",
      consents: { emailPromotional: false, walletUpdates: true },
    };

    // Fire 3 concurrent enrollment requests simultaneously (double-submit / multi-device race)
    const [r1, r2, r3] = await Promise.all([
      enrollCustomerInProgram({ adminClient, input: enrollInput }),
      enrollCustomerInProgram({ adminClient, input: enrollInput }),
      enrollCustomerInProgram({ adminClient, input: enrollInput }),
    ]);

    expect(r1.loyaltyAccount.id).toBe(r2.loyaltyAccount.id);
    expect(r2.loyaltyAccount.id).toBe(r3.loyaltyAccount.id);
    expect(r1.loyaltyAccount.balance).toBe(75);
    expect(r2.loyaltyAccount.balance).toBe(75);
    expect(r3.loyaltyAccount.balance).toBe(75);

    // Retry from another device later + re-issue Apple Wallet pass twice
    const retryEnroll = await enrollCustomerInProgram({
      adminClient,
      input: enrollInput,
    });
    expect(retryEnroll.alreadyEnrolled).toBe(true);
    expect(retryEnroll.loyaltyAccount.balance).toBe(75);

    const pass1 = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: r1.loyaltyAccount.id,
      qrCardToken: r1.qrCardToken,
      env: fixture.env,
    });
    const pass2 = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: retryEnroll.loyaltyAccount.id,
      qrCardToken: retryEnroll.qrCardToken,
      env: fixture.env,
    });

    // Strictly ONE operation and ONE ledger row of +75 across all concurrent & repeated requests
    expect(db.loyalty_accounts).toHaveLength(1);
    expect(db.loyalty_accounts[0].balance).toBe(75);
    expect(db.loyalty_accounts[0].balance_version).toBe(1);
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_ledger[0].amount).toBe(75);

    const p1Json = JSON.parse(
      readPkpassZip(pass1.pkpassBuffer)["pass.json"].toString("utf8")
    ) as { storeCard: { primaryFields: Array<{ value: unknown }> } };
    const p2Json = JSON.parse(
      readPkpassZip(pass2.pkpassBuffer)["pass.json"].toString("utf8")
    ) as { storeCard: { primaryFields: Array<{ value: unknown }> } };
    expect(p1Json.storeCard.primaryFields[0].value).toBe(75);
    expect(p2Json.storeCard.primaryFields[0].value).toBe(75);
  });

  it("4. Program without welcome bonus (0 or omitted) starts at 0 with zero movements, and existing 0-balance accounts are NEVER backfilled", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();

    // A. Program without welcome bonus
    const noBonus = seedPointsProgram(db, {
      slug: "programa-sin-bono",
      welcomePoints: 0,
    });

    const enrolledZero = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "programa-sin-bono",
        fullName: "Sofía Ruiz",
        email: "sofia@example.com",
        consents: { emailPromotional: false, walletUpdates: true },
      },
    });

    expect(enrolledZero.alreadyEnrolled).toBe(false);
    expect(enrolledZero.loyaltyAccount.balance).toBe(0);
    expect(enrolledZero.loyaltyAccount.balance_version).toBe(0);
    expect(db.commercial_operations).toHaveLength(0);
    expect(db.loyalty_ledger).toHaveLength(0);

    const zeroPass = await issueAppleWalletPass({
      adminClient,
      businessId: noBonus.businessId,
      loyaltyAccountId: enrolledZero.loyaltyAccount.id,
      qrCardToken: enrolledZero.qrCardToken,
      env: fixture.env,
    });
    const zeroPassJson = JSON.parse(
      readPkpassZip(zeroPass.pkpassBuffer)["pass.json"].toString("utf8")
    ) as { storeCard: { primaryFields: Array<{ value: unknown }> } };
    expect(zeroPassJson.storeCard.primaryFields[0].value).toBe(0);

    // B. Existing legacy account already enrolled with balance=0 on a 50-pt welcome program -> NO backfill!
    const withBonus = seedPointsProgram(db, {
      slug: "programa-con-bono-existente",
      welcomePoints: 50,
    });
    const existingCustomerId = randomUUID();
    const existingAccountId = randomUUID();
    db.customers.push({
      id: existingCustomerId,
      business_id: withBonus.businessId,
      full_name: "Cliente Preexistente",
      email: "existente@example.com",
      email_normalized: "existente@example.com",
      status: "ACTIVE",
    });
    db.loyalty_accounts.push({
      id: existingAccountId,
      business_id: withBonus.businessId,
      customer_id: existingCustomerId,
      program_id: withBonus.programId,
      status: "ACTIVE",
      balance: 0,
      lifetime_earned: 0,
      lifetime_redeemed: 0,
      balance_version: 0,
    });

    const recoveredExisting = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "programa-con-bono-existente",
        fullName: "Cliente Preexistente",
        email: "existente@example.com",
        consents: { emailPromotional: false, walletUpdates: true },
      },
    });

    expect(recoveredExisting.alreadyEnrolled).toBe(true);
    expect(recoveredExisting.loyaltyAccount.id).toBe(existingAccountId);
    expect(recoveredExisting.loyaltyAccount.balance).toBe(0);
    expect(db.commercial_operations).toHaveLength(0);
    expect(db.loyalty_ledger).toHaveLength(0);
  });

  it("5. Falls back cleanly when merchant remote images fail or are missing (valid PNGs, primaryFields balance, logoText)", async () => {
    const failingFetch = vi.fn(async () => new Response("Gone", { status: 404 })) as unknown as typeof fetch;

    const packaged = await signAndPackageApplePass({
      context: {
        businessId: "11111111-1111-4111-8111-111111111111",
        businessName: "Panadería Sol",
        programId: "22222222-2222-4222-8222-222222222222",
        programName: "Puntos Sol",
        programType: "POINTS",
        loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
        customerId: "44444444-4444-4444-8444-444444444444",
        customerName: "Luis Torres",
        balance: 50,
        balanceVersion: 1,
        targetValue: 200,
        rewardName: "Concha gratis",
        currency: "MXN",
        qrCardToken: "opaque_fallback_test_token_1234567890",
        serialNumber: "PULSO-FALLBACK01",
        design: {
          backgroundColor: "#222222",
          foregroundColor: "#FFFFFF",
          labelColor: "#F59F7F",
          logoUrl: "https://broken.example.com/missing-logo.png",
          iconUrl: "https://broken.example.com/missing-icon.png",
          stripImageUrl: "https://broken.example.com/missing-strip.jpg",
        },
        active: true,
      },
      env: fixture.env,
      fetchImpl: failingFetch,
    });

    const entries = readPkpassZip(packaged.pkpassBuffer);
    expect(isValidPngBuffer(entries["icon.png"])).toBe(true);
    expect(isValidPngBuffer(entries["icon@2x.png"])).toBe(true);
    expect(isValidPngBuffer(entries["logo.png"])).toBe(true);
    expect(isValidPngBuffer(entries["logo@2x.png"])).toBe(true);
    expect(entries["strip.png"]).toBeUndefined();
    expect(entries["strip@2x.png"]).toBeUndefined();

    const passJson = JSON.parse(entries["pass.json"].toString("utf8")) as {
      logoText?: string;
      storeCard: {
        headerFields?: unknown[];
        primaryFields: Array<{ key: string; value: unknown }>;
        secondaryFields: Array<{ key: string; label: string; value: unknown }>;
      };
    };
    // Because strip image failed to fetch, balance automatically falls back into primaryFields & logoText shows merchant name
    expect(passJson.logoText).toBe("Panadería Sol");
    expect(passJson.storeCard.headerFields).toBeUndefined();
    expect(passJson.storeCard.primaryFields[0]).toMatchObject({
      key: "balance",
      value: 50,
    });
    expect(passJson.storeCard.secondaryFields[0]).toMatchObject({
      key: "reward",
      label: "FALTAN 150 PTS",
      value: "Concha gratis",
    });
  });

  it("6. VISITS program welcomeStamps credits VISITS ledger movement and square-icon-only design renders merchant icon+logo with logoText", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();
    const { iconPng } = await createSyntheticMerchantAssets();
    const iconUrl = "https://storage.example.com/cafe/square-only.png";

    const businessId = randomUUID();
    const branchId = randomUUID();
    const programId = randomUUID();
    const versionId = randomUUID();

    db.businesses.push({ id: businessId, name: "Café Central", currency: "MXN", logo_url: null });
    db.branches.push({
      id: branchId,
      business_id: businessId,
      name: "Matriz",
      status: "ACTIVE",
      created_at: new Date().toISOString(),
    });
    db.loyalty_programs.push({
      id: programId,
      business_id: businessId,
      name: "Tarjeta de Visitas",
      description: "Café Central",
      type: "VISITS",
      status: "ACTIVE",
      enrollment_slug: "cafe-visitas-bono",
    });
    db.loyalty_program_branches.push({
      business_id: businessId,
      program_id: programId,
      branch_id: branchId,
    });
    db.loyalty_program_versions.push({
      id: versionId,
      business_id: businessId,
      program_id: programId,
      version: 1,
      rules: {
        programType: "VISITS",
        stampsRequired: 8,
        stampsPerVisit: 1,
        welcomeStamps: 2,
        minPurchaseMinor: null,
        rewardName: "Un café gratis",
        cooldownMinutes: 60,
        allowSurplusRollover: true,
      },
      effective_until: null,
    });
    db.card_designs.push({
      id: randomUUID(),
      business_id: businessId,
      program_id: programId,
      version: 1,
      background_color: "#C84B28",
      foreground_color: "#FFFFFF",
      label_color: "#FFE7DC",
      logo_url: null,
      icon_url: iconUrl,
      strip_image_url: null,
      design_config: { businessName: "Café Central" },
      is_current: true,
    });

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === iconUrl) {
        return new Response(new Uint8Array(iconPng), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const enrolled = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "cafe-visitas-bono",
        fullName: "Diego Morales",
        phone: "5512345678",
        consents: { emailPromotional: false, walletUpdates: true },
      },
    });

    expect(enrolled.loyaltyAccount.balance).toBe(2);
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_ledger[0]).toMatchObject({
      unit_type: "VISITS",
      amount: 2,
      balance_before: 0,
      balance_after: 2,
    });

    const issued = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: enrolled.loyaltyAccount.id,
      qrCardToken: enrolled.qrCardToken,
      env: fixture.env,
      fetchImpl: mockFetch,
    });

    const entries = readPkpassZip(issued.pkpassBuffer);
    expect(entries["icon.png"].equals(bundledIconBytes)).toBe(false);
    expect(entries["logo.png"].equals(bundledLogoBytes)).toBe(false);
    expect(entries["strip.png"]).toBeUndefined();

    const passJson = JSON.parse(entries["pass.json"].toString("utf8")) as {
      logoText?: string;
      storeCard: {
        primaryFields: Array<{ key: string; label: string; value: unknown }>;
        secondaryFields: Array<{ key: string; label: string; value: unknown }>;
      };
    };
    expect(passJson.logoText).toBe("Café Central");
    expect(passJson.storeCard.primaryFields[0]).toMatchObject({
      key: "balance",
      label: "SELLOS",
      value: "2 / 8",
    });
    expect(passJson.storeCard.secondaryFields[0]).toMatchObject({
      key: "reward",
      label: "RECOMPENSA",
      value: "Un café gratis",
    });
  });

  it("7. Large merchant PNG (>512KB, <=2MB) is accepted and normalized to PassKit PNG sizes without falling back to generic Appca assets", async () => {
    // Generate a >600KB PNG (noisy buffer so PNG compression stays above 512KB, still well under 2MB)
    const width = 520;
    const height = 520;
    const rawPixels = Buffer.alloc(width * height * 4);
    for (let i = 0; i < rawPixels.length; i += 4) {
      rawPixels[i] = (i * 37) % 256;
      rawPixels[i + 1] = (i * 73) % 256;
      rawPixels[i + 2] = (i * 19) % 256;
      rawPixels[i + 3] = 255;
    }
    const largePng = await sharp(rawPixels, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(largePng.byteLength).toBeGreaterThan(512 * 1024);
    expect(largePng.byteLength).toBeLessThan(2 * 1024 * 1024);

    const logoUrl = "https://storage.example.com/big/logo.png";
    const mockFetch = vi.fn(async () => {
      return new Response(new Uint8Array(largePng), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    }) as unknown as typeof fetch;

    const packaged = await signAndPackageApplePass({
      context: {
        businessId: "11111111-1111-4111-8111-111111111111",
        businessName: "Big Logo Co",
        programId: "22222222-2222-4222-8222-222222222222",
        programName: "Puntos Big",
        programType: "POINTS",
        loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
        customerId: "44444444-4444-4444-8444-444444444444",
        customerName: "Elena Cruz",
        balance: 50,
        balanceVersion: 1,
        targetValue: 300,
        rewardName: "Premio Big",
        currency: "MXN",
        qrCardToken: "opaque_large_png_test_token_1234567890",
        serialNumber: "PULSO-LARGEPNG",
        design: {
          backgroundColor: "#17171D",
          foregroundColor: "#FFFFFF",
          labelColor: "#D94F26",
          logoUrl,
          iconUrl: null,
          stripImageUrl: null,
        },
        active: true,
      },
      env: fixture.env,
      fetchImpl: mockFetch,
    });

    const entries = readPkpassZip(packaged.pkpassBuffer);
    expect(entries["logo.png"].equals(bundledLogoBytes)).toBe(false);
    expect(entries["icon.png"].equals(bundledIconBytes)).toBe(false);
    const logoInfo = getPngInfo(entries["logo.png"]);
    const iconInfo = getPngInfo(entries["icon.png"]);
    expect(logoInfo.width).toBeLessThanOrEqual(160);
    expect(logoInfo.height).toBeLessThanOrEqual(50);
    expect([iconInfo.width, iconInfo.height]).toEqual([29, 29]);
  });

  it("8. Partial failure between account creation and bonus credit persists PENDING state, blocks provisional 0-balance pass, and retry ends with strictly one +50 movement and balance=50", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();
    const { businessId, programId } = seedPointsProgram(db, {
      slug: "fondue-partial-failure-50",
      welcomePoints: 50,
    });

    // Seed a legacy pre-existing account with legitimate balance=0 (NOT_APPLICABLE) in the same program
    const legacyCustomerId = randomUUID();
    const legacyAccountId = randomUUID();
    db.customers.push({
      id: legacyCustomerId,
      business_id: businessId,
      full_name: "Cliente Antiguo Cero",
      email: "antiguo@example.com",
      email_normalized: "antiguo@example.com",
      status: "ACTIVE",
    });
    db.loyalty_accounts.push({
      id: legacyAccountId,
      business_id: businessId,
      customer_id: legacyCustomerId,
      program_id: programId,
      status: "ACTIVE",
      balance: 0,
      lifetime_earned: 0,
      lifetime_redeemed: 0,
      balance_version: 0,
      welcome_bonus_status: "NOT_APPLICABLE",
      welcome_bonus_amount: 0,
      welcome_bonus_program_version_id: null,
    });

    // Force a failure right between loyalty_accounts INSERT and rpc_loyalty_adjust
    db.failNextAdjustCount = 1;

    const newCustomerInput = {
      enrollmentSlug: "fondue-partial-failure-50",
      fullName: "Valeria Mendoza",
      email: "valeria@example.com",
      consents: { emailPromotional: false, walletUpdates: true },
    };

    await expect(
      enrollCustomerInProgram({ adminClient, input: newCustomerInput })
    ).rejects.toThrow();

    // Account is persisted in PENDING state (balance=0), NO QR token, NO ledger movement, NO wallet outbox event
    const pendingAcc = db.loyalty_accounts.find((a) => a.id !== legacyAccountId);
    expect(pendingAcc).toBeDefined();
    expect(pendingAcc?.balance).toBe(0);
    expect(pendingAcc?.welcome_bonus_status).toBe("PENDING");
    expect(pendingAcc?.welcome_bonus_amount).toBe(50);
    expect(db.loyalty_card_tokens).toHaveLength(0);
    expect(db.commercial_operations).toHaveLength(0);
    expect(db.loyalty_ledger).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);

    // Provisional pass guard: even direct pass issuance MUST refuse while welcome_bonus_status === 'PENDING'
    await expect(
      loadPassRenderContext({
        adminClient,
        businessId,
        loyaltyAccountId: String(pendingAcc!.id),
        qrCardToken: "opaque_provisional_blocked_token_1234",
      })
    ).rejects.toThrow(/bono de bienvenida/i);

    await expect(
      issueAppleWalletPass({
        adminClient,
        businessId,
        loyaltyAccountId: String(pendingAcc!.id),
        qrCardToken: "opaque_provisional_blocked_token_1234",
        env: fixture.env,
      })
    ).rejects.toThrow(/bono de bienvenida/i);

    // Retry enrollment -> resolves strictly via welcome_bonus_status='PENDING' and credits +50 once
    const retried = await enrollCustomerInProgram({
      adminClient,
      input: newCustomerInput,
    });
    expect(retried.loyaltyAccount.id).toBe(String(pendingAcc!.id));
    expect(retried.loyaltyAccount.balance).toBe(50);
    expect(retried.loyaltyAccount.welcome_bonus_status).toBe("CREDITED");
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_ledger[0]).toMatchObject({
      loyalty_account_id: retried.loyaltyAccount.id,
      unit_type: "POINTS",
      amount: 50,
      balance_before: 0,
      balance_after: 50,
    });

    // First emitted Apple Wallet pass now succeeds and reads 50 points (never provisional 0)
    const firstPass = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: retried.loyaltyAccount.id,
      qrCardToken: retried.qrCardToken,
      env: fixture.env,
    });
    const firstPassJson = JSON.parse(
      readPkpassZip(firstPass.pkpassBuffer)["pass.json"].toString("utf8")
    ) as { storeCard: { primaryFields: Array<{ value: unknown }> } };
    expect(firstPassJson.storeCard.primaryFields[0].value).toBe(50);

    // Another retry after CREDITED must NOT duplicate the bonus
    const thirdCall = await enrollCustomerInProgram({
      adminClient,
      input: newCustomerInput,
    });
    expect(thirdCall.alreadyEnrolled).toBe(true);
    expect(thirdCall.loyaltyAccount.balance).toBe(50);
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.loyalty_ledger).toHaveLength(1);

    // Legacy 0-balance account in the same program remains untouched (0, NOT_APPLICABLE, 0 movements)
    const legacyRetry = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "fondue-partial-failure-50",
        fullName: "Cliente Antiguo Cero",
        email: "antiguo@example.com",
        consents: { emailPromotional: false, walletUpdates: true },
      },
    });
    expect(legacyRetry.alreadyEnrolled).toBe(true);
    expect(legacyRetry.loyaltyAccount.id).toBe(legacyAccountId);
    expect(legacyRetry.loyaltyAccount.balance).toBe(0);
    expect(db.loyalty_ledger).toHaveLength(1);
  });

  it("9. Failure AFTER rpc_loyalty_adjust commits +50 and BEFORE marking CREDITED replays idempotently on retry without double-crediting", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();
    const { businessId } = seedPointsProgram(db, {
      slug: "fondue-post-adjust-crash-50",
      welcomePoints: 50,
    });

    db.failNextCreditMarkCount = 1;

    const input = {
      enrollmentSlug: "fondue-post-adjust-crash-50",
      fullName: "Mateo Navarro",
      email: "mateo@example.com",
      consents: { emailPromotional: false, walletUpdates: true },
    };

    await expect(
      enrollCustomerInProgram({ adminClient, input })
    ).rejects.toThrow();

    // Bonus already committed (+50), but status is still PENDING -> pass emission still blocked
    expect(db.loyalty_accounts).toHaveLength(1);
    expect(db.loyalty_accounts[0].balance).toBe(50);
    expect(db.loyalty_accounts[0].welcome_bonus_status).toBe("PENDING");
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_card_tokens).toHaveLength(0);

    // Retry replays rpc_loyalty_adjust idempotently -> balance stays 50, ledger stays 1 row, status flips to CREDITED
    const recovered = await enrollCustomerInProgram({ adminClient, input });
    expect(recovered.loyaltyAccount.balance).toBe(50);
    expect(recovered.loyaltyAccount.welcome_bonus_status).toBe("CREDITED");
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_ledger[0].amount).toBe(50);

    const pass = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: recovered.loyaltyAccount.id,
      qrCardToken: recovered.qrCardToken,
      env: fixture.env,
    });
    const passJson = JSON.parse(
      readPkpassZip(pass.pkpassBuffer)["pass.json"].toString("utf8")
    ) as { storeCard: { primaryFields: Array<{ value: unknown }> } };
    expect(passJson.storeCard.primaryFields[0].value).toBe(50);
  });

  it("10. Atomic single-transaction RPC (migration 0015) rolls back cleanly on failure, commits +50 atomically on retry, handles concurrency, and never backfills legacy 0-balance accounts", async () => {
    const db = new InMemoryLoyaltyDb();
    db.enableAtomicEnrollRpc = true;
    const adminClient = db.createAdminClient();
    const { businessId, programId } = seedPointsProgram(db, {
      slug: "fondue-atomic-rpc-50",
      welcomePoints: 50,
    });

    // Legacy 0-balance account (NOT_APPLICABLE)
    const legacyCustomerId = randomUUID();
    const legacyAccountId = randomUUID();
    db.customers.push({
      id: legacyCustomerId,
      business_id: businessId,
      full_name: "Antiguo Atomic",
      email: "antiguo-atomic@example.com",
      email_normalized: "antiguo-atomic@example.com",
      status: "ACTIVE",
    });
    db.loyalty_accounts.push({
      id: legacyAccountId,
      business_id: businessId,
      customer_id: legacyCustomerId,
      program_id: programId,
      status: "ACTIVE",
      balance: 0,
      lifetime_earned: 0,
      lifetime_redeemed: 0,
      balance_version: 0,
      welcome_bonus_status: "NOT_APPLICABLE",
      welcome_bonus_amount: 0,
      welcome_bonus_program_version_id: null,
    });

    // Force failure inside rpc_loyalty_adjust -> single SQL transaction rolls back completely
    db.failNextAdjustCount = 1;
    const input = {
      enrollmentSlug: "fondue-atomic-rpc-50",
      fullName: "Camila Ortega",
      email: "camila@example.com",
      consents: { emailPromotional: true, walletUpdates: true },
    };

    await expect(
      enrollCustomerInProgram({ adminClient, input })
    ).rejects.toThrow();

    // Transaction rolled back: NO orphaned 0-balance account created
    expect(db.loyalty_accounts).toHaveLength(1); // Only the legacy account
    expect(db.commercial_operations).toHaveLength(0);
    expect(db.loyalty_ledger).toHaveLength(0);
    expect(db.loyalty_card_tokens).toHaveLength(0);

    // Retry with 3 concurrent calls -> 1 atomic creation + 1 +50 credit, balance=50
    const [c1, c2, c3] = await Promise.all([
      enrollCustomerInProgram({ adminClient, input }),
      enrollCustomerInProgram({ adminClient, input }),
      enrollCustomerInProgram({ adminClient, input }),
    ]);

    expect(c1.loyaltyAccount.id).toBe(c2.loyaltyAccount.id);
    expect(c2.loyaltyAccount.id).toBe(c3.loyaltyAccount.id);
    expect(c1.loyaltyAccount.balance).toBe(50);
    expect(c2.loyaltyAccount.balance).toBe(50);
    expect(c3.loyaltyAccount.balance).toBe(50);
    expect(c1.loyaltyAccount.welcome_bonus_status).toBe("CREDITED");
    expect(db.commercial_operations).toHaveLength(1);
    expect(db.loyalty_ledger).toHaveLength(1);
    expect(db.loyalty_ledger[0].amount).toBe(50);

    // First emitted pass reads 50
    const pass = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: c1.loyaltyAccount.id,
      qrCardToken: c1.qrCardToken,
      env: fixture.env,
    });
    const passJson = JSON.parse(
      readPkpassZip(pass.pkpassBuffer)["pass.json"].toString("utf8")
    ) as { storeCard: { primaryFields: Array<{ value: unknown }> } };
    expect(passJson.storeCard.primaryFields[0].value).toBe(50);

    // Legacy 0-balance account stays 0 via atomic RPC too
    const legacyCall = await enrollCustomerInProgram({
      adminClient,
      input: {
        enrollmentSlug: "fondue-atomic-rpc-50",
        fullName: "Antiguo Atomic",
        email: "antiguo-atomic@example.com",
        consents: { emailPromotional: false, walletUpdates: true },
      },
    });
    expect(legacyCall.alreadyEnrolled).toBe(true);
    expect(legacyCall.loyaltyAccount.balance).toBe(0);
    expect(db.loyalty_ledger).toHaveLength(1);
  });

  it("Regression: published CASHBACK pass keeps identical design, assets, balance, QR, serial, auth & staging webServiceURL between initial issue and PassKit recovery", async () => {
    const db = new InMemoryLoyaltyDb();
    const adminClient = db.createAdminClient();
    const businessId = randomUUID();
    const branchId = randomUUID();
    const programId = randomUUID();
    const versionId = randomUUID();
    const customerId = randomUUID();
    const accountId = randomUUID();

    const businessLogoUrl = "https://wallet.argus-ai.dev/storage/cashback-logo.jpg";
    const iconUrl = "https://wallet.argus-ai.dev/storage/cashback-icon.png";
    const stripUrl = "https://wallet.argus-ai.dev/storage/cashback-strip.jpg";

    const [iconPngBuf, logoJpegBuf, stripJpegBuf] = await Promise.all([
      sharp({
        create: { width: 120, height: 120, channels: 4, background: { r: 24, g: 66, b: 52, alpha: 1 } },
      })
        .png()
        .toBuffer(),
      sharp({
        create: { width: 200, height: 300, channels: 3, background: { r: 217, g: 79, b: 38 } },
      })
        .jpeg({ quality: 90 })
        .toBuffer(),
      sharp({
        create: { width: 900, height: 300, channels: 3, background: { r: 28, g: 92, b: 68 } },
      })
        .jpeg({ quality: 90 })
        .toBuffer(),
    ]);

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === iconUrl) {
        return new Response(new Uint8Array(iconPngBuf), { status: 200, headers: { "content-type": "image/png" } });
      }
      if (url === businessLogoUrl) {
        return new Response(new Uint8Array(logoJpegBuf), { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      if (url === stripUrl) {
        return new Response(new Uint8Array(stripJpegBuf), { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response("not found", { status: 404 });
    });

    db.businesses.push({
      id: businessId,
      name: "FonDue",
      currency: "MXN",
      logo_url: businessLogoUrl,
    });
    db.branches.push({
      id: branchId,
      business_id: businessId,
      name: "Sucursal Principal",
      status: "ACTIVE",
    });
    db.loyalty_programs.push({
      id: programId,
      business_id: businessId,
      name: "Tarjeta de cashback",
      type: "CASHBACK",
      status: "ACTIVE",
      enrollment_slug: "tarjeta-de-cashback-regression",
    });
    db.loyalty_program_versions.push({
      id: versionId,
      business_id: businessId,
      program_id: programId,
      version: 1,
      effective_until: null,
      rules: {
        programType: "CASHBACK",
        cashbackBps: 100,
        rounding: "ROUND_HALF_UP",
        minPurchaseMinor: null,
        minRedeemMinor: null,
        maxEarnPerOperationMinor: null,
      },
    });
    db.card_designs.push({
      id: randomUUID(),
      business_id: businessId,
      program_id: programId,
      version: 1,
      background_color: "#184234",
      foreground_color: "#FFFFFF",
      label_color: "#D94F26",
      logo_url: null, // Exercises published merchant logo fallback via businesses.logo_url
      icon_url: iconUrl,
      strip_image_url: stripUrl,
      design_config: {
        businessName: "Café Central",
        terms: "Aplica en consumo en sucursal.",
        links: [],
        extraSections: [],
      },
      is_current: true,
    });
    db.customers.push({
      id: customerId,
      business_id: businessId,
      full_name: "Diego Ramírez",
      email: "diego-cashback@example.com",
      email_normalized: "diego-cashback@example.com",
      status: "ACTIVE",
    });
    db.loyalty_accounts.push({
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
      welcome_bonus_program_version_id: null,
    });

    const initialQrToken = "cashback_initial_qr_token_256bit_for_regression_test_0001";
    db.loyalty_card_tokens.push({
      id: randomUUID(),
      business_id: businessId,
      loyalty_account_id: accountId,
      token_hash: sha256Hex(initialQrToken),
      status: "ACTIVE",
    });

    // Simulate staging deployment where env still carries production APPLE_WALLET_WEB_SERVICE_URL
    // (the exact condition that caused iOS Wallet to fetch updates from main instead of staging)
    const stagingRequest = new Request("https://dashboard-staging.appca.app/api/wallet/issue", {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "dashboard-staging.appca.app",
      },
    });
    const stagingOrigin = extractPublicHttpsOriginFromRequest(stagingRequest);
    expect(stagingOrigin).toBe("https://dashboard-staging.appca.app");

    const initialIssued = await issueAppleWalletPass({
      adminClient,
      businessId,
      loyaltyAccountId: accountId,
      qrCardToken: initialQrToken,
      env: fixture.env, // Has APPLE_WALLET_WEB_SERVICE_URL = https://dashboard.appca.app/api/wallet/apple/v1
      requestOrigin: stagingOrigin,
      fetchImpl: mockFetch,
    });

    const initialEntries = readPkpassZip(initialIssued.pkpassBuffer);
    const initialPass = JSON.parse(initialEntries["pass.json"].toString("utf8")) as {
      serialNumber: string;
      passTypeIdentifier: string;
      webServiceURL: string;
      authenticationToken: string;
      organizationName: string;
      description: string;
      backgroundColor: string;
      foregroundColor: string;
      labelColor: string;
      barcodes: Array<{ format: string; message: string; altText: string }>;
      storeCard: {
        headerFields?: Array<Record<string, unknown>>;
        primaryFields?: Array<Record<string, unknown>>;
        secondaryFields?: Array<Record<string, unknown>>;
        backFields?: Array<Record<string, unknown>>;
      };
    };

    // PassKit update request arriving at the pass's own webServiceURL on staging
    const passkitRequest = new Request(
      `${initialPass.webServiceURL}/v1/passes/${encodeURIComponent(initialPass.passTypeIdentifier)}/${encodeURIComponent(initialPass.serialNumber)}`,
      {
        method: "GET",
        headers: {
          "x-forwarded-proto": "https",
          "x-forwarded-host": "dashboard-staging.appca.app",
          authorization: `ApplePass ${initialPass.authenticationToken}`,
        },
      }
    );
    const walletPassRow = db.wallet_passes[0];
    expect(walletPassRow.auth_token_hash).toBe(sha256Hex(initialPass.authenticationToken));

    const recovered = await buildLatestAppleWalletPass({
      adminClient,
      walletPassId: String(walletPassRow.id),
      businessId,
      loyaltyAccountId: accountId,
      authenticationToken: initialPass.authenticationToken,
      env: fixture.env,
      requestOrigin: extractPublicHttpsOriginFromRequest(passkitRequest),
      fetchImpl: mockFetch,
    });

    const recoveredEntries = readPkpassZip(recovered.pkpassBuffer);
    const recoveredPass = JSON.parse(recoveredEntries["pass.json"].toString("utf8")) as typeof initialPass;

    // 1. Both initial and PassKit-updated passes target staging (never production dashboard.appca.app)
    expect(initialPass.webServiceURL).toBe("https://dashboard-staging.appca.app/api/wallet/apple/v1");
    expect(recoveredPass.webServiceURL).toBe("https://dashboard-staging.appca.app/api/wallet/apple/v1");

    // 2. Identical pass identity, style, merchant branding, colors, and cashback balance layout
    expect(recoveredPass.serialNumber).toBe(initialPass.serialNumber);
    expect(recoveredPass.passTypeIdentifier).toBe(initialPass.passTypeIdentifier);
    expect(recoveredPass.authenticationToken).toBe(initialPass.authenticationToken);
    expect(recoveredPass.organizationName).toBe("Café Central");
    expect(initialPass.organizationName).toBe("Café Central");
    expect(recoveredPass.description).toBe(initialPass.description);
    expect(recoveredPass.backgroundColor).toBe("rgb(24, 66, 52)");
    expect(recoveredPass.foregroundColor).toBe("rgb(255, 255, 255)");
    expect(recoveredPass.labelColor).toBe("rgb(217, 79, 38)");

    expect(initialPass.storeCard.headerFields).toEqual([
      expect.objectContaining({
        key: "balance",
        label: "CASHBACK DISPONIBLE",
        value: 125.5,
        currencyCode: "MXN",
      }),
    ]);
    expect(initialPass.storeCard.primaryFields).toEqual([]);
    expect(recoveredPass.storeCard.headerFields).toEqual(initialPass.storeCard.headerFields);
    expect(recoveredPass.storeCard.primaryFields).toEqual([]);
    expect(recoveredPass.storeCard.secondaryFields).toEqual(initialPass.storeCard.secondaryFields);
    expect(recoveredPass.storeCard.backFields).toEqual(initialPass.storeCard.backFields);

    // 3. Exact same merchant image hashes across all resolutions (no fallback to Appca bundled PNGs)
    const assetsDir = path.join(process.cwd(), "public", "wallet", "apple");
    const bundledIconSha = createHash("sha256")
      .update(fs.readFileSync(path.join(assetsDir, "icon.png")))
      .digest("hex");
    const bundledLogoSha = createHash("sha256")
      .update(fs.readFileSync(path.join(assetsDir, "logo.png")))
      .digest("hex");

    for (const assetName of [
      "icon.png",
      "icon@2x.png",
      "logo.png",
      "logo@2x.png",
      "strip.png",
      "strip@2x.png",
    ]) {
      expect(initialEntries[assetName]).toBeDefined();
      expect(recoveredEntries[assetName]).toBeDefined();
      expect(isValidPngBuffer(initialEntries[assetName])).toBe(true);
      expect(isValidPngBuffer(recoveredEntries[assetName])).toBe(true);

      const initialSha = createHash("sha256").update(initialEntries[assetName]).digest("hex");
      const recoveredSha = createHash("sha256").update(recoveredEntries[assetName]).digest("hex");
      expect(recoveredSha).toBe(initialSha);
    }

    expect(createHash("sha256").update(recoveredEntries["icon.png"]).digest("hex")).not.toBe(
      bundledIconSha
    );
    expect(createHash("sha256").update(recoveredEntries["logo.png"]).digest("hex")).not.toBe(
      bundledLogoSha
    );

    // 4. QR remains valid, scannable, and persisted; balance and auth hash remain intact
    expect(initialPass.barcodes[0]).toMatchObject({
      format: "PKBarcodeFormatQR",
      message: initialQrToken,
      altText: initialPass.serialNumber,
    });
    expect(recoveredPass.barcodes[0]).toMatchObject({
      format: "PKBarcodeFormatQR",
      altText: initialPass.serialNumber,
    });
    expect(
      db.loyalty_card_tokens.some(
        (t) => t.token_hash === sha256Hex(recoveredPass.barcodes[0].message) && t.status === "ACTIVE"
      )
    ).toBe(true);
    expect(db.loyalty_accounts[0].balance).toBe(12550);
    expect(db.wallet_passes[0].auth_token_hash).toBe(sha256Hex(initialPass.authenticationToken));
  });

  it("Regression: resolveAppleWebServiceUrl honors staging origins & NEXT_PUBLIC_DASHBOARD_URL while rejecting spoofed hosts", () => {
    // 1. Sibling subdomain (staging) overrides default production self-hosted PassKit origin
    expect(
      resolveAppleWebServiceUrl({
        env: {
          APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard.appca.app/api/wallet/apple/v1",
          NEXT_PUBLIC_APP_URL: "https://dashboard.appca.app",
        },
        requestOrigin: "https://dashboard-staging.appca.app",
      })
    ).toBe("https://dashboard-staging.appca.app/api/wallet/apple/v1");

    // 2. NEXT_PUBLIC_DASHBOARD_URL takes precedence over NEXT_PUBLIC_APP_URL when APPLE_WALLET_WEB_SERVICE_URL is unset
    expect(
      resolveAppleWebServiceUrl({
        env: {
          NEXT_PUBLIC_DASHBOARD_URL: "https://dashboard-staging.appca.app",
          NEXT_PUBLIC_APP_URL: "https://dashboard.appca.app",
        },
      })
    ).toBe("https://dashboard-staging.appca.app/api/wallet/apple/v1");

    // 3. Spoofed / untrusted request origins are strictly ignored (no PassKit auth token exfiltration)
    for (const untrusted of [
      "https://evil.example.com",
      "https://appca.app.evil.com",
      "https://evil-appca.app",
      "http://dashboard-staging.appca.app",
      "http://localhost:3000",
      "https://127.0.0.1",
    ]) {
      expect(
        resolveAppleWebServiceUrl({
          env: {
            APPLE_WALLET_WEB_SERVICE_URL: "https://dashboard.appca.app/api/wallet/apple/v1",
          },
          requestOrigin: untrusted,
        })
      ).toBe("https://dashboard.appca.app/api/wallet/apple/v1");
    }

    // 4. Dedicated external/custom PassKit path is never overwritten by requestOrigin
    expect(
      resolveAppleWebServiceUrl({
        env: {
          APPLE_WALLET_WEB_SERVICE_URL: "https://passkit.appca.app/custom/passkit/v1",
        },
        requestOrigin: "https://dashboard-staging.appca.app",
      })
    ).toBe("https://passkit.appca.app/custom/passkit/v1");

    // 5. extractPublicHttpsOriginFromRequest rejects non-HTTPS and malformed headers
    expect(
      extractPublicHttpsOriginFromRequest(
        new Request("http://localhost:3000/api/wallet/issue", {
          headers: { "x-forwarded-proto": "http", "x-forwarded-host": "dashboard-staging.appca.app" },
        })
      )
    ).toBeNull();
    expect(
      extractPublicHttpsOriginFromRequest(
        new Request("http://localhost:3000/api/wallet/issue", {
          headers: { "x-forwarded-proto": "https", "x-forwarded-host": "bad host/evil" },
        })
      )
    ).toBeNull();
  });
});
