import { NextResponse } from "next/server";
import { ZodError } from "zod";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  okResult,
} from "@/lib/insforge/errors";
import { buildStructuredLog, emitStructuredLog } from "@/lib/observability/logger";

export function jsonSuccess<T>(
  data: T,
  status = 200,
  correlationId = createCorrelationId()
): NextResponse {
  return NextResponse.json(okResult(data, correlationId), {
    status,
    headers: { "x-correlation-id": correlationId },
  });
}

export function jsonError(
  error: unknown,
  fallbackMessage = "No fue posible procesar la solicitud.",
  correlationId = createCorrelationId()
): NextResponse {
  // Never swallow Next.js internal dynamic/prerender bailout control-flow errors
  if (error && typeof error === "object") {
    const digest = (error as { digest?: unknown }).digest;
    if (
      typeof digest === "string" &&
      (digest.startsWith("NEXT_") ||
        digest === "DYNAMIC_SERVER_USAGE" ||
        digest === "HANGING_PROMISE_REJECTION")
    ) {
      throw error;
    }
  }

  if (error instanceof ZodError) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of error.issues) {
      const key = issue.path.join(".") || "_root";
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
    }

    const validationError = new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: error.issues[0]?.message ?? "Los datos enviados no son válidos.",
      details: { fieldErrors },
      correlationId,
    });

    return NextResponse.json(validationError.toResult(), {
      status: validationError.status,
      headers: { "x-correlation-id": validationError.correlationId },
    });
  }

  const normalized = normalizeInsForgeError(error, fallbackMessage, correlationId);
  if (normalized.status >= 500 || normalized.code === "FORBIDDEN") {
    emitStructuredLog(
      buildStructuredLog({
        level: normalized.status >= 500 ? "error" : "warn",
        module: "http-api",
        action: normalized.code,
        correlationId: normalized.correlationId,
        message: normalized.message,
        metadata: normalized.details,
      })
    );
  }
  return NextResponse.json(normalized.toResult(), {
    status: normalized.status,
    headers: { "x-correlation-id": normalized.correlationId },
  });
}
