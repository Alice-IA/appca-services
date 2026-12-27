import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import {
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const businessId = uuidSchema.parse(url.searchParams.get("businessId"));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 40)));

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const { data, error } = await userClient.database
      .from("commercial_operations")
      .select(
        "id, operation_type, purchase_amount_minor, currency, status, receipt_reference, occurred_at, branch_id, employee_id, customer_id, program_id, branches(name), employees(full_name), customers(full_name), loyalty_programs(name, type)"
      )
      .eq("business_id", businessId)
      .order("occurred_at", { ascending: false })
      .limit(limit);

    if (error) {
      throw normalizeInsForgeError(
        error,
        "No se pudo obtener el historial de operaciones.",
        correlationId
      );
    }

    return jsonSuccess({ operations: data ?? [] }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible cargar las transacciones recientes.",
      correlationId
    );
  }
}
