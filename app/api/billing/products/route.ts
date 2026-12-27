import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/src/core/auth";
import { listCatalogProducts } from "@/src/billing/products";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const adminClient = createInsForgeAdminClient();
    const products = await listCatalogProducts({ adminClient });
    return jsonSuccess({ products }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible consultar el catálogo de productos.", correlationId);
  }
}
