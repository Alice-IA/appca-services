import { createCorrelationId } from "@/lib/insforge/errors";

export type LogLevel = "info" | "warn" | "error";

const SENSITIVE_KEY_PATTERN =
  /(pin|password|secret|token|apikey|api_key|privatekey|private_key|authorization|cookie|push_token|pushtoken|cert|p12)/i;

/**
 * Recursively redacts sensitive fields so secrets, PINs, tokens, and certificates
 * can NEVER leak into structured logs.
 */
export function sanitizeLogMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[MAX_DEPTH]";
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogMetadata(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = sanitizeLogMetadata(val, depth + 1);
    }
  }
  return out;
}

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  module: string;
  action: string;
  correlationId: string;
  businessId?: string;
  durationMs?: number;
  message?: string;
  metadata?: unknown;
}

export function buildStructuredLog(params: {
  level: LogLevel;
  module: string;
  action: string;
  correlationId?: string;
  businessId?: string;
  durationMs?: number;
  message?: string;
  metadata?: Record<string, unknown>;
}): StructuredLogEntry {
  return {
    timestamp: new Date().toISOString(),
    level: params.level,
    module: params.module,
    action: params.action,
    correlationId: params.correlationId ?? createCorrelationId(),
    ...(params.businessId ? { businessId: params.businessId } : {}),
    ...(params.durationMs !== undefined ? { durationMs: params.durationMs } : {}),
    ...(params.message ? { message: params.message } : {}),
    ...(params.metadata
      ? { metadata: sanitizeLogMetadata(params.metadata) }
      : {}),
  };
}

export function emitStructuredLog(entry: StructuredLogEntry): void {
  const line = JSON.stringify(entry);
  if (entry.level === "error") {
    console.error(line);
  } else if (entry.level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export async function withTimedOperation<T>(params: {
  module: string;
  action: string;
  correlationId?: string;
  businessId?: string;
  fn: () => Promise<T>;
}): Promise<{ result: T; durationMs: number }> {
  const start = Date.now();
  try {
    const result = await params.fn();
    const durationMs = Date.now() - start;
    emitStructuredLog(
      buildStructuredLog({
        level: "info",
        module: params.module,
        action: params.action,
        correlationId: params.correlationId,
        businessId: params.businessId,
        durationMs,
      })
    );
    return { result, durationMs };
  } catch (err) {
    const durationMs = Date.now() - start;
    emitStructuredLog(
      buildStructuredLog({
        level: "error",
        module: params.module,
        action: `${params.action}.failed`,
        correlationId: params.correlationId,
        businessId: params.businessId,
        durationMs,
        message: err instanceof Error ? err.message : "Operation failed",
      })
    );
    throw err;
  }
}
