import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { InsForgeClient } from "@insforge/sdk";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BILLING_OVERVIEW_FRESH_MS,
  areBillingOverviewsEqual,
  clearAllBillingOverviewCache,
  clearBillingOverviewCacheForSession,
  getBillingOverviewCache,
  getBillingOverviewCacheSize,
  invalidateBillingOverviewCache,
  invalidateBillingOverviewCacheForBusiness,
  setBillingOverviewCache,
  shouldRevalidateBillingOverviewCache,
} from "@/lib/features/billing/billing-overview-cache";
import type { BillingOverviewPayload } from "@/lib/features/billing/stripe-service";
import {
  createOrLaunchCampaign,
  getNotificationCenterData,
  handleCampaignAction,
} from "@/lib/features/campaigns/campaign-center-service";
import {
  buildUnifiedNotificationHistory,
  extractCampaignAudienceMetrics,
  normalizeNotificationHistoryStatus,
} from "@/lib/features/campaigns/notification-history";
import { PLAN_CATALOG } from "@/src/billing/plans";

type Row = Record<string, unknown>;

class RegressionCenterDb {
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
  notifications: Row[] = [];
  notification_automations: Row[] = [];
  outbox_events: Row[] = [];
  audit_logs: Row[] = [];
  roles: Row[] = [];
  permissions: Row[] = [];
  role_permissions: Row[] = [];
  membership_permission_grants: Row[] = [];

  failInsertTable: string | null = null;
  consumeRpcCalls = 0;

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
      notifications: this.notifications,
      notification_automations: this.notification_automations,
      outbox_events: this.outbox_events,
      audit_logs: this.audit_logs,
      roles: this.roles,
      permissions: this.permissions,
      role_permissions: this.role_permissions,
      membership_permission_grants: this.membership_permission_grants,
    };
    const rows = map[name];
    if (!rows) throw new Error(`Unexpected table: ${name}`);
    return rows;
  }

  private hydrate(table: string, row: Row): Row {
    if (table === "notification_deliveries" || table === "notifications") {
      const camp = this.campaigns.find((c) => c.id === row.campaign_id) ?? null;
      const cust = this.customers.find((c) => c.id === row.customer_id) ?? null;
      return {
        ...row,
        campaigns: camp ? { name: camp.name } : null,
        customers: cust ? { full_name: cust.full_name, email: cust.email } : null,
      };
    }
    if (table === "campaign_recipients") {
      const camp = this.campaigns.find((c) => c.id === row.campaign_id) ?? null;
      const cust = this.customers.find((c) => c.id === row.customer_id) ?? null;
      return {
        ...row,
        campaigns: camp
          ? {
              id: camp.id,
              name: camp.name,
              status: camp.status,
              channel: camp.channel,
              channel_config: camp.channel_config,
            }
          : null,
        customers: cust ? { full_name: cust.full_name, email: cust.email } : null,
      };
    }
    if (table === "campaigns") {
      const promos = this.promotions.filter((p) => p.campaign_id === row.id);
      return { ...row, promotions: promos };
    }
    if (table === "subscriptions") {
      const plan = this.billing_plans.find((p) => p.id === row.plan_id) ?? null;
      const prod = this.products.find((p) => p.id === row.product_id) ?? null;
      return { ...row, billing_plans: plan, products: prod };
    }
    return { ...row };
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
        if (limitCount !== null) {
          out = out.slice(0, limitCount);
        }
        return out;
      };

      const execute = async (): Promise<{ data: unknown; error: unknown }> => {
        const rows = this.getTable(table);

        if (pendingOp === "insert") {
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
          const matched = applyFilters(rows);
          const ids = new Set(matched.map((m) => m.id));
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            if (ids.has(rows[i].id)) rows.splice(i, 1);
          }
          return { data: matched, error: null };
        }

        const matched = applyFilters(rows).map((r) => this.hydrate(table, r));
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
        gte(col: string, val: unknown) {
          filters.push((r) => String(r[col] ?? "") >= String(val ?? ""));
          return builder;
        },
        lte(col: string, val: unknown) {
          filters.push((r) => String(r[col] ?? "") <= String(val ?? ""));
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
          if (!arr[0]) {
            return { data: null, error: { message: "No rows matched" } };
          }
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
            this.consumeRpcCalls += 1;
            const businessId = String(args.p_business_id);
            const featureKey = String(args.p_feature_key);
            const inc = Number(args.p_increment ?? 1);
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

          if (fnName === "rpc_get_notification_center_summary") {
            const businessId = String(args.p_business_id);
            const del = this.notification_deliveries.filter(
              (d) => d.business_id === businessId
            );
            return {
              data: {
                deliveriesAccepted: del.filter(
                  (d) => d.status === "ACCEPTED" || d.status === "DELIVERED"
                ).length,
                deliveriesFailed: del.filter((d) => d.status === "FAILED").length,
                activeCampaigns: this.campaigns.filter(
                  (c) => c.business_id === businessId && c.status === "DISPATCHING"
                ).length,
                scheduledCampaigns: this.campaigns.filter(
                  (c) => c.business_id === businessId && c.status === "SCHEDULED"
                ).length,
                couponsClaimed: 0,
                couponsRedeemed: 0,
              },
              error: null,
            };
          }

          if (fnName === "rpc_create_and_enqueue_campaign") {
            const snap = {
              feature_usage: structuredClone(this.feature_usage),
              campaigns: structuredClone(this.campaigns),
              promotions: structuredClone(this.promotions),
              promotion_branches: structuredClone(this.promotion_branches),
              campaign_recipients: structuredClone(this.campaign_recipients),
              outbox_events: structuredClone(this.outbox_events),
              audit_logs: structuredClone(this.audit_logs),
              consumeRpcCalls: this.consumeRpcCalls,
            };
            const restore = () => {
              this.feature_usage = snap.feature_usage;
              this.campaigns = snap.campaigns;
              this.promotions = snap.promotions;
              this.promotion_branches = snap.promotion_branches;
              this.campaign_recipients = snap.campaign_recipients;
              this.outbox_events = snap.outbox_events;
              this.audit_logs = snap.audit_logs;
              this.consumeRpcCalls = snap.consumeRpcCalls;
            };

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
                const exSnap = (existing.audience_snapshot as Row | null) ?? {};
                return {
                  data: {
                    idempotentReplay: true,
                    campaign: existing,
                    promotion:
                      this.promotions.find(
                        (p) => p.campaign_id === existing.id
                      ) ?? null,
                    quotaConsumed: Boolean(exSnap.quota_consumed),
                    eligibleCount: Number(exSnap.eligible_count ?? 0),
                    excludedNoConsent: Number(exSnap.excluded_no_consent ?? 0),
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
              this.consumeRpcCalls += 1;
              const sub = this.subscriptions.find(
                (s) => s.business_id === businessId && s.status === "active"
              );
              const plan = sub
                ? this.billing_plans.find((p) => p.id === sub.plan_id)
                : null;
              const ent = plan
                ? this.plan_entitlements.find(
                    (e) =>
                      e.plan_id === plan.id &&
                      e.feature_key === "loyalty.campaigns.monthly_limit"
                  )
                : null;
              const limit = Number(ent?.limit_value ?? 0);
              let usage = this.feature_usage.find(
                (u) =>
                  u.business_id === businessId &&
                  u.feature_key === "loyalty.campaigns.monthly_limit"
              );
              if (!usage) {
                usage = {
                  id: randomUUID(),
                  business_id: businessId,
                  product_id: sub?.product_id ?? randomUUID(),
                  feature_key: "loyalty.campaigns.monthly_limit",
                  period_start:
                    sub?.current_period_start ?? "2026-12-25T17:01:52.000Z",
                  period_end:
                    sub?.current_period_end ?? "2027-01-25T17:01:52.000Z",
                  used_count: 0,
                  limit_snapshot: limit,
                };
                this.feature_usage.push(usage);
              }
              const used = Number(usage.used_count ?? 0);
              if (used + 1 > limit) {
                restore();
                return {
                  data: null,
                  error: {
                    message: `QUOTA_EXCEEDED: Alcanzaste el límite de loyalty.campaigns.monthly_limit (${used} / ${limit}) para este periodo.`,
                  },
                };
              }
              usage.used_count = used + 1;
            }

            if (this.failInsertTable === "campaigns") {
              restore();
              return {
                data: null,
                error: { message: "Simulated insert error on campaigns" },
              };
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

            let promoRow: Row | null = null;
            if (args.p_promotion) {
              if (this.failInsertTable === "promotions") {
                restore();
                return {
                  data: null,
                  error: { message: "Simulated insert error on promotions" },
                };
              }
              promoRow = {
                id: randomUUID(),
                business_id: businessId,
                campaign_id: campId,
                status: isLive ? "ACTIVE" : "DRAFT",
              };
              this.promotions.push(promoRow);

              const branchIds =
                (args.p_promotion_branch_ids as string[] | undefined) ?? [];
              if (branchIds.length > 0) {
                if (this.failInsertTable === "promotion_branches") {
                  restore();
                  return {
                    data: null,
                    error: {
                      message: "Simulated insert error on promotion_branches",
                    },
                  };
                }
                for (const bId of branchIds) {
                  this.promotion_branches.push({
                    id: randomUUID(),
                    business_id: businessId,
                    promotion_id: promoRow.id,
                    branch_id: bId,
                  });
                }
              }
            }

            if (shouldConsume) {
              if (this.failInsertTable === "campaign_recipients") {
                restore();
                return {
                  data: null,
                  error: {
                    message: "Simulated insert error on campaign_recipients",
                  },
                };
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
                restore();
                return {
                  data: null,
                  error: {
                    message: "Simulated insert error on outbox_events",
                  },
                };
              }
              this.outbox_events.push({
                id: randomUUID(),
                business_id: businessId,
                event_type: "campaign.dispatch.requested",
                aggregate_type: "campaign",
                aggregate_id: campId,
                status: "PENDING",
                payload: {
                  campaign_id: campId,
                  quota_confirmed: true,
                },
                created_at: nowIso,
              });
            }

            return {
              data: {
                idempotentReplay: false,
                campaign: campRow,
                promotion: promoRow,
                quotaConsumed: shouldConsume,
                eligibleCount: recipients.length,
                excludedNoConsent: Number(args.p_excluded_no_consent ?? 0),
              },
              error: null,
            };
          }

          if (fnName === "rpc_launch_draft_campaign") {
            const snap = {
              feature_usage: structuredClone(this.feature_usage),
              campaigns: structuredClone(this.campaigns),
              campaign_recipients: structuredClone(this.campaign_recipients),
              outbox_events: structuredClone(this.outbox_events),
              consumeRpcCalls: this.consumeRpcCalls,
            };
            const restore = () => {
              this.feature_usage = snap.feature_usage;
              this.campaigns = snap.campaigns;
              this.campaign_recipients = snap.campaign_recipients;
              this.outbox_events = snap.outbox_events;
              this.consumeRpcCalls = snap.consumeRpcCalls;
            };

            const businessId = String(args.p_business_id);
            const campaignId = String(args.p_campaign_id);
            const camp = this.campaigns.find(
              (c) => c.business_id === businessId && c.id === campaignId
            );
            if (!camp) {
              return {
                data: null,
                error: { message: "NOT_FOUND: Campaña no encontrada." },
              };
            }
            if (camp.status !== "DRAFT") {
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
            const curSnap = (camp.audience_snapshot as Row | null) ?? {};
            const alreadyQueued = this.outbox_events.some(
              (e) =>
                e.business_id === businessId &&
                e.aggregate_type === "campaign" &&
                e.aggregate_id === campaignId
            );
            const shouldConsume =
              recipients.length > 0 && !curSnap.quota_consumed && !alreadyQueued;
            if (shouldConsume) {
              this.consumeRpcCalls += 1;
              const sub = this.subscriptions.find(
                (s) => s.business_id === businessId && s.status === "active"
              );
              const plan = sub
                ? this.billing_plans.find((p) => p.id === sub.plan_id)
                : null;
              const ent = plan
                ? this.plan_entitlements.find(
                    (e) =>
                      e.plan_id === plan.id &&
                      e.feature_key === "loyalty.campaigns.monthly_limit"
                  )
                : null;
              const limit = Number(ent?.limit_value ?? 0);
              let usage = this.feature_usage.find(
                (u) =>
                  u.business_id === businessId &&
                  u.feature_key === "loyalty.campaigns.monthly_limit"
              );
              if (!usage) {
                usage = {
                  id: randomUUID(),
                  business_id: businessId,
                  product_id: sub?.product_id ?? randomUUID(),
                  feature_key: "loyalty.campaigns.monthly_limit",
                  period_start:
                    sub?.current_period_start ?? "2026-12-25T17:01:52.000Z",
                  period_end:
                    sub?.current_period_end ?? "2027-01-25T17:01:52.000Z",
                  used_count: 0,
                  limit_snapshot: limit,
                };
                this.feature_usage.push(usage);
              }
              const used = Number(usage.used_count ?? 0);
              if (used + 1 > limit) {
                restore();
                return {
                  data: null,
                  error: {
                    message: `QUOTA_EXCEEDED: Alcanzaste el límite de loyalty.campaigns.monthly_limit (${used} / ${limit}) para este periodo.`,
                  },
                };
              }
              usage.used_count = used + 1;
            }

            camp.status = recipients.length > 0 ? "DISPATCHING" : "COMPLETED";
            camp.audience_snapshot = {
              ...curSnap,
              eligible_count: recipients.length,
              excluded_no_consent: Number(args.p_excluded_no_consent ?? 0),
              quota_consumed: Boolean(curSnap.quota_consumed || shouldConsume),
            };

            if (recipients.length > 0 && !alreadyQueued) {
              if (this.failInsertTable === "campaign_recipients") {
                restore();
                return {
                  data: null,
                  error: {
                    message: "Simulated insert error on campaign_recipients",
                  },
                };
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
                restore();
                return {
                  data: null,
                  error: {
                    message: "Simulated insert error on outbox_events",
                  },
                };
              }
              this.outbox_events.push({
                id: randomUUID(),
                business_id: businessId,
                event_type: "campaign.dispatch.requested",
                aggregate_type: "campaign",
                aggregate_id: campaignId,
                status: "PENDING",
                payload: {
                  campaign_id: campaignId,
                  quota_confirmed: true,
                },
              });
            }

            return {
              data: {
                idempotentReplay: false,
                campaign: { ...camp },
                quotaConsumed: shouldConsume,
              },
              error: null,
            };
          }

          return { data: null, error: { code: "PGRST202", message: "Not found" } };
        },
      },
    } as unknown as InsForgeClient;
  }
}

function seedEnterpriseBusiness(db: RegressionCenterDb, monthlyLimit = 10) {
  const businessId = randomUUID();
  const ownerUserId = randomUUID();
  const productId = randomUUID();
  const planId = randomUUID();
  const branchId = randomUUID();
  const customerConsented = randomUUID();
  const customerNoConsent = randomUUID();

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
      limit_value: monthlyLimit,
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
    },
    {
      plan_id: planId,
      feature_key: "loyalty.branches.max",
      enabled: true,
      limit_value: 10,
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
  db.branches.push({
    id: branchId,
    business_id: businessId,
    name: "Matriz",
    status: "ACTIVE",
  });
  db.product_branch_assignments.push({
    id: randomUUID(),
    business_id: businessId,
    product_id: productId,
    branch_id: branchId,
    enabled: true,
  });
  db.customers.push(
    {
      id: customerConsented,
      business_id: businessId,
      full_name: "Cliente Consentido",
      email: "consentido@example.com",
      status: "ACTIVE",
    },
    {
      id: customerNoConsent,
      business_id: businessId,
      full_name: "Cliente Sin Promo",
      email: "sin-promo@example.com",
      status: "ACTIVE",
    }
  );
  db.customer_consents.push(
    {
      id: randomUUID(),
      business_id: businessId,
      customer_id: customerConsented,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    },
    {
      id: randomUUID(),
      business_id: businessId,
      customer_id: customerNoConsent,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status: "REVOKED",
    }
  );

  return {
    businessId,
    ownerUserId,
    branchId,
    customerConsented,
    customerNoConsent,
  };
}

function makeBillingOverview(
  orgId = "biz-1",
  overrides?: Partial<BillingOverviewPayload>
): BillingOverviewPayload {
  return {
    stripeConfigured: true,
    stripeMissingCount: 0,
    products: [],
    hasBillingCustomer: true,
    hasLinkedStripeSubscription: true,
    entitlements: {
      organizationId: orgId,
      productId: "prod-1",
      productCode: "loyalty",
      productName: "Appca Loyalty",
      hasSubscription: true,
      subscriptionId: "sub-db-1",
      subscriptionStatus: "active",
      planId: "plan-ent",
      planCode: "ENTERPRISE",
      planName: "Enterprise",
      billingInterval: "MONTHLY",
      currentPeriodStart: "2026-12-25T17:01:52.000Z",
      currentPeriodEnd: "2027-01-25T17:01:52.000Z",
      trialEnd: null,
      cancelAtPeriodEnd: false,
      lastSyncedAt: "2026-12-30T05:43:41.000Z",
      activeBranches: 2,
      productBranches: 2,
      campaignsUsed: 4,
      entitlements: {
        "loyalty.branches.max": { enabled: true, limit: 10 },
        "loyalty.campaigns.monthly_limit": { enabled: true, limit: 10 },
      },
    },
    subscriptions: [],
    pendingDowngrade: null,
    pendingPlanChange: null,
    planChangePolicy: {
      canDowngradeThisMonth: true,
      reason: null,
      lastDowngradeAt: null,
      lastUpgradeAt: null,
    },
    enabledProductBranches: [],
    plans: [],
    invoices: [],
    ...overrides,
  };
}

describe("1. HISTORIAL DE NOTIFICACIONES — both flows unified, deduplicated, accurate statuses & filters", () => {
  it("reproduces FonDue scenario: shows Informes (`notifications`) + queued Campañas (`campaign_recipients`), zero duplicates, zero invented deliveries for 0-recipient campaigns", async () => {
    const db = new RegressionCenterDb();
    const { businessId, ownerUserId, customerConsented, customerNoConsent } =
      seedEnterpriseBusiness(db);

    const repCampSkipped = randomUUID();
    const repCampPending1 = randomUUID();
    const repCampPending2 = randomUUID();
    const batchCampQueued = randomUUID();
    const zeroRecipCamp = randomUUID();

    db.campaigns.push(
      {
        id: repCampSkipped,
        business_id: businessId,
        name: "Aviso clientes cerca del premio",
        campaign_type: "CUSTOMER_RECOVERY",
        channel: "GOOGLE_WALLET",
        channel_config: {},
        status: "COMPLETED",
        audience_snapshot: {
          eligibleCount: 0,
          totalRequested: 1,
          skippedNoConsentCount: 1,
        },
        created_at: "2026-12-26T07:24:08.552Z",
      },
      {
        id: repCampPending1,
        business_id: businessId,
        name: "Aviso clientes cerca del premio",
        campaign_type: "CUSTOMER_RECOVERY",
        channel: "EMAIL",
        channel_config: {},
        status: "DISPATCHING",
        audience_snapshot: { eligibleCount: 1, totalRequested: 1 },
        created_at: "2026-12-26T07:24:22.756Z",
      },
      {
        id: repCampPending2,
        business_id: businessId,
        name: "Aviso clientes cerca del premio",
        campaign_type: "CUSTOMER_RECOVERY",
        channel: "EMAIL",
        channel_config: {},
        status: "DISPATCHING",
        audience_snapshot: { eligibleCount: 1, totalRequested: 1 },
        created_at: "2026-12-26T07:24:38.587Z",
      },
      {
        id: batchCampQueued,
        business_id: businessId,
        name: "Aviso clientes cerca del premio (Copia)",
        campaign_type: "CUSTOMER_RECOVERY",
        channel: "EMAIL",
        channel_config: {},
        status: "DISPATCHING",
        audience_snapshot: {
          segment: "ALL",
          eligible_count: 2,
          excluded_no_consent: 1,
        },
        created_at: "2026-12-30T05:51:00.666Z",
      },
      {
        id: zeroRecipCamp,
        business_id: businessId,
        name: "Campaña sin destinatarios",
        campaign_type: "FREE_PRODUCT",
        channel: "GOOGLE_WALLET",
        channel_config: { email: false, googleWallet: true, appleWallet: true },
        status: "COMPLETED",
        audience_snapshot: {
          segment: "PROGRAM",
          eligible_count: 0,
          excluded_no_consent: 3,
        },
        created_at: "2026-12-30T08:08:18.258Z",
      }
    );

    // 3 rows from Reports flow (`notifications`)
    db.notifications.push(
      {
        id: randomUUID(),
        business_id: businessId,
        campaign_id: repCampSkipped,
        customer_id: customerNoConsent,
        channel: "GOOGLE_WALLET",
        status: "SKIPPED_NO_CONSENT",
        error_message:
          "El cliente no ha otorgado consentimiento PROMOTIONAL en GOOGLE_WALLET.",
        created_at: "2026-12-26T07:24:08.700Z",
      },
      {
        id: randomUUID(),
        business_id: businessId,
        campaign_id: repCampPending1,
        customer_id: customerConsented,
        channel: "EMAIL",
        status: "PENDING",
        error_message: null,
        created_at: "2026-12-26T07:24:22.930Z",
      },
      {
        id: randomUUID(),
        business_id: businessId,
        campaign_id: repCampPending2,
        customer_id: customerConsented,
        channel: "EMAIL",
        status: "PENDING",
        error_message: null,
        created_at: "2026-12-26T07:24:38.974Z",
      }
    );

    // 2 queued recipients in `campaign_recipients` + 1 pending outbox event (notification_deliveries is empty!)
    db.campaign_recipients.push(
      {
        id: randomUUID(),
        business_id: businessId,
        campaign_id: batchCampQueued,
        customer_id: customerConsented,
        eligibility_status: "ELIGIBLE",
        created_at: "2026-12-30T05:51:07.342Z",
      },
      {
        id: randomUUID(),
        business_id: businessId,
        campaign_id: batchCampQueued,
        customer_id: customerNoConsent,
        eligibility_status: "ELIGIBLE",
        created_at: "2026-12-30T05:51:07.343Z",
      }
    );
    db.outbox_events.push({
      id: randomUUID(),
      business_id: businessId,
      event_type: "campaign.dispatch.requested",
      aggregate_type: "campaign",
      aggregate_id: batchCampQueued,
      status: "PENDING",
      attempts: 0,
      last_error: null,
      payload: { campaign_id: batchCampQueued },
      created_at: "2026-12-30T05:51:07.475Z",
    });

    const adminClient = db.createAdminClient();

    // Unfiltered: 2 queued + 2 pending Informes + 1 skipped Informes = 5 rows
    // Zero rows invented for `zeroRecipCamp`!
    const allRes = await getNotificationCenterData({
      adminClient,
      actorUserId: ownerUserId,
      businessId,
    });
    expect(allRes.deliveries).toHaveLength(5);
    expect(
      allRes.deliveries.some((d) => d.campaign_id === zeroRecipCamp)
    ).toBe(false);

    // Filter by status = SKIPPED -> only the 1 SKIPPED_NO_CONSENT row from Informes
    const skippedRes = await getNotificationCenterData({
      adminClient,
      actorUserId: ownerUserId,
      businessId,
      statusFilter: "SKIPPED",
    });
    expect(skippedRes.deliveries).toHaveLength(1);
    expect(skippedRes.deliveries[0]).toMatchObject({
      campaign_id: repCampSkipped,
      channel: "GOOGLE_WALLET",
      status: "SKIPPED",
      source: "notifications",
    });

    // Filter by status = PENDING ("En cola") -> 4 queued attempts (2 batch + 2 Informes)
    const pendingRes = await getNotificationCenterData({
      adminClient,
      actorUserId: ownerUserId,
      businessId,
      statusFilter: "PENDING",
    });
    expect(pendingRes.deliveries).toHaveLength(4);

    // Once worker materializes a delivery row in `notification_deliveries`, queued recipient is deduplicated!
    db.notification_deliveries.push({
      id: randomUUID(),
      business_id: businessId,
      campaign_id: batchCampQueued,
      customer_id: customerConsented,
      channel: "EMAIL",
      status: "ACCEPTED",
      attempts: 1,
      provider_reference: "resend_123",
      last_error: null,
      created_at: "2026-12-30T06:00:00.000Z",
    });

    const afterMaterialized = await getNotificationCenterData({
      adminClient,
      actorUserId: ownerUserId,
      businessId,
    });
    // Still 5 rows total — NOT 6! The ACCEPTED delivery replaced the queued entry for customerConsented
    expect(afterMaterialized.deliveries).toHaveLength(5);
    expect(
      afterMaterialized.deliveries.filter(
        (d) =>
          d.campaign_id === batchCampQueued &&
          d.customer_id === customerConsented &&
          d.channel === "EMAIL"
      )
    ).toHaveLength(1);
    expect(
      afterMaterialized.deliveries.find(
        (d) =>
          d.campaign_id === batchCampQueued &&
          d.customer_id === customerConsented
      )?.status
    ).toBe("ACCEPTED");

    // Accepted filter returns only the ACCEPTED row
    const acceptedRes = await getNotificationCenterData({
      adminClient,
      actorUserId: ownerUserId,
      businessId,
      statusFilter: "ACCEPTED",
    });
    expect(acceptedRes.deliveries).toHaveLength(1);
    expect(acceptedRes.deliveries[0].provider_reference).toBe("resend_123");
  });

  it("normalizes all statuses cleanly and UI distinguishes En cola, Omitido, Fallido, Aceptado por proveedor + zero-recipient campaigns", () => {
    expect(normalizeNotificationHistoryStatus("PENDING")).toBe("PENDING");
    expect(normalizeNotificationHistoryStatus("SKIPPED")).toBe("SKIPPED");
    expect(normalizeNotificationHistoryStatus("SKIPPED_NO_CONSENT")).toBe("SKIPPED");
    expect(normalizeNotificationHistoryStatus("SKIPPED_RATE_LIMIT")).toBe("SKIPPED");
    expect(normalizeNotificationHistoryStatus("FAILED")).toBe("FAILED");
    expect(normalizeNotificationHistoryStatus("ACCEPTED")).toBe("ACCEPTED");
    expect(normalizeNotificationHistoryStatus("SENT")).toBe("ACCEPTED");

    expect(
      extractCampaignAudienceMetrics({ eligible_count: 0, excluded_no_consent: 15 })
    ).toEqual({
      eligibleCount: 0,
      excludedNoConsent: 15,
      skippedRateLimit: 0,
      totalRequested: null,
    });
    expect(
      extractCampaignAudienceMetrics({
        eligibleCount: 0,
        totalRequested: 1,
        skippedNoConsentCount: 1,
        skippedRateLimitCount: 0,
      })
    ).toEqual({
      eligibleCount: 0,
      excludedNoConsent: 1,
      skippedRateLimit: 0,
      totalRequested: 1,
    });

    // Deduplication between notification_deliveries and notifications for identical key
    const dupCheck = buildUnifiedNotificationHistory({
      deliveries: [
        {
          id: "del-1",
          campaign_id: "c-1",
          customer_id: "u-1",
          channel: "EMAIL",
          status: "FAILED",
          attempts: 2,
          last_error: "SMTP timeout",
          created_at: "2026-12-30T10:00:00.000Z",
        },
      ],
      directNotifications: [
        {
          id: "notif-1",
          campaign_id: "c-1",
          customer_id: "u-1",
          channel: "EMAIL",
          status: "PENDING",
          created_at: "2026-12-30T09:59:00.000Z",
        },
      ],
      queuedRecipients: [],
    });
    expect(dupCheck.rows).toHaveLength(1);
    expect(dupCheck.rows[0].status).toBe("FAILED");
    expect(dupCheck.rows[0].source).toBe("notification_deliveries");

    // Verify UI labels distinguish all 4 required states + zero-recipient campaign notice
    const centerSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "notifications", "notification-center.tsx"),
      "utf8"
    );
    expect(centerSrc).toContain('PENDING: "En cola"');
    expect(centerSrc).toContain('SKIPPED: "Omitido"');
    expect(centerSrc).toContain('FAILED: "Fallido"');
    expect(centerSrc).toContain('ACCEPTED: "Aceptado por proveedor"');
    expect(centerSrc).toContain("Sin destinatarios elegibles");
  });
});

describe("2. CUOTA DE CAMPAÑAS — zero leakage on drafts, failed writes, 0-recipient campaigns, and retries", () => {
  it("never consumes quota on DRAFT, 0-recipient campaigns, or failures before enqueuing; consumes exactly 1 on live enqueue and 0 on idempotent retry", async () => {
    const db = new RegressionCenterDb();
    const { businessId, ownerUserId, branchId } = seedEnterpriseBusiness(db, 10);
    const adminClient = db.createAdminClient();

    // Plan limits remain untouched
    expect(PLAN_CATALOG.GROWTH.entitlements["loyalty.campaigns.monthly_limit"].limit).toBe(3);
    expect(PLAN_CATALOG.ENTERPRISE.entitlements["loyalty.campaigns.monthly_limit"].limit).toBe(10);

    // A. DRAFT never consumes quota
    const draft = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Borrador sin consumo",
        campaignType: "ANNOUNCEMENT",
        title: "Borrador",
        message: "Este borrador no debe consumir cuota.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "DRAFT",
      },
    });
    expect(draft.campaign.status).toBe("DRAFT");
    expect(db.consumeRpcCalls).toBe(0);
    expect(db.feature_usage).toHaveLength(0);

    // B. 0 eligible recipients (SEND_NOW & SCHEDULE) NEVER consumes quota
    const zeroSend = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Sin elegibles Wallet",
        campaignType: "FREE_PRODUCT",
        title: "Sin destinatarios",
        message: "Nadie tiene consentimiento en Wallet.",
        audience: { segment: "ALL" },
        channels: { email: false, googleWallet: true, appleWallet: true },
        dispatchMode: "SEND_NOW",
      },
    });
    expect(zeroSend.eligibleCount).toBe(0);
    expect(zeroSend.campaign.status).toBe("COMPLETED");
    expect(db.consumeRpcCalls).toBe(0);
    expect(db.feature_usage).toHaveLength(0);

    // C. Failure at ANY write step before enqueuing leaves quota untouched (0 consumed!)
    for (const failingTable of [
      "campaigns",
      "promotions",
      "promotion_branches",
      "campaign_recipients",
      "outbox_events",
    ]) {
      db.failInsertTable = failingTable;
      await expect(
        createOrLaunchCampaign({
          adminClient,
          actorUserId: ownerUserId,
          input: {
            businessId,
            name: `Fallo en ${failingTable}`,
            campaignType: "LIMITED_COUPON",
            title: "Fallo antes de encolar",
            message: "No debe descontar cuota al fallar.",
            audience: { segment: "ALL" },
            channels: { email: true, googleWallet: false, appleWallet: false },
            dispatchMode: "SEND_NOW",
            promotion: {
              name: "Promo fallida",
              benefitType: "FREE_PRODUCT",
              benefitConfig: { productName: "Café" },
              eligibilityConfig: { requiredTier: "ANY", stackable: false },
              startsAt: "2026-12-30T06:00:00.000Z",
              expiresAt: "2027-01-06T06:00:00.000Z",
              totalLimit: 50,
              perCustomerLimit: 1,
              allocationMode: "FIRST_TO_REDEEM",
              branchIds: [branchId],
            },
          },
        })
      ).rejects.toThrow();
    }
    db.failInsertTable = null;
    const netUsedAfterFailures = Number(db.feature_usage[0]?.used_count ?? 0);
    expect(netUsedAfterFailures).toBe(0);
    expect(db.outbox_events).toHaveLength(0);

    // D. Live dispatch with >= 1 eligible recipient consumes EXACTLY 1 unit
    const idemKey = `camp-${randomUUID()}`;
    const live1 = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Campaña real 1",
        campaignType: "ANNOUNCEMENT",
        title: "Promo real",
        message: "Mensaje con destinatario elegible.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "SEND_NOW",
        idempotencyKey: idemKey,
      },
    });
    expect(live1.eligibleCount).toBe(1);
    expect(db.feature_usage[0].used_count).toBe(1);
    const rpcCallsAfterLive1 = db.consumeRpcCalls;

    // E. Retrying the SAME campaign (same idempotencyKey) consumes ZERO additional units!
    const retryLive1 = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Campaña real 1",
        campaignType: "ANNOUNCEMENT",
        title: "Promo real",
        message: "Mensaje con destinatario elegible.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "SEND_NOW",
        idempotencyKey: idemKey,
      },
    });
    expect(retryLive1.campaign.id).toBe(live1.campaign.id);
    expect(db.consumeRpcCalls).toBe(rpcCallsAfterLive1);
    expect(db.feature_usage[0].used_count).toBe(1);

    // F. LAUNCH_DRAFT on a valid draft consumes 1 unit; retrying LAUNCH_DRAFT on the SAME campaign consumes 0!
    const draftId = String(draft.campaign.id);
    const launched = await handleCampaignAction({
      adminClient,
      actorUserId: ownerUserId,
      input: { businessId, campaignId: draftId, action: "LAUNCH_DRAFT" },
    });
    expect(launched.status).toBe("DISPATCHING");
    expect(db.consumeRpcCalls).toBe(rpcCallsAfterLive1 + 1);
    expect(db.feature_usage[0].used_count).toBe(2);

    await expect(
      handleCampaignAction({
        adminClient,
        actorUserId: ownerUserId,
        input: { businessId, campaignId: draftId, action: "LAUNCH_DRAFT" },
      })
    ).rejects.toThrow(/borrador/i);
    // Retry of LAUNCH_DRAFT MUST NOT burn another unit!
    expect(db.consumeRpcCalls).toBe(rpcCallsAfterLive1 + 1);
    expect(db.feature_usage[0].used_count).toBe(2);

    // G. LAUNCH_DRAFT that fails on outbox_events rolls back to DRAFT and leaves net quota unchanged (2)
    const draftForFail = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Borrador fallo outbox",
        campaignType: "ANNOUNCEMENT",
        title: "Fallo outbox",
        message: "Debe volver a DRAFT sin consumir cuota.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "DRAFT",
      },
    });
    db.failInsertTable = "outbox_events";
    await expect(
      handleCampaignAction({
        adminClient,
        actorUserId: ownerUserId,
        input: {
          businessId,
          campaignId: String(draftForFail.campaign.id),
          action: "LAUNCH_DRAFT",
        },
      })
    ).rejects.toThrow();
    db.failInsertTable = null;
    expect(db.feature_usage[0].used_count).toBe(2);
    expect(
      db.campaigns.find((c) => c.id === draftForFail.campaign.id)?.status
    ).toBe("DRAFT");
  });
});

describe("3. CACHÉ DE FACTURACIÓN — in-memory per session & business, no localStorage, safe invalidation & fallback", () => {
  beforeEach(() => {
    clearAllBillingOverviewCache();
  });

  it("caches per (session, business), avoids redundant replacement when unchanged, revalidates after invalidation/TTL, and clears on logout", () => {
    const t0 = 1_700_000_000_000;
    const overviewA1 = makeBillingOverview("biz-A");
    const overviewB1 = makeBillingOverview("biz-B", {
      entitlements: {
        ...overviewA1.entitlements,
        organizationId: "biz-B",
        planCode: "GROWTH",
        planName: "Crecimiento",
        campaignsUsed: 2,
      },
    });

    // Empty initially
    expect(getBillingOverviewCache("owner1@appca.app", "biz-A")).toBeNull();
    expect(shouldRevalidateBillingOverviewCache(null, t0)).toBe(true);

    // Store for Session 1 + Business A
    const firstWrite = setBillingOverviewCache(
      "owner1@appca.app",
      "biz-A",
      overviewA1,
      t0
    );
    expect(firstWrite.changed).toBe(true);

    // Immediate hit within freshness window -> NO loading screen, NO revalidation needed
    const hitA = getBillingOverviewCache("owner1@appca.app", "biz-A");
    expect(hitA?.data.entitlements.planCode).toBe("ENTERPRISE");
    expect(shouldRevalidateBillingOverviewCache(hitA, t0 + 5_000)).toBe(false);

    // Strict isolation across businesses & sessions
    setBillingOverviewCache("owner1@appca.app", "biz-B", overviewB1, t0);
    expect(getBillingOverviewCache("owner1@appca.app", "biz-B")?.data.entitlements.planCode).toBe("GROWTH");
    expect(getBillingOverviewCache("owner2@appca.app", "biz-A")).toBeNull();
    expect(getBillingOverviewCacheSize()).toBe(2);

    // Revalidating with IDENTICAL payload reports `changed: false` and keeps object reference
    const sameWrite = setBillingOverviewCache(
      "owner1@appca.app",
      "biz-A",
      makeBillingOverview("biz-A"),
      t0 + BILLING_OVERVIEW_FRESH_MS + 100
    );
    expect(sameWrite.changed).toBe(false);
    expect(sameWrite.entry?.data).toBe(hitA?.data);
    expect(areBillingOverviewsEqual(overviewA1, sameWrite.entry?.data)).toBe(true);

    // After TTL expires -> needs background revalidation
    expect(
      shouldRevalidateBillingOverviewCache(
        sameWrite.entry,
        t0 + 2 * BILLING_OVERVIEW_FRESH_MS + 500
      )
    ).toBe(true);

    // Invalidation after plan change / Sync marks stale while keeping last known data for instant UI
    invalidateBillingOverviewCache("owner1@appca.app", "biz-A");
    const staleA = getBillingOverviewCache("owner1@appca.app", "biz-A");
    expect(staleA?.data).toBe(overviewA1);
    expect(staleA?.stale).toBe(true);
    expect(shouldRevalidateBillingOverviewCache(staleA, t0 + 1_000)).toBe(true);

    // Revalidating with CHANGED payload (e.g., quota consumed 4 -> 5) reports `changed: true`
    const updatedOverview = makeBillingOverview("biz-A", {
      entitlements: { ...overviewA1.entitlements, campaignsUsed: 5 },
    });
    const changedWrite = setBillingOverviewCache(
      "owner1@appca.app",
      "biz-A",
      updatedOverview,
      t0 + 2_000
    );
    expect(changedWrite.changed).toBe(true);
    expect(changedWrite.entry?.data.entitlements.campaignsUsed).toBe(5);
    expect(changedWrite.entry?.stale).toBe(false);

    // Business-wide invalidation (e.g. after consuming campaign or branch quota) marks biz-B stale
    invalidateBillingOverviewCacheForBusiness("biz-B");
    expect(getBillingOverviewCache("owner1@appca.app", "biz-B")?.stale).toBe(true);
    expect(getBillingOverviewCache("owner1@appca.app", "biz-A")?.stale).toBe(false);

    // Session clear removes only target session; clearAll removes everything (on logout)
    setBillingOverviewCache("owner2@appca.app", "biz-A", overviewA1, t0);
    clearBillingOverviewCacheForSession("owner1@appca.app");
    expect(getBillingOverviewCache("owner1@appca.app", "biz-A")).toBeNull();
    expect(getBillingOverviewCache("owner2@appca.app", "biz-A")).not.toBeNull();

    clearAllBillingOverviewCache();
    expect(getBillingOverviewCacheSize()).toBe(0);
  });

  it("never persists billing data in localStorage/sessionStorage and wires invalidation + stale fallback in UI", () => {
    const cacheSrc = fs.readFileSync(
      path.join(process.cwd(), "lib", "features", "billing", "billing-overview-cache.ts"),
      "utf8"
    );
    const billingSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "dashboard-billing.tsx"),
      "utf8"
    );
    const shellSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "dashboard-shell.tsx"),
      "utf8"
    );
    const notifSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "notifications", "notification-center.tsx"),
      "utf8"
    );

    // Zero browser persistent storage usage for billing data
    expect(cacheSrc).not.toMatch(/localStorage\./);
    expect(cacheSrc).not.toMatch(/sessionStorage\./);
    expect(billingSrc).not.toMatch(/localStorage\./);
    expect(billingSrc).not.toMatch(/sessionStorage\./);

    // Instant render from cache + background revalidation + fallback notice on revalidation error
    expect(billingSrc).toContain("getBillingOverviewCache(sessionKey, businessId)");
    expect(billingSrc).toContain("shouldRevalidateBillingOverviewCache(cachedEntry)");
    expect(billingSrc).toContain("if (!overviewRef.current || changed)");
    expect(billingSrc).toContain(
      "No se pudo actualizar el resumen de facturación. Mostrando los últimos datos consultados."
    );
    expect(billingSrc).toContain("invalidateBillingOverviewCache(sessionKey, businessId)");

    // Logout clears cache; quota mutations invalidate cache; DashboardBilling keyed by session + business
    expect(shellSrc).toContain("clearAllBillingOverviewCache()");
    expect(shellSrc).toContain("invalidateBillingOverviewCacheForBusiness(activeBusinessId)");
    expect(shellSrc).toContain('key={`${session.email}:${activeBusinessId ?? "none"}`}');
    expect(notifSrc).toContain("invalidateBillingOverviewCacheForBusiness(businessId)");
  });
});
