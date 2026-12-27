import { timingSafeEqual } from "node:crypto";
import { processOutboxBatch } from "@/lib/features/outbox/outbox-processor";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";

function verifyCronSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const expectedSecret = process.env.PULSO_OUTBOX_CRON_SECRET?.trim();
    const providedSecret = request.headers.get("x-pulso-cron-secret")?.trim() ?? null;

    if (!expectedSecret) {
      throw new PulsoBackendError({
        code: "CONFIGURATION_ERROR",
        message: "PULSO_OUTBOX_CRON_SECRET no está configurado en el servidor.",
        correlationId,
      });
    }

    if (!verifyCronSecret(providedSecret, expectedSecret)) {
      throw new PulsoBackendError({
        code: "UNAUTHORIZED",
        message: "Secreto de ejecución de Outbox inválido.",
        correlationId,
      });
    }

    const body = (await request.json().catch(() => ({}))) as {
      batchSize?: number;
      lockSeconds?: number;
    };

    const adminClient = createInsForgeAdminClient();
    const summary = await processOutboxBatch({
      adminClient,
      batchSize: body.batchSize ?? 25,
      lockSeconds: body.lockSeconds ?? 120,
    });

    return jsonSuccess(summary, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible procesar el lote Outbox.", correlationId);
  }
}
