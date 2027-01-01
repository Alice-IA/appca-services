import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { describe, expect, it, vi } from "vitest";
import { POST as evaluateAutomationsRoutePost } from "@/app/api/notifications/automations/evaluate/route";
import { createDefaultCardDraft } from "@/lib/card-builder-types";
import { upsertNotificationAutomation } from "@/lib/features/campaigns/campaign-center-service";
import {
  buildBirthdayAutomationDedupKey,
  buildInactivityAutomationDedupKey,
  evaluateBusinessAutomations,
  previewBusinessAutomations,
  runScheduledAutomationsEvaluation,
} from "@/lib/features/notifications/automation-evaluator";
import {
  getPhase1AutomationRules,
  savePhase1AutomationRule,
} from "@/lib/features/notifications/automation-rules";
import { processNotificationOutboxEvent } from "@/lib/features/notifications/campaign-notification-service";
import { processOutboxBatch } from "@/lib/features/outbox/outbox-processor";

type Row = Record<string, unknown>;

/**
 * In-memory mock DB mirroring PostgreSQL constraints relevant to Phase 1 automations:
 * - UNIQUE (business_id, trigger_type) on `notification_automations`
 * - UNIQUE (business_id, deduplication_key) on `notifications` (`uq_notifications_dedup`, PG 23505)
 * - Async delay hook to force true interleaving during concurrent evaluator tests
 */
class AutomationsMockDb {
  businesses: Row[] = [];
  business_memberships: Row[] = [];
  notification_automations: Row[] = [];
  customers: Row[] = [];
  customer_consents: Row[] = [];
  loyalty_accounts: Row[] = [];
  loyalty_card_tokens: Row[] = [];
  wallet_passes: Row[] = [];
  commercial_operations: Row[] = [];
  notifications: Row[] = [];
  outbox_events: Row[] = [];
  campaigns: Row[] = [];
  feature_usage: Row[] = [];

  /** Optional micro-delay before executing atomic enqueue RPC to widen race window in concurrency tests. */
  asyncDelayBeforeNotificationInsertMs = 0;
  /** Toggle to test fail-closed behavior when migration 0018 RPC is unavailable (PGRST202). */
  enableAtomicAutomationRpc = true;
  /** Optional injected failure on outbox_events inside 0018 atomic RPC to test full rollback. */
  failOutboxInsert = false;

  private getTable(name: string): Row[] {
    const map: Record<string, Row[]> = {
      businesses: this.businesses,
      business_memberships: this.business_memberships,
      notification_automations: this.notification_automations,
      customers: this.customers,
      customer_consents: this.customer_consents,
      loyalty_accounts: this.loyalty_accounts,
      loyalty_card_tokens: this.loyalty_card_tokens,
      wallet_passes: this.wallet_passes,
      commercial_operations: this.commercial_operations,
      notifications: this.notifications,
      outbox_events: this.outbox_events,
      campaigns: this.campaigns,
      feature_usage: this.feature_usage,
    };
    const tbl = map[name];
    if (!tbl) throw new Error(`Unexpected mock table: ${name}`);
    return tbl;
  }

  private hydrate(table: string, row: Row): Row {
    if (table === "notifications") {
      return {
        ...row,
        customers: this.customers.find((c) => c.id === row.customer_id) ?? null,
        businesses:
          this.businesses.find((b) => b.id === row.business_id) ?? null,
        campaigns: row.campaign_id
          ? (this.campaigns.find((c) => c.id === row.campaign_id) ?? null)
          : null,
      };
    }
    return { ...row };
  }

  createAdminClient(): InsForgeClient {
    const makeQuery = (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let pendingOp: "select" | "insert" | "upsert" | "update" | "delete" =
        "select";
      let payloadRows: Row[] = [];
      let patch: Row | null = null;
      let limitCount: number | null = null;

      const applyFilters = (rows: Row[]) => {
        let out = rows.filter((r) => filters.every((f) => f(r)));
        if (limitCount !== null) out = out.slice(0, limitCount);
        return out;
      };

      const execute = async (): Promise<{ data: unknown; error: unknown }> => {
        const rows = this.getTable(table);

        if (pendingOp === "upsert") {
          const out: Row[] = [];
          const nowIso = new Date().toISOString();
          for (const item of payloadRows) {
            if (table === "notification_automations") {
              const existingIdx = rows.findIndex(
                (r) =>
                  r.business_id === item.business_id &&
                  r.trigger_type === item.trigger_type
              );
              if (existingIdx >= 0) {
                rows[existingIdx] = {
                  ...rows[existingIdx],
                  ...item,
                  updated_at: nowIso,
                };
                out.push({ ...rows[existingIdx] });
                continue;
              }
            }
            const created: Row = {
              id: item.id ?? randomUUID(),
              created_at: nowIso,
              updated_at: nowIso,
              ...item,
            };
            rows.push(created);
            out.push({ ...created });
          }
          return { data: out, error: null };
        }

        if (pendingOp === "insert") {
          if (
            table === "notifications" &&
            this.asyncDelayBeforeNotificationInsertMs > 0
          ) {
            await new Promise((r) =>
              setTimeout(r, this.asyncDelayBeforeNotificationInsertMs)
            );
          }
          const created: Row[] = [];
          const nowIso = new Date().toISOString();
          for (const item of payloadRows) {
            // Enforce PostgreSQL UNIQUE INDEX uq_notifications_dedup
            if (
              table === "notifications" &&
              typeof item.deduplication_key === "string" &&
              item.deduplication_key.length > 0
            ) {
              const dup = rows.find(
                (r) =>
                  r.business_id === item.business_id &&
                  r.deduplication_key === item.deduplication_key
              );
              if (dup) {
                return {
                  data: null,
                  error: {
                    code: "23505",
                    message:
                      'duplicate key value violates unique constraint "uq_notifications_dedup"',
                  },
                };
              }
            }

            const rec: Row = {
              id: item.id ?? randomUUID(),
              created_at: item.created_at ?? nowIso,
              updated_at: item.updated_at ?? nowIso,
              status:
                item.status ?? (table === "outbox_events" ? "PENDING" : undefined),
              attempts: item.attempts ?? (table === "outbox_events" ? 0 : undefined),
              max_attempts:
                item.max_attempts ?? (table === "outbox_events" ? 8 : undefined),
              ...item,
            };
            rows.push(rec);
            created.push(this.hydrate(table, rec));
          }
          return { data: created, error: null };
        }

        if (pendingOp === "update") {
          const matched = applyFilters(rows);
          const nowIso = new Date().toISOString();
          for (const m of matched) {
            const idx = rows.findIndex((r) => r.id === m.id);
            if (idx >= 0 && patch) {
              Object.assign(rows[idx], patch, { updated_at: nowIso });
            }
          }
          return {
            data: matched.map((m) =>
              this.hydrate(table, rows.find((r) => r.id === m.id) ?? m)
            ),
            error: null,
          };
        }

        if (pendingOp === "delete") {
          const matched = applyFilters(rows);
          const ids = new Set(matched.map((m) => m.id));
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            if (ids.has(rows[i].id)) rows.splice(i, 1);
          }
          return { data: matched, error: null };
        }

        return {
          data: applyFilters(rows).map((r) => this.hydrate(table, r)),
          error: null,
        };
      };

      const builder: Record<string, unknown> = {
        select: () => builder,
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
        order: () => builder,
        limit(n: number) {
          limitCount = n;
          return builder;
        },
        insert(items: Row[]) {
          pendingOp = "insert";
          payloadRows = items;
          return builder;
        },
        upsert(items: Row[]) {
          pendingOp = "upsert";
          payloadRows = items;
          return builder;
        },
        update(p: Row) {
          pendingOp = "update";
          patch = p;
          return builder;
        },
        delete() {
          pendingOp = "delete";
          return builder;
        },
        async maybeSingle() {
          const res = await execute();
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          return { data: arr[0] ?? null, error: null };
        },
        async single() {
          const res = await execute();
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          if (!arr[0]) return { data: null, error: { message: "No row" } };
          return { data: arr[0], error: null };
        },
        then(
          resolve: (v: { data: unknown; error: unknown }) => void,
          reject?: (e: unknown) => void
        ) {
          return execute().then(resolve, reject);
        },
      };

      return builder;
    };

    return {
      database: {
        from: (table: string) => makeQuery(table),
        rpc: async (fnName: string, args: Record<string, unknown>) => {
          if (fnName === "rpc_enqueue_automation_notification") {
            if (!this.enableAtomicAutomationRpc) {
              return {
                data: null,
                error: {
                  code: "PGRST202",
                  message: `Could not find the function ${fnName}`,
                },
              };
            }
            if (this.asyncDelayBeforeNotificationInsertMs > 0) {
              await new Promise((r) =>
                setTimeout(r, this.asyncDelayBeforeNotificationInsertMs)
              );
            }
            const snapNotifs = structuredClone(this.notifications);
            const snapOutbox = structuredClone(this.outbox_events);
            const businessId = String(args.p_business_id);
            const dedupKey = String(args.p_deduplication_key ?? "").trim();

            const existing = this.notifications.find(
              (n) =>
                n.business_id === businessId &&
                n.deduplication_key === dedupKey
            );
            if (existing) {
              return {
                data: {
                  enqueued: false,
                  deduplicated: true,
                  notificationId: null,
                  outboxEventId: null,
                },
                error: null,
              };
            }

            const nowIso = new Date().toISOString();
            const notificationId = randomUUID();
            this.notifications.push({
              id: notificationId,
              business_id: businessId,
              customer_id: args.p_customer_id,
              loyalty_account_id: args.p_loyalty_account_id ?? null,
              campaign_id: null,
              channel: args.p_channel,
              notification_type: args.p_notification_type,
              deduplication_key: dedupKey,
              title: args.p_title ?? null,
              message: args.p_message,
              status: "PENDING",
              created_by: args.p_actor_user_id ?? null,
              created_at: nowIso,
              updated_at: nowIso,
            });

            if (this.failOutboxInsert) {
              // Full ACID rollback of BOTH notifications and outbox_events
              this.notifications = snapNotifs;
              this.outbox_events = snapOutbox;
              return {
                data: null,
                error: {
                  code: "P0001",
                  message: "FORCED_OUTBOX_FAILURE: simulated queue failure",
                },
              };
            }

            const outboxEventId = randomUUID();
            this.outbox_events.push({
              id: outboxEventId,
              business_id: businessId,
              event_type: "notification.requested",
              aggregate_type: "notification",
              aggregate_id: notificationId,
              aggregate_version: 1,
              correlation_id: args.p_correlation_id ?? randomUUID(),
              status: "PENDING",
              attempts: 0,
              max_attempts: 8,
              payload: {
                notification_id: notificationId,
                automation_id: args.p_automation_id ?? null,
                automation_trigger: args.p_automation_trigger ?? null,
                deduplication_key: dedupKey,
                channel: args.p_channel,
              },
              created_at: nowIso,
              updated_at: nowIso,
            });

            return {
              data: {
                enqueued: true,
                deduplicated: false,
                notificationId,
                outboxEventId,
              },
              error: null,
            };
          }
          if (fnName === "rpc_claim_outbox_events") {
            const batchSize = Number(args.p_batch_size ?? 25);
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
            const ev = this.outbox_events.find((e) => e.id === args.p_event_id);
            if (ev) ev.status = "COMPLETED";
            return { data: { status: "COMPLETED" }, error: null };
          }
          if (fnName === "rpc_fail_outbox_event") {
            const ev = this.outbox_events.find((e) => e.id === args.p_event_id);
            if (ev) {
              ev.status = "PENDING";
              ev.last_error = args.p_error_message;
            }
            return { data: { status: "PENDING" }, error: null };
          }
          return { data: null, error: { code: "PGRST202", message: "Not found" } };
        },
      },
    } as unknown as InsForgeClient;
  }
}

function seedBusiness(
  db: AutomationsMockDb,
  timezone = "America/Mexico_City"
) {
  const businessId = randomUUID();
  const ownerId = randomUUID();
  db.businesses.push({
    id: businessId,
    name: "Café Central",
    slug: "cafe-central",
    timezone,
    status: "ACTIVE",
  });
  db.business_memberships.push({
    id: randomUUID(),
    business_id: businessId,
    user_id: ownerId,
    role: "OWNER",
    status: "ACTIVE",
  });
  db.feature_usage.push({
    id: randomUUID(),
    business_id: businessId,
    feature_key: "loyalty.campaigns.monthly_limit",
    used_count: 3,
    limit_snapshot: 10,
  });
  return { businessId, ownerId };
}

function addCustomer(
  db: AutomationsMockDb,
  params: {
    businessId: string;
    fullName: string;
    email?: string | null;
    birthDate?: string | null;
    emailPromoConsent?: "GRANTED" | "REVOKED" | null;
    googlePromoConsent?: "GRANTED" | "REVOKED" | null;
    googleOpConsent?: "GRANTED" | "REVOKED" | null;
    hasGooglePass?: boolean;
    initialBalance?: number;
  }
) {
  const customerId = randomUUID();
  const accountId = randomUUID();
  const qrTokenHash = `qr-hash-${customerId.slice(0, 8)}`;

  db.customers.push({
    id: customerId,
    business_id: params.businessId,
    full_name: params.fullName,
    email: params.email ?? null,
    birth_date: params.birthDate ?? null,
    status: "ACTIVE",
  });
  db.loyalty_accounts.push({
    id: accountId,
    business_id: params.businessId,
    customer_id: customerId,
    program_id: randomUUID(),
    status: "ACTIVE",
    balance: params.initialBalance ?? 5,
    balance_version: 2,
  });
  db.loyalty_card_tokens.push({
    id: randomUUID(),
    business_id: params.businessId,
    loyalty_account_id: accountId,
    token_hash: qrTokenHash,
    status: "ACTIVE",
  });

  if (params.emailPromoConsent) {
    db.customer_consents.push({
      id: randomUUID(),
      business_id: params.businessId,
      customer_id: customerId,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status: params.emailPromoConsent,
    });
  }
  if (params.googlePromoConsent) {
    db.customer_consents.push({
      id: randomUUID(),
      business_id: params.businessId,
      customer_id: customerId,
      channel: "GOOGLE_WALLET",
      purpose: "PROMOTIONAL",
      consent_status: params.googlePromoConsent,
    });
  }
  if (params.googleOpConsent) {
    db.customer_consents.push({
      id: randomUUID(),
      business_id: params.businessId,
      customer_id: customerId,
      channel: "GOOGLE_WALLET",
      purpose: "OPERATIONAL",
      consent_status: params.googleOpConsent,
    });
  }
  if (params.hasGooglePass) {
    db.wallet_passes.push({
      id: randomUUID(),
      business_id: params.businessId,
      loyalty_account_id: accountId,
      platform: "GOOGLE",
      status: "ACTIVE",
    });
  }

  return { customerId, accountId, qrTokenHash };
}

describe("Phase 1 Automations — Unified Config, Timezone, Cycles, Consent & Concurrency", () => {
  it("1. Defaults rules to OFF, persists single config (enabled, message, plazo, channels), reloads cleanly, and rejects active rule with 0 channels", async () => {
    // Card editor defaults MUST be OFF too (no contradictory defaults!)
    const defaultDraft = createDefaultCardDraft("visitas");
    expect(defaultDraft.notifications.birthdayEnabled).toBe(false);
    expect(defaultDraft.notifications.inactivityEnabled).toBe(false);

    const db = new AutomationsMockDb();
    const { businessId, ownerId } = seedBusiness(db, "America/Mexico_City");
    const adminClient = db.createAdminClient();

    // Initial load (before saving): both rules OFF by default
    const initial = await getPhase1AutomationRules({
      adminClient,
      actorUserId: ownerId,
      businessId,
    });
    expect(initial.businessTimezone).toBe("America/Mexico_City");
    expect(initial.rules).toHaveLength(2);
    for (const r of initial.rules) {
      expect(r.enabled).toBe(false);
      expect(r.persisted).toBe(false);
    }

    // Cannot enable a rule with zero channels selected
    await expect(
      savePhase1AutomationRule({
        adminClient,
        actorUserId: ownerId,
        input: {
          businessId,
          triggerType: "BIRTHDAY",
          enabled: true,
          conditions: { daysBefore: 2 },
          templateConfig: {
            title: "¡Feliz cumple!",
            message: "Te regalamos un café esta semana.",
          },
          channelConfig: { email: false, googleWallet: false, appleWallet: false },
        },
      })
    ).rejects.toThrow(/al menos un canal/i);

    // Save via upsertNotificationAutomation (shared endpoint used by both Card Editor & Notification Center)
    await upsertNotificationAutomation({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "BIRTHDAY",
        enabled: true,
        conditions: { daysBefore: 2 },
        templateConfig: {
          title: "¡Feliz cumple en Café Central!",
          message: "Pasa por tu bebida de cumpleaños con nosotros.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });
    await savePhase1AutomationRule({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "INACTIVE_CUSTOMER",
        enabled: true,
        conditions: { inactivityDays: 14 },
        templateConfig: {
          title: "¡Te extrañamos!",
          message: "Hace 14 días que no nos visitas. ¡Vuelve pronto!",
        },
        channelConfig: { email: true, googleWallet: true, appleWallet: false },
      },
    });

    // Reload from DB: single authoritative configuration matches identically
    const reloaded = await getPhase1AutomationRules({
      adminClient,
      actorUserId: ownerId,
      businessId,
    });
    const bRule = reloaded.rules.find((r) => r.triggerType === "BIRTHDAY")!;
    const iRule = reloaded.rules.find(
      (r) => r.triggerType === "INACTIVE_CUSTOMER"
    )!;

    expect(bRule.enabled).toBe(true);
    expect(bRule.persisted).toBe(true);
    expect(bRule.conditions).toEqual({ daysBefore: 2 });
    expect(bRule.templateConfig.title).toBe("¡Feliz cumple en Café Central!");
    expect(bRule.templateConfig.message).toBe(
      "Pasa por tu bebida de cumpleaños con nosotros."
    );
    expect(bRule.channelConfig).toEqual({
      email: true,
      googleWallet: false,
      appleWallet: false,
    });

    expect(iRule.enabled).toBe(true);
    expect(iRule.conditions).toEqual({ inactivityDays: 14 });
    expect(iRule.channelConfig).toEqual({
      email: true,
      googleWallet: true,
      appleWallet: false,
    });
    expect(db.notification_automations).toHaveLength(2);
  });

  it("2. Respects business timezone across midnight boundary, omits missing birth_date, and never repeats the same birthday", async () => {
    // UTC instant: 2027-01-01T02:00:00.000Z
    // - In America/Mexico_City (UTC-6): 2026-12-31 20:00 -> local date = 2026-12-31
    // - In Asia/Tokyo (UTC+9):          2027-01-01 11:00 -> local date = 2027-01-01
    const instant = new Date("2027-01-01T02:00:00.000Z");

    const dbMx = new AutomationsMockDb();
    const { businessId: mxBiz, ownerId: mxOwner } = seedBusiness(
      dbMx,
      "America/Mexico_City"
    );
    const mxClient = dbMx.createAdminClient();

    await savePhase1AutomationRule({
      adminClient: mxClient,
      actorUserId: mxOwner,
      input: {
        businessId: mxBiz,
        triggerType: "BIRTHDAY",
        enabled: true,
        conditions: { daysBefore: 0 },
        templateConfig: {
          title: "¡Feliz cumpleaños!",
          message: "Disfruta tu beneficio de cumpleaños hoy.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });

    const dec31Customer = addCustomer(dbMx, {
      businessId: mxBiz,
      fullName: "Sofía 31-Dic",
      email: "sofia@example.com",
      birthDate: "1994-12-31",
      emailPromoConsent: "GRANTED",
    });
    addCustomer(dbMx, {
      businessId: mxBiz,
      fullName: "Mateo 01-Ene",
      email: "mateo@example.com",
      birthDate: "1992-01-01",
      emailPromoConsent: "GRANTED",
    });
    const noDateCustomer = addCustomer(dbMx, {
      businessId: mxBiz,
      fullName: "Carlos Sin Fecha",
      email: "carlos@example.com",
      birthDate: null,
      emailPromoConsent: "GRANTED",
    });

    // Dry-run first: zero DB writes, shows exact local date & skipped missing birth_date
    const dryMx = await previewBusinessAutomations({
      adminClient: mxClient,
      actorUserId: mxOwner,
      businessId: mxBiz,
      triggerType: "BIRTHDAY",
      referenceDate: instant,
    });
    expect(dryMx.localDate).toBe("2026-12-31");
    expect(dryMx.rules[0].wouldNotify).toHaveLength(1);
    expect(dryMx.rules[0].wouldNotify[0].customerId).toBe(
      dec31Customer.customerId
    );
    expect(dryMx.rules[0].counts.skippedMissingDate).toBe(1);
    expect(dryMx.rules[0].skipped).toContainEqual(
      expect.objectContaining({
        customerId: noDateCustomer.customerId,
        reasonCode: "MISSING_BIRTH_DATE",
      })
    );
    expect(dbMx.notifications).toHaveLength(0);
    expect(dbMx.outbox_events).toHaveLength(0);

    // Live evaluation in Mexico City -> enqueues ONLY Sofía (Dec 31)
    const liveMx1 = await evaluateBusinessAutomations({
      adminClient: mxClient,
      businessId: mxBiz,
      triggerType: "BIRTHDAY",
      dryRun: false,
      now: instant,
    });
    expect(liveMx1.totalEnqueued).toBe(1);
    expect(dbMx.notifications).toHaveLength(1);
    expect(dbMx.notifications[0].deduplication_key).toBe(
      buildBirthdayAutomationDedupKey({
        occurrenceYear: 2026,
        customerId: dec31Customer.customerId,
        channel: "EMAIL",
      })
    );
    expect(dbMx.outbox_events).toHaveLength(1);

    // Repeat evaluation for the SAME birthday (same day or later run in 2026) -> 0 duplicates!
    const liveMx2 = await evaluateBusinessAutomations({
      adminClient: mxClient,
      businessId: mxBiz,
      triggerType: "BIRTHDAY",
      dryRun: false,
      now: new Date("2027-01-01T04:30:00.000Z"), // Still 2026-12-31 22:30 in Mexico City
    });
    expect(liveMx2.totalEnqueued).toBe(0);
    expect(liveMx2.rules[0].counts.skippedAlreadyNotified).toBe(1);
    expect(dbMx.notifications).toHaveLength(1);
    expect(dbMx.outbox_events).toHaveLength(1);

    // Same exact UTC instant in Asia/Tokyo -> local date is 2027-01-01 -> Mateo matches instead!
    const dbTokyo = new AutomationsMockDb();
    const { businessId: jpBiz, ownerId: jpOwner } = seedBusiness(
      dbTokyo,
      "Asia/Tokyo"
    );
    const jpClient = dbTokyo.createAdminClient();
    await savePhase1AutomationRule({
      adminClient: jpClient,
      actorUserId: jpOwner,
      input: {
        businessId: jpBiz,
        triggerType: "BIRTHDAY",
        enabled: true,
        conditions: { daysBefore: 0 },
        templateConfig: {
          title: "¡Feliz cumpleaños!",
          message: "Disfruta tu beneficio de cumpleaños hoy.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });
    addCustomer(dbTokyo, {
      businessId: jpBiz,
      fullName: "Sofía 31-Dic",
      email: "sofia@example.com",
      birthDate: "1994-12-31",
      emailPromoConsent: "GRANTED",
    });
    const jan1Customer = addCustomer(dbTokyo, {
      businessId: jpBiz,
      fullName: "Mateo 01-Ene",
      email: "mateo@example.com",
      birthDate: "1992-01-01",
      emailPromoConsent: "GRANTED",
    });

    const dryTokyo = await previewBusinessAutomations({
      adminClient: jpClient,
      actorUserId: jpOwner,
      businessId: jpBiz,
      triggerType: "BIRTHDAY",
      referenceDate: instant,
    });
    expect(dryTokyo.localDate).toBe("2027-01-01");
    expect(dryTokyo.rules[0].wouldNotify).toHaveLength(1);
    expect(dryTokyo.rules[0].wouldNotify[0].customerId).toBe(
      jan1Customer.customerId
    );
  });

  it("3. INACTIVE_CUSTOMER sends at most 1 reminder per inactivity cycle, and starts a new cycle when the customer returns", async () => {
    const db = new AutomationsMockDb();
    const { businessId, ownerId } = seedBusiness(db, "America/Mexico_City");
    const adminClient = db.createAdminClient();

    await savePhase1AutomationRule({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "INACTIVE_CUSTOMER",
        enabled: true,
        conditions: { inactivityDays: 21 },
        templateConfig: {
          title: "¡Vuelve pronto!",
          message: "Extrañamos verte en Café Central.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });

    const c = addCustomer(db, {
      businessId,
      fullName: "Elena Visitante",
      email: "elena@example.com",
      emailPromoConsent: "GRANTED",
    });
    const neverVisited = addCustomer(db, {
      businessId,
      fullName: "Luis Sin Visitas",
      email: "luis@example.com",
      emailPromoConsent: "GRANTED",
    });

    // Visit #1: 2026-11-30 22:00 Mexico City (2026-12-01T04:00:00.000Z)
    const visit1Iso = "2026-12-01T04:00:00.000Z";
    db.commercial_operations.push({
      id: randomUUID(),
      business_id: businessId,
      customer_id: c.customerId,
      loyalty_account_id: c.accountId,
      operation_type: "VISIT",
      status: "COMPLETED",
      occurred_at: visit1Iso,
    });

    // At 2026-12-21T04:00:00Z -> still 2026-12-20 22:00 in Mexico City (20 local days) -> NOT due yet!
    const day20 = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "INACTIVE_CUSTOMER",
      dryRun: false,
      now: new Date("2026-12-21T04:00:00.000Z"),
    });
    expect(day20.localDate).toBe("2026-12-20");
    expect(day20.totalEnqueued).toBe(0);
    expect(day20.rules[0].skipped).toContainEqual(
      expect.objectContaining({
        customerId: neverVisited.customerId,
        reasonCode: "NO_RECORDED_VISIT",
      })
    );

    // At 2026-12-21T15:00:00Z -> 2026-12-21 09:00 in Mexico City (21 local days) -> enqueues 1 reminder!
    const day21 = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "INACTIVE_CUSTOMER",
      dryRun: false,
      now: new Date("2026-12-21T15:00:00.000Z"),
    });
    expect(day21.totalEnqueued).toBe(1);
    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0].deduplication_key).toBe(
      buildInactivityAutomationDedupKey({
        lastVisitIso: visit1Iso,
        customerId: c.customerId,
        channel: "EMAIL",
      })
    );

    // Day 25 & Day 35 in same cycle -> 0 additional reminders!
    const day35 = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "INACTIVE_CUSTOMER",
      dryRun: false,
      now: new Date("2027-01-04T15:00:00.000Z"),
    });
    expect(day35.totalEnqueued).toBe(0);
    expect(day35.rules[0].counts.skippedAlreadyNotified).toBe(1);
    expect(db.notifications).toHaveLength(1);

    // Customer returns! Visit #2 recorded on 2027-01-10 12:00 Mexico City (2027-01-10T18:00:00.000Z)
    const visit2Iso = "2027-01-10T18:00:00.000Z";
    db.commercial_operations.push({
      id: randomUUID(),
      business_id: businessId,
      customer_id: c.customerId,
      loyalty_account_id: c.accountId,
      operation_type: "PURCHASE",
      status: "COMPLETED",
      occurred_at: visit2Iso,
    });

    // 10 days after Visit #2 -> active again, 0 reminders
    const afterReturn = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "INACTIVE_CUSTOMER",
      dryRun: false,
      now: new Date("2027-01-20T18:00:00.000Z"),
    });
    expect(afterReturn.totalEnqueued).toBe(0);

    // 21 days after Visit #2 (2027-01-31) -> NEW inactivity cycle starts, 1 new reminder enqueued!
    const newCycle = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "INACTIVE_CUSTOMER",
      dryRun: false,
      now: new Date("2027-01-31T18:00:00.000Z"),
    });
    expect(newCycle.totalEnqueued).toBe(1);
    expect(db.notifications).toHaveLength(2);
    expect(db.notifications[1].deduplication_key).toBe(
      buildInactivityAutomationDedupKey({
        lastVisitIso: visit2Iso,
        customerId: c.customerId,
        channel: "EMAIL",
      })
    );
  });

  it("4. Dry-run works while rules are OFF; revoked consent before dispatch blocks real sending without deducting manual quota or altering balance/QR", async () => {
    const db = new AutomationsMockDb();
    const { businessId, ownerId } = seedBusiness(db, "America/Mexico_City");
    const adminClient = db.createAdminClient();

    // Rules are OFF by default!
    const custRevokedLater = addCustomer(db, {
      businessId,
      fullName: "Ana Revoca",
      email: "ana@example.com",
      birthDate: "1990-12-31",
      emailPromoConsent: "GRANTED",
      googlePromoConsent: null, // No Wallet promo consent!
      hasGooglePass: true,
      initialBalance: 7,
    });
    const custConsented = addCustomer(db, {
      businessId,
      fullName: "Diego Activo",
      email: "diego@example.com",
      birthDate: "1988-12-31",
      emailPromoConsent: "GRANTED",
      initialBalance: 12,
    });

    const evalNow = new Date("2026-12-31T18:00:00.000Z"); // 2026-12-31 12:00 Mexico City

    // Dry-run while rule is STILL OFF -> shows who would be notified & why, zero DB writes!
    const dryWhileOff = await previewBusinessAutomations({
      adminClient,
      actorUserId: ownerId,
      businessId,
      triggerType: "BIRTHDAY",
      ruleOverride: {
        triggerType: "BIRTHDAY",
        conditions: { daysBefore: 0 },
        templateConfig: {
          title: "¡Feliz cumple!",
          message: "Regalo de cumpleaños.",
        },
        channelConfig: { email: true, googleWallet: true, appleWallet: false },
      },
      referenceDate: evalNow,
    });
    expect(dryWhileOff.rules[0].wouldNotify).toHaveLength(2);
    // Ana has EMAIL consent but NO GOOGLE_WALLET promo consent -> only EMAIL eligible!
    const anaPreview = dryWhileOff.rules[0].wouldNotify.find(
      (w) => w.customerId === custRevokedLater.customerId
    )!;
    expect(anaPreview.channels).toEqual(["EMAIL"]);
    expect(dryWhileOff.rules[0].skipped).toContainEqual(
      expect.objectContaining({
        customerId: custRevokedLater.customerId,
        channel: "GOOGLE_WALLET",
        reasonCode: "NO_PROMOTIONAL_CONSENT",
      })
    );
    expect(db.notifications).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);

    // Scheduled evaluator while rule is STILL OFF -> enqueues 0
    const offRun = await runScheduledAutomationsEvaluation({
      adminClient,
      dryRun: false,
      now: evalNow,
    });
    expect(offRun.businessesEvaluated).toBe(0);
    expect(offRun.totalEnqueued).toBe(0);

    // Now enable BIRTHDAY on EMAIL + GOOGLE_WALLET and run evaluator
    await savePhase1AutomationRule({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "BIRTHDAY",
        enabled: true,
        conditions: { daysBefore: 0 },
        templateConfig: {
          title: "¡Feliz cumple!",
          message: "Regalo de cumpleaños.",
        },
        channelConfig: { email: true, googleWallet: true, appleWallet: false },
      },
    });

    const liveEval = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "BIRTHDAY",
      dryRun: false,
      now: evalNow,
    });
    expect(liveEval.totalEnqueued).toBe(2); // Ana (EMAIL) + Diego (EMAIL)

    // Ana REVOKES her EMAIL promotional consent AFTER enqueue and BEFORE Outbox dispatch!
    const anaConsent = db.customer_consents.find(
      (c) =>
        c.customer_id === custRevokedLater.customerId &&
        c.channel === "EMAIL" &&
        c.purpose === "PROMOTIONAL"
    )!;
    anaConsent.consent_status = "REVOKED";

    // Dispatch via existing Outbox pipeline with mocked Resend fetch
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ id: "resend_auto_001" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const anaNotif = db.notifications.find(
      (n) => n.customer_id === custRevokedLater.customerId
    )!;
    const diegoNotif = db.notifications.find(
      (n) => n.customer_id === custConsented.customerId
    )!;

    const anaDispatch = await processNotificationOutboxEvent({
      adminClient,
      businessId,
      notificationId: String(anaNotif.id),
      env: { RESEND_API_KEY: "re_test_key" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const diegoDispatch = await processNotificationOutboxEvent({
      adminClient,
      businessId,
      notificationId: String(diegoNotif.id),
      env: { RESEND_API_KEY: "re_test_key" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    // Ana MUST be skipped on pre-send re-check; ONLY Diego actually calls Resend!
    expect(anaDispatch.status).toBe("SKIPPED");
    expect(anaNotif.status).toBe("SKIPPED_NO_CONSENT");
    expect(diegoDispatch.status).toBe("ACCEPTED");
    expect(diegoNotif.status).toBe("ACCEPTED");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Manual campaign quota (`feature_usage`), balance, balance_version, and QR token are 100% UNTOUCHED!
    expect(db.feature_usage[0].used_count).toBe(3);
    expect(db.campaigns).toHaveLength(0);
    const anaAccount = db.loyalty_accounts.find(
      (a) => a.id === custRevokedLater.accountId
    )!;
    const diegoAccount = db.loyalty_accounts.find(
      (a) => a.id === custConsented.accountId
    )!;
    expect(anaAccount.balance).toBe(7);
    expect(anaAccount.balance_version).toBe(2);
    expect(diegoAccount.balance).toBe(12);
    expect(diegoAccount.balance_version).toBe(2);
    expect(
      db.loyalty_card_tokens.find(
        (t) => t.loyalty_account_id === custConsented.accountId
      )?.token_hash
    ).toBe(custConsented.qrTokenHash);
  });

  it("5. Two CONCURRENT scheduled evaluations produce strictly ONE notification and ONE outbox event (zero duplicates)", async () => {
    const db = new AutomationsMockDb();
    // Force interleaving so both concurrent evaluators read 0 existing notifications before either inserts!
    db.asyncDelayBeforeNotificationInsertMs = 15;
    const { businessId, ownerId } = seedBusiness(db, "America/Mexico_City");
    const adminClient = db.createAdminClient();

    await savePhase1AutomationRule({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "BIRTHDAY",
        enabled: true,
        conditions: { daysBefore: 0 },
        templateConfig: {
          title: "¡Feliz cumpleaños!",
          message: "Un regalo te espera hoy.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });
    await savePhase1AutomationRule({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "INACTIVE_CUSTOMER",
        enabled: true,
        conditions: { inactivityDays: 21 },
        templateConfig: {
          title: "¡Vuelve pronto!",
          message: "Te esperamos de vuelta en Café Central.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });

    const c = addCustomer(db, {
      businessId,
      fullName: "Valeria Concurrente",
      email: "valeria@example.com",
      birthDate: "1993-12-31",
      emailPromoConsent: "GRANTED",
    });
    db.commercial_operations.push({
      id: randomUUID(),
      business_id: businessId,
      customer_id: c.customerId,
      loyalty_account_id: c.accountId,
      operation_type: "VISIT",
      status: "COMPLETED",
      occurred_at: "2026-12-01T18:00:00.000Z",
    });

    const evalNow = new Date("2026-12-31T18:00:00.000Z");

    const [run1, run2] = await Promise.all([
      evaluateBusinessAutomations({
        adminClient,
        businessId,
        dryRun: false,
        now: evalNow,
      }),
      evaluateBusinessAutomations({
        adminClient,
        businessId,
        dryRun: false,
        now: evalNow,
      }),
    ]);

    // Total across BOTH concurrent runs: strictly 2 notifications (1 BIRTHDAY + 1 INACTIVE_CUSTOMER)
    // and strictly 2 outbox events — zero duplicates!
    expect(run1.totalEnqueued + run2.totalEnqueued).toBe(2);
    expect(
      run1.totalDeduplicatedConcurrent + run2.totalDeduplicatedConcurrent
    ).toBe(2);
    expect(db.notifications).toHaveLength(2);
    expect(db.outbox_events).toHaveLength(2);
    expect(
      db.outbox_events.every((e) => e.event_type === "notification.requested")
    ).toBe(true);

    // Confirm existing processOutboxBatch claims & completes both via customHandler cleanly
    const handledIds: string[] = [];
    const batchSummary = await processOutboxBatch({
      adminClient,
      customHandlers: {
        "notification.requested": async (ev) => {
          handledIds.push(String(ev.aggregate_id));
        },
      },
    });
    expect(batchSummary.claimed).toBe(2);
    expect(batchSummary.completed).toBe(2);
    expect(new Set(handledIds).size).toBe(2);
  });

  it("6. Atomic 0018 rollback on outbox failure leaves 0 rows, retry succeeds cleanly, and missing 0018 fails closed with 503", async () => {
    const db = new AutomationsMockDb();
    const { businessId, ownerId } = seedBusiness(db, "America/Mexico_City");
    const adminClient = db.createAdminClient();

    await savePhase1AutomationRule({
      adminClient,
      actorUserId: ownerId,
      input: {
        businessId,
        triggerType: "BIRTHDAY",
        enabled: true,
        conditions: { daysBefore: 0 },
        templateConfig: {
          title: "¡Feliz cumpleaños!",
          message: "Mensaje atómico 0018.",
        },
        channelConfig: { email: true, googleWallet: false, appleWallet: false },
      },
    });
    addCustomer(db, {
      businessId,
      fullName: "Lucía Atómica",
      email: "lucia@example.com",
      birthDate: "1995-12-31",
      emailPromoConsent: "GRANTED",
    });

    const evalNow = new Date("2026-12-31T18:00:00.000Z");

    // A. Missing migration 0018 (PGRST202) -> fails closed 503, 0 notifications, 0 outbox events
    db.enableAtomicAutomationRpc = false;
    await expect(
      evaluateBusinessAutomations({
        adminClient,
        businessId,
        triggerType: "BIRTHDAY",
        dryRun: false,
        now: evalNow,
      })
    ).rejects.toMatchObject({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: expect.stringMatching(/0018/),
    });
    expect(db.notifications).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);
    db.enableAtomicAutomationRpc = true;

    // B. Forced failure during outbox_events insert -> rolls back BOTH tables (0/0)
    db.failOutboxInsert = true;
    await expect(
      evaluateBusinessAutomations({
        adminClient,
        businessId,
        triggerType: "BIRTHDAY",
        dryRun: false,
        now: evalNow,
      })
    ).rejects.toThrow(/FORCED_OUTBOX_FAILURE/);
    expect(db.notifications).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);

    // C. Retry after clearing failure -> succeeds cleanly (1 notification + 1 outbox event)
    db.failOutboxInsert = false;
    const retried = await evaluateBusinessAutomations({
      adminClient,
      businessId,
      triggerType: "BIRTHDAY",
      dryRun: false,
      now: evalNow,
    });
    expect(retried.totalEnqueued).toBe(1);
    expect(db.notifications).toHaveLength(1);
    expect(db.outbox_events).toHaveLength(1);

    // D. Migration 0018 SQL file present with strict role grants
    const mig0018 = fs.readFileSync(
      path.join(
        process.cwd(),
        "docs",
        "migrations",
        "0018_atomic_automation_notification_enqueue.sql"
      ),
      "utf8"
    );
    expect(mig0018).toContain(
      "CREATE OR REPLACE FUNCTION public.rpc_enqueue_automation_notification"
    );
    expect(mig0018).toContain("FROM PUBLIC, anon, authenticated");
    expect(mig0018).toContain("TO project_admin");
  });

  it("7. POST /api/notifications/automations/evaluate strictly rejects unknown keys and invalid JSON with 400, accepts {} for cron, and preserves businessId + dryRun", async () => {
    const prevSecret = process.env.PULSO_OUTBOX_CRON_SECRET;
    process.env.PULSO_OUTBOX_CRON_SECRET = "test-cron-secret-automations-0018";

    const db = new AutomationsMockDb();
    const { businessId: targetBizId, ownerId: targetOwnerId } = seedBusiness(
      db,
      "America/Mexico_City"
    );
    const { businessId: otherBizId, ownerId: otherOwnerId } = seedBusiness(
      db,
      "America/Mexico_City"
    );
    const adminClient = db.createAdminClient();

    // Seed an active BIRTHDAY rule & matching customer on BOTH businesses so any
    // accidental live evaluation or dropped businessId filter would enqueue rows!
    for (const [bizId, ownId, email] of [
      [targetBizId, targetOwnerId, "target@example.com"],
      [otherBizId, otherOwnerId, "other@example.com"],
    ] as const) {
      await savePhase1AutomationRule({
        adminClient,
        actorUserId: ownId,
        input: {
          businessId: bizId,
          triggerType: "BIRTHDAY",
          enabled: true,
          conditions: { daysBefore: 0 },
          templateConfig: {
            title: "¡Feliz cumpleaños!",
            message: "Regalo de cumpleaños.",
          },
          channelConfig: { email: true, googleWallet: false, appleWallet: false },
        },
      });
      addCustomer(db, {
        businessId: bizId,
        fullName: "Cliente Cumple",
        email,
        birthDate: "1995-12-31",
        emailPromoConsent: "GRANTED",
      });
    }

    const evalSpy = vi.spyOn(
      await import("@/lib/features/notifications/automation-evaluator"),
      "runScheduledAutomationsEvaluation"
    );
    const adminClientModule = await import("@/lib/insforge/admin-client");
    const adminSpy = vi
      .spyOn(adminClientModule, "createInsForgeAdminClient")
      .mockReturnValue(adminClient);

    const sendEvaluate = (body: string) =>
      evaluateAutomationsRoutePost(
        new Request(
          "http://localhost:3000/api/notifications/automations/evaluate",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-pulso-cron-secret": "test-cron-secret-automations-0018",
            },
            body,
          }
        )
      );

    try {
      // A. Invalid JSON, empty body, null, arrays, primitives, typos & unknown keys (alone or mixed with valid keys) -> 400
      const invalidPayloads = [
        "{invalid json",
        "",
        "[]",
        "null",
        "123",
        '"hello"',
        JSON.stringify({ businessID: targetBizId }),
        JSON.stringify({ dryrun: true }),
        JSON.stringify({
          businessId: targetBizId,
          dryRun: true,
          unknownFlag: true,
        }),
      ];

      for (const badBody of invalidPayloads) {
        const res = await sendEvaluate(badBody);
        expect(res.status).toBe(400);
        const json = (await res.json()) as {
          ok: boolean;
          error?: { code?: string };
        };
        expect(json.ok).toBe(false);
        expect(json.error?.code).toBe("VALIDATION_ERROR");
      }

      // Neither evaluator nor adminClient was invoked, and ZERO rows were enqueued!
      expect(evalSpy).not.toHaveBeenCalled();
      expect(adminSpy).not.toHaveBeenCalled();
      expect(db.notifications).toHaveLength(0);
      expect(db.outbox_events).toHaveLength(0);

      // B. Valid filtered dry-run preserves businessId filter & dryRun=true without enqueuing anything
      const dryFilteredRes = await sendEvaluate(
        JSON.stringify({
          businessId: targetBizId,
          dryRun: true,
        })
      );
      expect(dryFilteredRes.status).toBe(200);
      const dryFilteredJson = (await dryFilteredRes.json()) as {
        ok: boolean;
        data?: {
          dryRun?: boolean;
          businessesEvaluated?: number;
          totalEnqueued?: number;
          results?: Array<{ businessId: string }>;
        };
      };
      expect(dryFilteredJson.ok).toBe(true);
      expect(dryFilteredJson.data?.dryRun).toBe(true);
      expect(dryFilteredJson.data?.businessesEvaluated).toBe(1);
      expect(dryFilteredJson.data?.results?.map((r) => r.businessId)).toEqual([
        targetBizId,
      ]);
      expect(dryFilteredJson.data?.totalEnqueued).toBe(0);
      expect(evalSpy).toHaveBeenCalledTimes(1);
      expect(evalSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          businessId: targetBizId,
          dryRun: true,
        })
      );
      expect(db.notifications).toHaveLength(0);
      expect(db.outbox_events).toHaveLength(0);

      // C. Explicit `{}` remains valid for the scheduled cron request -> HTTP 200
      const emptyCronDb = new AutomationsMockDb();
      adminSpy.mockReturnValue(emptyCronDb.createAdminClient());
      const okRes = await sendEvaluate("{}");
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as {
        ok: boolean;
        data?: {
          dryRun?: boolean;
          businessesEvaluated?: number;
          totalEnqueued?: number;
        };
      };
      expect(okJson.ok).toBe(true);
      expect(okJson.data?.dryRun).toBe(false);
      expect(okJson.data?.businessesEvaluated).toBe(0);
      expect(okJson.data?.totalEnqueued).toBe(0);
      expect(evalSpy).toHaveBeenCalledTimes(2);
      expect(evalSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          businessId: undefined,
          dryRun: false,
        })
      );
    } finally {
      evalSpy.mockRestore();
      adminSpy.mockRestore();
      if (prevSecret === undefined) {
        delete process.env.PULSO_OUTBOX_CRON_SECRET;
      } else {
        process.env.PULSO_OUTBOX_CRON_SECRET = prevSecret;
      }
    }
  });
});
