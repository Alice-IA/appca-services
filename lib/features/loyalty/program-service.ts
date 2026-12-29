import type { InsForgeClient } from "@insforge/sdk";
import {
  assertActiveSubscriptionForPublish,
  requireFeature,
} from "@/src/billing/entitlements";
import { requirePermission } from "@/src/core/permissions";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import {
  requireActiveBranchesInBusiness,
  requireBusinessRole,
} from "@/lib/security/tenant-auth";
import type {
  LoyaltyProgramRecord,
  LoyaltyProgramRules,
  LoyaltyProgramStatus,
} from "@/lib/types/domain";
import {
  createLoyaltyProgramSchema,
  updateProgramRulesSchema,
} from "@/lib/validation/loyalty-schemas";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

export interface CreatedProgramResult {
  program: LoyaltyProgramRecord;
  versionNumber: number;
  branchIds: string[];
}

async function resolveUniqueEnrollmentSlug(
  adminClient: InsForgeClient,
  baseSlug: string
): Promise<string> {
  const cleanBase = baseSlug.trim().toLowerCase().slice(0, 72) || "programa";

  const { data: exact } = await adminClient.database
    .from("loyalty_programs")
    .select("id")
    .eq("enrollment_slug", cleanBase)
    .maybeSingle();

  if (!exact) {
    return cleanBase;
  }

  for (let attempt = 2; attempt <= 20; attempt += 1) {
    const suffix = `-${attempt}`;
    const candidate = `${cleanBase.slice(0, 80 - suffix.length)}${suffix}`;
    const { data: existing } = await adminClient.database
      .from("loyalty_programs")
      .select("id")
      .eq("enrollment_slug", candidate)
      .maybeSingle();
    if (!existing) {
      return candidate;
    }
  }

  const randomSuffix = `-${Math.random().toString(36).slice(2, 8)}`;
  return `${cleanBase.slice(0, 80 - randomSuffix.length)}${randomSuffix}`;
}

export async function createLoyaltyProgram(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<CreatedProgramResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = createLoyaltyProgramSchema.parse(params.input);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: parsed.businessId,
    permissionKey: "loyalty.cards.manage",
    productCode: "loyalty",
    correlationId,
  });

  await requireActiveBranchesInBusiness({
    client: params.adminClient,
    businessId: parsed.businessId,
    branchIds: parsed.branchIds,
    correlationId,
  });

  // Enforce plan entitlements in backend:
  // - Saving as DRAFT (`publishImmediately: false`) is allowed without an active subscription
  // - Publishing immediately requires an active/trialing subscription (and GROWTH/ENTERPRISE for CASHBACK)
  if (parsed.publishImmediately) {
    if (parsed.rules.programType === "CASHBACK") {
      await requireFeature({
        adminClient: params.adminClient,
        organizationId: parsed.businessId,
        productCode: "loyalty",
        featureKey: "loyalty.cashback.enabled",
        correlationId,
      });
    } else {
      await assertActiveSubscriptionForPublish({
        adminClient: params.adminClient,
        businessId: parsed.businessId,
        correlationId,
      });
    }
  }

  const initialStatus: LoyaltyProgramStatus = parsed.publishImmediately
    ? "ACTIVE"
    : "DRAFT";

  const uniqueSlug = await resolveUniqueEnrollmentSlug(
    params.adminClient,
    parsed.enrollmentSlug
  );

  const progResp = await params.adminClient.database
    .from("loyalty_programs")
    .insert([
      {
        business_id: parsed.businessId,
        name: parsed.name,
        description: parsed.description ?? null,
        type: parsed.rules.programType,
        status: initialStatus,
        enrollment_slug: uniqueSlug,
        published_at: parsed.publishImmediately ? new Date().toISOString() : null,
      },
    ])
    .select("*")
    .single();

  const program = unwrapSdkResponse<LoyaltyProgramRecord>(
    progResp,
    "No se pudo crear el programa de fidelización.",
    correlationId
  );

  // Version 1 rules
  const versionResp = await params.adminClient.database
    .from("loyalty_program_versions")
    .insert([
      {
        business_id: parsed.businessId,
        program_id: program.id,
        version: 1,
        rules: parsed.rules,
        created_by: params.actorUserId,
      },
    ]);

  if (versionResp.error) {
    throw normalizeInsForgeError(
      versionResp.error,
      "No se pudo guardar la versión inicial de reglas.",
      correlationId
    );
  }

  // Branch associations
  const uniqueBranchIds = Array.from(new Set(parsed.branchIds));
  const branchResp = await params.adminClient.database
    .from("loyalty_program_branches")
    .insert(
      uniqueBranchIds.map((branchId) => ({
        business_id: parsed.businessId,
        program_id: program.id,
        branch_id: branchId,
      }))
    );

  if (branchResp.error) {
    throw normalizeInsForgeError(
      branchResp.error,
      "No se pudieron asociar las sucursales al programa.",
      correlationId
    );
  }

  // Initial Card Design
  const design = parsed.design ?? {
    backgroundColor: "#d94f26",
    foregroundColor: "#ffffff",
    labelColor: "#ffe7dc",
    designConfig: {},
  };

  const designResp = await params.adminClient.database.from("card_designs").insert([
    {
      business_id: parsed.businessId,
      program_id: program.id,
      version: 1,
      background_color: design.backgroundColor,
      foreground_color: design.foregroundColor,
      label_color: design.labelColor,
      logo_url: design.logoUrl ?? null,
      strip_image_url: design.stripImageUrl ?? null,
      icon_url: design.iconUrl ?? null,
      design_config: design.designConfig,
      is_current: true,
    },
  ]);

  if (designResp.error) {
    throw normalizeInsForgeError(
      designResp.error,
      "No se pudo guardar el diseño inicial de la tarjeta.",
      correlationId
    );
  }

  // Rewards (for VISITS auto-create the reward from rules if rewards[] omitted)
  const rewardRows =
    parsed.rewards.length > 0
      ? parsed.rewards.map((r) => ({
          business_id: parsed.businessId,
          program_id: program.id,
          name: r.name,
          description: r.description ?? null,
          required_balance: r.requiredBalance,
          status: "ACTIVE",
        }))
      : parsed.rules.programType === "VISITS"
        ? [
            {
              business_id: parsed.businessId,
              program_id: program.id,
              name: parsed.rules.rewardName,
              description: null,
              required_balance: parsed.rules.stampsRequired,
              status: "ACTIVE",
            },
          ]
        : [];

  if (rewardRows.length > 0) {
    const rewardResp = await params.adminClient.database
      .from("rewards")
      .insert(rewardRows);
    if (rewardResp.error) {
      throw normalizeInsForgeError(
        rewardResp.error,
        "No se pudieron crear las recompensas del programa.",
        correlationId
      );
    }
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "loyalty_program.created",
      resource_type: "loyalty_program",
      resource_id: program.id,
      correlation_id: correlationId,
      metadata: {
        type: program.type,
        status: program.status,
        enrollment_slug: program.enrollment_slug,
        branch_ids: uniqueBranchIds,
      },
    },
  ]);

  return {
    program,
    versionNumber: 1,
    branchIds: uniqueBranchIds,
  };
}

export async function createNewProgramRulesVersion(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<{ version: number; rules: LoyaltyProgramRules }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = updateProgramRulesSchema.parse(params.input);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: parsed.businessId,
    permissionKey: "loyalty.cards.manage",
    productCode: "loyalty",
    correlationId,
  });

  const progResp = await params.adminClient.database
    .from("loyalty_programs")
    .select("id, type, status")
    .eq("business_id", parsed.businessId)
    .eq("id", parsed.programId)
    .maybeSingle();

  if (progResp.error || !progResp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Programa de fidelización no encontrado.",
      correlationId,
    });
  }

  if (progResp.data.type !== parsed.rules.programType) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message:
        "No puedes cambiar el tipo de programa (POINTS/CASHBACK/VISITS) en una nueva versión.",
      correlationId,
    });
  }

  const activeVersionResp = await params.adminClient.database
    .from("loyalty_program_versions")
    .select("id, version")
    .eq("business_id", parsed.businessId)
    .eq("program_id", parsed.programId)
    .is("effective_until", null)
    .maybeSingle();

  const nowIso = new Date().toISOString();
  const nextVersion =
    typeof activeVersionResp.data?.version === "number"
      ? activeVersionResp.data.version + 1
      : 1;

  if (activeVersionResp.data?.id) {
    await params.adminClient.database
      .from("loyalty_program_versions")
      .update({ effective_until: nowIso })
      .eq("id", activeVersionResp.data.id);
  }

  const insertResp = await params.adminClient.database
    .from("loyalty_program_versions")
    .insert([
      {
        business_id: parsed.businessId,
        program_id: parsed.programId,
        version: nextVersion,
        rules: parsed.rules,
        effective_from: nowIso,
        created_by: params.actorUserId,
      },
    ]);

  if (insertResp.error) {
    throw normalizeInsForgeError(
      insertResp.error,
      "No se pudo crear la nueva versión de reglas.",
      correlationId
    );
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "loyalty_program.rules_version_created",
      resource_type: "loyalty_program",
      resource_id: parsed.programId,
      correlation_id: correlationId,
      metadata: { version: nextVersion },
    },
  ]);

  return { version: nextVersion, rules: parsed.rules };
}

export interface ProgramStatsSummary {
  programId: string;
  days: number;
  revenueMinor: number;
  totalVisits: number;
  enrolledClients: number;
  dailyTrend: Array<{ date: string; count: number; revenueMinor: number }>;
  recentMovements: Array<{
    id: string;
    occurredAt: string;
    operationType: string;
    status: string;
    purchaseAmountMinor: number | null;
    receiptReference: string | null;
    customerName: string;
    branchName: string;
    employeeName: string;
  }>;
}

export function formatMovementsCsv(
  movements: ProgramStatsSummary["recentMovements"]
): string {
  const escapeCsv = (val: string | number | null | undefined): string => {
    const str = String(val ?? "");
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = [
    "id",
    "fecha",
    "tipo",
    "estado",
    "cliente",
    "sucursal",
    "operador",
    "importe_mxn",
    "folio",
  ];
  const rows = movements.map((m) =>
    [
      m.id,
      m.occurredAt,
      m.operationType,
      m.status,
      m.customerName,
      m.branchName,
      m.employeeName,
      m.purchaseAmountMinor !== null ? (m.purchaseAmountMinor / 100).toFixed(2) : "",
      m.receiptReference ?? "",
    ]
      .map(escapeCsv)
      .join(",")
  );
  return [headers.join(","), ...rows].join("\r\n");
}

export async function updateLoyaltyProgramDetails(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  programId: string;
  name?: string;
  description?: string | null;
  branchIds?: string[];
  design?: {
    backgroundColor: string;
    foregroundColor: string;
    labelColor: string;
    logoUrl?: string | null;
    stripImageUrl?: string | null;
    iconUrl?: string | null;
    designConfig?: Record<string, unknown>;
  };
  rewards?: Array<{
    name: string;
    description?: string | null;
    requiredBalance: number;
  }>;
  correlationId?: string;
}): Promise<LoyaltyProgramRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const programId = uuidSchema.parse(params.programId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const patch: Record<string, unknown> = {};
  if (params.name !== undefined) patch.name = params.name.trim();
  if (params.description !== undefined) patch.description = params.description;

  let program: LoyaltyProgramRecord;
  if (Object.keys(patch).length > 0) {
    const resp = await params.adminClient.database
      .from("loyalty_programs")
      .update(patch)
      .eq("business_id", businessId)
      .eq("id", programId)
      .select("*")
      .single();
    program = unwrapSdkResponse<LoyaltyProgramRecord>(
      resp,
      "No se pudo actualizar el programa.",
      correlationId
    );
  } else {
    const resp = await params.adminClient.database
      .from("loyalty_programs")
      .select("*")
      .eq("business_id", businessId)
      .eq("id", programId)
      .single();
    program = unwrapSdkResponse<LoyaltyProgramRecord>(
      resp,
      "Programa de fidelización no encontrado.",
      correlationId
    );
  }

  if (params.branchIds && params.branchIds.length > 0) {
    const uniqueBranchIds = Array.from(new Set(params.branchIds));
    await requireActiveBranchesInBusiness({
      client: params.adminClient,
      businessId,
      branchIds: uniqueBranchIds,
      correlationId,
    });

    await params.adminClient.database
      .from("loyalty_program_branches")
      .delete()
      .eq("business_id", businessId)
      .eq("program_id", programId);

    const ins = await params.adminClient.database
      .from("loyalty_program_branches")
      .insert(
        uniqueBranchIds.map((branchId) => ({
          business_id: businessId,
          program_id: programId,
          branch_id: branchId,
        }))
      );
    if (ins.error) {
      throw normalizeInsForgeError(
        ins.error,
        "No se pudieron actualizar las sucursales del programa.",
        correlationId
      );
    }
  }

  if (params.design) {
    const existingDesign = await params.adminClient.database
      .from("card_designs")
      .select("id, version")
      .eq("business_id", businessId)
      .eq("program_id", programId)
      .eq("is_current", true)
      .maybeSingle();

    const nextVersion =
      typeof existingDesign.data?.version === "number"
        ? existingDesign.data.version + 1
        : 1;

    if (existingDesign.data?.id) {
      await params.adminClient.database
        .from("card_designs")
        .update({ is_current: false })
        .eq("id", existingDesign.data.id);
    }

    const designIns = await params.adminClient.database.from("card_designs").insert([
      {
        business_id: businessId,
        program_id: programId,
        version: nextVersion,
        background_color: params.design.backgroundColor,
        foreground_color: params.design.foregroundColor,
        label_color: params.design.labelColor,
        logo_url: params.design.logoUrl ?? null,
        strip_image_url: params.design.stripImageUrl ?? null,
        icon_url: params.design.iconUrl ?? null,
        design_config: params.design.designConfig ?? {},
        is_current: true,
      },
    ]);

    if (designIns.error) {
      throw normalizeInsForgeError(
        designIns.error,
        "No se pudo guardar la nueva versión de diseño.",
        correlationId
      );
    }
  }

  if (params.rewards && params.rewards.length > 0) {
    const primaryReward = params.rewards[0];
    const existingRewardResp = await params.adminClient.database
      .from("rewards")
      .select("id")
      .eq("business_id", businessId)
      .eq("program_id", programId)
      .eq("status", "ACTIVE")
      .order("required_balance", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (existingRewardResp.data?.id) {
      const rewardUpdate = await params.adminClient.database
        .from("rewards")
        .update({
          name: primaryReward.name,
          description: primaryReward.description ?? null,
          required_balance: primaryReward.requiredBalance,
        })
        .eq("business_id", businessId)
        .eq("id", existingRewardResp.data.id);

      if (rewardUpdate.error) {
        throw normalizeInsForgeError(
          rewardUpdate.error,
          "No se pudo actualizar la recompensa del programa.",
          correlationId
        );
      }
    } else {
      const rewardIns = await params.adminClient.database.from("rewards").insert([
        {
          business_id: businessId,
          program_id: programId,
          name: primaryReward.name,
          description: primaryReward.description ?? null,
          required_balance: primaryReward.requiredBalance,
          status: "ACTIVE",
        },
      ]);

      if (rewardIns.error) {
        throw normalizeInsForgeError(
          rewardIns.error,
          "No se pudo guardar la recompensa del programa.",
          correlationId
        );
      }
    }
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: "loyalty_program.updated",
      resource_type: "loyalty_program",
      resource_id: programId,
      correlation_id: correlationId,
      metadata: {
        updated_design: Boolean(params.design),
        updated_branches: Boolean(params.branchIds),
        updated_rewards: Boolean(params.rewards && params.rewards.length > 0),
      },
    },
  ]);

  return program;
}

export async function duplicateLoyaltyProgram(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  programId: string;
  correlationId?: string;
}): Promise<CreatedProgramResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const programId = uuidSchema.parse(params.programId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const sourceResp = await params.adminClient.database
    .from("loyalty_programs")
    .select(
      "*, card_designs(*), rewards(*), loyalty_program_versions(*), loyalty_program_branches(branch_id)"
    )
    .eq("business_id", businessId)
    .eq("id", programId)
    .single();

  const source = unwrapSdkResponse<Record<string, unknown>>(
    sourceResp,
    "Programa origen no encontrado.",
    correlationId
  );

  const versions = Array.isArray(source.loyalty_program_versions)
    ? (source.loyalty_program_versions as Array<Record<string, unknown>>)
    : [];
  const activeVersion =
    versions.find((v) => v.effective_until == null) ?? versions[0];
  if (!activeVersion?.rules) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "El programa origen no tiene reglas válidas para duplicar.",
      correlationId,
    });
  }

  const designs = Array.isArray(source.card_designs)
    ? (source.card_designs as Array<Record<string, unknown>>)
    : [];
  const design = designs.find((d) => d.is_current) ?? designs[0];

  const branchIds = Array.isArray(source.loyalty_program_branches)
    ? (source.loyalty_program_branches as Array<{ branch_id: string }>).map(
        (b) => b.branch_id
      )
    : [];

  if (branchIds.length === 0) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "El programa debe tener al menos una sucursal activa para duplicarse.",
      correlationId,
    });
  }

  const rewards = Array.isArray(source.rewards)
    ? (source.rewards as Array<Record<string, unknown>>)
        .filter((r) => r.status === "ACTIVE")
        .map((r) => ({
          name: String(r.name),
          description: r.description ? String(r.description) : undefined,
          requiredBalance: Number(r.required_balance),
        }))
    : [];

  const suffix = String(Date.now()).slice(-4);
  const baseSlug = String(source.enrollment_slug ?? "programa").slice(0, 50);

  return createLoyaltyProgram({
    adminClient: params.adminClient,
    actorUserId: params.actorUserId,
    correlationId,
    input: {
      businessId,
      name: `${String(source.name)} (Copia)`.slice(0, 120),
      description: source.description ? String(source.description) : null,
      enrollmentSlug: `${baseSlug}-copia-${suffix}`,
      branchIds,
      rules: activeVersion.rules,
      design: design
        ? {
            backgroundColor: String(design.background_color ?? "#d94f26"),
            foregroundColor: String(design.foreground_color ?? "#ffffff"),
            labelColor: String(design.label_color ?? "#ffe7dc"),
            logoUrl: (design.logo_url as string | null) ?? null,
            stripImageUrl: (design.strip_image_url as string | null) ?? null,
            iconUrl: (design.icon_url as string | null) ?? null,
            designConfig:
              (design.design_config as Record<string, unknown>) ?? {},
          }
        : undefined,
      rewards,
      publishImmediately: false,
    },
  });
}

export async function getProgramStatsAndMovements(params: {
  userClient: InsForgeClient;
  businessId: string;
  programId: string;
  days: number;
  limit?: number;
  correlationId?: string;
}): Promise<ProgramStatsSummary> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const programId = uuidSchema.parse(params.programId);
  const safeDays = [7, 30, 90].includes(params.days) ? params.days : 30;
  const limit = Math.min(500, Math.max(10, params.limit ?? 50));

  const sinceIso = new Date(
    Date.now() - safeDays * 24 * 60 * 60 * 1000
  ).toISOString();

  const [opsResp, accountsResp] = await Promise.all([
    params.userClient.database
      .from("commercial_operations")
      .select(
        "id, operation_type, status, purchase_amount_minor, receipt_reference, occurred_at, customers(full_name), branches(name), employees(full_name)"
      )
      .eq("business_id", businessId)
      .eq("program_id", programId)
      .gte("occurred_at", sinceIso)
      .order("occurred_at", { ascending: false })
      .limit(limit),
    params.userClient.database
      .from("loyalty_accounts")
      .select("id, enrolled_at")
      .eq("business_id", businessId)
      .eq("program_id", programId)
      .eq("status", "ACTIVE"),
  ]);

  if (opsResp.error) {
    throw normalizeInsForgeError(
      opsResp.error,
      "No se pudieron consultar los movimientos del programa.",
      correlationId
    );
  }
  if (accountsResp.error) {
    throw normalizeInsForgeError(
      accountsResp.error,
      "No se pudieron consultar los clientes del programa.",
      correlationId
    );
  }

  const rawOps = (opsResp.data ?? []) as Array<Record<string, unknown>>;
  const accounts = (accountsResp.data ?? []) as Array<{ id: string }>;

  let revenueMinor = 0;
  let totalVisits = 0;
  const bucketMap = new Map<string, { count: number; revenueMinor: number }>();

  const recentMovements = rawOps.map((op) => {
    const status = String(op.status ?? "COMPLETED");
    const opType = String(op.operation_type ?? "VISIT");
    const amountMinor =
      typeof op.purchase_amount_minor === "number"
        ? op.purchase_amount_minor
        : null;
    const occurredAt = String(op.occurred_at ?? new Date().toISOString());

    if (status === "COMPLETED" && (opType === "PURCHASE" || opType === "VISIT")) {
      totalVisits += 1;
      const rev = amountMinor ?? 0;
      revenueMinor += rev;
      const dayKey = occurredAt.slice(0, 10);
      const current = bucketMap.get(dayKey) ?? { count: 0, revenueMinor: 0 };
      current.count += 1;
      current.revenueMinor += rev;
      bucketMap.set(dayKey, current);
    }

    const customer = op.customers as { full_name?: string } | null | undefined;
    const branch = op.branches as { name?: string } | null | undefined;
    const employee = op.employees as { full_name?: string } | null | undefined;

    return {
      id: String(op.id),
      occurredAt,
      operationType: opType,
      status,
      purchaseAmountMinor: amountMinor,
      receiptReference:
        typeof op.receipt_reference === "string" ? op.receipt_reference : null,
      customerName: customer?.full_name ?? "Cliente",
      branchName: branch?.name ?? "—",
      employeeName: employee?.full_name ?? "—",
    };
  });

  const dailyTrend = Array.from(bucketMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, val]) => ({
      date,
      count: val.count,
      revenueMinor: val.revenueMinor,
    }));

  return {
    programId,
    days: safeDays,
    revenueMinor,
    totalVisits,
    enrolledClients: accounts.length,
    dailyTrend,
    recentMovements,
  };
}

export async function transitionProgramStatus(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  programId: string;
  nextStatus: LoyaltyProgramStatus;
  correlationId?: string;
}): Promise<LoyaltyProgramRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const programId = uuidSchema.parse(params.programId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  if (params.nextStatus === "ACTIVE") {
    const existingResp = await params.adminClient.database
      .from("loyalty_programs")
      .select("type")
      .eq("business_id", businessId)
      .eq("id", programId)
      .maybeSingle();

    const programType = (existingResp.data as { type?: string } | null)?.type;
    if (programType === "CASHBACK") {
      await requireFeature({
        adminClient: params.adminClient,
        organizationId: businessId,
        productCode: "loyalty",
        featureKey: "loyalty.cashback.enabled",
        correlationId,
      });
    } else {
      await assertActiveSubscriptionForPublish({
        adminClient: params.adminClient,
        businessId,
        correlationId,
      });
    }
  }

  const patch: Record<string, unknown> = { status: params.nextStatus };
  if (params.nextStatus === "ACTIVE") patch.published_at = new Date().toISOString();
  if (params.nextStatus === "ARCHIVED") patch.archived_at = new Date().toISOString();

  const resp = await params.adminClient.database
    .from("loyalty_programs")
    .update(patch)
    .eq("business_id", businessId)
    .eq("id", programId)
    .select("*")
    .single();

  const updated = unwrapSdkResponse<LoyaltyProgramRecord>(
    resp,
    "No se pudo cambiar el estado del programa.",
    correlationId
  );

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: `loyalty_program.status_${params.nextStatus.toLowerCase()}`,
      resource_type: "loyalty_program",
      resource_id: programId,
      correlation_id: correlationId,
      metadata: { status: params.nextStatus },
    },
  ]);

  return updated;
}
