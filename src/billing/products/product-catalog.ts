import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";

export type ProductStatus = "active" | "inactive" | "deprecated";
export type ProductCode = "loyalty" | (string & {});

export interface CatalogProductRecord {
  id: string;
  code: ProductCode;
  name: string;
  description: string;
  status: ProductStatus;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Canonical MVP product catalog fallback (only Pulso Loyalty is active in MVP).
 * Additional products are loaded dynamically from `public.products` without
 * modifying Billing or Loyalty source code.
 */
export const DEFAULT_LOYALTY_PRODUCT: CatalogProductRecord = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "loyalty",
  name: "Appca Loyalty",
  description:
    "Tarjetas de fidelización digital, cupones QR, campañas e informes para Apple Wallet y Google Wallet.",
  status: "active",
};

/**
 * Lists all products registered in the central Pulso Billing catalog (`public.products`).
 * Defaults to active products only unless `includeInactive` is set.
 */
export async function listCatalogProducts(params: {
  adminClient: InsForgeClient;
  includeInactive?: boolean;
}): Promise<CatalogProductRecord[]> {
  try {
    let query = params.adminClient.database
      .from("products")
      .select("id, code, name, description, status, created_at, updated_at")
      .order("created_at", { ascending: true });

    if (!params.includeInactive) {
      query = query.eq("status", "active");
    }

    const resp = await query;
    if (!resp.error && Array.isArray(resp.data) && resp.data.length > 0) {
      return (resp.data as Array<Record<string, unknown>>).map((row) => ({
        id: String(row.id),
        code: String(row.code),
        name: String(row.name),
        description: String(row.description ?? ""),
        status: (row.status as ProductStatus) ?? "active",
        createdAt: typeof row.created_at === "string" ? row.created_at : undefined,
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : undefined,
      }));
    }
  } catch {
    // Graceful fallback when `products` table is not yet migrated in an environment
  }

  return [DEFAULT_LOYALTY_PRODUCT];
}

/**
 * Resolves a product from `public.products` by its unique `code` (e.g. `loyalty`).
 */
export async function resolveCatalogProduct(params: {
  adminClient: InsForgeClient;
  productCode: ProductCode;
  correlationId?: string;
}): Promise<CatalogProductRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const normalizedCode = params.productCode.trim().toLowerCase();

  try {
    const resp = await params.adminClient.database
      .from("products")
      .select("id, code, name, description, status, created_at, updated_at")
      .eq("code", normalizedCode)
      .maybeSingle();

    if (!resp.error && resp.data) {
      return {
        id: String(resp.data.id),
        code: String(resp.data.code),
        name: String(resp.data.name),
        description: String(resp.data.description ?? ""),
        status: (resp.data.status as ProductStatus) ?? "active",
        createdAt:
          typeof resp.data.created_at === "string" ? resp.data.created_at : undefined,
        updatedAt:
          typeof resp.data.updated_at === "string" ? resp.data.updated_at : undefined,
      };
    }
  } catch {
    // Fall through to MVP fallback if `loyalty`
  }

  if (normalizedCode === "loyalty") {
    return DEFAULT_LOYALTY_PRODUCT;
  }

  throw new PulsoBackendError({
    code: "NOT_FOUND",
    status: 404,
    message: `El producto '${params.productCode}' no está registrado en el catálogo de Appca.`,
    correlationId,
  });
}
