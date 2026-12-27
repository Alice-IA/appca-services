import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { evaluateSystemConfigStatus } from "@/lib/insforge/config-status";
import {
  getInsForgePublicEnv,
  isInsForgeAdminConfigured,
  isInsForgePublicConfigured,
} from "@/lib/insforge/env";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import { extractBearerToken } from "@/lib/security/tenant-auth";

async function probeInsForgeReachability(baseUrl: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const resp = await fetch(baseUrl, {
        method: "HEAD",
        signal: controller.signal,
        cache: "no-store",
      });
      return resp.status < 500;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const isProd = process.env.NODE_ENV === "production";
    const configured =
      isInsForgePublicConfigured() && isInsForgeAdminConfigured();

    if (!configured) {
      const status = evaluateSystemConfigStatus({
        includeTechnicalDetails: !isProd,
      });
      return jsonSuccess(status, 200, correlationId);
    }

    const { baseUrl } = getInsForgePublicEnv();
    const url = new URL(request.url);
    const shouldProbe = url.searchParams.get("probe") === "1";
    const reachable = shouldProbe
      ? await probeInsForgeReachability(baseUrl)
      : true;

    let authenticated = false;
    if (reachable) {
      const cookieStore = await cookies();
      const userClient = createInsForgeServerClient({
        cookies: cookieStore,
        accessToken: extractBearerToken(request.headers) ?? undefined,
      });
      const { data } = await userClient.auth.getCurrentUser();
      authenticated = Boolean(data?.user?.id);
    }

    const status = evaluateSystemConfigStatus({
      reachable,
      authenticated,
      includeTechnicalDetails: !isProd,
    });

    return jsonSuccess(status, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible evaluar el estado de conexión.",
      correlationId
    );
  }
}
