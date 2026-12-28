import { randomUUID } from "node:crypto";

export type PulsoErrorCode =
  | "CONFIGURATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "INSUFFICIENT_BALANCE"
  | "RATE_LIMITED"
  | "EXTERNAL_PROVIDER_ERROR"
  | "DATABASE_ERROR"
  | "INTERNAL_ERROR";

export interface PulsoSerializedError {
  code: PulsoErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type PulsoResult<T> =
  | { ok: true; data: T; correlationId: string }
  | { ok: false; error: PulsoSerializedError; correlationId: string };

export function createCorrelationId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return randomUUID();
}

export class PulsoBackendError extends Error {
  public readonly code: PulsoErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;
  public readonly correlationId: string;

  constructor(options: {
    code: PulsoErrorCode;
    message: string;
    status?: number;
    details?: Record<string, unknown>;
    correlationId?: string;
    cause?: unknown;
  }) {
    super(options.message, { cause: options.cause });
    this.name = "PulsoBackendError";
    this.code = options.code;
    this.status = options.status ?? defaultStatusForErrorCode(options.code);
    this.details = options.details;
    this.correlationId = options.correlationId ?? createCorrelationId();
  }

  toResult<T = never>(): PulsoResult<T> {
    return {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
      correlationId: this.correlationId,
    };
  }
}

export function defaultStatusForErrorCode(code: PulsoErrorCode): number {
  switch (code) {
    case "VALIDATION_ERROR":
      return 400;
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
    case "INSUFFICIENT_BALANCE":
      return 409;
    case "RATE_LIMITED":
      return 429;
    case "EXTERNAL_PROVIDER_ERROR":
      return 502;
    case "CONFIGURATION_ERROR":
    case "DATABASE_ERROR":
    case "INTERNAL_ERROR":
    default:
      return 500;
  }
}

interface RawProviderError {
  message?: unknown;
  code?: unknown;
  statusCode?: unknown;
  status?: unknown;
  error?: unknown;
  details?: unknown;
  hint?: unknown;
}

function mapPgOrHttpCode(raw: RawProviderError): {
  code: PulsoErrorCode;
  status: number;
} {
  const pgCode = typeof raw.code === "string" ? raw.code : undefined;
  const httpStatus =
    typeof raw.statusCode === "number"
      ? raw.statusCode
      : typeof raw.status === "number"
        ? raw.status
        : undefined;

  if (pgCode === "23505") {
    return { code: "CONFLICT", status: 409 };
  }
  if (pgCode === "42501") {
    return { code: "FORBIDDEN", status: 403 };
  }
  if (pgCode === "23503" || pgCode === "23514" || pgCode === "22P02") {
    return { code: "VALIDATION_ERROR", status: 400 };
  }
  if (pgCode === "PGRST116") {
    return { code: "NOT_FOUND", status: 404 };
  }

  if (httpStatus === 400) return { code: "VALIDATION_ERROR", status: 400 };
  if (httpStatus === 401) return { code: "UNAUTHORIZED", status: 401 };
  if (httpStatus === 403) return { code: "FORBIDDEN", status: 403 };
  if (httpStatus === 404) return { code: "NOT_FOUND", status: 404 };
  if (httpStatus === 409) return { code: "CONFLICT", status: 409 };
  if (httpStatus === 429) return { code: "RATE_LIMITED", status: 429 };

  return { code: "DATABASE_ERROR", status: httpStatus ?? 500 };
}

export function normalizeInsForgeError(
  error: unknown,
  fallbackMessage = "Ocurrió un error en Appca. Intenta de nuevo.",
  correlationId?: string
): PulsoBackendError {
  if (error instanceof PulsoBackendError) {
    return error;
  }

  if (error && typeof error === "object") {
    const raw = error as RawProviderError;
    const { code, status } = mapPgOrHttpCode(raw);
    const message =
      typeof raw.message === "string" && raw.message.trim().length > 0
        ? raw.message
        : fallbackMessage;

    const details: Record<string, unknown> = {};
    if (typeof raw.code === "string") details.providerCode = raw.code;
    if (typeof raw.hint === "string") details.hint = raw.hint;

    return new PulsoBackendError({
      code,
      status,
      message,
      details: Object.keys(details).length > 0 ? details : undefined,
      correlationId,
      cause: error,
    });
  }

  return new PulsoBackendError({
    code: "INTERNAL_ERROR",
    status: 500,
    message: error instanceof Error && error.message ? error.message : fallbackMessage,
    correlationId,
    cause: error,
  });
}

export function okResult<T>(
  data: T,
  correlationId = createCorrelationId()
): PulsoResult<T> {
  return { ok: true, data, correlationId };
}

export function unwrapSdkResponse<T>(
  response: { data: T | null; error: unknown },
  contextMessage = "No se pudo completar la operación. Intenta de nuevo.",
  correlationId?: string
): T {
  if (response.error) {
    throw normalizeInsForgeError(response.error, contextMessage, correlationId);
  }
  if (response.data === null || response.data === undefined) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: contextMessage,
      correlationId,
    });
  }
  return response.data;
}
