import { PulsoBackendError } from "@/lib/insforge/errors";

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

/**
 * Sliding/fixed-window in-process rate limiter for public endpoints (e.g. enrollment).
 * Complements edge/WAF limits and PostgreSQL constraints without requiring Redis in MVP.
 */
export function assertRateLimit(params: {
  key: string;
  maxRequests: number;
  windowMs: number;
  now?: number;
  correlationId?: string;
}): void {
  const now = params.now ?? Date.now();
  const current = buckets.get(params.key);

  if (!current || current.resetAt <= now) {
    buckets.set(params.key, { count: 1, resetAt: now + params.windowMs });
    return;
  }

  if (current.count >= params.maxRequests) {
    const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    throw new PulsoBackendError({
      code: "RATE_LIMITED",
      message: "Demasiadas solicitudes. Intenta nuevamente en unos segundos.",
      details: { retryAfterSeconds },
      correlationId: params.correlationId,
    });
  }

  current.count += 1;
}

export function resetRateLimitForTests(): void {
  buckets.clear();
}
