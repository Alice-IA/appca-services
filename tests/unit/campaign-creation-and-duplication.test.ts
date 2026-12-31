import { randomUUID } from "node:crypto";
import type { InsForgeClient } from "@insforge/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  AUDIENCE_SEGMENTS,
  LEGACY_CAMPAIGN_AUDIENCE_TYPES,
  createOrLaunchCampaign,
  handleCampaignAction,
  mapSegmentToLegacyAudienceEnum,
  normalizeLegacyCampaignAudienceType,
} from "@/lib/features/campaigns/campaign-center-service";

vi.mock("@/src/billing/entitlements", () => ({
  consumeUsage: vi.fn(async () => ({ allowed: true })),
  getProductEntitlements: vi.fn(async () => ({ campaignsUsed: 0, entitlements: {} })),
  requireFeature: vi.fn(async () => undefined),
}));

const PG_VALID_CAMPAIGN_AUDIENCE_ENUM = new Set<string>([
  "INACTIVE",
  "NEAR_REWARD",
  "MANUAL",
]);

class StrictEnumCampaignDb {
  business_memberships: Array<Record<string, unknown>> = [];
  products: Array<Record<string, unknown>> = [];
  membership_permission_grants: Array<Record<string, unknown>> = [];
  customers: Array<Record<string, unknown>> = [];
  customer_consents: Array<Record<string, unknown>> = [];
  loyalty_accounts: Array<Record<string, unknown>> = [];
  campaigns: Array<Record<string, unknown>> = [];
  promotions: Array<Record<string, unknown>> = [];
  promotion_branches: Array<Record<string, unknown>> = [];
  campaign_recipients: Array<Record<string, unknown>> = [];
  outbox_events: Array<Record<string, unknown>> = [];
  audit_logs: Array<Record<string, unknown>> = [];

  /** Optional injected insert failure by table name to verify zero orphan state. */
  failInsertTable: string | null = null;

  createAdminClient(): InsForgeClient {
    const getTable = (name: string): Array<Record<string, unknown>> => {
      const tbl = (this as unknown as Record<string, Array<Record<string, unknown>>>)[name];
      if (!Array.isArray(tbl)) {
        throw new Error(`Unknown mock table in StrictEnumCampaignDb: ${name}`);
      }
      return tbl;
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
          if (this.failInsertTable === tableName) {
            return {
              data: null,
              error: {
                code: "23503",
                message: `Simulated PostgreSQL failure inserting into ${tableName}`,
              },
            };
          }

          // Enforce exact PostgreSQL `public.campaign_audience_type` enum constraint!
          if (tableName === "campaigns") {
            for (const row of insertRows) {
              const audienceType = String(row.audience_type ?? "");
              if (!PG_VALID_CAMPAIGN_AUDIENCE_ENUM.has(audienceType)) {
                return {
                  data: null,
                  error: {
                    code: "22P02",
                    message: `invalid input value for enum campaign_audience_type: "${audienceType}"`,
                  },
                };
              }
            }
          }

          const created = insertRows.map((raw) => {
            const row = {
              id: raw.id ?? randomUUID(),
              created_at: "2026-12-30T06:00:00.000Z",
              updated_at: "2026-12-30T06:00:00.000Z",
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
              updated_at: "2026-12-30T06:01:00.000Z",
            });
            return { ...row };
          });
          return { data: updated, error: null };
        }

        if (pendingOp === "delete") {
          const tbl = getTable(tableName);
          const removed: Array<Record<string, unknown>> = [];
          const kept: Array<Record<string, unknown>> = [];
          for (const row of tbl) {
            if (filters.every((fn) => fn(row))) {
              removed.push({ ...row });
            } else {
              kept.push(row);
            }
          }
          tbl.splice(0, tbl.length, ...kept);
          return { data: removed, error: null };
        }

        return {
          data: applyFilters().map((r) => ({ ...r })),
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
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          return { data: arr[0] ?? null, error: null };
        },
        single: async () => {
          const res = execute();
          if (res.error) return { data: null, error: res.error };
          const arr = Array.isArray(res.data) ? res.data : [];
          if (arr.length !== 1) {
            return { data: null, error: { code: "PGRST116", message: "Not found" } };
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
        rpc: async (fnName: string, args?: Record<string, unknown>) => {
          if (fnName !== "rpc_create_and_enqueue_campaign" || !args) {
            return { data: null, error: null };
          }
          const snap = {
            campaigns: structuredClone(this.campaigns),
            promotions: structuredClone(this.promotions),
            promotion_branches: structuredClone(this.promotion_branches),
            campaign_recipients: structuredClone(this.campaign_recipients),
            outbox_events: structuredClone(this.outbox_events),
            audit_logs: structuredClone(this.audit_logs),
          };
          const restore = () => {
            this.campaigns = snap.campaigns;
            this.promotions = snap.promotions;
            this.promotion_branches = snap.promotion_branches;
            this.campaign_recipients = snap.campaign_recipients;
            this.outbox_events = snap.outbox_events;
            this.audit_logs = snap.audit_logs;
          };

          const audienceType = String(args.p_audience_type ?? "");
          if (!PG_VALID_CAMPAIGN_AUDIENCE_ENUM.has(audienceType)) {
            return {
              data: null,
              error: {
                code: "22P02",
                message: `invalid input value for enum campaign_audience_type: "${audienceType}"`,
              },
            };
          }

          if (this.failInsertTable === "campaigns") {
            return {
              data: null,
              error: {
                code: "23503",
                message: "Simulated PostgreSQL failure inserting into campaigns",
              },
            };
          }

          const recipients = Array.from(
            new Set((args.p_recipient_ids as string[] | undefined) ?? [])
          );
          const mode = String(args.p_dispatch_mode ?? "DRAFT");
          const isLive = mode !== "DRAFT";
          const shouldConsume = isLive && recipients.length > 0;
          const status =
            mode === "DRAFT"
              ? "DRAFT"
              : mode === "SCHEDULE" && recipients.length > 0
                ? "SCHEDULED"
                : mode === "SEND_NOW" && recipients.length > 0
                  ? "DISPATCHING"
                  : "COMPLETED";

          const campRow: Record<string, unknown> = {
            id: randomUUID(),
            business_id: args.p_business_id,
            name: args.p_name,
            campaign_type: args.p_campaign_type,
            audience_type: audienceType,
            channel: args.p_channel,
            title: args.p_title,
            message: args.p_message,
            audience_config: args.p_audience_config,
            channel_config: args.p_channel_config,
            audience_snapshot: {
              segment:
                (args.p_audience_config as Record<string, unknown> | null)
                  ?.segment ?? "ALL",
              eligible_count: recipients.length,
              excluded_no_consent: Number(args.p_excluded_no_consent ?? 0),
              quota_consumed: shouldConsume,
            },
            status,
            created_at: "2026-12-30T06:00:00.000Z",
            updated_at: "2026-12-30T06:00:00.000Z",
          };
          this.campaigns.push(campRow);

          let promoRow: Record<string, unknown> | null = null;
          const promoArg = args.p_promotion as Record<string, unknown> | null;
          if (promoArg) {
            if (this.failInsertTable === "promotions") {
              restore();
              return {
                data: null,
                error: {
                  code: "23503",
                  message:
                    "Simulated PostgreSQL failure inserting into promotions",
                },
              };
            }
            promoRow = {
              id: randomUUID(),
              business_id: args.p_business_id,
              campaign_id: campRow.id,
              name: promoArg.name,
              benefit_type: promoArg.benefitType,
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
                    code: "23503",
                    message:
                      "Simulated PostgreSQL failure inserting into promotion_branches",
                  },
                };
              }
              for (const bId of branchIds) {
                this.promotion_branches.push({
                  id: randomUUID(),
                  business_id: args.p_business_id,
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
                  code: "23503",
                  message:
                    "Simulated PostgreSQL failure inserting into campaign_recipients",
                },
              };
            }
            for (const cid of recipients) {
              this.campaign_recipients.push({
                id: randomUUID(),
                business_id: args.p_business_id,
                campaign_id: campRow.id,
                customer_id: cid,
                eligibility_status: "ELIGIBLE",
              });
            }

            if (this.failInsertTable === "outbox_events") {
              restore();
              return {
                data: null,
                error: {
                  code: "23503",
                  message:
                    "Simulated PostgreSQL failure inserting into outbox_events",
                },
              };
            }
            this.outbox_events.push({
              id: randomUUID(),
              business_id: args.p_business_id,
              event_type: "campaign.dispatch.requested",
              aggregate_type: "campaign",
              aggregate_id: campRow.id,
              payload: {
                campaign_id: campRow.id,
                promotion_id: promoRow?.id ?? null,
                quota_confirmed: true,
              },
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
        },
      },
    } as unknown as InsForgeClient;
  }
}

function seedFixture(db: StrictEnumCampaignDb) {
  const businessId = randomUUID();
  const ownerUserId = randomUUID();
  const branchId = randomUUID();
  const customerEmailConsented = randomUUID();
  const customerNoPromo = randomUUID();
  const customerAppleOnlyConsented = randomUUID();

  db.business_memberships.push({
    id: randomUUID(),
    business_id: businessId,
    user_id: ownerUserId,
    role: "OWNER",
    status: "ACTIVE",
  });
  db.products.push({
    id: randomUUID(),
    code: "loyalty",
    name: "Appca Loyalty",
  });
  db.customers.push(
    {
      id: customerEmailConsented,
      business_id: businessId,
      full_name: "Cliente Email OK",
      email: "email-ok@example.com",
      status: "ACTIVE",
      created_at: "2026-12-20T00:00:00.000Z",
    },
    {
      id: customerNoPromo,
      business_id: businessId,
      full_name: "Cliente Sin Promo",
      email: "no-promo@example.com",
      status: "ACTIVE",
      created_at: "2026-12-20T00:00:00.000Z",
    },
    {
      id: customerAppleOnlyConsented,
      business_id: businessId,
      full_name: "Cliente Apple Promo",
      email: "apple-promo@example.com",
      status: "ACTIVE",
      created_at: "2026-12-20T00:00:00.000Z",
    }
  );
  db.customer_consents.push(
    {
      business_id: businessId,
      customer_id: customerEmailConsented,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    },
    {
      business_id: businessId,
      customer_id: customerNoPromo,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status: "REVOKED",
    },
    {
      business_id: businessId,
      customer_id: customerNoPromo,
      channel: "APPLE_WALLET",
      purpose: "OPERATIONAL",
      consent_status: "GRANTED",
    },
    {
      business_id: businessId,
      customer_id: customerAppleOnlyConsented,
      channel: "APPLE_WALLET",
      purpose: "PROMOTIONAL",
      consent_status: "GRANTED",
    }
  );

  return {
    businessId,
    ownerUserId,
    branchId,
    customerEmailConsented,
    customerNoPromo,
    customerAppleOnlyConsented,
  };
}

describe("Campaign Creation & Duplication — PostgreSQL campaign_audience_type Enum & Atomicity", () => {
  it("maps every AudienceSegment and duplicate fallback strictly into valid PostgreSQL enum values (INACTIVE | NEAR_REWARD | MANUAL)", () => {
    expect(LEGACY_CAMPAIGN_AUDIENCE_TYPES).toEqual([
      "INACTIVE",
      "NEAR_REWARD",
      "MANUAL",
    ]);

    for (const seg of AUDIENCE_SEGMENTS) {
      const mapped = mapSegmentToLegacyAudienceEnum(seg);
      expect(PG_VALID_CAMPAIGN_AUDIENCE_ENUM.has(mapped)).toBe(true);
      expect(mapped).not.toBe("MANUAL_SELECTION");
      expect(mapped).not.toBe("INACTIVE_CUSTOMERS");
    }

    expect(mapSegmentToLegacyAudienceEnum("INACTIVE")).toBe("INACTIVE");
    expect(mapSegmentToLegacyAudienceEnum("NEAR_REWARD")).toBe("NEAR_REWARD");
    expect(mapSegmentToLegacyAudienceEnum("ALL")).toBe("MANUAL");
    expect(mapSegmentToLegacyAudienceEnum("MANUAL")).toBe("MANUAL");

    expect(normalizeLegacyCampaignAudienceType(null, "ALL")).toBe("MANUAL");
    expect(normalizeLegacyCampaignAudienceType("MANUAL_SELECTION", "ALL")).toBe("MANUAL");
    expect(normalizeLegacyCampaignAudienceType("INACTIVE_CUSTOMERS", "INACTIVE")).toBe("INACTIVE");
    expect(normalizeLegacyCampaignAudienceType("NEAR_REWARD", "ALL")).toBe("NEAR_REWARD");
  });

  it("creates a campaign with segment ALL ('Todos los clientes con consentimiento') and an attached coupon using valid enum while preserving explicit per-channel consent filtering", async () => {
    const db = new StrictEnumCampaignDb();
    const {
      businessId,
      ownerUserId,
      branchId,
      customerEmailConsented,
    } = seedFixture(db);
    const adminClient = db.createAdminClient();

    const created = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Café gratis primeros 100",
        campaignType: "LIMITED_COUPON",
        title: "Postre de regalo",
        message: "Muestra este cupón en caja esta semana.",
        audience: { segment: "ALL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "SEND_NOW",
        promotion: {
          name: "Postre de regalo",
          benefitType: "FREE_PRODUCT",
          benefitConfig: { productName: "Postre de la casa" },
          eligibilityConfig: { requiredTier: "ANY", stackable: false },
          startsAt: "2026-12-30T06:00:00.000Z",
          expiresAt: "2027-01-06T06:00:00.000Z",
          totalLimit: 100,
          perCustomerLimit: 1,
          allocationMode: "FIRST_TO_REDEEM",
          branchIds: [branchId],
        },
      },
    });

    // Legacy DB column holds valid enum ("MANUAL"), while real filter stays `{ segment: "ALL" }`
    expect(created.campaign.audience_type).toBe("MANUAL");
    expect(created.campaign.audience_config).toEqual({ segment: "ALL" });
    expect(created.promotion).not.toBeNull();

    // Only the 1 customer with explicit EMAIL/PROMOTIONAL = GRANTED is eligible
    // (customerNoPromo and customerAppleOnlyConsented are strictly excluded)
    expect(created.eligibleCount).toBe(1);
    expect(created.excludedNoConsent).toBe(2);
    expect(db.campaign_recipients).toHaveLength(1);
    expect(db.campaign_recipients[0].customer_id).toBe(customerEmailConsented);
    expect(db.promotions).toHaveLength(1);
    expect(db.promotion_branches).toHaveLength(1);
    expect(db.outbox_events).toHaveLength(1);
  });

  it("keeps segment MANUAL without manualCustomerIds strictly at zero recipients (never expands audience)", async () => {
    const db = new StrictEnumCampaignDb();
    const { businessId, ownerUserId } = seedFixture(db);
    const adminClient = db.createAdminClient();

    const created = await createOrLaunchCampaign({
      adminClient,
      actorUserId: ownerUserId,
      input: {
        businessId,
        name: "Selección manual vacía",
        campaignType: "ANNOUNCEMENT",
        title: "Aviso manual",
        message: "No debe seleccionar destinatarios sin IDs explícitos.",
        audience: { segment: "MANUAL" },
        channels: { email: true, googleWallet: false, appleWallet: false },
        dispatchMode: "SEND_NOW",
      },
    });

    expect(created.campaign.audience_type).toBe("MANUAL");
    expect(created.eligibleCount).toBe(0);
    expect(created.campaign.status).toBe("COMPLETED");
    expect(db.campaign_recipients).toHaveLength(0);
    expect(db.outbox_events).toHaveLength(0);
  });

  it("duplicates campaigns (including legacy rows missing audience_type) with valid PostgreSQL enum values and preserves audience_config", async () => {
    const db = new StrictEnumCampaignDb();
    const { businessId, ownerUserId } = seedFixture(db);
    const adminClient = db.createAdminClient();

    const origAllId = randomUUID();
    const origMissingEnumId = randomUUID();
    db.campaigns.push(
      {
        id: origAllId,
        business_id: businessId,
        name: "Promo Todos",
        campaign_type: "LIMITED_COUPON",
        audience_type: "MANUAL",
        channel: "EMAIL",
        title: "Título",
        message: "Mensaje promocional de prueba",
        audience_config: { segment: "ALL" },
        channel_config: { email: true, googleWallet: false, appleWallet: false },
        status: "COMPLETED",
      },
      {
        id: origMissingEnumId,
        business_id: businessId,
        name: "Promo Legacy Sin Enum",
        campaign_type: "ANNOUNCEMENT",
        audience_type: null,
        channel: "EMAIL",
        title: "Título Legacy",
        message: "Mensaje legacy sin audience_type",
        audience_config: { segment: "INACTIVE" },
        channel_config: { email: true, googleWallet: false, appleWallet: false },
        status: "DRAFT",
      }
    );

    const dupAll = await handleCampaignAction({
      adminClient,
      actorUserId: ownerUserId,
      input: { businessId, campaignId: origAllId, action: "DUPLICATE" },
    });
    expect(dupAll.audience_type).toBe("MANUAL");
    expect(dupAll.audience_config).toEqual({ segment: "ALL" });
    expect(dupAll.status).toBe("DRAFT");

    const dupLegacy = await handleCampaignAction({
      adminClient,
      actorUserId: ownerUserId,
      input: { businessId, campaignId: origMissingEnumId, action: "DUPLICATE" },
    });
    expect(dupLegacy.audience_type).toBe("INACTIVE");
    expect(dupLegacy.audience_config).toEqual({ segment: "INACTIVE" });
    expect(dupLegacy.status).toBe("DRAFT");
  });

  it("leaves zero orphan promotions/coupons or dispatchable outbox events when a creation step fails mid-flight", async () => {
    for (const failingTable of [
      "campaigns",
      "promotions",
      "promotion_branches",
      "campaign_recipients",
      "outbox_events",
    ]) {
      const db = new StrictEnumCampaignDb();
      const { businessId, ownerUserId, branchId } = seedFixture(db);
      const adminClient = db.createAdminClient();
      db.failInsertTable = failingTable;

      await expect(
        createOrLaunchCampaign({
          adminClient,
          actorUserId: ownerUserId,
          input: {
            businessId,
            name: `Fallo en ${failingTable}`,
            campaignType: "LIMITED_COUPON",
            title: "Cupón con fallo simulado",
            message: "Debe revertirse sin dejar huérfanos.",
            audience: { segment: "ALL" },
            channels: { email: true, googleWallet: false, appleWallet: false },
            dispatchMode: "SEND_NOW",
            promotion: {
              name: "Cupón huérfano prohibido",
              benefitType: "FREE_PRODUCT",
              benefitConfig: { productName: "Postre" },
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

      // Zero orphan rows left behind regardless of which step failed!
      expect(db.campaigns).toHaveLength(0);
      expect(db.promotions).toHaveLength(0);
      expect(db.promotion_branches).toHaveLength(0);
      expect(db.campaign_recipients).toHaveLength(0);
      expect(db.outbox_events).toHaveLength(0);
    }
  });
});
