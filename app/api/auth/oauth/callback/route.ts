import { NextResponse, type NextRequest } from "next/server";
import { isInsForgePublicConfigured } from "@/lib/insforge/env";
import { createInsForgeServerAuthActions } from "@/lib/insforge/server-client";

const PKCE_COOKIE_NAME = "pulso_oauth_pkce_verifier";
const NEXT_COOKIE_NAME = "pulso_oauth_next";

function resolveAppOrigin(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host")?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.trim();
  if (forwardedHost) {
    const proto = forwardedProto || "https";
    return `${proto}://${forwardedHost}`.replace(/\/+$/, "");
  }
  return new URL(request.url).origin.replace(/\/+$/, "");
}

function sanitizeNextPath(raw: string | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) {
    return "/dashboard";
  }
  return raw;
}

function clearOAuthTempCookies(response: NextResponse): void {
  response.cookies.delete({
    name: PKCE_COOKIE_NAME,
    path: "/api/auth/oauth/callback",
  });
  response.cookies.delete({
    name: NEXT_COOKIE_NAME,
    path: "/api/auth/oauth/callback",
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  const appOrigin = resolveAppOrigin(request);

  if (!isInsForgePublicConfigured()) {
    const errRes = NextResponse.redirect(
      new URL("/login?oauth_error=not_configured", appOrigin),
      302
    );
    clearOAuthTempCookies(errRes);
    return errRes;
  }

  const providerError =
    request.nextUrl.searchParams.get("error") ||
    request.nextUrl.searchParams.get("oauth_error");
  if (providerError) {
    const errRes = NextResponse.redirect(
      new URL(
        `/login?oauth_error=${encodeURIComponent(providerError)}`,
        appOrigin
      ),
      302
    );
    clearOAuthTempCookies(errRes);
    return errRes;
  }

  const code =
    request.nextUrl.searchParams.get("insforge_code")?.trim() ||
    request.nextUrl.searchParams.get("code")?.trim() ||
    "";
  const codeVerifier = request.cookies.get(PKCE_COOKIE_NAME)?.value?.trim() || "";
  const nextPath = sanitizeNextPath(request.cookies.get(NEXT_COOKIE_NAME)?.value);

  if (!code || !codeVerifier) {
    const errRes = NextResponse.redirect(
      new URL("/login?oauth_error=missing_code_or_verifier", appOrigin),
      302
    );
    clearOAuthTempCookies(errRes);
    return errRes;
  }

  try {
    const successResponse = NextResponse.redirect(
      new URL(nextPath, appOrigin),
      302
    );
    const auth = createInsForgeServerAuthActions({
      requestCookies: request.cookies,
      responseCookies: successResponse.cookies,
    });

    const { data, error } = await auth.exchangeOAuthCode(code, codeVerifier);
    if (error || !data?.user) {
      const errRes = NextResponse.redirect(
        new URL("/login?oauth_error=exchange_failed", appOrigin),
        302
      );
      clearOAuthTempCookies(errRes);
      return errRes;
    }

    clearOAuthTempCookies(successResponse);
    return successResponse;
  } catch {
    const errRes = NextResponse.redirect(
      new URL("/login?oauth_error=exchange_failed", appOrigin),
      302
    );
    clearOAuthTempCookies(errRes);
    return errRes;
  }
}
