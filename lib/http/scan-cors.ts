const DEFAULT_SCAN_ORIGINS = [
  "https://scan.appca.app",
  "https://dashboard.appca.app",
];

const DEV_SCAN_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
];

const SCAN_API_PREFIXES = [
  "/api/health",
  "/api/scan/branch/",
  "/api/employees/pin-auth",
  "/api/employees/session-revoke",
  "/api/loyalty/scan",
  "/api/loyalty/earn",
  "/api/loyalty/redeem",
  "/api/coupons/validate",
  "/api/coupons/redeem",
];

export function isScanApiPathname(pathname: string): boolean {
  return SCAN_API_PREFIXES.some(
    (prefix) =>
      pathname === prefix ||
      (prefix.endsWith("/") && pathname.startsWith(prefix))
  );
}

export function getAllowedScanOrigins(
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>(DEFAULT_SCAN_ORIGINS);

  if (env.NODE_ENV !== "production") {
    for (const origin of DEV_SCAN_ORIGINS) {
      allowed.add(origin);
    }
  }

  const extraCandidates = [
    env.NEXT_PUBLIC_SCAN_URL,
    env.NEXT_PUBLIC_APP_URL,
    ...(env.SCAN_ALLOWED_ORIGINS?.split(",") ?? []),
  ];

  for (const raw of extraCandidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entry
    }
  }

  return allowed;
}

export function buildScanCorsHeaders(
  origin: string | null,
  env: Record<string, string | undefined> = process.env
): Record<string, string> | null {
  if (!origin) return null;
  const trimmed = origin.trim();
  if (!trimmed) return null;

  const allowed = getAllowedScanOrigins(env);
  if (!allowed.has(trimmed)) {
    return null;
  }

  return {
    "Access-Control-Allow-Origin": trimmed,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Pulso-Operator-Token, X-Correlation-Id",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
