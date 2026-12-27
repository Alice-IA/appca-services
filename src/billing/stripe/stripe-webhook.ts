import crypto from "node:crypto";
import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { writeAuditLog } from "@/src/shared/audit";
import {
  applyProductBranchDowngrade,
  scheduleProductBranchDowngrade,
} from "@/src/billing/entitlements";
import {
  PLAN_CATALOG,
  isLoyaltyPlanCode,
  type BillingInterval,
  type BillingPlanCode,
  type StripeSubscriptionStatus,
} from "@/src/billing/plans";
import { resolveCatalogProduct, type ProductCode } from "@/src/billing/products";

export interface StripeWebhookEventPayload {
  id: string;
  type: string;
  created: number;
  livemode?: boolean;
  data: {
    object: Record<string, unknown>;
  };
}

export interface WebhookProcessResult {
  eventId: string;
  eventType: string;
  outcome: "PROCESSED" | "DUPLICATE_IGNORED" | "STALE_IGNORED" | "UNHANDLED_IGNORED";
  productCode?: ProductCode;
  subscriptionStatus?: string;
}

const VALID_SUB_STATUSES = new Set<StripeSubscriptionStatus>([
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
]);

/**
 * Computes a Stripe-compatible `Stripe-Signature` header (`t=<ts>,v1=<hmac>`).
 */
export function computeStripeSignatureHeader(params: {
  rawBody: string;
  webhookSecret: string;
  timestampUnixSeconds?: number;
}): string {
  const ts = params.timestampUnixSeconds ?? Math.floor(Date.now() / 1000);
  const signedPayload = `${ts}.${params.rawBody}`;
  const sig = crypto
    .createHmac("sha256", params.webhookSecret)
    .update(signedPayload, "utf8")
    .digest("hex");
  return `t=${ts},v1=${sig}`;
}

/**
 * Verifies Stripe's `Stripe-Signature` header over the exact raw request body
 * using HMAC-SHA256 + constant-time comparison + replay window enforcement.
 */
export function verifyStripeWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  webhookSecret: string;
  toleranceSeconds?: number;
  nowUnixSeconds?: number;
  correlationId?: string;
}): { timestamp: number } {
  const tolerance = params.toleranceSeconds ?? 300;
  const now = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);

  if (!params.signatureHeader) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      status: 400,
      message: "Falta el encabezado Stripe-Signature.",
      correlationId: params.correlationId,
    });
  }

  const parts = params.signatureHeader.split(",").map((p) => p.trim());
  let timestamp: number | null = null;
  const v1Signatures: string[] = [];

  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "t") {
      const parsed = Number(val);
      if (Number.isFinite(parsed) && parsed > 0) timestamp = parsed;
    } else if (key === "v1" && val.length > 0) {
      v1Signatures.push(val);
    }
  }

  if (!timestamp || v1Signatures.length === 0) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      status: 400,
      message: "Encabezado Stripe-Signature con formato inválido.",
      correlationId: params.correlationId,
    });
  }

  if (Math.abs(now - timestamp) > tolerance) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      status: 400,
      message: "La marca de tiempo de Stripe-Signature excede la tolerancia permitida.",
      correlationId: params.correlationId,
    });
  }

  const expectedHex = crypto
    .createHmac("sha256", params.webhookSecret)
    .update(`${timestamp}.${params.rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  const matched = v1Signatures.some((sig) => {
    if (!/^[0-9a-f]+$/i.test(sig) || sig.length !== expectedHex.length) {
      return false;
    }
    const candidate = Buffer.from(sig, "hex");
    return (
      candidate.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidate, expectedBuf)
    );
  });

  if (!matched) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      status: 400,
      message: "Firma criptográfica de Stripe inválida.",
      correlationId: params.correlationId,
    });
  }

  return { timestamp };
}

function unixToIso(val: unknown): string | null {
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) return null;
  return new Date(val * 1000).toISOString();
}

function extractSubscriptionPeriod(subObj: Record<string, unknown>): {
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
} {
  const items = subObj.items as { data?: Array<Record<string, unknown>> } | undefined;
  const firstItem = items?.data?.[0];
  return {
    currentPeriodStart: unixToIso(
      subObj.current_period_start ?? firstItem?.current_period_start
    ),
    currentPeriodEnd: unixToIso(
      subObj.current_period_end ?? firstItem?.current_period_end
    ),
  };
}

function extractInvoiceSubscriptionId(invObj: Record<string, unknown>): string | null {
  if (typeof invObj.subscription === "string" && invObj.subscription) {
    return invObj.subscription;
  }
  const parent = invObj.parent as
    | { subscription_details?: { subscription?: unknown } }
    | undefined;
  if (typeof parent?.subscription_details?.subscription === "string") {
    return parent.subscription_details.subscription;
  }
  return null;
}

function extractStripePriceAndInterval(subObj: Record<string, unknown>): {
  stripePriceId: string | null;
  interval: BillingInterval;
} {
  const items = subObj.items as { data?: Array<Record<string, unknown>> } | undefined;
  const firstPrice = items?.data?.[0]?.price as Record<string, unknown> | undefined;
  const stripePriceId = typeof firstPrice?.id === "string" ? firstPrice.id : null;
  const recurring = firstPrice?.recurring as { interval?: string } | undefined;
  const interval: BillingInterval =
    recurring?.interval === "year" ? "YEARLY" : "MONTHLY";
  return { stripePriceId, interval };
}

async function resolveProductAndPlanRow(params: {
  adminClient: InsForgeClient;
  stripePriceId: string | null;
  metadataProductCode?: string | null;
  metadataPlanCode?: string | null;
  env?: Record<string, string | undefined>;
}): Promise<{
  productId: string;
  productCode: ProductCode;
  planId: string;
  priceId: string | null;
  planCode: BillingPlanCode;
} | null> {
  // 1. Primary multi-product lookup: DB `billing_prices` -> `billing_plans` -> `products`
  if (params.stripePriceId) {
    const byDbPrice = await params.adminClient.database
      .from("billing_prices")
      .select("id, plan_id, billing_plans(code, product_id)")
      .eq("stripe_price_id", params.stripePriceId)
      .maybeSingle();

    if (byDbPrice.data) {
      const bp = byDbPrice.data.billing_plans as {
        code?: string;
        product_id?: string;
      } | null;
      if (bp?.code) {
        let productId = bp.product_id ? String(bp.product_id) : null;
        let productCode: ProductCode = params.metadataProductCode ?? "loyalty";

        if (productId) {
          const prodRow = await params.adminClient.database
            .from("products")
            .select("id, code")
            .eq("id", productId)
            .maybeSingle();
          if (prodRow.data?.code) {
            productCode = String(prodRow.data.code);
          }
        } else {
          const resolvedProd = await resolveCatalogProduct({
            adminClient: params.adminClient,
            productCode,
          });
          productId = resolvedProd.id;
          productCode = resolvedProd.code;
        }

        return {
          productId,
          productCode,
          planId: String(byDbPrice.data.plan_id),
          priceId: String(byDbPrice.data.id),
          planCode: bp.code,
        };
      }
    }
  }

  // 2. Explicit metadata fallback (`product_code` + `plan_code`) — NO silent env-var price fallback (§1)
  const productCode: ProductCode =
    params.metadataProductCode?.trim() || "loyalty";
  const targetPlanCode = params.metadataPlanCode?.trim() || null;

  if (!targetPlanCode) return null;

  const product = await resolveCatalogProduct({
    adminClient: params.adminClient,
    productCode,
  });

  // Match plan scoped to product first, falling back to legacy plan lookup by code
  let planResp = await params.adminClient.database
    .from("billing_plans")
    .select("id, code, product_id")
    .eq("product_id", product.id)
    .eq("code", targetPlanCode)
    .maybeSingle();

  if (!planResp.data && product.code === "loyalty") {
    planResp = await params.adminClient.database
      .from("billing_plans")
      .select("id, code")
      .eq("code", targetPlanCode)
      .maybeSingle();
  }

  if (!planResp.data) return null;

  return {
    productId: product.id,
    productCode: product.code,
    planId: String(planResp.data.id),
    priceId: null,
    planCode: String(planResp.data.code),
  };
}

/**
 * Centralized, idempotent, out-of-order-safe Stripe webhook processor
 * handling events for ALL Pulso products through a single endpoint.
 */
export async function processStripeWebhookEvent(params: {
  adminClient: InsForgeClient;
  event: StripeWebhookEventPayload;
  env?: Record<string, string | undefined>;
  correlationId?: string;
}): Promise<WebhookProcessResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const { event, adminClient } = params;

  // 1. Idempotency check via billing_webhook_events(stripe_event_id)
  const existingEvent = await adminClient.database
    .from("billing_webhook_events")
    .select("id, status")
    .eq("stripe_event_id", event.id)
    .maybeSingle();

  if (existingEvent.data?.status === "PROCESSED" || existingEvent.data?.status === "IGNORED") {
    return {
      eventId: event.id,
      eventType: event.type,
      outcome: "DUPLICATE_IGNORED",
    };
  }

  if (!existingEvent.data) {
    const insertEv = await adminClient.database
      .from("billing_webhook_events")
      .insert([
        {
          stripe_event_id: event.id,
          event_type: event.type,
          stripe_created_at: event.created,
          status: "PROCESSING",
          payload: event,
        },
      ]);
    if (insertEv.error) {
      if (String(insertEv.error.message ?? "").toLowerCase().includes("duplicate")) {
        return {
          eventId: event.id,
          eventType: event.type,
          outcome: "DUPLICATE_IGNORED",
        };
      }
      throw new PulsoBackendError({
        code: "DATABASE_ERROR",
        message: "No se pudo registrar el evento de webhook en PostgreSQL.",
        correlationId,
        cause: insertEv.error,
      });
    }
  }

  try {
    const obj = event.data.object;
    let outcome: WebhookProcessResult["outcome"] = "UNHANDLED_IGNORED";
    let finalSubStatus: string | undefined;
    let resolvedProductCode: ProductCode | undefined;

    if (event.type === "checkout.session.completed") {
      const metadata = (obj.metadata as Record<string, string> | undefined) ?? {};
      const organizationId = metadata.organization_id ?? metadata.business_id;
      const stripeCustomerId =
        typeof obj.customer === "string" ? obj.customer : null;
      const email =
        typeof obj.customer_email === "string"
          ? obj.customer_email
          : ((obj.customer_details as { email?: string } | undefined)?.email ?? null);

      if (organizationId && stripeCustomerId) {
        const existingCustomer = await adminClient.database
          .from("billing_customers")
          .select("id")
          .eq("business_id", organizationId)
          .maybeSingle();

        if (!existingCustomer.data) {
          await adminClient.database.from("billing_customers").insert([
            {
              business_id: organizationId,
              stripe_customer_id: stripeCustomerId,
              email,
            },
          ]);
        }

        resolvedProductCode = metadata.product_code ?? "loyalty";

        await writeAuditLog({
          adminClient,
          organizationId,
          productId: metadata.product_id ?? null,
          action: "billing.checkout_completed",
          resourceType: "billing_customer",
          resourceId: stripeCustomerId,
          correlationId,
          metadata: {
            product_code: resolvedProductCode,
            stripe_event_id: event.id,
            stripe_subscription_id:
              typeof obj.subscription === "string" ? obj.subscription : null,
          },
        });
        outcome = "PROCESSED";
      }
    } else if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      const stripeSubId = String(obj.id ?? "");
      const stripeCustomerId = String(obj.customer ?? "");
      const rawStatus = String(obj.status ?? "canceled") as StripeSubscriptionStatus;
      const status: StripeSubscriptionStatus = VALID_SUB_STATUSES.has(rawStatus)
        ? rawStatus
        : "canceled";
      const metadata = (obj.metadata as Record<string, string> | undefined) ?? {};

      // Resolve shared Stripe Customer -> organizationId (`business_id`)
      let billingCustomerId: string | null = null;
      let organizationId: string | null =
        metadata.organization_id ?? metadata.business_id ?? null;

      if (stripeCustomerId) {
        const custResp = await adminClient.database
          .from("billing_customers")
          .select("id, business_id")
          .eq("stripe_customer_id", stripeCustomerId)
          .maybeSingle();

        if (custResp.data) {
          billingCustomerId = String(custResp.data.id);
          organizationId = String(custResp.data.business_id);
        } else if (organizationId) {
          const insCust = await adminClient.database
            .from("billing_customers")
            .insert([
              {
                business_id: organizationId,
                stripe_customer_id: stripeCustomerId,
              },
            ])
            .select("id")
            .single();
          if (insCust.data?.id) billingCustomerId = String(insCust.data.id);
        }
      }

      if (stripeSubId && organizationId && billingCustomerId) {
        // Out-of-order guard: strictly scoped to this specific stripe_subscription_id
        // so modifying/canceling Product A NEVER affects Product B!
        const existingSub = await adminClient.database
          .from("subscriptions")
          .select("id, product_id, plan_id, last_stripe_event_created_at")
          .eq("stripe_subscription_id", stripeSubId)
          .maybeSingle();

        const lastCreated = Number(existingSub.data?.last_stripe_event_created_at ?? 0);
        if (existingSub.data && event.created > 0 && event.created < lastCreated) {
          outcome = "STALE_IGNORED";
        } else {
          const { stripePriceId, interval } = extractStripePriceAndInterval(obj);
          const resolved = await resolveProductAndPlanRow({
            adminClient,
            stripePriceId,
            metadataProductCode: metadata.product_code ?? null,
            metadataPlanCode: metadata.plan_code ?? null,
            env: params.env,
          });

          const planId =
            resolved?.planId ??
            (existingSub.data?.plan_id ? String(existingSub.data.plan_id) : null);
          const productId =
            resolved?.productId ??
            (existingSub.data?.product_id ? String(existingSub.data.product_id) : null);

          if (planId && productId) {
            const { currentPeriodStart, currentPeriodEnd } =
              extractSubscriptionPeriod(obj);
            const subFields = {
              business_id: organizationId,
              product_id: productId,
              billing_customer_id: billingCustomerId,
              plan_id: planId,
              price_id: resolved?.priceId ?? null,
              stripe_subscription_id: stripeSubId,
              stripe_price_id: stripePriceId,
              status,
              billing_interval: interval,
              current_period_start: currentPeriodStart,
              current_period_end: currentPeriodEnd,
              cancel_at_period_end: Boolean(obj.cancel_at_period_end),
              canceled_at: unixToIso(obj.canceled_at),
              trial_end: unixToIso(obj.trial_end),
              last_stripe_event_created_at: event.created,
              last_synced_at: new Date().toISOString(),
              metadata,
            };

            let savedSubId = existingSub.data?.id ? String(existingSub.data.id) : null;
            if (existingSub.data) {
              await adminClient.database
                .from("subscriptions")
                .update(subFields)
                .eq("id", existingSub.data.id);
            } else {
              const inserted = await adminClient.database
                .from("subscriptions")
                .insert([subFields])
                .select("id")
                .single();
              if (inserted.data?.id) savedSubId = String(inserted.data.id);
            }

            resolvedProductCode = resolved?.productCode ?? metadata.product_code ?? "loyalty";

            // Enforce Branch Downgrade Policy (§5):
            // 1) If Stripe reports a pending scheduled downgrade (pending_update) for period end,
            //    record it WITHOUT disabling current branches before `effective_at`.
            // 2) When a lower plan actually becomes active (`status` active/trialing and plan changed),
            //    deterministically disable excess `product_branch_assignments` honoring owner selection
            //    or falling back to primary + oldest enabled branches.
            if (
              event.type === "customer.subscription.updated" &&
              (status === "active" || status === "trialing")
            ) {
              const branchFeatureKey = `${resolvedProductCode}.branches.max`;
              const pendingUpdate = obj.pending_update as
                | { expires_at?: number; subscription_items?: Array<{ price?: { id?: string } }> }
                | null
                | undefined;
              const pendingPriceId = pendingUpdate?.subscription_items?.[0]?.price?.id ?? null;

              if (pendingPriceId && savedSubId) {
                const pendingResolved = await resolveProductAndPlanRow({
                  adminClient,
                  stripePriceId: pendingPriceId,
                  metadataProductCode: resolvedProductCode,
                });
                if (pendingResolved && pendingResolved.planId !== planId) {
                  const targetEnt = await adminClient.database
                    .from("plan_entitlements")
                    .select("limit_value")
                    .eq("plan_id", pendingResolved.planId)
                    .eq("feature_key", branchFeatureKey)
                    .maybeSingle();
                  const targetMax =
                    targetEnt.data?.limit_value !== null && targetEnt.data?.limit_value !== undefined
                      ? Number(targetEnt.data.limit_value)
                      : resolvedProductCode === "loyalty" && isLoyaltyPlanCode(pendingResolved.planCode)
                        ? PLAN_CATALOG[pendingResolved.planCode].maxBranches
                        : null;
                  if (targetMax !== null) {
                    const effectiveAt =
                      unixToIso(obj.current_period_end) ??
                      unixToIso(pendingUpdate?.expires_at) ??
                      new Date().toISOString();
                    await scheduleProductBranchDowngrade({
                      adminClient,
                      organizationId,
                      productCode: resolvedProductCode,
                      subscriptionId: savedSubId,
                      currentPlanId: planId,
                      targetPlanId: pendingResolved.planId,
                      targetMaxBranches: targetMax,
                      effectiveAt,
                      correlationId,
                    });
                  }
                }
              } else if (existingSub.data?.plan_id && String(existingSub.data.plan_id) !== planId) {
                const newEnt = await adminClient.database
                  .from("plan_entitlements")
                  .select("limit_value")
                  .eq("plan_id", planId)
                  .eq("feature_key", branchFeatureKey)
                  .maybeSingle();
                const newMax =
                  newEnt.data?.limit_value !== null && newEnt.data?.limit_value !== undefined
                    ? Number(newEnt.data.limit_value)
                    : resolvedProductCode === "loyalty" && resolved?.planCode && isLoyaltyPlanCode(resolved.planCode)
                      ? PLAN_CATALOG[resolved.planCode].maxBranches
                      : null;
                if (newMax !== null) {
                  await applyProductBranchDowngrade({
                    adminClient,
                    organizationId,
                    productCode: resolvedProductCode,
                    targetMaxBranches: newMax,
                    correlationId,
                  });
                }
              }
            }

            await writeAuditLog({
              adminClient,
              organizationId,
              productId,
              action: `billing.${event.type}`,
              resourceType: "subscription",
              resourceId: stripeSubId,
              correlationId,
              metadata: {
                product_code: resolvedProductCode,
                status,
                plan_code: resolved?.planCode ?? null,
                cancel_at_period_end: Boolean(obj.cancel_at_period_end),
                stripe_event_id: event.id,
              },
            });

            finalSubStatus = status;
            outcome = "PROCESSED";
          }
        }
      }
    } else if (
      event.type === "invoice.paid" ||
      event.type === "invoice.payment_failed" ||
      event.type === "invoice.finalized"
    ) {
      const stripeInvoiceId = String(obj.id ?? "");
      const stripeCustomerId = String(obj.customer ?? "");
      const stripeSubId = extractInvoiceSubscriptionId(obj);

      const custResp = stripeCustomerId
        ? await adminClient.database
            .from("billing_customers")
            .select("business_id")
            .eq("stripe_customer_id", stripeCustomerId)
            .maybeSingle()
        : { data: null };

      const organizationId = custResp.data?.business_id
        ? String(custResp.data.business_id)
        : null;

      if (stripeInvoiceId && organizationId) {
        const subResp = stripeSubId
          ? await adminClient.database
              .from("subscriptions")
              .select("id, product_id")
              .eq("stripe_subscription_id", stripeSubId)
              .maybeSingle()
          : { data: null };

        const productId = subResp.data?.product_id
          ? String(subResp.data.product_id)
          : null;

        const invoiceFields = {
          business_id: organizationId,
          product_id: productId,
          subscription_id: subResp.data?.id ? String(subResp.data.id) : null,
          stripe_invoice_id: stripeInvoiceId,
          invoice_number:
            typeof obj.number === "string" ? obj.number : null,
          status:
            event.type === "invoice.paid"
              ? "paid"
              : event.type === "invoice.payment_failed"
                ? "payment_failed"
                : String(obj.status ?? "open"),
          amount_due_minor: Number(obj.amount_due ?? 0),
          amount_paid_minor: Number(obj.amount_paid ?? 0),
          currency: String(obj.currency ?? "mxn").toUpperCase().slice(0, 3),
          hosted_invoice_url:
            typeof obj.hosted_invoice_url === "string"
              ? obj.hosted_invoice_url
              : null,
          invoice_pdf_url:
            typeof obj.invoice_pdf === "string" ? obj.invoice_pdf : null,
          period_start: unixToIso(obj.period_start),
          period_end: unixToIso(obj.period_end),
          paid_at:
            event.type === "invoice.paid"
              ? unixToIso(
                  (obj.status_transitions as { paid_at?: number } | undefined)
                    ?.paid_at ?? event.created
                )
              : null,
        };

        const existingInv = await adminClient.database
          .from("billing_invoices")
          .select("id")
          .eq("stripe_invoice_id", stripeInvoiceId)
          .maybeSingle();

        if (existingInv.data) {
          await adminClient.database
            .from("billing_invoices")
            .update(invoiceFields)
            .eq("id", existingInv.data.id);
        } else {
          await adminClient.database
            .from("billing_invoices")
            .insert([invoiceFields]);
        }

        if (event.type === "invoice.payment_failed" && subResp.data?.id) {
          await adminClient.database
            .from("subscriptions")
            .update({ status: "past_due", last_synced_at: new Date().toISOString() })
            .eq("id", subResp.data.id)
            .lte("last_stripe_event_created_at", event.created);
          finalSubStatus = "past_due";
        }

        await writeAuditLog({
          adminClient,
          organizationId,
          productId,
          action: `billing.${event.type}`,
          resourceType: "billing_invoice",
          resourceId: stripeInvoiceId,
          correlationId,
          metadata: {
            amount_paid_minor: invoiceFields.amount_paid_minor,
            status: invoiceFields.status,
            stripe_event_id: event.id,
          },
        });

        outcome = "PROCESSED";
      }
    }

    await adminClient.database
      .from("billing_webhook_events")
      .update({
        status: outcome === "PROCESSED" ? "PROCESSED" : "IGNORED",
        processed_at: new Date().toISOString(),
      })
      .eq("stripe_event_id", event.id);

    return {
      eventId: event.id,
      eventType: event.type,
      outcome,
      productCode: resolvedProductCode,
      subscriptionStatus: finalSubStatus,
    };
  } catch (err) {
    await adminClient.database
      .from("billing_webhook_events")
      .update({
        status: "FAILED",
        error_message:
          err instanceof Error ? err.message.slice(0, 400) : "Unknown error",
      })
      .eq("stripe_event_id", event.id);
    throw err;
  }
}
