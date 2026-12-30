import { randomUUID } from "node:crypto";
import type { InsForgeClient } from "@insforge/sdk";
import { describe, expect, it } from "vitest";
import { PulsoBackendError } from "@/lib/insforge/errors";
import {
  changeOrganizationSubscriptionPlan,
  getBillingOverview,
  isLinkedStripeSubscriptionId,
} from "@/src/billing/stripe/stripe-service";

class BillingPlanChangeTestDb {
  businesses: Array<Record<string, unknown>> = [];
  business_memberships: Array<Record<string, unknown>> = [];
  membership_permission_grants: Array<Record<string, unknown>> = [];
  products: Array<Record<string, unknown>> = [];
  billing_plans: Array<Record<string, unknown>> = [];
  billing_prices: Array<Record<string, unknown>> = [];
  plan_entitlements: Array<Record<string, unknown>> = [];
  billing_customers: Array<Record<string, unknown>> = [];
  subscriptions: Array<Record<string, unknown>> = [];
  subscription_branch_downgrades: Array<Record<string, unknown>> = [];
  billing_invoices: Array<Record<string, unknown>> = [];
  branches: Array<Record<string, unknown>> = [];
  product_branches: Array<Record<string, unknown>> = [];
  product_branch_assignments: Array<Record<string, unknown>> = [];
  feature_usage: Array<Record<string, unknown>> = [];
  usage_counters: Array<Record<string, unknown>> = [];
  campaigns: Array<Record<string, unknown>> = [];
  audit_logs: Array<Record<string, unknown>> = [];

  /** Optional error injected on `subscriptions` SELECT queries (e.g. PostgREST/DB fault). */
  subscriptionsSelectError: { code: string; message: string } | null = null;

  createAdminClient(): InsForgeClient {
    const getTable = (name: string): Array<Record<string, unknown>> => {
      const tbl = (this as unknown as Record<string, Array<Record<string, unknown>>>)[name];
      if (!Array.isArray(tbl)) {
        throw new Error(`Unknown mock table in BillingPlanChangeTestDb: ${name}`);
      }
      return tbl;
    };

    const makeBuilder = (tableName: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let selectClause = "*";
      let pendingOp: "select" | "insert" | "update" = "select";
      let insertRows: Array<Record<string, unknown>> = [];
      let updatePatch: Record<string, unknown> = {};
      let orderCol: string | null = null;
      let orderAsc = true;
      let maxRows: number | null = null;

      const applyFilters = () => {
        let rows = getTable(tableName).filter((r) => filters.every((fn) => fn(r)));
        if (orderCol) {
          const col = orderCol;
          rows = [...rows].sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (maxRows !== null) {
          rows = rows.slice(0, maxRows);
        }
        return rows;
      };

      const execute = () => {
        if (pendingOp === "insert") {
          const created = insertRows.map((raw) => {
            const row = {
              id: raw.id ?? randomUUID(),
              created_at: raw.created_at ?? "2026-12-29T23:00:00.000Z",
              updated_at: raw.updated_at ?? "2026-12-29T23:00:00.000Z",
              ...raw,
            };
            getTable(tableName).push(row);
            return { ...row };
          });
          return { data: created, error: null };
        }

        if (pendingOp === "update") {
          const matched = applyFilters();
          const updated = matched.map((row) => {
            Object.assign(row, updatePatch, {
              updated_at: "2026-12-29T23:30:00.000Z",
            });
            return { ...row };
          });
          return { data: updated, error: null };
        }

        // Simulate real InsForge/PostgREST PGRST201 ambiguity when embedding `billing_plans(...)`
        // directly from `subscriptions` (which has BOTH `subscriptions_plan_id_fkey` AND
        // `fk_subscriptions_product_plan` referencing `billing_plans`).
        if (tableName === "subscriptions" && /billing_plans\s*\(/.test(selectClause)) {
          return {
            data: null,
            error: {
              code: "PGRST201",
              message:
                "Could not embed because more than one relationship was found for 'subscriptions' and 'billing_plans'",
            },
          };
        }

        if (tableName === "subscriptions" && this.subscriptionsSelectError) {
          return {
            data: null,
            error: this.subscriptionsSelectError,
          };
        }

        return {
          data: applyFilters().map((r) => ({ ...r })),
          error: null,
        };
      };

      const builder = {
        select: (cols = "*") => {
          selectClause = cols;
          return builder;
        },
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
        order: (col: string, opts?: { ascending?: boolean }) => {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit: (n: number) => {
          maxRows = n;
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
        maybeSingle: async () => {
          const res = execute();
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          if (arr.length > 1) {
            return {
              data: null,
              error: {
                code: "PGRST116",
                message: "JSON object requested, multiple (or no) rows returned",
              },
            };
          }
          return { data: arr[0] ?? null, error: null };
        },
        single: async () => {
          const res = execute();
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          if (arr.length !== 1) {
            return {
              data: null,
              error: { code: "PGRST116", message: "Row count != 1" },
            };
          }
          return { data: arr[0], error: null };
        },
        then: (
          onFulfilled?: (val: { data: unknown; error: unknown }) => unknown,
          onRejected?: (err: unknown) => unknown
        ) => Promise.resolve(execute()).then(onFulfilled, onRejected),
      };

      return builder;
    };

    return {
      database: {
        from: (table: string) => makeBuilder(table),
        rpc: async () => ({ data: null, error: null }),
      },
    } as unknown as InsForgeClient;
  }
}

function seedLoyaltyBillingFixture(db: BillingPlanChangeTestDb) {
  const organizationId = "803cc38d-905a-46b2-803e-e7ba397293bf";
  const ownerUserId = randomUUID();
  const loyaltyProductId = "5a0bb7cd-24a8-43f9-9a22-40cb7f8f3028";
  const essentialPlanId = "89034cf4-fb8f-464b-a4f1-2b83b93d971c";
  const growthPlanId = "06204745-3315-4dba-b6a0-0a9327000bdb";
  const enterprisePlanId = "d5dffc32-8880-463e-89da-fea4ba0d380e";
  const growthMonthlyPriceId = "49e0a405-0b92-467d-b32a-75700d5a7daa";
  const enterpriseMonthlyPriceId = "3df8f768-5985-432b-9c83-eed7055f0c72";
  const billingCustomerId = "63b299b5-cc5d-4817-8388-307d1f24a0d7";

  db.businesses.push({
    id: organizationId,
    name: "FonDue QA",
    status: "ACTIVE",
  });
  db.business_memberships.push({
    id: randomUUID(),
    business_id: organizationId,
    user_id: ownerUserId,
    role: "OWNER",
    status: "ACTIVE",
  });
  db.products.push({
    id: loyaltyProductId,
    code: "loyalty",
    name: "Appca Loyalty",
    description: "Tarjetas digitales de lealtad",
    status: "active",
  });
  db.billing_plans.push(
    {
      id: essentialPlanId,
      product_id: loyaltyProductId,
      code: "ESSENTIAL",
      name: "Loyalty Esencial",
      status: "active",
      active: true,
      sort_order: 1,
    },
    {
      id: growthPlanId,
      product_id: loyaltyProductId,
      code: "GROWTH",
      name: "Loyalty Crecimiento",
      status: "active",
      active: true,
      sort_order: 2,
    },
    {
      id: enterprisePlanId,
      product_id: loyaltyProductId,
      code: "ENTERPRISE",
      name: "Loyalty Enterprise",
      status: "active",
      active: true,
      sort_order: 3,
    }
  );
  db.billing_prices.push(
    {
      id: randomUUID(),
      plan_id: essentialPlanId,
      billing_interval: "MONTHLY",
      unit_amount_minor: 27900,
      currency: "MXN",
      status: "active",
      active: true,
      stripe_price_id: "price_test_essential_monthly",
    },
    {
      id: randomUUID(),
      plan_id: essentialPlanId,
      billing_interval: "YEARLY",
      unit_amount_minor: 301300,
      currency: "MXN",
      status: "active",
      active: true,
      stripe_price_id: "price_test_essential_yearly",
    },
    {
      id: growthMonthlyPriceId,
      plan_id: growthPlanId,
      billing_interval: "MONTHLY",
      unit_amount_minor: 54900,
      currency: "MXN",
      status: "active",
      active: true,
      stripe_price_id: "price_test_growth_monthly",
    },
    {
      id: randomUUID(),
      plan_id: growthPlanId,
      billing_interval: "YEARLY",
      unit_amount_minor: 592900,
      currency: "MXN",
      status: "active",
      active: true,
      stripe_price_id: "price_test_growth_yearly",
    },
    {
      id: enterpriseMonthlyPriceId,
      plan_id: enterprisePlanId,
      billing_interval: "MONTHLY",
      unit_amount_minor: 79900,
      currency: "MXN",
      status: "active",
      active: true,
      stripe_price_id: "price_test_enterprise_monthly",
    },
    {
      id: randomUUID(),
      plan_id: enterprisePlanId,
      billing_interval: "YEARLY",
      unit_amount_minor: 862900,
      currency: "MXN",
      status: "active",
      active: true,
      stripe_price_id: "price_test_enterprise_yearly",
    }
  );
  db.billing_customers.push({
    id: billingCustomerId,
    business_id: organizationId,
    stripe_customer_id: "cus_test_fondue_001",
  });

  return {
    organizationId,
    ownerUserId,
    loyaltyProductId,
    growthPlanId,
    enterprisePlanId,
    growthMonthlyPriceId,
    enterpriseMonthlyPriceId,
    billingCustomerId,
  };
}

describe("Billing change-plan — Growth -> Enterprise & DB Error vs Absent Subscription", () => {
  const testStripeEnv = {
    STRIPE_SECRET_KEY: "sk_test_synthetic_mock_key_never_live",
    STRIPE_WEBHOOK_SECRET: "whsec_synthetic_mock_secret",
    NEXT_PUBLIC_APP_URL: "https://dashboard-staging.appca.app",
  };

  it("upgrades an active Stripe TEST Growth subscription to Enterprise directly on the SAME subscription without PostgREST PGRST201 or opening a new Checkout", async () => {
    const db = new BillingPlanChangeTestDb();
    const {
      organizationId,
      ownerUserId,
      loyaltyProductId,
      growthPlanId,
      enterprisePlanId,
      growthMonthlyPriceId,
      enterpriseMonthlyPriceId,
      billingCustomerId,
    } = seedLoyaltyBillingFixture(db);
    const adminClient = db.createAdminClient();

    // Seed BOTH a historical canceled subscription AND the current active Growth subscription
    // to prove multi-row selection picks the active row cleanly without PGRST116 or PGRST201.
    db.subscriptions.push(
      {
        id: randomUUID(),
        business_id: organizationId,
        product_id: loyaltyProductId,
        billing_customer_id: billingCustomerId,
        plan_id: growthPlanId,
        price_id: growthMonthlyPriceId,
        stripe_subscription_id: "sub_test_old_canceled_000",
        stripe_price_id: "price_test_growth_monthly",
        status: "canceled",
        billing_interval: "MONTHLY",
        metadata: {},
        updated_at: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "3a8b98aa-83ad-46cc-ae68-f9888f2e1a2e",
        business_id: organizationId,
        product_id: loyaltyProductId,
        billing_customer_id: billingCustomerId,
        plan_id: growthPlanId,
        price_id: growthMonthlyPriceId,
        stripe_subscription_id: "sub_test_active_growth_001",
        stripe_price_id: "price_test_growth_monthly",
        status: "active",
        billing_interval: "MONTHLY",
        current_period_start: "2026-12-25T17:01:52.000Z",
        current_period_end: "2027-01-25T17:01:52.000Z",
        cancel_at_period_end: false,
        metadata: {
          plan_code: "GROWTH",
          product_code: "loyalty",
          billing_interval: "MONTHLY",
        },
        updated_at: "2026-12-26T07:39:03.327Z",
      }
    );

    // 1. Billing overview reports Loyalty Crecimiento active AND linked to Stripe
    const overview = await getBillingOverview({
      adminClient,
      actorUserId: ownerUserId,
      businessId: organizationId,
      env: testStripeEnv,
    });
    expect(overview.entitlements.hasSubscription).toBe(true);
    expect(overview.entitlements.planCode).toBe("GROWTH");
    expect(overview.hasLinkedStripeSubscription).toBe(true);

    // 2. Capture Stripe API calls (strictly mocked — zero network calls, zero charges)
    const stripeCalls: Array<{ method: string; url: string; body: string }> = [];
    const mockStripeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      stripeCalls.push({ method, url, body });

      if (
        method === "GET" &&
        url === "https://api.stripe.com/v1/subscriptions/sub_test_active_growth_001"
      ) {
        return new Response(
          JSON.stringify({
            id: "sub_test_active_growth_001",
            schedule: null,
            current_period_start: 1798218112,
            current_period_end: 1800896512,
            items: {
              data: [
                {
                  id: "si_test_item_001",
                  price: { id: "price_test_growth_monthly" },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (
        method === "POST" &&
        url === "https://api.stripe.com/v1/subscriptions/sub_test_active_growth_001"
      ) {
        return new Response(
          JSON.stringify({ id: "sub_test_active_growth_001", status: "active" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ error: { message: `Unexpected Stripe call: ${method} ${url}` } }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    };

    const result = await changeOrganizationSubscriptionPlan({
      adminClient,
      actorUserId: ownerUserId,
      env: testStripeEnv,
      fetchImpl: mockStripeFetch,
      now: new Date("2026-12-29T23:30:00.000Z"),
      input: {
        organizationId,
        businessId: organizationId,
        productCode: "loyalty",
        planCode: "ENTERPRISE",
        interval: "MONTHLY",
      },
    });

    expect(result.changeType).toBe("UPGRADE");
    expect(result.appliedImmediately).toBe(true);
    expect(result.planCode).toBe("ENTERPRISE");
    expect(result.planName).toBe("Loyalty Enterprise");

    // Must operate ONLY on the existing subscription (NEVER open /checkout/sessions)
    expect(stripeCalls.some((c) => c.url.includes("/checkout/sessions"))).toBe(false);
    expect(stripeCalls).toHaveLength(2);
    expect(stripeCalls[0].method).toBe("GET");
    expect(stripeCalls[0].url).toContain("/subscriptions/sub_test_active_growth_001");
    expect(stripeCalls[1].method).toBe("POST");
    expect(stripeCalls[1].url).toContain("/subscriptions/sub_test_active_growth_001");
    const params = new URLSearchParams(stripeCalls[1].body);
    expect(params.get("items[0][id]")).toBe("si_test_item_001");
    expect(params.get("items[0][price]")).toBe("price_test_enterprise_monthly");
    expect(params.get("proration_behavior")).toBe("none");

    // Verify local DB projection updated to Enterprise on the exact same subscription row
    const updatedSub = db.subscriptions.find(
      (s) => s.id === "3a8b98aa-83ad-46cc-ae68-f9888f2e1a2e"
    )!;
    expect(updatedSub.plan_id).toBe(enterprisePlanId);
    expect(updatedSub.price_id).toBe(enterpriseMonthlyPriceId);
    expect(updatedSub.stripe_price_id).toBe("price_test_enterprise_monthly");
  });

  it("distinguishes a database query error from a genuinely absent subscription (never hides DB/PostgREST errors behind 404)", async () => {
    const db = new BillingPlanChangeTestDb();
    const { organizationId, ownerUserId } = seedLoyaltyBillingFixture(db);
    const adminClient = db.createAdminClient();

    // Case A: Genuine database/PostgREST query failure -> MUST NOT return 404 NOT_FOUND
    db.subscriptionsSelectError = {
      code: "57014",
      message: "canceling statement due to statement timeout",
    };

    let dbErrorCaught: unknown = null;
    try {
      await changeOrganizationSubscriptionPlan({
        adminClient,
        actorUserId: ownerUserId,
        env: testStripeEnv,
        input: {
          organizationId,
          productCode: "loyalty",
          planCode: "ENTERPRISE",
          interval: "MONTHLY",
        },
      });
    } catch (err) {
      dbErrorCaught = err;
    }

    expect(dbErrorCaught).toBeInstanceOf(PulsoBackendError);
    expect((dbErrorCaught as PulsoBackendError).status).not.toBe(404);
    expect((dbErrorCaught as PulsoBackendError).code).not.toBe("NOT_FOUND");
    expect((dbErrorCaught as PulsoBackendError).message).not.toContain(
      "No tienes una suscripción activa"
    );

    // Case B: Clean query returning 0 rows -> MUST return 404 NOT_FOUND
    db.subscriptionsSelectError = null;

    let absentErrorCaught: unknown = null;
    try {
      await changeOrganizationSubscriptionPlan({
        adminClient,
        actorUserId: ownerUserId,
        env: testStripeEnv,
        input: {
          organizationId,
          productCode: "loyalty",
          planCode: "ENTERPRISE",
          interval: "MONTHLY",
        },
      });
    } catch (err) {
      absentErrorCaught = err;
    }

    expect(absentErrorCaught).toBeInstanceOf(PulsoBackendError);
    expect((absentErrorCaught as PulsoBackendError).status).toBe(404);
    expect((absentErrorCaught as PulsoBackendError).code).toBe("NOT_FOUND");
  });

  it("identifies a local plan without a linked Stripe subscription in overview and blocks change-plan with 409 without calling Stripe", async () => {
    const db = new BillingPlanChangeTestDb();
    const {
      organizationId,
      ownerUserId,
      loyaltyProductId,
      growthPlanId,
      growthMonthlyPriceId,
      billingCustomerId,
    } = seedLoyaltyBillingFixture(db);
    const adminClient = db.createAdminClient();

    expect(isLinkedStripeSubscriptionId("sub_1QabcXYZ123")).toBe(true);
    expect(isLinkedStripeSubscriptionId("local_trial_growth_001")).toBe(false);
    expect(isLinkedStripeSubscriptionId("")).toBe(false);

    db.subscriptions.push({
      id: randomUUID(),
      business_id: organizationId,
      product_id: loyaltyProductId,
      billing_customer_id: billingCustomerId,
      plan_id: growthPlanId,
      price_id: growthMonthlyPriceId,
      stripe_subscription_id: "local_trial_growth_001",
      stripe_price_id: null,
      status: "active",
      billing_interval: "MONTHLY",
      metadata: {},
      updated_at: "2026-12-29T20:00:00.000Z",
    });

    const overview = await getBillingOverview({
      adminClient,
      actorUserId: ownerUserId,
      businessId: organizationId,
      env: testStripeEnv,
    });
    expect(overview.entitlements.hasSubscription).toBe(true);
    expect(overview.hasLinkedStripeSubscription).toBe(false);

    let stripeCalled = false;
    let errCaught: unknown = null;
    try {
      await changeOrganizationSubscriptionPlan({
        adminClient,
        actorUserId: ownerUserId,
        env: testStripeEnv,
        fetchImpl: async () => {
          stripeCalled = true;
          return new Response("{}", { status: 200 });
        },
        input: {
          organizationId,
          productCode: "loyalty",
          planCode: "ENTERPRISE",
          interval: "MONTHLY",
        },
      });
    } catch (err) {
      errCaught = err;
    }

    expect(stripeCalled).toBe(false);
    expect(errCaught).toBeInstanceOf(PulsoBackendError);
    expect((errCaught as PulsoBackendError).status).toBe(409);
    expect((errCaught as PulsoBackendError).code).toBe("CONFLICT");
  });
});
