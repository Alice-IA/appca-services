import type { InsForgeClient } from "@insforge/sdk";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  getOrganizationProducts,
  type OrganizationProductSummary,
} from "@/src/billing/entitlements";
import { listCatalogProducts, type ProductCode } from "@/src/billing/products";

export interface BillingInvoiceItem {
  id: string;
  productId: string | null;
  productCode: ProductCode | null;
  productName: string | null;
  subscriptionId: string | null;
  stripeInvoiceId: string;
  invoiceNumber: string | null;
  status: string;
  amountDueMinor: number;
  amountPaidMinor: number;
  currency: string;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  paidAt: string | null;
  createdAt: string;
}

export async function listOrganizationSubscriptions(params: {
  adminClient: InsForgeClient;
  organizationId: string;
}): Promise<OrganizationProductSummary[]> {
  return getOrganizationProducts(params);
}

export async function listOrganizationInvoices(params: {
  adminClient: InsForgeClient;
  organizationId: string;
  productCode?: ProductCode;
  limit?: number;
}): Promise<BillingInvoiceItem[]> {
  const organizationId = uuidSchema.parse(params.organizationId);
  const [products, invResp] = await Promise.all([
    listCatalogProducts({ adminClient: params.adminClient, includeInactive: true }),
    params.adminClient.database
      .from("billing_invoices")
      .select(
        "id, product_id, subscription_id, stripe_invoice_id, invoice_number, status, amount_due_minor, amount_paid_minor, currency, hosted_invoice_url, invoice_pdf_url, paid_at, created_at"
      )
      .eq("business_id", organizationId)
      .order("created_at", { ascending: false })
      .limit(params.limit ?? 24),
  ]);

  const productById = new Map(products.map((p) => [p.id, p]));
  const items: BillingInvoiceItem[] = (
    (invResp.data ?? []) as Array<Record<string, unknown>>
  ).map((inv) => {
    const productId = (inv.product_id as string | null) ?? null;
    const prod = productId ? productById.get(productId) : null;
    return {
      id: String(inv.id),
      productId,
      productCode: prod?.code ?? null,
      productName: prod?.name ?? null,
      subscriptionId: (inv.subscription_id as string | null) ?? null,
      stripeInvoiceId: String(inv.stripe_invoice_id),
      invoiceNumber: (inv.invoice_number as string | null) ?? null,
      status: String(inv.status ?? "open"),
      amountDueMinor: Number(inv.amount_due_minor ?? 0),
      amountPaidMinor: Number(inv.amount_paid_minor ?? 0),
      currency: String(inv.currency ?? "MXN"),
      hostedInvoiceUrl: (inv.hosted_invoice_url as string | null) ?? null,
      invoicePdfUrl: (inv.invoice_pdf_url as string | null) ?? null,
      paidAt: (inv.paid_at as string | null) ?? null,
      createdAt: String(inv.created_at ?? ""),
    };
  });

  if (params.productCode) {
    return items.filter((item) => item.productCode === params.productCode);
  }

  return items;
}
