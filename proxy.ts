import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@insforge/sdk/ssr/middleware";
import {
  buildScanCorsHeaders,
  isScanApiPathname,
} from "@/lib/http/scan-cors";
import {
  getInsForgePublicEnv,
  isInsForgePublicConfigured,
} from "@/lib/insforge/env";

/**
 * Next.js 16 SSR Session Proxy powered by `@insforge/sdk/ssr/middleware`.
 * - Keeps short-lived InsForge access tokens refreshed cleanly on dashboard & API requests.
 * - Applies explicit CORS strictly to allowlisted Appca Scan endpoints.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  const scanCorsHeaders = isScanApiPathname(pathname)
    ? buildScanCorsHeaders(request.headers.get("origin"))
    : null;

  if (request.method === "OPTIONS" && isScanApiPathname(pathname)) {
    if (!scanCorsHeaders) {
      return new NextResponse(null, { status: 403 });
    }
    return new NextResponse(null, {
      status: 204,
      headers: scanCorsHeaders,
    });
  }

  const response = NextResponse.next({ request });

  if (scanCorsHeaders) {
    for (const [key, value] of Object.entries(scanCorsHeaders)) {
      response.headers.set(key, value);
    }
  }

  if (!isInsForgePublicConfigured()) {
    return response;
  }

  try {
    const { baseUrl, anonKey } = getInsForgePublicEnv();
    await updateSession({
      baseUrl,
      anonKey,
      requestCookies: request.cookies,
      responseCookies: response.cookies,
    });
  } catch {
    // Never crash navigation if upstream InsForge is temporarily unreachable;
    // API handlers & SystemStatus surface INSFORGE_UNREACHABLE cleanly.
  }

  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/api/:path*"],
};
