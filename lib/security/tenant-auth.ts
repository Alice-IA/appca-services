import type { InsForgeClient } from "@insforge/sdk";
import { PulsoBackendError, normalizeInsForgeError } from "@/lib/insforge/errors";
import type { MembershipRole } from "@/lib/types/domain";
import { sha256Hex } from "./pin";

export interface AuthenticatedUserContext {
  userId: string;
  email: string | null;
}

export interface BusinessRoleContext {
  userId: string;
  businessId: string;
  membershipId: string;
  role: MembershipRole;
}

export interface VerifiedOperatorContext {
  sessionId: string;
  businessId: string;
  branchId: string;
  employeeId: string;
  employeeName: string;
  branchName: string;
  allowedScopes: string[];
  expiresAt: string;
}

export function extractBearerToken(headers: Headers): string | null {
  const authHeader = headers.get("authorization") ?? headers.get("Authorization");
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export function extractOperatorToken(headers: Headers): string | null {
  const token =
    headers.get("x-pulso-operator-token") ?? headers.get("X-Pulso-Operator-Token");
  return token?.trim() || null;
}

/**
 * Resolves the authenticated user via InsForge Auth (never trusts client-supplied user_id).
 */
export async function requireAuthenticatedUser(
  client: InsForgeClient,
  correlationId?: string
): Promise<AuthenticatedUserContext> {
  const { data, error } = await client.auth.getCurrentUser();
  if (error || !data?.user?.id) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "Debes iniciar sesión para realizar esta operación.",
      correlationId,
      cause: error,
    });
  }

  return {
    userId: data.user.id,
    email: data.user.email ?? null,
  };
}

/**
 * Verifies active business membership and role directly against PostgreSQL.
 */
export async function requireBusinessRole(params: {
  client: InsForgeClient;
  userId: string;
  businessId: string;
  allowedRoles: MembershipRole[];
  correlationId?: string;
}): Promise<BusinessRoleContext> {
  const { client, userId, businessId, allowedRoles, correlationId } = params;

  const { data, error } = await client.database
    .from("business_memberships")
    .select("id, business_id, user_id, role, status")
    .eq("business_id", businessId)
    .eq("user_id", userId)
    .eq("status", "ACTIVE")
    .maybeSingle();

  if (error) {
    throw normalizeInsForgeError(
      error,
      "No se pudo validar tu pertenencia al negocio.",
      correlationId
    );
  }

  if (!data) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "No tienes acceso activo a este negocio.",
      correlationId,
    });
  }

  const role = data.role as MembershipRole;
  if (!allowedRoles.includes(role)) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "Tu rol en este negocio no permite realizar esta acción.",
      correlationId,
    });
  }

  return {
    userId,
    businessId: data.business_id as string,
    membershipId: data.id as string,
    role,
  };
}

/**
 * Verifies that all requested branches belong to the given business and are ACTIVE.
 */
export async function requireActiveBranchesInBusiness(params: {
  client: InsForgeClient;
  businessId: string;
  branchIds: string[];
  correlationId?: string;
}): Promise<void> {
  const uniqueIds = Array.from(new Set(params.branchIds));
  if (uniqueIds.length === 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "Debes especificar al menos una sucursal válida.",
      correlationId: params.correlationId,
    });
  }

  const { data, error } = await params.client.database
    .from("branches")
    .select("id, business_id, status")
    .eq("business_id", params.businessId)
    .eq("status", "ACTIVE")
    .in("id", uniqueIds);

  if (error) {
    throw normalizeInsForgeError(
      error,
      "No se pudieron verificar las sucursales del negocio.",
      params.correlationId
    );
  }

  const foundIds = new Set((data ?? []).map((row) => String(row.id)));
  const invalidIds = uniqueIds.filter((id) => !foundIds.has(id));

  if (invalidIds.length > 0) {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "Una o más sucursales no pertenecen a este negocio o no están activas.",
      details: { invalidBranchIds: invalidIds },
      correlationId: params.correlationId,
    });
  }
}

/**
 * Resolves and validates an operator PIN session strictly from its opaque token hash.
 * Never trusts client-supplied `employee_id`, `branch_id`, or `business_id`.
 */
export async function requireVerifiedOperatorSession(params: {
  adminClient: InsForgeClient;
  rawToken: string | null;
  requiredScope?: string;
  correlationId?: string;
}): Promise<VerifiedOperatorContext> {
  if (!params.rawToken) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "Falta el token de sesión de operador.",
      correlationId: params.correlationId,
    });
  }

  const tokenHash = sha256Hex(params.rawToken);
  const { data, error } = await params.adminClient.database.rpc(
    "rpc_verify_operator_session",
    {
      p_session_token_hash: tokenHash,
      p_required_scope: params.requiredScope ?? "loyalty:scan",
    }
  );

  if (error || !data || typeof data !== "object") {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "La sesión de operador es inválida, expiró o fue revocada.",
      correlationId: params.correlationId,
      cause: error,
    });
  }

  const session = data as VerifiedOperatorContext;
  if (!session.businessId || !session.branchId || !session.employeeId) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "La sesión de operador no contiene una identidad válida.",
      correlationId: params.correlationId,
    });
  }

  return session;
}
