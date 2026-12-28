import { getInsForgeAdminEnv } from "@/lib/insforge/env";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";

/**
 * Thin adapter allowing Next.js App Router Route Handlers to delegate
 * private Stripe & Billing execution strictly to InsForge Edge Functions
 * without duplicating billing business logic in Next.js (§2).
 */
export async function invokeInsForgeEdgeFunction<T = unknown>(params: {
  slug: string;
  method?: "GET" | "POST";
  query?: Record<string, string | undefined>;
  body?: unknown;
  rawBody?: string;
  bearerToken?: string | null;
  extraHeaders?: Record<string, string>;
  correlationId?: string;
}): Promise<{ status: number; payload: { ok?: boolean; data?: T; error?: { code?: string; message?: string }; correlationId?: string } }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const { baseUrl, anonKey } = getInsForgeAdminEnv();
  const method = params.method ?? "POST";

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params.query ?? {})) {
    if (v !== undefined && v !== "") qs.set(k, v);
  }
  const querySuffix = qs.toString() ? `?${qs.toString()}` : "";
  const url = `${baseUrl}/functions/${encodeURIComponent(params.slug)}${querySuffix}`;

  const headers: Record<string, string> = {
    apikey: anonKey,
    "X-Correlation-Id": correlationId,
    ...(params.extraHeaders ?? {}),
  };

  if (params.bearerToken) {
    headers.Authorization = `Bearer ${params.bearerToken}`;
  }

  let bodyStr: string | undefined;
  if (params.rawBody !== undefined) {
    bodyStr = params.rawBody;
    if (!headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
  } else if (method !== "GET" && params.body !== undefined) {
    bodyStr = JSON.stringify(params.body);
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    });
  } catch (err) {
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      status: 502,
      message: "No fue posible completar la operación en este momento. Intenta de nuevo.",
      correlationId,
      cause: err,
    });
  }

  const parsed = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    data?: T;
    error?: { code?: string; message?: string };
    correlationId?: string;
  };

  return { status: response.status, payload: parsed };
}
