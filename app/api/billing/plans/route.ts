import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/src/core/auth";
import { listPlansForProduct } from "@/src/billing/plans";
import { resolveCatalogProduct } from "@/src/billing/products";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const productCode = url.searchParams.get("productCode")?.trim() || "loyalty";

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const adminClient = createInsForgeAdminClient();
    const product = await resolveCatalogProduct({
      adminClient,
      productCode,
      correlationId,
    });
    const plans = await listPlansForProduct({
      adminClient,
      productId: product.id,
      productCode: product.code,
    });

    return jsonSuccess({ product, plans }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible consultar los planes del producto.", correlationId);
  }
}
