import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { isInsForgeAdminConfigured } from "@/lib/insforge/env";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { resolveCatalogProduct } from "@/src/billing/products";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function slugifySegment(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildBranchScanSlug(businessSlug: string, branchName: string): string {
  const bSlug = slugifySegment(businessSlug);
  const brSlug = slugifySegment(branchName);
  return [bSlug, brSlug].filter(Boolean).join("-");
}

interface MatchedBranchRow {
  id: string;
  business_id: string;
  name: string;
  address: string;
  status: string;
  businesses: { name?: string; slug?: string; status?: string } | null;
}

/**
 * Public read-only branch context resolver for Appca Scan (`https://scan.appca.app/branch/<slug>`).
 * Strictly identifies display context ONLY; NEVER grants authorization or exposes staff/PIN data.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "anonymous";

    assertRateLimit({
      key: `scan-branch-lookup:${ip}`,
      maxRequests: 60,
      windowMs: 60_000,
      correlationId,
    });

    if (!isInsForgeAdminConfigured()) {
      throw new PulsoBackendError({
        code: "CONFIGURATION_ERROR",
        status: 503,
        message: "El servidor de Appca todavía no está configurado.",
        correlationId,
      });
    }

    const { slug } = await context.params;
    const rawSlug = decodeURIComponent(slug ?? "").trim().toLowerCase();
    if (!rawSlug || rawSlug.length > 140) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        status: 400,
        message: "Identificador de sucursal inválido.",
        correlationId,
      });
    }

    const adminClient = createInsForgeAdminClient();
    const isUuid = UUID_REGEX.test(rawSlug);

    let matchedBranch: MatchedBranchRow | null = null;

    if (isUuid) {
      const resp = await adminClient.database
        .from("branches")
        .select("id, business_id, name, address, status, businesses(name, slug, status)")
        .eq("id", rawSlug)
        .eq("status", "ACTIVE")
        .maybeSingle();

      if (resp.data) {
        matchedBranch = resp.data as unknown as MatchedBranchRow;
      }
    } else {
      const resp = await adminClient.database
        .from("branches")
        .select("id, business_id, name, address, status, businesses(name, slug, status)")
        .eq("status", "ACTIVE")
        .limit(500);

      const rows = (resp.data ?? []) as unknown as MatchedBranchRow[];
      const normalizedTarget = slugifySegment(rawSlug);

      matchedBranch =
        rows.find((row) => {
          const bizSlug = row.businesses?.slug ?? "";
          const fullSlug = buildBranchScanSlug(bizSlug, row.name);
          const branchOnlySlug = slugifySegment(row.name);
          return fullSlug === normalizedTarget || branchOnlySlug === normalizedTarget;
        }) ?? null;
    }

    if (!matchedBranch || matchedBranch.businesses?.status !== "ACTIVE") {
      throw new PulsoBackendError({
        code: "NOT_FOUND",
        status: 404,
        message: "No encontramos una sucursal activa para este enlace.",
        correlationId,
      });
    }

    const loyaltyProduct = await resolveCatalogProduct({
      adminClient,
      productCode: "loyalty",
      correlationId,
    }).catch(() => null);

    let enabledInLoyalty = true;
    if (loyaltyProduct) {
      const assignResp = await adminClient.database
        .from("product_branch_assignments")
        .select("status")
        .eq("business_id", matchedBranch.business_id)
        .eq("product_id", loyaltyProduct.id)
        .eq("branch_id", matchedBranch.id)
        .maybeSingle();
      enabledInLoyalty = assignResp.data?.status === "ACTIVE";
    }

    const canonicalSlug = buildBranchScanSlug(
      matchedBranch.businesses?.slug ?? "",
      matchedBranch.name
    );

    return jsonSuccess(
      {
        businessId: matchedBranch.business_id,
        businessName: matchedBranch.businesses?.name ?? "Negocio Appca",
        branchId: matchedBranch.id,
        branchName: matchedBranch.name,
        branchAddress: matchedBranch.address,
        branchSlug: canonicalSlug || matchedBranch.id,
        enabledInLoyalty,
      },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(
      error,
      "No fue posible consultar la sucursal solicitada.",
      correlationId
    );
  }
}
