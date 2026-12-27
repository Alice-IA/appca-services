/**
 * Public, browser-safe URL helpers for the separated Appca deployments:
 * - Landing:   https://appca.app          (Cloudflare Pages, static)
 * - Dashboard: https://dashboard.appca.app (Dockploy, Next.js server + API)
 * - Scan:      https://scan.appca.app      (Dockploy, mobile employee PWA)
 *
 * Strictly uses `NEXT_PUBLIC_*` variables only; never touches private secrets.
 */

function trimTrailingSlash(url: string | undefined): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

export function getLandingUrl(): string {
  return (
    trimTrailingSlash(process.env.NEXT_PUBLIC_LANDING_URL) ||
    "https://appca.app"
  );
}

export function getDashboardUrl(): string {
  return (
    trimTrailingSlash(process.env.NEXT_PUBLIC_DASHBOARD_URL) ||
    trimTrailingSlash(process.env.NEXT_PUBLIC_APP_URL) ||
    "https://dashboard.appca.app"
  );
}

export function getDashboardLoginHref(): string {
  return `${getDashboardUrl()}/login`;
}

export function getScanAppUrl(): string {
  return (
    trimTrailingSlash(process.env.NEXT_PUBLIC_SCAN_URL) ||
    "https://scan.appca.app"
  );
}

export function getScanApiBaseUrl(): string {
  return (
    trimTrailingSlash(process.env.NEXT_PUBLIC_DASHBOARD_API_URL) ||
    trimTrailingSlash(process.env.NEXT_PUBLIC_DASHBOARD_URL) ||
    ""
  );
}
