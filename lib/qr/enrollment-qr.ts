import QRCode from "qrcode";

export const ENROLLMENT_QR_MARGIN_MODULES = 4;
export const ENROLLMENT_QR_DARK_COLOR = "#17171d";
export const ENROLLMENT_QR_LIGHT_COLOR = "#ffffff";
export const ENROLLMENT_QR_PNG_WIDTH = 1024;

export const ENROLLMENT_LINK_UNAVAILABLE_MESSAGE =
  "El enlace de inscripción aún no está disponible para compartir";

const VALID_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

export type EnrollmentShareStatus =
  | "ready"
  | "localhost_preview"
  | "missing_slug"
  | "missing_public_origin";

export interface EnrollmentShareResolution {
  status: EnrollmentShareStatus;
  url: string | null;
  slug: string | null;
  canRenderQr: boolean;
  isLocalhost: boolean;
  shareable: boolean;
  warning: string | null;
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    nums.push(val);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isNonPublicIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918 private)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918 private)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918 private)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  return false;
}

function isNonPublicIpv6(cleanHost: string): boolean {
  if (!cleanHost.includes(":")) return false;
  const lower = cleanHost.toLowerCase();
  if (lower === "::1" || lower === "::" || lower === "0:0:0:0:0:0:0:1" || lower === "0:0:0:0:0:0:0:0") {
    return true;
  }
  // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or ::ffff:192.168.1.1 or hex ::ffff:7f00:1)
  if (lower.startsWith("::ffff:")) {
    const tail = lower.slice("::ffff:".length);
    const v4 = parseIpv4Octets(tail);
    if (v4) return isNonPublicIpv4(v4);
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return isNonPublicIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    return true;
  }
  // Unique Local Addresses (fc00::/7 -> fc.. / fd..) & Link-Local (fe80::/10 -> fe8..feb)
  if (/^(fc|fd)[0-9a-f]{2}:/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower)) {
    return true;
  }
  return false;
}

export function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local")
  );
}

/**
 * Returns true if the hostname is loopback, localhost, a private/link-local/CGNAT IP,
 * a local/internal TLD, or a single-label hostname (not publicly routable on the internet).
 */
export function isNonPublicHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower) return true;
  if (isLocalhostHostname(lower)) return true;

  const v4 = parseIpv4Octets(lower);
  if (v4) return isNonPublicIpv4(v4);

  if (lower.includes(":")) {
    return isNonPublicIpv6(lower);
  }

  // Reject single-label hostnames (e.g., "dashboard", "appca-internal") and reserved local suffixes
  if (
    !lower.includes(".") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".localdomain") ||
    lower.endsWith(".lan") ||
    lower.endsWith(".home") ||
    lower.endsWith(".corp")
  ) {
    return true;
  }

  return false;
}

export function isValidEnrollmentSlug(slug: string | null | undefined): boolean {
  const trimmed = slug?.trim() ?? "";
  return trimmed.length >= 2 && trimmed.length <= 80 && VALID_SLUG_REGEX.test(trimmed);
}

function parseHttpOrigin(raw: string | null | undefined): {
  origin: string;
  protocol: "http:" | "https:";
  hostname: string;
} | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return {
      origin: parsed.origin,
      protocol: parsed.protocol,
      hostname: parsed.hostname,
    };
  } catch {
    return null;
  }
}

function isShareablePublicOrigin(
  parsed: { protocol: "http:" | "https:"; hostname: string } | null
): parsed is { origin: string; protocol: "https:"; hostname: string } {
  if (!parsed) return false;
  if (parsed.protocol !== "https:") return false;
  if (isNonPublicHostname(parsed.hostname)) return false;
  return true;
}

/**
 * Resolves the canonical public enrollment URL (`<origin>/enroll/<slug>`) for a loyalty program.
 *
 * Configured dashboard origin precedence (no new env vars):
 *   1. `NEXT_PUBLIC_DASHBOARD_URL` (explicit dashboard override, if defined)
 *   2. `NEXT_PUBLIC_APP_URL` (primary dashboard origin injected by Dockploy in `docker/dashboard.Dockerfile`)
 *
 * Security & environment rules:
 * - Never generates an example QR when `enrollmentSlug` is missing or invalid.
 * - In production (`NODE_ENV === "production"`):
 *   - Uses ONLY the explicitly configured public HTTPS dashboard origin.
 *   - NEVER falls back to `window.location.origin`.
 *   - Rejects HTTP, localhost, loopback, private IPs, and local/single-label hostnames.
 * - In development (`NODE_ENV !== "production"`):
 *   - Allows localhost preview (`http://localhost:...`) with an explicit non-shareable warning.
 */
export function resolveEnrollmentShareUrl(params: {
  enrollmentSlug?: string | null;
  configuredDashboardUrl?: string | null;
  configuredAppUrl?: string | null;
  windowOrigin?: string | null;
  nodeEnv?: string;
}): EnrollmentShareResolution {
  const cleanSlug = params.enrollmentSlug?.trim() ?? "";
  if (!isValidEnrollmentSlug(cleanSlug)) {
    return {
      status: "missing_slug",
      url: null,
      slug: null,
      canRenderQr: false,
      isLocalhost: false,
      shareable: false,
      warning: ENROLLMENT_LINK_UNAVAILABLE_MESSAGE,
    };
  }

  const isProduction = (params.nodeEnv ?? process.env.NODE_ENV) === "production";

  // Explicit dashboard origin precedence: NEXT_PUBLIC_DASHBOARD_URL -> NEXT_PUBLIC_APP_URL
  const configuredRaw =
    params.configuredDashboardUrl?.trim() || params.configuredAppUrl?.trim() || "";
  const configured = parseHttpOrigin(configuredRaw);

  if (isProduction) {
    if (!configured || !isShareablePublicOrigin(configured)) {
      return {
        status: "missing_public_origin",
        url: null,
        slug: cleanSlug,
        canRenderQr: false,
        isLocalhost: false,
        shareable: false,
        warning: ENROLLMENT_LINK_UNAVAILABLE_MESSAGE,
      };
    }

    return {
      status: "ready",
      url: `${configured.origin}/enroll/${encodeURIComponent(cleanSlug)}`,
      slug: cleanSlug,
      canRenderQr: true,
      isLocalhost: false,
      shareable: true,
      warning: null,
    };
  }

  // Development / non-production
  const runtimeWindow = parseHttpOrigin(params.windowOrigin);
  const devCandidate = configured ?? runtimeWindow;

  if (!devCandidate) {
    return {
      status: "missing_public_origin",
      url: null,
      slug: cleanSlug,
      canRenderQr: false,
      isLocalhost: false,
      shareable: false,
      warning: ENROLLMENT_LINK_UNAVAILABLE_MESSAGE,
    };
  }

  const url = `${devCandidate.origin}/enroll/${encodeURIComponent(cleanSlug)}`;

  if (isShareablePublicOrigin(devCandidate)) {
    return {
      status: "ready",
      url,
      slug: cleanSlug,
      canRenderQr: true,
      isLocalhost: false,
      shareable: true,
      warning: null,
    };
  }

  if (isLocalhostHostname(devCandidate.hostname)) {
    return {
      status: "localhost_preview",
      url,
      slug: cleanSlug,
      canRenderQr: true,
      isLocalhost: true,
      shareable: false,
      warning:
        "Vista previa local (localhost): este enlace y QR solo funcionan en este equipo y no se pueden compartir con otros dispositivos.",
    };
  }

  // Non-public IP or HTTP non-localhost in development is also not shareable
  return {
    status: "missing_public_origin",
    url: null,
    slug: cleanSlug,
    canRenderQr: false,
    isLocalhost: false,
    shareable: false,
    warning: ENROLLMENT_LINK_UNAVAILABLE_MESSAGE,
  };
}

export function sanitizeQrDownloadFilename(slug: string): string {
  const clean = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `appca-qr-${clean || "inscripcion"}.png`;
}

export interface EnrollmentQrSvgData {
  moduleCount: number;
  margin: number;
  viewBoxSize: number;
  pathData: string;
  modules: Uint8Array;
}

/**
 * Generates exact QR code SVG geometry using `qrcode` (error correction level M,
 * 4-module quiet zone) for deterministic crisp rendering in React and testing.
 */
export function buildEnrollmentQrSvgData(url: string): EnrollmentQrSvgData {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const moduleCount = qr.modules.size;
  const margin = ENROLLMENT_QR_MARGIN_MODULES;
  const viewBoxSize = moduleCount + margin * 2;
  const chunks: string[] = [];

  for (let row = 0; row < moduleCount; row += 1) {
    for (let col = 0; col < moduleCount; col += 1) {
      if (qr.modules.get(row, col)) {
        chunks.push(`M${col + margin} ${row + margin}h1v1h-1z`);
      }
    }
  }

  return {
    moduleCount,
    margin,
    viewBoxSize,
    pathData: chunks.join(""),
    modules: qr.modules.data,
  };
}

/**
 * Generates a crisp, high-contrast 1024x1024 PNG data URL with white background and quiet zone
 * encoding the exact enrollment URL. Works in both browser (Canvas) and Node (`qrcode` PNG).
 */
export async function generateEnrollmentQrPngDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    type: "image/png",
    width: ENROLLMENT_QR_PNG_WIDTH,
    margin: ENROLLMENT_QR_MARGIN_MODULES,
    errorCorrectionLevel: "M",
    color: {
      dark: ENROLLMENT_QR_DARK_COLOR,
      light: ENROLLMENT_QR_LIGHT_COLOR,
    },
  });
}

export function pngDataUrlToBytes(dataUrl: string): Uint8Array {
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) {
    throw new Error("Invalid PNG data URL.");
  }
  const base64 = dataUrl.slice(prefix.length);
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
