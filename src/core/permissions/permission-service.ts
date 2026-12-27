import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import type { MembershipRole } from "@/lib/types/domain";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

/**
 * Granular permission keys separated from commercial plan entitlements.
 * Extensible for future products (e.g. `crm.contacts.manage`, `erp.inventory.manage`,
 * `menus.products.manage`) without changing Core authorization mechanics.
 */
export type CorePermissionKey =
  | "organization.settings.manage"
  | "organization.users.manage"
  | "organization.branches.manage"
  | "organization.customers.manage"
  | "organization.customers.view"
  | "billing.manage"
  | "billing.view";

export type LoyaltyPermissionKey =
  | "loyalty.cards.manage"
  | "loyalty.scanner.use"
  | "loyalty.reports.view"
  | "loyalty.campaigns.manage"
  | "loyalty.coupons.manage";

export type PermissionKey =
  | CorePermissionKey
  | LoyaltyPermissionKey
  | (string & {});

export interface PermissionGrantRecord {
  id: string;
  business_id: string;
  membership_id: string;
  permission_id: string;
  permission_key?: string;
  product_id: string | null;
  branch_id: string | null;
  effect: "ALLOW" | "DENY";
}

export interface UserPermissionContext {
  userId: string;
  organizationId: string;
  membershipId: string;
  role: MembershipRole;
  permissionKey: PermissionKey;
  productCode?: string | null;
  branchId?: string | null;
}

/**
 * Canonical default permission matrix per system role (mirrors migration 0014).
 * Used as deterministic fallback when DB role_permissions are not loaded in a
 * lightweight test harness or prior to running migration 0014.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<MembershipRole, ReadonlySet<string>> = {
  OWNER: new Set<string>([
    "organization.settings.manage",
    "organization.users.manage",
    "organization.branches.manage",
    "organization.customers.manage",
    "organization.customers.view",
    "billing.manage",
    "billing.view",
    "loyalty.cards.manage",
    "loyalty.scanner.use",
    "loyalty.reports.view",
    "loyalty.campaigns.manage",
    "loyalty.coupons.manage",
  ]),
  ADMIN: new Set<string>([
    "organization.settings.manage",
    "organization.users.manage",
    "organization.branches.manage",
    "organization.customers.manage",
    "organization.customers.view",
    "billing.view",
    "loyalty.cards.manage",
    "loyalty.scanner.use",
    "loyalty.reports.view",
    "loyalty.campaigns.manage",
    "loyalty.coupons.manage",
  ]),
  EMPLOYEE: new Set<string>([
    "organization.customers.view",
    "loyalty.scanner.use",
  ]),
};

/**
 * Pure deterministic permission evaluator supporting:
 * 1. Explicit DENY override (scoped by product/branch or global) -> always denies
 * 2. Explicit ALLOW override (scoped by product/branch or global) -> allows
 * 3. Role default permission binding (OWNER / ADMIN / EMPLOYEE or DB role_permissions)
 */
export function evaluateUserPermission(params: {
  role: MembershipRole;
  permissionKey: PermissionKey;
  productId?: string | null;
  branchId?: string | null;
  rolePermissionKeys?: ReadonlySet<string> | null;
  grants?: Array<{
    permissionKey: string;
    productId: string | null;
    branchId: string | null;
    effect: "ALLOW" | "DENY";
  }>;
}): boolean {
  const grants = params.grants ?? [];
  const matchingGrants = grants.filter((g) => {
    if (g.permissionKey !== params.permissionKey) return false;
    const productMatch =
      g.productId === null ||
      (params.productId != null && g.productId === params.productId);
    const branchMatch =
      g.branchId === null ||
      (params.branchId != null && g.branchId === params.branchId);
    return productMatch && branchMatch;
  });

  if (matchingGrants.some((g) => g.effect === "DENY")) {
    return false;
  }

  if (matchingGrants.some((g) => g.effect === "ALLOW")) {
    return true;
  }

  // OWNER retains full platform authority over future registered product permissions
  // unless explicitly restricted by a DENY grant.
  if (params.role === "OWNER") {
    return true;
  }

  if (params.rolePermissionKeys && params.rolePermissionKeys.size > 0) {
    return params.rolePermissionKeys.has(params.permissionKey);
  }

  return DEFAULT_ROLE_PERMISSIONS[params.role]?.has(params.permissionKey) ?? false;
}

/**
 * Checks whether an authenticated user has a specific granular permission
 * in an organization, optionally scoped to a product and/or branch.
 */
export async function hasPermission(params: {
  adminClient: InsForgeClient;
  userId: string;
  organizationId: string;
  permissionKey: PermissionKey;
  productCode?: string | null;
  branchId?: string | null;
}): Promise<{ allowed: boolean; membershipId: string | null; role: MembershipRole | null }> {
  const organizationId = uuidSchema.parse(params.organizationId);

  const membershipResp = await params.adminClient.database
    .from("business_memberships")
    .select("id, role, status")
    .eq("business_id", organizationId)
    .eq("user_id", params.userId)
    .eq("status", "ACTIVE")
    .maybeSingle();

  if (membershipResp.error || !membershipResp.data) {
    return { allowed: false, membershipId: null, role: null };
  }

  const membershipId = String(membershipResp.data.id);
  const role = membershipResp.data.role as MembershipRole;

  let productId: string | null = null;
  if (params.productCode) {
    const prodResp = await params.adminClient.database
      .from("products")
      .select("id")
      .eq("code", params.productCode)
      .maybeSingle();
    if (!prodResp.error && prodResp.data?.id) {
      productId = String(prodResp.data.id);
    }
  }

  // Load explicit membership permission grants if table exists in current environment
  let grants: Array<{
    permissionKey: string;
    productId: string | null;
    branchId: string | null;
    effect: "ALLOW" | "DENY";
  }> = [];

  try {
    const grantsResp = await params.adminClient.database
      .from("membership_permission_grants")
      .select("effect, product_id, branch_id, permissions(key)")
      .eq("business_id", organizationId)
      .eq("membership_id", membershipId);

    if (!grantsResp.error && Array.isArray(grantsResp.data)) {
      grants = (grantsResp.data as Array<Record<string, unknown>>)
        .map((row) => {
          const permObj = row.permissions as { key?: string } | null | undefined;
          const key = permObj?.key ?? (typeof row.permission_key === "string" ? row.permission_key : "");
          return {
            permissionKey: key,
            productId: (row.product_id as string | null) ?? null,
            branchId: (row.branch_id as string | null) ?? null,
            effect: (row.effect === "DENY" ? "DENY" : "ALLOW") as "ALLOW" | "DENY",
          };
        })
        .filter((g) => g.permissionKey.length > 0);
    }
  } catch {
    grants = [];
  }

  const allowed = evaluateUserPermission({
    role,
    permissionKey: params.permissionKey,
    productId,
    branchId: params.branchId ?? null,
    grants,
  });

  return { allowed, membershipId, role };
}

/**
 * Throws a 403 FORBIDDEN PulsoBackendError if the user lacks the requested
 * permission in the organization/product/branch scope.
 */
export async function requirePermission(params: {
  adminClient: InsForgeClient;
  userId: string;
  organizationId: string;
  permissionKey: PermissionKey;
  productCode?: string | null;
  branchId?: string | null;
  correlationId?: string;
}): Promise<UserPermissionContext> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const result = await hasPermission(params);

  if (!result.allowed || !result.membershipId || !result.role) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      status: 403,
      message: `No tienes el permiso requerido (${params.permissionKey}) para realizar esta acción.`,
      correlationId,
      details: {
        permissionKey: params.permissionKey,
        productCode: params.productCode ?? null,
        branchId: params.branchId ?? null,
      },
    });
  }

  return {
    userId: params.userId,
    organizationId: params.organizationId,
    membershipId: result.membershipId,
    role: result.role,
    permissionKey: params.permissionKey,
    productCode: params.productCode ?? null,
    branchId: params.branchId ?? null,
  };
}
