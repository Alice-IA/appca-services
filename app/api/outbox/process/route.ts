import { timingSafeEqual } from "node:crypto";
import {
  processOutboxBatch,
  processSingleCampaignOutboxEvent,
} from "@/lib/features/outbox/outbox-processor";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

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
      campaignId?: string;
    };

    const adminClient = createInsForgeAdminClient();

    // Optional single-campaign targeting: processes ONLY that campaign's pending
    // outbox event without claiming or draining any other event in the general queue.
    if (body.campaignId !== undefined && body.campaignId !== null && String(body.campaignId).trim() !== "") {
      const parsedCampaignId = uuidSchema.parse(body.campaignId);
      const targetedSummary = await processSingleCampaignOutboxEvent({
        adminClient,
        campaignId: parsedCampaignId,
        lockSeconds: body.lockSeconds ?? 120,
      });
      return jsonSuccess(targetedSummary, 200, correlationId);
    }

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
