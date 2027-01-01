import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { runScheduledAutomationsEvaluation } from "@/lib/features/notifications/automation-evaluator";
import { PHASE1_AUTOMATION_TRIGGERS } from "@/lib/features/notifications/automation-rules";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

const evaluateBodySchema = z
  .object({
    businessId: uuidSchema.optional(),
    triggerType: z.enum(PHASE1_AUTOMATION_TRIGGERS).optional(),
    dryRun: z.boolean().optional(),
    referenceDate: z.string().datetime().optional(),
  })
  .strict();

function verifyCronSecret(
  provided: string | null,
  expected: string | undefined
): boolean {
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
    const providedSecret =
      request.headers.get("x-pulso-cron-secret")?.trim() ?? null;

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
        message: "Secreto de ejecución de automatizaciones inválido.",
        correlationId,
      });
    }

    const rawText = await request.text();
    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        status: 400,
        message:
          "El cuerpo de la solicitud debe ser JSON válido (envía {} para la evaluación programada del cron).",
        correlationId,
      });
    }

    if (
      rawBody === null ||
      typeof rawBody !== "object" ||
      Array.isArray(rawBody)
    ) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        status: 400,
        message:
          "El cuerpo JSON debe ser un objeto (envía {} para la evaluación programada del cron).",
        correlationId,
      });
    }

    const parsed = evaluateBodySchema.parse(rawBody);
    const adminClient = createInsForgeAdminClient();

    const summary = await runScheduledAutomationsEvaluation({
      adminClient,
      businessId: parsed.businessId,
      triggerType: parsed.triggerType,
      dryRun: parsed.dryRun ?? false,
      now: parsed.referenceDate ? new Date(parsed.referenceDate) : undefined,
      correlationId,
    });

    return jsonSuccess(summary, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible evaluar las automatizaciones programadas.",
      correlationId
    );
  }
}
