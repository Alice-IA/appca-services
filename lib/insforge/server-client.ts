import type { InsForgeClient } from "@insforge/sdk";
import {
  createAuthActions,
  createRefreshAuthRouter,
  createServerClient,
  type AuthActions,
  type CookieStore,
  type CookieWriter,
  type RefreshAuthRouteHandler,
} from "@insforge/sdk/ssr";
import { getInsForgePublicEnv } from "./env";
import { PulsoBackendError } from "./errors";

function assertServerRuntime(feature: string): void {
  if (typeof window !== "undefined") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: `${feature} solo puede ejecutarse en el servidor.`,
    });
  }
}

/**
 * Creates a user-scoped server InsForge client (RLS enforced using request cookies or JWT).
 */
export function createInsForgeServerClient(options?: {
  cookies?: Pick<CookieStore, "get">;
  accessToken?: string;
}): InsForgeClient {
  assertServerRuntime("createInsForgeServerClient");
  const { baseUrl, anonKey } = getInsForgePublicEnv();

  return createServerClient({
    baseUrl,
    anonKey,
    cookies: options?.cookies,
    accessToken: options?.accessToken,
  });
}

/**
 * Creates server-side auth actions bound to Next.js Server Actions or Route Handler cookies.
 */
export function createInsForgeServerAuthActions(options: {
  cookies?: CookieStore;
  requestCookies?: Pick<CookieStore, "get">;
  responseCookies?: CookieWriter;
}): AuthActions {
  assertServerRuntime("createInsForgeServerAuthActions");
  const { baseUrl, anonKey } = getInsForgePublicEnv();

  return createAuthActions({
    baseUrl,
    anonKey,
    cookies: options.cookies,
    requestCookies: options.requestCookies,
    responseCookies: options.responseCookies,
  });
}

/**
 * Creates the POST handler for `/api/auth/refresh` using InsForge SSR cookie rotation.
 */
export function createInsForgeRefreshRouter(): { POST: RefreshAuthRouteHandler } {
  assertServerRuntime("createInsForgeRefreshRouter");
  const { baseUrl, anonKey } = getInsForgePublicEnv();

  return createRefreshAuthRouter({
    baseUrl,
    anonKey,
  });
}
