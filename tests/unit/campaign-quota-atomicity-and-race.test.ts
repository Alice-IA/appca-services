import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  createOrLaunchCampaign,
  handleCampaignAction,
} from "@/lib/features/campaigns/campaign-center-service";
import { processCampaignDispatchOutboxEvent } from "@/lib/features/notifications/batch-campaign-dispatcher";
import { processSingleCampaignOutboxEvent } from "@/lib/features/outbox/outbox-processor";

type Row = Record<string, unknown>;

/**
 * In-memory mock harness (NOT real PostgreSQL) simulating migration 0017's single-transaction
 * `rpc_create_and_enqueue_campaign` & `rpc_launch_draft_campaign` (with snapshot rollback on error),
 * as well as `enableAtomicRpcs: false` (`PGRST202`) to verify strict fail-closed behavior when
 * migration 0017 is unavailable.
 */
class QuotaAtomicityMockDb {
  businesses: Row[] = [];
  business_memberships: Row[] = [];
  products: Row[] = [];
  billing_plans: Row[] = [];
  plan_entitlements: Row[] = [];
  subscriptions: Row[] = [];
  branches: Row[] = [];
  product_branch_assignments: Row[] = [];
  feature_usage: Row[] = [];
  customers: Row[] = [];
  customer_consents: Row[] = [];
  loyalty_accounts: Row[] = [];
  campaigns: Row[] = [];
  promotions: Row[] = [];
  promotion_branches: Row[] = [];
  campaign_recipients: Row[] = [];
  notification_deliveries: Row[] = [];
  outbox_events: Row[] = [];
  audit_logs: Row[] = [];
  roles: Row[] = [];
  permissions: Row[] = [];
  role_permissions: Row[] = [];
  membership_permission_grants: Row[] = [];
  wallet_passes: Row[] = [];

  enableAtomicRpcs = false;
  failInsertTable: string | null = null;
  failConsumeUsage = false;
  eventTimeline: string[] = [];

  private getTable(name: string): Row[] {
    const map: Record<string, Row[]> = {
      businesses: this.businesses,
      business_memberships: this.business_memberships,
      products: this.products,
      billing_plans: this.billing_plans,
      plan_entitlements: this.plan_entitlements,
      subscriptions: this.subscriptions,
      branches: this.branches,
      product_branch_assignments: this.product_branch_assignments,
      feature_usage: this.feature_usage,
      customers: this.customers,
      customer_consents: this.customer_consents,
      loyalty_accounts: this.loyalty_accounts,
      campaigns: this.campaigns,
      promotions: this.promotions,
      promotion_branches: this.promotion_branches,
      campaign_recipients: this.campaign_recipients,
      notification_deliveries: this.notification_deliveries,
      outbox_events: this.outbox_events,
      audit_logs: this.audit_logs,
      roles: this.roles,
      permissions: this.permissions,
      role_permissions: this.role_permissions,
      membership_permission_grants: this.membership_permission_grants,
      wallet_passes: this.wallet_passes,
    };
    const rows = map[name];
    if (!rows) throw new Error(`Unexpected mock table: ${name}`);
    return rows;
  }

  private hydrate(table: string, row: Row): Row {
    if (table === "subscriptions") {
      return {
        ...row,
        billing_plans: this.billing_plans.find((p) => p.id === row.plan_id) ?? null,
        products: this.products.find((p) => p.id === row.product_id) ?? null,
      };
    }
    if (table === "campaigns") {
      return {
        ...row,
        businesses: this.businesses.find((b) => b.id === row.business_id) ?? null,
      };
    }
    if (table === "campaign_recipients") {
      return {
        ...row,
        customers: this.customers.find((c) => c.id === row.customer_id) ?? null,
      };
    }
    return { ...row };
  }

  private consumeQuotaInMemory(businessId: string, featureKey: string, inc = 1) {
    this.eventTimeline.push("consumeUsage");
    if (this.failConsumeUsage) {
      return {
        data: null,
        error: { message: "Simulated consumeUsage failure" },
      };
    }
    const sub = this.subscriptions.find(
      (s) => s.business_id === businessId && s.status === "active"
    );
    const plan = sub
      ? this.billing_plans.find((p) => p.id === sub.plan_id)
      : null;
    const ent = plan
      ? this.plan_entitlements.find(
          (e) => e.plan_id === plan.id && e.feature_key === featureKey
        )
      : null;
    const limit = Number(ent?.limit_value ?? 0);
    let usage = this.feature_usage.find(
      (u) => u.business_id === businessId && u.feature_key === featureKey
    );
    if (!usage) {
      usage = {
        id: randomUUID(),
        business_id: businessId,
        product_id: sub?.product_id ?? randomUUID(),
        feature_key: featureKey,
        period_start: sub?.current_period_start ?? "2026-12-25T17:01:52.000Z",
        period_end: sub?.current_period_end ?? "2027-01-25T17:01:52.000Z",
        used_count: 0,
        limit_snapshot: limit,
      };
      this.feature_usage.push(usage);
    }
    const used = Number(usage.used_count ?? 0);
    if (used + inc > limit) {
      return {
        data: null,
        error: {
          message: `QUOTA_EXCEEDED: Alcanzaste el límite de ${featureKey} (${used} / ${limit}) para este periodo.`,
        },
      };
    }
    usage.used_count = used + inc;
    usage.limit_snapshot = limit;
    return {
      data: {
        productId: usage.product_id,
        productCode: "loyalty",
        featureKey,
        usedCount: usage.used_count,
        limit,
        remaining: limit - Number(usage.used_count),
        periodStart: usage.period_start,
        periodEnd: usage.period_end,
      },
      error: null,
    };
  }

  private snapshotMutableTables() {
    return {
      feature_usage: structuredClone(this.feature_usage),
      campaigns: structuredClone(this.campaigns),
      promotions: structuredClone(this.promotions),
      promotion_branches: structuredClone(this.promotion_branches),
      campaign_recipients: structuredClone(this.campaign_recipients),
      outbox_events: structuredClone(this.outbox_events),
      audit_logs: structuredClone(this.audit_logs),
    };
  }

  private restoreSnapshot(snap: ReturnType<QuotaAtomicityMockDb["snapshotMutableTables"]>) {
    this.feature_usage = snap.feature_usage;
    this.campaigns = snap.campaigns;
    this.promotions = snap.promotions;
    this.promotion_branches = snap.promotion_branches;
    this.campaign_recipients = snap.campaign_recipients;
    this.outbox_events = snap.outbox_events;
    this.audit_logs = snap.audit_logs;
  }

  createAdminClient(): InsForgeClient {
    const makeQuery = (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let limitCount: number | null = null;
      let orderSpec: { col: string; asc: boolean } | null = null;
      let pendingOp: "select" | "insert" | "update" | "delete" = "select";
      let payloadRows: Row[] = [];
      let patch: Row | null = null;

      const applyFilters = (rows: Row[]) => {
        let out = rows.filter((r) => filters.every((f) => f(r)));
        if (orderSpec) {
          const { col, asc } = orderSpec;
          out = [...out].sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return asc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (limitCount !== null) out = out.slice(0, limitCount);
        return out;
      };

      const execute = async (): Promise<{ data: unknown; error: unknown }> => {
        const rows = this.getTable(table);

        if (pendingOp === "insert") {
          this.eventTimeline.push(`insert:${table}`);
          if (this.failInsertTable === table) {
            return {
              data: null,
              error: { message: `Simulated insert error on ${table}` },
            };
          }
          const created = payloadRows.map((item) => {
            const nowIso = new Date().toISOString();
            const rec: Row = {
              id: item.id ?? randomUUID(),
              created_at: item.created_at ?? nowIso,
              updated_at: item.updated_at ?? nowIso,
              ...item,
            };
            rows.push(rec);
            return this.hydrate(table, rec);
          });
          return { data: created, error: null };
        }

        if (pendingOp === "update") {
          this.eventTimeline.push(`update:${table}`);
          const matched = applyFilters(rows);
          const nowIso = new Date().toISOString();
          for (const m of matched) {
            const idx = rows.findIndex((r) => r.id === m.id);
            if (idx >= 0 && patch) {
              rows[idx] = { ...rows[idx], ...patch, updated_at: nowIso };
            }
          }
          return {
            data: matched.map((m) => {
              const latest = rows.find((r) => r.id === m.id) ?? m;
              return this.hydrate(table, latest);
            }),
            error: null,
          };
        }

        if (pendingOp === "delete") {
          this.eventTimeline.push(`delete:${table}`);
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
          const arr = Array.isArray(res.data) ? res.data : [];
          return { data: arr[0] ?? null, error: res.error };
        },
        async single() {
          const res = await execute();
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          if (!arr[0]) return { data: null, error: { message: "No rows matched" } };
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
          if (fnName === "rpc_consume_product_feature_usage") {
            return this.consumeQuotaInMemory(
              String(args.p_business_id),
              String(args.p_feature_key),
              Number(args.p_increment ?? 1)
            );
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

          if (!this.enableAtomicRpcs) {
            return {
              data: null,
              error: {
                code: "PGRST202",
                message: `Could not find the function ${fnName}`,
              },
            };
          }

          // Simulate migration 0017 single-transaction RPCs with atomic rollback
          if (fnName === "rpc_create_and_enqueue_campaign") {
            const snap = this.snapshotMutableTables();
            try {
              const businessId = String(args.p_business_id);
              const idemKey =
                typeof args.p_idempotency_key === "string" &&
                args.p_idempotency_key.trim()
                  ? args.p_idempotency_key.trim()
                  : null;

              if (idemKey) {
                const existing = this.campaigns.find(
                  (c) =>
                    c.business_id === businessId &&
                    (c.idempotency_key === idemKey ||
                      (c.audience_snapshot as Row | null)?.idempotency_key ===
                        idemKey)
                );
                if (existing) {
                  const promo =
                    this.promotions.find((p) => p.campaign_id === existing.id) ??
                    null;
                  const existingSnap = (existing.audience_snapshot as Row | null) ?? {};
                  return {
                    data: {
                      idempotentReplay: true,
                      campaign: existing,
                      promotion: promo,
                      quotaConsumed: Boolean(existingSnap.quota_consumed),
                      eligibleCount: Number(existingSnap.eligible_count ?? 0),
                      excludedNoConsent: Number(
                        existingSnap.excluded_no_consent ?? 0
                      ),
                    },
                    error: null,
                  };
                }
              }

              const recipients = Array.from(
                new Set((args.p_recipient_ids as string[] | undefined) ?? [])
              );
              const mode = String(args.p_dispatch_mode ?? "DRAFT");
              const isLive = mode !== "DRAFT";
              const shouldConsume = isLive && recipients.length > 0;

              if (shouldConsume) {
                const usageRes = this.consumeQuotaInMemory(
                  businessId,
                  "loyalty.campaigns.monthly_limit",
                  1
                );
                if (usageRes.error) {
                  this.restoreSnapshot(snap);
                  return { data: null, error: usageRes.error };
                }
              }

              if (this.failInsertTable === "campaigns") {
                throw new Error("Simulated campaigns insert error");
              }

              const nowIso = new Date().toISOString();
              const status =
                mode === "DRAFT"
                  ? "DRAFT"
                  : mode === "SCHEDULE" && recipients.length > 0
                    ? "SCHEDULED"
                    : mode === "SEND_NOW" && recipients.length > 0
                      ? "DISPATCHING"
                      : "COMPLETED";
              const campId = randomUUID();
              const campRow: Row = {
                id: campId,
                business_id: businessId,
                name: args.p_name,
                campaign_type: args.p_campaign_type,
                audience_type: args.p_audience_type,
                channel: args.p_channel,
                title: args.p_title,
                message: args.p_message,
                audience_config: args.p_audience_config,
                channel_config: args.p_channel_config,
                audience_snapshot: {
                  segment:
                    (args.p_audience_config as Row | null)?.segment ?? "ALL",
                  eligible_count: recipients.length,
                  excluded_no_consent: Number(args.p_excluded_no_consent ?? 0),
                  quota_consumed: shouldConsume,
                  ...(idemKey ? { idempotency_key: idemKey } : {}),
                },
                idempotency_key: idemKey,
                status,
                created_at: nowIso,
                updated_at: nowIso,
              };
              this.campaigns.push(campRow);

              if (shouldConsume) {
                if (this.failInsertTable === "campaign_recipients") {
                  throw new Error("Simulated campaign_recipients insert error");
                }
                for (const cid of recipients) {
                  this.campaign_recipients.push({
                    id: randomUUID(),
                    business_id: businessId,
                    campaign_id: campId,
                    customer_id: cid,
                    eligibility_status: "ELIGIBLE",
                  });
                }

                if (this.failInsertTable === "outbox_events") {
                  throw new Error("Simulated outbox_events insert error");
                }
                this.outbox_events.push({
                  id: randomUUID(),
                  business_id: businessId,
                  event_type: "campaign.dispatch.requested",
                  aggregate_type: "campaign",
                  aggregate_id: campId,
                  aggregate_version: 1,
                  status: "PENDING",
                  attempts: 0,
                  max_attempts: 8,
                  payload: {
                    campaign_id: campId,
                    channels: args.p_channel_config,
                    recipient_count: recipients.length,
                    quota_confirmed: true,
                  },
                  created_at: nowIso,
                });
              }

              return {
                data: {
                  idempotentReplay: false,
                  campaign: campRow,
                  promotion: null,
                  quotaConsumed: shouldConsume,
                  eligibleCount: recipients.length,
                  excludedNoConsent: Number(args.p_excluded_no_consent ?? 0),
                },
                error: null,
              };
            } catch (err) {
              this.restoreSnapshot(snap);
              return {
                data: null,
                error: {
                  message: err instanceof Error ? err.message : "RPC failed",
                },
              };
            }
          }

          if (fnName === "rpc_launch_draft_campaign") {
            const snap = this.snapshotMutableTables();
            try {
              const businessId = String(args.p_business_id);
              const campaignId = String(args.p_campaign_id);
              const idemKey =
                typeof args.p_idempotency_key === "string" &&
                args.p_idempotency_key.trim()
                  ? args.p_idempotency_key.trim()
                  : null;
              const camp = this.campaigns.find(
                (c) => c.business_id === businessId && c.id === campaignId
              );
              if (!camp) {
                return {
                  data: null,
                  error: { message: "NOT_FOUND: Campaña no encontrada." },
                };
              }
              const curSnap = (camp.audience_snapshot as Row | null) ?? {};
              if (camp.status !== "DRAFT") {
                if (
                  idemKey &&
                  (camp.launch_idempotency_key === idemKey ||
                    curSnap.launch_idempotency_key === idemKey)
                ) {
                  return {
                    data: {
                      idempotentReplay: true,
                      campaign: camp,
                      quotaConsumed: Boolean(curSnap.quota_consumed),
                    },
                    error: null,
                  };
                }
                return {
                  data: null,
                  error: {
                    message:
                      "CONFLICT: Solo pueden enviarse campañas en estado borrador.",
                  },
                };
              }

              const recipients = Array.from(
                new Set((args.p_recipient_ids as string[] | undefined) ?? [])
              );
              const alreadyQueued = this.outbox_events.some(
                (e) =>
                  e.business_id === businessId &&
                  e.aggregate_type === "campaign" &&
                  e.aggregate_id === campaignId &&
                  e.event_type === "campaign.dispatch.requested"
              );
              const shouldConsume =
                recipients.length > 0 &&
                !curSnap.quota_consumed &&
                !alreadyQueued;

              if (shouldConsume) {
                const usageRes = this.consumeQuotaInMemory(
                  businessId,
                  "loyalty.campaigns.monthly_limit",
                  1
                );
                if (usageRes.error) {
                  this.restoreSnapshot(snap);
                  return { data: null, error: usageRes.error };
                }
              }

              const nowIso = new Date().toISOString();
              camp.status = recipients.length > 0 ? "DISPATCHING" : "COMPLETED";
              camp.started_at = nowIso;
              camp.launch_idempotency_key = idemKey;
              camp.audience_snapshot = {
                ...curSnap,
                eligible_count: recipients.length,
                excluded_no_consent: Number(args.p_excluded_no_consent ?? 0),
                quota_consumed: Boolean(curSnap.quota_consumed || shouldConsume),
                ...(idemKey ? { launch_idempotency_key: idemKey } : {}),
              };

              if (recipients.length > 0 && !alreadyQueued) {
                if (this.failInsertTable === "campaign_recipients") {
                  throw new Error("Simulated campaign_recipients insert error");
                }
                for (const cid of recipients) {
                  this.campaign_recipients.push({
                    id: randomUUID(),
                    business_id: businessId,
                    campaign_id: campaignId,
                    customer_id: cid,
                    eligibility_status: "ELIGIBLE",
                  });
                }
                if (this.failInsertTable === "outbox_events") {
                  throw new Error("Simulated outbox_events insert error");
                }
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
                  created_at: nowIso,
                });
              }

              return {
                data: {
                  idempotentReplay: false,
                  campaign: camp,
                  quotaConsumed: shouldConsume,
                },
                error: null,
              };
            } catch (err) {
              this.restoreSnapshot(snap);
              return {
                data: null,
                error: {
                  message: err instanceof Error ? err.message : "RPC failed",
                },
              };
            }
          }

          return { data: null, error: { code: "PGRST202", message: "Not found" } };
        },
      },
    } as unknown as InsForgeClient;
  }
}

function seedLastUnitBusiness(db: QuotaAtomicityMockDb, initialUsed = 9, limit = 10) {
  const businessId = randomUUID();
  const ownerUserId = randomUUID();
  const productId = randomUUID();
  const planId = randomUUID();
  const branchId = randomUUID();
  const customerId = randomUUID();

  db.businesses.push({ id: businessId, name: "FonDue", status: "ACTIVE" });
  db.business_memberships.push({
    id: randomUUID(),
    business_id: businessId,
    user_id: ownerUserId,
    role: "OWNER",
    status: "ACTIVE",
  });
  db.products.push({
    id: productId,
    code: "loyalty",
    name: "Appca Loyalty",
    status: "ACTIVE",
  });
  db.billing_plans.push({
    id: planId,
    product_id: productId,
    code: "ENTERPRISE",
    name: "Enterprise",
    active: true,
  });
  db.plan_entitlements.push(
    {
      plan_id: planId,
      feature_key: "loyalty.campaigns.monthly_limit",
      enabled: true,
      limit_value: limit,
    },
    {
      plan_id: planId,
      feature_key: "loyalty.campaigns.manual",
      enabled: true,
      limit_value: null,
    },
    {
      plan_id: planId,
      feature_key: "loyalty.coupons.enabled",
      enabled: true,
      limit_value: null,
    }
  );
  db.subscriptions.push({
    id: randomUUID(),
    business_id: businessId,
    product_id: productId,
    plan_id: planId,
    status: "active",
    current_period_start: "2026-12-25T17:01:52.000Z",
    current_period_end: "2027-01-25T17:01:52.000Z",
    updated_at: "2026-12-30T05:43:40.767Z",
  });
  db.feature_usage.push({
    id: randomUUID(),
    business_id: businessId,
    product_id: productId,
    feature_key: "loyalty.campaigns.monthly_limit",
    period_start: "2026-12-25T17:01:52.000Z",
    period_end: "2027-01-25T17:01:52.000Z",
    used_count: initialUsed,
    limit_snapshot: limit,
  });
  db.branches.push({
    id: branchId,
    business_id: businessId,
    name: "Sucursal",
    status: "ACTIVE",
  });
  db.product_branch_assignments.push({
    id: randomUUID(),
    business_id: businessId,
    product_id: productId,
    branch_id: branchId,
    enabled: true,
  });
  db.customers.push({
    id: customerId,
    business_id: businessId,
    full_name: "Ana Elegible",
    email: "ana@example.com",
    status: "ACTIVE",
  });
  db.customer_consents.push({
    id: randomUUID(),
    business_id: businessId,
    customer_id: customerId,
    channel: "EMAIL",
    purpose: "PROMOTIONAL",
    consent_status: "GRANTED",
  });

  return { businessId, ownerUserId, customerId };
}

describe("Campaign Quota & Dispatch Atomicity — Atomic RPC mode (0017 mock)", () => {
  it("1. Two campaigns competing for the LAST quota unit: strictly ONE consumes quota and gets an outbox event", async () => {
    const db = new QuotaAtomicityMockDb();
    db.enableAtomicRpcs = true;
    const { businessId, ownerUserId } = seedLastUnitBusiness(db, 9, 10);
    const adminClient = db.createAdminClient();

    const results = await Promise.allSettled([
      createOrLaunchCampaign({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Campaña Carrera A",
          campaignType: "ANNOUNCEMENT",
          title: "Carrera A",
          message: "Compitiendo por la última unidad A.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SEND_NOW",
          idempotencyKey: `race-a-${randomUUID()}`,
        },
      }),
      createOrLaunchCampaign({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Campaña Carrera B",
          campaignType: "ANNOUNCEMENT",
          title: "Carrera B",
          message: "Compitiendo por la última unidad B.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SEND_NOW",
          idempotencyKey: `race-b-${randomUUID()}`,
        },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(db.feature_usage[0].used_count).toBe(10);
    expect(db.campaigns).toHaveLength(1);
    expect(db.outbox_events).toHaveLength(1);
    expect(db.outbox_events[0].aggregate_id).toBe(db.campaigns[0].id);
    expect(
      (db.campaigns[0].audience_snapshot as Row).quota_consumed
    ).toBe(true);
  });

  it("2. Failure in quota deduction OR enqueuing leaves zero sends and zero orphan quota; failed LAUNCH_DRAFT stays DRAFT and can be retried", async () => {
    const db = new QuotaAtomicityMockDb();
    db.enableAtomicRpcs = true;
    const { businessId, ownerUserId } = seedLastUnitBusiness(db, 4, 10);
    const adminClient = db.createAdminClient();

    // A. Failure during consumeUsage on SEND_NOW -> 0 campaigns, 0 outbox events, quota unchanged (4)
    db.failConsumeUsage = true;
    await expect(
      createOrLaunchCampaign({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Fallo descuento",
          campaignType: "ANNOUNCEMENT",
          title: "Fallo",
          message: "Debe fallar sin publicar evento ni quemar cuota.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SEND_NOW",
        },
      })
    ).rejects.toThrow();
    db.failConsumeUsage = false;

    expect(db.campaigns).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);
    expect(db.feature_usage[0].used_count).toBe(4);
    expect(db.eventTimeline.includes("insert:outbox_events")).toBe(false);

    // B. Failure during outbox enqueue on SEND_NOW -> 0 campaigns, 0 outbox events, quota unchanged (4)
    db.failInsertTable = "outbox_events";
    await expect(
      createOrLaunchCampaign({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Fallo encolado",
          campaignType: "ANNOUNCEMENT",
          title: "Fallo encolado",
          message: "Debe revertirse sin consumo huérfano.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SEND_NOW",
        },
      })
    ).rejects.toThrow();
    db.failInsertTable = null;

    expect(db.campaigns).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);
    expect(db.feature_usage[0].used_count).toBe(4);

    // C. Save a DRAFT (consumes 0), fail LAUNCH_DRAFT on consumeUsage, then fail on outbox_events,
    //    verify DRAFT stays retryable both times, then succeed on retry with exactly +1 quota!
    const draft = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Borrador Reintentable",
        campaignType: "ANNOUNCEMENT",
        title: "Borrador",
        message: "Debe poder reintentarse tras fallos.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "DRAFT",
      },
    });
    const draftId = String(draft.campaign.id);
    expect(db.feature_usage[0].used_count).toBe(4);

    // C1. Fail on consumeUsage
    db.failConsumeUsage = true;
    await expect(
      handleCampaignAction({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          campaignId: draftId,
          action: "LAUNCH_DRAFT",
          idempotencyKey: `launch-draft:${draftId}`,
        },
      })
    ).rejects.toThrow();
    db.failConsumeUsage = false;
    expect(db.campaigns.find((c) => c.id === draftId)?.status).toBe("DRAFT");
    expect(db.outbox_events).toHaveLength(0);
    expect(db.feature_usage[0].used_count).toBe(4);

    // C2. Fail on outbox_events
    db.failInsertTable = "outbox_events";
    await expect(
      handleCampaignAction({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          campaignId: draftId,
          action: "LAUNCH_DRAFT",
          idempotencyKey: `launch-draft:${draftId}`,
        },
      })
    ).rejects.toThrow();
    db.failInsertTable = null;
    expect(db.campaigns.find((c) => c.id === draftId)?.status).toBe("DRAFT");
    expect(db.outbox_events).toHaveLength(0);
    expect(db.feature_usage[0].used_count).toBe(4);

    // C3. Retry succeeds cleanly -> 1 outbox event, +1 quota (4 -> 5)
    const launched = await handleCampaignAction({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        campaignId: draftId,
        action: "LAUNCH_DRAFT",
        idempotencyKey: `launch-draft:${draftId}`,
      },
    });
    expect(launched.status).toBe("DISPATCHING");
    expect(db.outbox_events).toHaveLength(1);
    expect(db.feature_usage[0].used_count).toBe(5);
  });

  it("3. Retrying the SAME request (even when the first HTTP response was lost): strictly 1 campaign, 1 outbox event, 1 quota consumption", async () => {
    const db = new QuotaAtomicityMockDb();
    db.enableAtomicRpcs = true;
    const { businessId, ownerUserId } = seedLastUnitBusiness(db, 2, 10);
    const adminClient = db.createAdminClient();

    // A. SEND_NOW retry with same idempotencyKey
    const createKey = `lost-resp-${randomUUID()}`;
    const first = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Campaña Respuesta Perdida",
        campaignType: "ANNOUNCEMENT",
        title: "Título",
        message: "Mensaje con reintento tras pérdida de respuesta.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "SEND_NOW",
        idempotencyKey: createKey,
      },
    });
    const retry = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Campaña Respuesta Perdida",
        campaignType: "ANNOUNCEMENT",
        title: "Título",
        message: "Mensaje con reintento tras pérdida de respuesta.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "SEND_NOW",
        idempotencyKey: createKey,
      },
    });

    expect(retry.campaign.id).toBe(first.campaign.id);
    expect(db.campaigns).toHaveLength(1);
    expect(db.outbox_events).toHaveLength(1);
    expect(db.feature_usage[0].used_count).toBe(3);

    // B. LAUNCH_DRAFT retry with same idempotencyKey (simulating lost HTTP response)
    const draft = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Borrador Respuesta Perdida",
        campaignType: "ANNOUNCEMENT",
        title: "Borrador",
        message: "Borrador para probar reintento idempotente.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "DRAFT",
      },
    });
    const draftId = String(draft.campaign.id);
    const launchKey = `launch-draft:${draftId}`;

    const launch1 = await handleCampaignAction({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        campaignId: draftId,
        action: "LAUNCH_DRAFT",
        idempotencyKey: launchKey,
      },
    });
    const launchRetry = await handleCampaignAction({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        campaignId: draftId,
        action: "LAUNCH_DRAFT",
        idempotencyKey: launchKey,
      },
    });

    expect(launchRetry.id).toBe(launch1.id);
    expect(launchRetry.status).toBe("DISPATCHING");
    expect(
      db.outbox_events.filter((e) => e.aggregate_id === draftId)
    ).toHaveLength(1);
    expect(db.feature_usage[0].used_count).toBe(4);
  });

  it("4. Saving a DRAFT or launching a campaign with 0 eligible recipients consumes 0 quota and creates 0 outbox events", async () => {
    const db = new QuotaAtomicityMockDb();
    db.enableAtomicRpcs = true;
    const { businessId, ownerUserId } = seedLastUnitBusiness(db, 10, 10); // Already at 10/10!
    const adminClient = db.createAdminClient();

    // Even when at 10/10, saving a DRAFT works and consumes 0
    const draft = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Solo borrador",
        campaignType: "ANNOUNCEMENT",
        title: "Borrador",
        message: "No consume cuota ni genera envío.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "DRAFT",
      },
    });
    expect(draft.campaign.status).toBe("DRAFT");
    expect(db.outbox_events).toHaveLength(0);
    expect(db.feature_usage[0].used_count).toBe(10);

    // Campaign with 0 eligible recipients (Wallet-only, nobody opted in to Wallet) consumes 0 and creates 0 outbox events
    const zeroRecip = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Sin elegibles",
        campaignType: "FREE_PRODUCT",
        title: "Sin destinatarios",
        message: "Nadie dio consentimiento promocional en Wallet.",
        audience: { segment: "ALL" },
        channels: { email: false, googleWallet: true, appleWallet: true },
        dispatchMode: "SEND_NOW",
      },
    });
    expect(zeroRecip.eligibleCount).toBe(0);
    expect(zeroRecip.campaign.status).toBe("COMPLETED");
    expect(db.outbox_events).toHaveLength(0);
    expect(db.feature_usage[0].used_count).toBe(10);
  });
});

describe("Fail-closed when migration 0017 is unavailable (no non-atomic launch fallback)", () => {
  it("blocks SEND_NOW, SCHEDULE, and LAUNCH_DRAFT with 503 CONFIGURATION_ERROR without deducting quota or enqueuing outbox events", async () => {
    const db = new QuotaAtomicityMockDb();
    db.enableAtomicRpcs = false; // Simulates PGRST202 missing 0017 RPCs
    const { businessId, ownerUserId } = seedLastUnitBusiness(db, 3, 10);
    const adminClient = db.createAdminClient();

    // 1. SEND_NOW fails closed -> 0 quota consumed, 0 campaigns, 0 recipients, 0 outbox events
    await expect(
      createOrLaunchCampaign({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Intento SEND_NOW sin 0017",
          campaignType: "ANNOUNCEMENT",
          title: "Bloqueado",
          message: "No debe caer a fallback no atómico.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SEND_NOW",
        },
      })
    ).rejects.toMatchObject({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: expect.stringMatching(/0017/),
    });

    expect(db.feature_usage[0].used_count).toBe(3);
    expect(db.campaigns).toHaveLength(0);
    expect(db.campaign_recipients).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);
    expect(db.eventTimeline.includes("consumeUsage")).toBe(false);

    // 2. SCHEDULE also fails closed -> 0 quota consumed, 0 rows
    await expect(
      createOrLaunchCampaign({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Intento SCHEDULE sin 0017",
          campaignType: "ANNOUNCEMENT",
          title: "Programada bloqueada",
          message: "Tampoco debe programar sin 0017.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SCHEDULE",
          scheduledAt: "2027-01-10T12:00:00.000Z",
        },
      })
    ).rejects.toMatchObject({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: expect.stringMatching(/0017/),
    });

    expect(db.feature_usage[0].used_count).toBe(3);
    expect(db.campaigns).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);

    // 3. Saving a DRAFT still works safely without deducting quota or enqueuing
    const savedDraft = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Borrador permitido sin 0017",
        campaignType: "ANNOUNCEMENT",
        title: "Borrador seguro",
        message: "Guardar borrador no lanza ni descuenta cuota.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "DRAFT",
      },
    });
    expect(savedDraft.campaign.status).toBe("DRAFT");
    expect(db.feature_usage[0].used_count).toBe(3);
    expect(db.outbox_events).toHaveLength(0);

    // 4. LAUNCH_DRAFT fails closed -> stays DRAFT, 0 quota consumed, 0 recipients, 0 outbox events
    await expect(
      handleCampaignAction({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          campaignId: String(savedDraft.campaign.id),
          action: "LAUNCH_DRAFT",
        },
      })
    ).rejects.toMatchObject({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: expect.stringMatching(/0017/),
    });

    expect(db.campaigns.find((c) => c.id === savedDraft.campaign.id)?.status).toBe(
      "DRAFT"
    );
    expect(db.feature_usage[0].used_count).toBe(3);
    expect(db.campaign_recipients).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);
    expect(db.eventTimeline.includes("consumeUsage")).toBe(false);

    // 5. Also fails closed if database.rpc is completely absent on the client
    const clientWithoutRpc = {
      database: { from: adminClient.database.from },
    } as unknown as InsForgeClient;
    await expect(
      createOrLaunchCampaign({
        adminClient: clientWithoutRpc,
        actorUserId: ownerUserId,
        input: {
          businessId,
          name: "Sin método rpc",
          campaignType: "ANNOUNCEMENT",
          title: "Bloqueado sin rpc",
          message: "Debe fallar cerrado sin método rpc.",
          audience: { segment: "ALL" },
          channels: { email: true, googleWallet: false, appleWallet: false },
          dispatchMode: "SEND_NOW",
        },
      })
    ).rejects.toMatchObject({
      code: "CONFIGURATION_ERROR",
      status: 503,
    });
    expect(db.feature_usage[0].used_count).toBe(3);
    expect(db.outbox_events).toHaveLength(0);
  });
});

describe("Defense-in-depth dispatcher guard & migration/reconciliation SQL verification", () => {
  it("blocks BOTH direct batch dispatcher AND targeted processSingleCampaignOutboxEvent when quota_consumed === false", async () => {
    const db = new QuotaAtomicityMockDb();
    const { businessId, customerId } = seedLastUnitBusiness(db, 9, 10);
    const adminClient = db.createAdminClient();
    const unconfirmedCampaignId = randomUUID();

    // Simulate a rogue/unconfirmed campaign row + outbox event with quota_consumed = false
    db.campaigns.push({
      id: unconfirmedCampaignId,
      business_id: businessId,
      name: "Cuota no confirmada",
      title: "No enviar",
      message: "Nunca debe despacharse sin cuota confirmada.",
      status: "DISPATCHING",
      channel: "EMAIL",
      channel_config: { email: true, googleWallet: false, appleWallet: false },
      audience_config: { segment: "ALL" },
      audience_snapshot: {
        segment: "ALL",
        eligible_count: 1,
        quota_consumed: false,
      },
    });
    db.campaign_recipients.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: unconfirmedCampaignId,
      customer_id: customerId,
      eligibility_status: "ELIGIBLE",
    });
    db.outbox_events.push({
      id: randomUUID(),
      business_id: businessId,
      event_type: "campaign.dispatch.requested",
      aggregate_type: "campaign",
      aggregate_id: unconfirmedCampaignId,
      aggregate_version: 1,
      status: "PENDING",
      attempts: 0,
      max_attempts: 8,
      payload: { campaign_id: unconfirmedCampaignId },
    });

    const fetchSpy = vi.fn();

    // 1. Direct dispatcher blocks with QUOTA_NOT_CONFIRMED
    await expect(
      processCampaignDispatchOutboxEvent({
        adminClient,
        businessId,
        campaignId: unconfirmedCampaignId,
        env: { RESEND_API_KEY: "re_test_key" },
        fetchImpl: fetchSpy as unknown as typeof fetch,
      })
    ).rejects.toThrow(/QUOTA_NOT_CONFIRMED/);

    // 2. Targeted single-campaign processor ALSO refuses to send or complete
    const targeted = await processSingleCampaignOutboxEvent({
      adminClient,
      campaignId: unconfirmedCampaignId,
      env: { RESEND_API_KEY: "re_test_key" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    expect(targeted.completed).toBe(0);
    expect(targeted.errors).toHaveLength(1);
    expect(targeted.errors[0].message).toContain("QUOTA_NOT_CONFIRMED");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(db.notification_deliveries).toHaveLength(0);
  });

  it("includes migration 0017 and separate guarded FonDue reconciliation SQL for review", () => {
    const mig0017 = fs.readFileSync(
      path.join(
        process.cwd(),
        "docs",
        "migrations",
        "0017_atomic_campaign_launch_and_quota.sql"
      ),
      "utf8"
    );
    expect(mig0017).toContain("CREATE OR REPLACE FUNCTION public.rpc_create_and_enqueue_campaign");
    expect(mig0017).toContain("CREATE OR REPLACE FUNCTION public.rpc_launch_draft_campaign");
    expect(mig0017).toContain("public.rpc_consume_product_feature_usage");
    expect(mig0017).toContain("uq_campaigns_business_idempotency_key");
    expect(mig0017).toContain("uq_campaigns_business_launch_idempotency_key");

    const reconSql = fs.readFileSync(
      path.join(
        process.cwd(),
        "docs",
        "migrations",
        "manual_reconciliation_fondue_campaign_quota.sql"
      ),
      "utf8"
    );
    expect(reconSql).toContain("803cc38d-905a-46b2-803e-e7ba397293bf");
    expect(reconSql).toContain("2026-12-25T17:01:52.000Z");
    expect(reconSql).toContain("2027-01-25T17:01:52.000Z");
    expect(reconSql).toContain("used_count = used_count - c_refund_units");
    expect(reconSql).toContain("ALREADY_APPLIED");
    expect(reconSql).toContain("billing.feature_usage_reconciled");
  });
});
