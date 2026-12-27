import { cookies } from "next/headers";
import {
  createManualCustomer,
  listBusinessCustomers,
} from "@/lib/features/customers/customer-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const businessId = url.searchParams.get("businessId");
    if (!businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId es obligatorio.",
        correlationId,
      });
    }

    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const search = url.searchParams.get("search") ?? undefined;
    const rawStatus = url.searchParams.get("status");
    const status =
      rawStatus === "ACTIVE" || rawStatus === "BLOCKED" ? rawStatus : "ALL";

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const result = await listBusinessCustomers({
      userClient,
      businessId,
      limit,
      offset,
      search,
      status,
      correlationId,
    });

    return jsonSuccess(result, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible listar los clientes.", correlationId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const customer = await createManualCustomer({
      adminClient,
      actorUserId: user.userId,
      input: body,
      correlationId,
    });

    return jsonSuccess({ customer }, 201, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible registrar el cliente.", correlationId);
  }
}
