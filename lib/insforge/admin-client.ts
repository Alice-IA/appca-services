import { createAdminClient, type InsForgeClient } from "@insforge/sdk";
import { getInsForgeAdminEnv } from "./env";
import { PulsoBackendError } from "./errors";

/**
 * Privileged InsForge admin client (bypasses RLS).
 *
 * SECURITY RULE:
 * - Server-only. Never import this module from Client Components or `lib/insforge/index.ts`.
 * - Every caller MUST explicitly verify authentication, business membership, role,
 *   and tenant isolation before executing privileged writes.
 */
export function createInsForgeAdminClient(): InsForgeClient {
  if (typeof window !== "undefined") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message:
        "Acceso denegado: createInsForgeAdminClient solo está permitido en el servidor.",
    });
  }

  const { baseUrl, apiKey } = getInsForgeAdminEnv();
  return createAdminClient({
    baseUrl,
    apiKey,
  });
}
