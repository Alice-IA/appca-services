import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import {
  computeNextFailureState,
  computeSessionExpiryIso,
  evaluatePinLockout,
  generateOpaqueToken,
  generateSecurePin,
  hashIpAddress,
  hashPin,
  verifyPin,
} from "@/lib/security/pin";
import {
  requireActiveBranchesInBusiness,
  requireBusinessRole,
} from "@/lib/security/tenant-auth";
import type { EmployeeRecord } from "@/lib/types/domain";
import {
  employeePinAuthSchema,
  employeePinResetSchema,
  employeeSessionRevokeSchema,
} from "@/lib/validation/identity-schemas";
import { z } from "zod";
import { createEmployeeSchema, uuidSchema } from "@/lib/validation/pulso-schemas";

export const updateEmployeeSchema = z.object({
  businessId: uuidSchema,
  fullName: z.string().trim().min(2).max(120).optional(),
  status: z.enum(["ACTIVE", "INACTIVE", "ARCHIVED"]).optional(),
  branchIds: z.array(uuidSchema).min(1).optional(),
});

export interface CreateEmployeeResult {
  employee: EmployeeRecord;
  branchIds: string[];
  oneTimePin: string | null;
}

export interface ResetEmployeePinResult {
  employeeId: string;
  credentialVersion: number;
  oneTimePin: string;
}

export interface OperatorSessionIssuedResult {
  sessionToken: string;
  sessionId: string;
  businessId: string;
  branchId: string;
  employeeId: string;
  employeeName: string;
  allowedScopes: string[];
  expiresAt: string;
}

const DEFAULT_OPERATOR_SCOPES = [
  "loyalty:scan",
  "loyalty:earn",
  "loyalty:redeem",
];

export async function createEmployeeWithPin(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<CreateEmployeeResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = createEmployeeSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  await requireActiveBranchesInBusiness({
    client: params.adminClient,
    businessId: parsed.businessId,
    branchIds: parsed.branchIds,
    correlationId,
  });

  const employeeResp = await params.adminClient.database
    .from("employees")
    .insert([
      {
        business_id: parsed.businessId,
        full_name: parsed.fullName,
        username: parsed.username ?? null,
        email: parsed.email ?? null,
        status: "ACTIVE",
      },
    ])
    .select("*")
    .single();

  const employee = unwrapSdkResponse<EmployeeRecord>(
    employeeResp,
    "No se pudo crear el empleado.",
    correlationId
  );

  const uniqueBranchIds = Array.from(new Set(parsed.branchIds));
  const branchRows = uniqueBranchIds.map((branchId) => ({
    business_id: parsed.businessId,
    employee_id: employee.id,
    branch_id: branchId,
  }));

  const branchAssignResp = await params.adminClient.database
    .from("employee_branches")
    .insert(branchRows);

  if (branchAssignResp.error) {
    throw normalizeInsForgeError(
      branchAssignResp.error,
      "No se pudieron asignar las sucursales al empleado.",
      correlationId
    );
  }

  let oneTimePin: string | null = null;
  if (parsed.generatePin) {
    oneTimePin = generateSecurePin(4);
    const hashed = hashPin(oneTimePin);

    const credResp = await params.adminClient.database
      .from("employee_credentials")
      .insert([
        {
          employee_id: employee.id,
          business_id: parsed.businessId,
          pin_hash: hashed.pinHash,
          pin_salt: hashed.pinSalt,
          pin_algorithm: hashed.pinAlgorithm,
          pin_iterations: hashed.pinIterations,
          credential_version: 1,
          failed_attempts: 0,
        },
      ]);

    if (credResp.error) {
      throw normalizeInsForgeError(
        credResp.error,
        "No se pudieron almacenar las credenciales PIN del empleado.",
        correlationId
      );
    }
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "employee.created",
      resource_type: "employee",
      resource_id: employee.id,
      correlation_id: correlationId,
      metadata: {
        branch_ids: uniqueBranchIds,
        pin_enabled: parsed.generatePin,
      },
    },
  ]);

  return {
    employee,
    branchIds: uniqueBranchIds,
    oneTimePin,
  };
}

export async function resetEmployeePin(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<ResetEmployeePinResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = employeePinResetSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const empResp = await params.adminClient.database
    .from("employees")
    .select("id, business_id, status")
    .eq("business_id", parsed.businessId)
    .eq("id", parsed.employeeId)
    .maybeSingle();

  if (empResp.error) {
    throw normalizeInsForgeError(empResp.error, "Error consultando empleado.", correlationId);
  }
  if (!empResp.data || empResp.data.status !== "ACTIVE") {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Empleado activo no encontrado en este negocio.",
      correlationId,
    });
  }

  const existingCred = await params.adminClient.database
    .from("employee_credentials")
    .select("credential_version")
    .eq("business_id", parsed.businessId)
    .eq("employee_id", parsed.employeeId)
    .maybeSingle();

  const nextVersion =
    typeof existingCred.data?.credential_version === "number"
      ? existingCred.data.credential_version + 1
      : 1;

  const oneTimePin = generateSecurePin(4);
  const hashed = hashPin(oneTimePin);

  const upsertResp = existingCred.data
    ? await params.adminClient.database
        .from("employee_credentials")
        .update({
          pin_hash: hashed.pinHash,
          pin_salt: hashed.pinSalt,
          pin_algorithm: hashed.pinAlgorithm,
          pin_iterations: hashed.pinIterations,
          credential_version: nextVersion,
          failed_attempts: 0,
          locked_until: null,
        })
        .eq("business_id", parsed.businessId)
        .eq("employee_id", parsed.employeeId)
    : await params.adminClient.database.from("employee_credentials").insert([
        {
          employee_id: parsed.employeeId,
          business_id: parsed.businessId,
          pin_hash: hashed.pinHash,
          pin_salt: hashed.pinSalt,
          pin_algorithm: hashed.pinAlgorithm,
          pin_iterations: hashed.pinIterations,
          credential_version: nextVersion,
          failed_attempts: 0,
          locked_until: null,
        },
      ]);

  if (upsertResp.error) {
    throw normalizeInsForgeError(
      upsertResp.error,
      "No se pudo restablecer el PIN del empleado.",
      correlationId
    );
  }

  // Immediately revoke existing operator sessions for this employee
  await params.adminClient.database
    .from("operator_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("business_id", parsed.businessId)
    .eq("employee_id", parsed.employeeId)
    .is("revoked_at", null);

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "employee.pin_reset",
      resource_type: "employee",
      resource_id: parsed.employeeId,
      correlation_id: correlationId,
      metadata: {
        credential_version: nextVersion,
      },
    },
  ]);

  return {
    employeeId: parsed.employeeId,
    credentialVersion: nextVersion,
    oneTimePin,
  };
}

export async function authenticateEmployeeByPin(params: {
  adminClient: InsForgeClient;
  authorizedByUserId: string;
  input: unknown;
  ipAddress?: string | null;
  correlationId?: string;
  now?: Date;
}): Promise<OperatorSessionIssuedResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const now = params.now ?? new Date();
  const parsed = employeePinAuthSchema.parse(params.input);

  // A PIN alone never authorizes global backend access: the device/terminal must
  // first be authorized by an active OWNER/ADMIN of this business.
  await requireBusinessRole({
    client: params.adminClient,
    userId: params.authorizedByUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  await requireActiveBranchesInBusiness({
    client: params.adminClient,
    businessId: parsed.businessId,
    branchIds: [parsed.branchId],
    correlationId,
  });

  const isUuid = uuidSchema.safeParse(parsed.identifier).success;
  const employeeQuery = params.adminClient.database
    .from("employees")
    .select("id, business_id, full_name, username, status")
    .eq("business_id", parsed.businessId)
    .eq("status", "ACTIVE");

  const empResp = isUuid
    ? await employeeQuery.eq("id", parsed.identifier).maybeSingle()
    : await employeeQuery.ilike("username", parsed.identifier).maybeSingle();

  const ipHash = hashIpAddress(params.ipAddress);

  if (empResp.error || !empResp.data) {
    await params.adminClient.database.from("pin_auth_attempts").insert([
      {
        business_id: parsed.businessId,
        branch_id: parsed.branchId,
        employee_id: null,
        ip_hash: ipHash,
        success: false,
        failure_reason: "EMPLOYEE_NOT_FOUND",
      },
    ]);
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "Credenciales de operador inválidas.",
      correlationId,
    });
  }

  const employeeId = String(empResp.data.id);
  const employeeName = String(empResp.data.full_name);

  // Verify branch assignment
  const branchLink = await params.adminClient.database
    .from("employee_branches")
    .select("id")
    .eq("business_id", parsed.businessId)
    .eq("employee_id", employeeId)
    .eq("branch_id", parsed.branchId)
    .maybeSingle();

  if (branchLink.error || !branchLink.data) {
    await params.adminClient.database.from("pin_auth_attempts").insert([
      {
        business_id: parsed.businessId,
        branch_id: parsed.branchId,
        employee_id: employeeId,
        ip_hash: ipHash,
        success: false,
        failure_reason: "BRANCH_NOT_ASSIGNED",
      },
    ]);
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "Este operador no está autorizado para operar en esta sucursal.",
      correlationId,
    });
  }

  const credResp = await params.adminClient.database
    .from("employee_credentials")
    .select("pin_hash, pin_salt, pin_iterations, credential_version, failed_attempts, locked_until")
    .eq("business_id", parsed.businessId)
    .eq("employee_id", employeeId)
    .maybeSingle();

  if (credResp.error || !credResp.data) {
    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "El operador no tiene un PIN configurado.",
      correlationId,
    });
  }

  const cred = credResp.data;
  const lockout = evaluatePinLockout({
    failedAttempts: Number(cred.failed_attempts ?? 0),
    lockedUntil: (cred.locked_until as string | null) ?? null,
    now,
  });

  if (lockout.isLocked) {
    await params.adminClient.database.from("pin_auth_attempts").insert([
      {
        business_id: parsed.businessId,
        branch_id: parsed.branchId,
        employee_id: employeeId,
        ip_hash: ipHash,
        success: false,
        failure_reason: "LOCKED_OUT",
      },
    ]);
    throw new PulsoBackendError({
      code: "RATE_LIMITED",
      message:
        "Demasiados intentos fallidos. El acceso por PIN está bloqueado temporalmente.",
      details: { retryAfterSeconds: lockout.remainingSeconds },
      correlationId,
    });
  }

  const isMatch = verifyPin(parsed.pin, {
    pinHash: String(cred.pin_hash),
    pinSalt: String(cred.pin_salt),
    pinIterations: Number(cred.pin_iterations ?? 120_000),
  });

  if (!isMatch) {
    const nextFailure = computeNextFailureState({
      failedAttempts: Number(cred.failed_attempts ?? 0),
      lockedUntil: (cred.locked_until as string | null) ?? null,
      now,
    });

    await params.adminClient.database
      .from("employee_credentials")
      .update({
        failed_attempts: nextFailure.failedAttempts,
        locked_until: nextFailure.lockedUntil,
      })
      .eq("business_id", parsed.businessId)
      .eq("employee_id", employeeId);

    await params.adminClient.database.from("pin_auth_attempts").insert([
      {
        business_id: parsed.businessId,
        branch_id: parsed.branchId,
        employee_id: employeeId,
        ip_hash: ipHash,
        success: false,
        failure_reason: nextFailure.triggeredLockout ? "INVALID_PIN_LOCKED" : "INVALID_PIN",
      },
    ]);

    if (nextFailure.triggeredLockout) {
      throw new PulsoBackendError({
        code: "RATE_LIMITED",
        message: "PIN bloqueado por exceso de intentos fallidos. Intenta nuevamente más tarde.",
        correlationId,
      });
    }

    throw new PulsoBackendError({
      code: "UNAUTHORIZED",
      message: "Credenciales de operador inválidas.",
      correlationId,
    });
  }

  // Successful PIN verification: reset counters and issue scoped session
  await params.adminClient.database
    .from("employee_credentials")
    .update({ failed_attempts: 0, locked_until: null })
    .eq("business_id", parsed.businessId)
    .eq("employee_id", employeeId);

  const bizResp = await params.adminClient.database
    .from("businesses")
    .select("settings")
    .eq("id", parsed.businessId)
    .maybeSingle();

  const ttlHours = Number(
    (bizResp.data?.settings as { operator_session_ttl_hours?: number } | null)
      ?.operator_session_ttl_hours ?? 12
  );
  const expiresAt = computeSessionExpiryIso(ttlHours, now);
  const { rawToken, tokenHash } = generateOpaqueToken();

  const sessionResp = await params.adminClient.database
    .from("operator_sessions")
    .insert([
      {
        business_id: parsed.businessId,
        branch_id: parsed.branchId,
        employee_id: employeeId,
        authorized_by_user_id: params.authorizedByUserId,
        device_label: parsed.deviceLabel,
        session_token_hash: tokenHash,
        credential_version: Number(cred.credential_version),
        allowed_scopes: DEFAULT_OPERATOR_SCOPES,
        expires_at: expiresAt,
      },
    ])
    .select("id")
    .single();

  const sessionRow = unwrapSdkResponse<{ id: string }>(
    sessionResp,
    "No se pudo crear la sesión de operador.",
    correlationId
  );

  await params.adminClient.database.from("pin_auth_attempts").insert([
    {
      business_id: parsed.businessId,
      branch_id: parsed.branchId,
      employee_id: employeeId,
      ip_hash: ipHash,
      success: true,
      failure_reason: null,
    },
  ]);

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.authorizedByUserId,
      actor_employee_id: employeeId,
      action: "operator_session.created",
      resource_type: "operator_session",
      resource_id: sessionRow.id,
      correlation_id: correlationId,
      metadata: {
        branch_id: parsed.branchId,
        device_label: parsed.deviceLabel,
        expires_at: expiresAt,
      },
    },
  ]);

  return {
    sessionToken: rawToken,
    sessionId: sessionRow.id,
    businessId: parsed.businessId,
    branchId: parsed.branchId,
    employeeId,
    employeeName,
    allowedScopes: DEFAULT_OPERATOR_SCOPES,
    expiresAt,
  };
}

export async function revokeOperatorSession(params: {
  userClient: InsForgeClient;
  input: unknown;
  correlationId?: string;
}): Promise<{ revoked: boolean; sessionId: string }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = employeeSessionRevokeSchema.parse(params.input);

  const response = await params.userClient.database.rpc(
    "rpc_revoke_operator_session",
    {
      p_business_id: parsed.businessId,
      p_session_id: parsed.sessionId,
      p_correlation_id: correlationId,
    }
  );

  return unwrapSdkResponse<{ revoked: boolean; sessionId: string }>(
    response,
    "No se pudo revocar la sesión del operador.",
    correlationId
  );
}

export async function updateEmployeeDetails(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  employeeId: string;
  input: unknown;
  correlationId?: string;
}): Promise<EmployeeRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const employeeId = uuidSchema.parse(params.employeeId);
  const parsed = updateEmployeeSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const patch: Record<string, unknown> = {};
  if (parsed.fullName !== undefined) patch.full_name = parsed.fullName;
  if (parsed.status !== undefined) patch.status = parsed.status;

  let employee: EmployeeRecord;
  if (Object.keys(patch).length > 0) {
    const resp = await params.adminClient.database
      .from("employees")
      .update(patch)
      .eq("business_id", parsed.businessId)
      .eq("id", employeeId)
      .select("*")
      .single();
    employee = unwrapSdkResponse<EmployeeRecord>(
      resp,
      "Empleado no encontrado en este negocio.",
      correlationId
    );
  } else {
    const resp = await params.adminClient.database
      .from("employees")
      .select("*")
      .eq("business_id", parsed.businessId)
      .eq("id", employeeId)
      .single();
    employee = unwrapSdkResponse<EmployeeRecord>(
      resp,
      "Empleado no encontrado en este negocio.",
      correlationId
    );
  }

  if (parsed.branchIds) {
    const uniqueBranchIds = Array.from(new Set(parsed.branchIds));
    await requireActiveBranchesInBusiness({
      client: params.adminClient,
      businessId: parsed.businessId,
      branchIds: uniqueBranchIds,
      correlationId,
    });

    await params.adminClient.database
      .from("employee_branches")
      .delete()
      .eq("business_id", parsed.businessId)
      .eq("employee_id", employeeId);

    const ins = await params.adminClient.database
      .from("employee_branches")
      .insert(
        uniqueBranchIds.map((branchId) => ({
          business_id: parsed.businessId,
          employee_id: employeeId,
          branch_id: branchId,
        }))
      );
    if (ins.error) {
      throw normalizeInsForgeError(
        ins.error,
        "No se pudieron reasignar las sucursales del empleado.",
        correlationId
      );
    }
  }

  // If employee was deactivated or archived, immediately revoke active sessions
  if (parsed.status === "INACTIVE" || parsed.status === "ARCHIVED") {
    await params.adminClient.database
      .from("operator_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("business_id", parsed.businessId)
      .eq("employee_id", employeeId)
      .is("revoked_at", null);
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "employee.updated",
      resource_type: "employee",
      resource_id: employeeId,
      correlation_id: correlationId,
      metadata: {
        status: parsed.status ?? null,
        branch_ids: parsed.branchIds ?? null,
      },
    },
  ]);

  return employee;
}

export async function getEmployeeActivityAndSessions(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  employeeId: string;
  correlationId?: string;
}): Promise<{
  movements: Array<{
    id: string;
    operationType: string;
    status: string;
    purchaseAmountMinor: number | null;
    occurredAt: string;
    programName: string;
    customerName: string;
    branchName: string;
  }>;
  activeSessions: Array<{
    id: string;
    deviceLabel: string;
    branchId: string;
    expiresAt: string;
    createdAt: string;
  }>;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const employeeId = uuidSchema.parse(params.employeeId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const nowIso = new Date().toISOString();
  const [opsResp, sessionsResp] = await Promise.all([
    params.adminClient.database
      .from("commercial_operations")
      .select(
        "id, operation_type, status, purchase_amount_minor, occurred_at, loyalty_programs(name), customers(full_name), branches(name)"
      )
      .eq("business_id", businessId)
      .eq("employee_id", employeeId)
      .order("occurred_at", { ascending: false })
      .limit(30),
    params.adminClient.database
      .from("operator_sessions")
      .select("id, device_label, branch_id, expires_at, created_at")
      .eq("business_id", businessId)
      .eq("employee_id", employeeId)
      .is("revoked_at", null)
      .gt("expires_at", nowIso)
      .order("created_at", { ascending: false }),
  ]);

  const movements = ((opsResp.data ?? []) as Array<Record<string, unknown>>).map(
    (row) => ({
      id: String(row.id),
      operationType: String(row.operation_type ?? "VISIT"),
      status: String(row.status ?? "COMPLETED"),
      purchaseAmountMinor:
        typeof row.purchase_amount_minor === "number"
          ? row.purchase_amount_minor
          : null,
      occurredAt: String(row.occurred_at ?? ""),
      programName:
        (row.loyalty_programs as { name?: string } | null)?.name ?? "Programa",
      customerName:
        (row.customers as { full_name?: string } | null)?.full_name ?? "Cliente",
      branchName:
        (row.branches as { name?: string } | null)?.name ?? "Sucursal",
    })
  );

  const activeSessions = (
    (sessionsResp.data ?? []) as Array<Record<string, unknown>>
  ).map((s) => ({
    id: String(s.id),
    deviceLabel: String(s.device_label ?? "Caja"),
    branchId: String(s.branch_id ?? ""),
    expiresAt: String(s.expires_at ?? ""),
    createdAt: String(s.created_at ?? ""),
  }));

  return { movements, activeSessions };
}
