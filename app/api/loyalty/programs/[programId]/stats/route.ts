import { cookies } from "next/headers";
import {
  formatMovementsCsv,
  getProgramStatsAndMovements,
} from "@/lib/features/loyalty/program-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

export async function GET(
  request: Request,
  context: { params: Promise<{ programId: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const { programId } = await context.params;
    const url = new URL(request.url);
    const businessId = url.searchParams.get("businessId");
    const days = Number(url.searchParams.get("days") ?? 30);
    const format = url.searchParams.get("format");

    if (!businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId es obligatorio.",
        correlationId,
      });
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const stats = await getProgramStatsAndMovements({
      userClient,
      businessId,
      programId,
      days,
      limit: format === "csv" ? 500 : 50,
      correlationId,
    });

    if (format === "csv") {
      const csv = formatMovementsCsv(stats.recentMovements);
      return new Response(`\uFEFF${csv}`, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="pulso-movimientos-${programId.slice(0, 8)}-${stats.days}d.csv"`,
          "X-Correlation-Id": correlationId,
        },
      });
    }

    return jsonSuccess(stats, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible consultar las estadísticas del programa.",
      correlationId
    );
  }
}
