import { createClient, type InsForgeClient } from "@insforge/sdk";
import { createBrowserClient } from "@insforge/sdk/ssr";
import { getInsForgePublicEnv } from "./public-env";

type BrowserSsrClient = ReturnType<typeof createBrowserClient>;

let cachedBrowserClient: BrowserSsrClient | null = null;

/**
 * Returns a singleton SSR-aware browser InsForge client protected by RLS.
 * Auth cookies are refreshed via `/api/auth/refresh`.
 */
export function getInsForgeBrowserClient(): BrowserSsrClient {
  if (cachedBrowserClient) {
    return cachedBrowserClient;
  }

  const { baseUrl, anonKey } = getInsForgePublicEnv();
  const client = createBrowserClient({
    baseUrl,
    anonKey,
    refreshUrl: "/api/auth/refresh",
  });

  if (typeof window !== "undefined") {
    cachedBrowserClient = client;
  }

  return client;
}

/**
 * Creates a stateless public InsForge client (e.g., public enrollment lookups
 * or explicit bearer token calls). Always subject to RLS.
 */
export function createInsForgePublicClient(options?: {
  accessToken?: string;
}): InsForgeClient {
  const { baseUrl, anonKey } = getInsForgePublicEnv();
  return createClient({
    baseUrl,
    anonKey,
    ...(options?.accessToken ? { accessToken: options.accessToken } : {}),
  });
}

export function resetInsForgeBrowserClientForTests(): void {
  cachedBrowserClient = null;
}
