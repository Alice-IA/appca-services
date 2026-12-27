import { NextResponse, type NextRequest } from "next/server";
import { isInsForgePublicConfigured } from "@/lib/insforge/env";
import { createInsForgeServerAuthActions } from "@/lib/insforge/server-client";

const PKCE_COOKIE_NAME = "pulso_oauth_pkce_verifier";
const NEXT_COOKIE_NAME = "pulso_oauth_next";
const OAUTH_COOKIE_MAX_AGE_SECONDS = 600;

function resolveAppOrigin(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host")?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.trim();
  if (forwardedHost) {
    const proto = forwardedProto || "https";
    return `${proto}://${forwardedHost}`.replace(/\/+$/, "");
  }
  return new URL(request.url).origin.replace(/\/+$/, "");
}

function sanitizeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) {
    return "/dashboard";
  }
  return raw;
}

export async function GET(request: NextRequest): Promise<Response> {
  const appOrigin = resolveAppOrigin(request);

  if (!isInsForgePublicConfigured()) {
    return NextResponse.redirect(
      new URL("/login?oauth_error=not_configured", appOrigin),
      302
    );
  }

  const nextPath = sanitizeNextPath(request.nextUrl.searchParams.get("next"));
  const callbackUrl = `${appOrigin}/api/auth/oauth/callback`;
  const isSecure = appOrigin.startsWith("https://");

  try {
    const noopWriter = {
      set: () => {},
      delete: () => {},
    };
    const auth = createInsForgeServerAuthActions({
      requestCookies: request.cookies,
      responseCookies: noopWriter,
    });

    const { data, error } = await auth.signInWithOAuth({
      provider: "google",
      redirectTo: callbackUrl,
      skipBrowserRedirect: true,
    });

    if (error || !data?.url || !data?.codeVerifier) {
      return NextResponse.redirect(
        new URL("/login?oauth_error=oauth_init_failed", appOrigin),
        302
      );
    }

    const response = NextResponse.redirect(data.url, 302);
    response.cookies.set(PKCE_COOKIE_NAME, data.codeVerifier, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecure,
      path: "/api/auth/oauth/callback",
      maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS,
    });
    response.cookies.set(NEXT_COOKIE_NAME, nextPath, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecure,
      path: "/api/auth/oauth/callback",
      maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS,
    });
    return response;
  } catch {
    return NextResponse.redirect(
      new URL("/login?oauth_error=oauth_init_failed", appOrigin),
      302
    );
  }
}
