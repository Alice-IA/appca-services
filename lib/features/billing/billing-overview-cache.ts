import type { BillingOverviewPayload } from "@/lib/features/billing/stripe-service";

/**
 * In-memory browser-session cache for Billing overview summaries.
 *
 * Security & privacy guarantees:
 * - Lives strictly in JavaScript module memory (never persists payment/invoice/plan data
 *   to `localStorage`, `sessionStorage`, or cookies).
 * - Partitioned strictly by `(sessionKey, businessId)` so switching businesses or users
 *   never leaks another tenant's or user's billing summary.
 * - Cleared completely on logout or unauthorized session invalidation.
 */

export const BILLING_OVERVIEW_FRESH_MS = 60_000;

export interface BillingOverviewCacheEntry {
  sessionKey: string;
  businessId: string;
  data: BillingOverviewPayload;
  fingerprint: string;
  fetchedAt: number;
  stale: boolean;
}

const overviewCache = new Map<string, BillingOverviewCacheEntry>();

function normalizeSessionKey(sessionKey: string | null | undefined): string | null {
  const clean = sessionKey?.trim().toLowerCase();
  return clean ? clean : null;
}

function normalizeBusinessId(businessId: string | null | undefined): string | null {
  const clean = businessId?.trim();
  return clean ? clean : null;
}

export function buildBillingOverviewCacheKey(
  sessionKey: string | null | undefined,
  businessId: string | null | undefined
): string | null {
  const s = normalizeSessionKey(sessionKey);
  const b = normalizeBusinessId(businessId);
  if (!s || !b) return null;
  return `${s}::${b}`;
}

export function fingerprintBillingOverview(data: BillingOverviewPayload): string {
  return JSON.stringify(data);
}

export function areBillingOverviewsEqual(
  a: BillingOverviewPayload | null | undefined,
  b: BillingOverviewPayload | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return fingerprintBillingOverview(a) === fingerprintBillingOverview(b);
}

export function getBillingOverviewCache(
  sessionKey: string | null | undefined,
  businessId: string | null | undefined
): BillingOverviewCacheEntry | null {
  const key = buildBillingOverviewCacheKey(sessionKey, businessId);
  if (!key) return null;
  return overviewCache.get(key) ?? null;
}

export function shouldRevalidateBillingOverviewCache(
  entry: BillingOverviewCacheEntry | null,
  nowMs = Date.now(),
  freshMs = BILLING_OVERVIEW_FRESH_MS
): boolean {
  if (!entry) return true;
  if (entry.stale) return true;
  return nowMs - entry.fetchedAt >= freshMs;
}

export function setBillingOverviewCache(
  sessionKey: string | null | undefined,
  businessId: string | null | undefined,
  data: BillingOverviewPayload,
  nowMs = Date.now()
): { changed: boolean; entry: BillingOverviewCacheEntry | null } {
  const key = buildBillingOverviewCacheKey(sessionKey, businessId);
  if (!key) {
    return { changed: true, entry: null };
  }

  const existing = overviewCache.get(key) ?? null;
  const fingerprint = fingerprintBillingOverview(data);
  const changed = !existing || existing.fingerprint !== fingerprint;

  const entry: BillingOverviewCacheEntry = {
    sessionKey: normalizeSessionKey(sessionKey)!,
    businessId: normalizeBusinessId(businessId)!,
    data: changed ? data : existing.data,
    fingerprint,
    fetchedAt: nowMs,
    stale: false,
  };

  overviewCache.set(key, entry);
  return { changed, entry };
}

/**
 * Marks a specific `(sessionKey, businessId)` entry stale while keeping its last known
 * summary available for instant display until background revalidation completes.
 */
export function invalidateBillingOverviewCache(
  sessionKey: string | null | undefined,
  businessId: string | null | undefined
): void {
  const key = buildBillingOverviewCacheKey(sessionKey, businessId);
  if (!key) return;
  const existing = overviewCache.get(key);
  if (existing) {
    overviewCache.set(key, { ...existing, stale: true });
  }
}

/**
 * Marks all cached billing summaries for `businessId` stale (e.g., after consuming campaign
 * or branch quota from another Dashboard section).
 */
export function invalidateBillingOverviewCacheForBusiness(
  businessId: string | null | undefined
): void {
  const cleanBiz = normalizeBusinessId(businessId);
  if (!cleanBiz) return;
  for (const [key, entry] of overviewCache.entries()) {
    if (entry.businessId === cleanBiz) {
      overviewCache.set(key, { ...entry, stale: true });
    }
  }
}

export function clearBillingOverviewCacheForSession(
  sessionKey: string | null | undefined
): void {
  const cleanSession = normalizeSessionKey(sessionKey);
  if (!cleanSession) return;
  for (const [key, entry] of overviewCache.entries()) {
    if (entry.sessionKey === cleanSession) {
      overviewCache.delete(key);
    }
  }
}

export function clearAllBillingOverviewCache(): void {
  overviewCache.clear();
}

export function getBillingOverviewCacheSize(): number {
  return overviewCache.size;
}
