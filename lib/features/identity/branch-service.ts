import type { InsForgeClient } from "@insforge/sdk";
import {
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { requirePermission } from "@/src/core/permissions";
import { writeAuditLog } from "@/src/shared/audit";
import type { BranchRecord } from "@/lib/types/domain";
import { z } from "zod";
import { createBranchSchema, uuidSchema } from "@/lib/validation/pulso-schemas";

export const updateBranchSchema = z.object({
  branchId: uuidSchema,
  name: z.string().trim().min(1).max(120).optional(),
  address: z.string().trim().min(3).max(300).optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  timezone: z.string().trim().max(64).nullable().optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

export async function listBusinessBranches(params: {
  userClient: InsForgeClient;
  businessId: string;
  correlationId?: string;
}): Promise<BranchRecord[]> {
  const businessId = uuidSchema.parse(params.businessId);
  const { data, error } = await params.userClient.database
    .from("branches")
    .select("*")
    .eq("business_id", businessId)
    .neq("status", "ARCHIVED")
    .order("created_at", { ascending: true });

  if (error) {
    throw normalizeInsForgeError(
      error,
      "No se pudieron obtener las sucursales del negocio.",
      params.correlationId
    );
  }

  return (data ?? []) as BranchRecord[];
}

export async function createBusinessBranch(params: {
  userClient: InsForgeClient;
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  input: unknown;
  correlationId?: string;
}): Promise<BranchRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const parsed = createBranchSchema.parse(params.input);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: businessId,
    permissionKey: "organization.branches.manage",
    correlationId,
  });

  // Shared Core branches belong to the organization and are NOT restricted by Loyalty's plan quota.
  // Product-specific branch limits (e.g. `loyalty.branches.max`) are enforced per product via
  // `product_branch_assignments` when enabling a branch for a product.

  const resp = await params.userClient.database
    .from("branches")
    .insert([
      {
        business_id: businessId,
        name: parsed.name,
        address: parsed.address,
        latitude: parsed.latitude ?? null,
        longitude: parsed.longitude ?? null,
        phone: parsed.phone ?? null,
        timezone: parsed.timezone ?? null,
        status: "ACTIVE",
      },
    ])
    .select("*")
    .single();

  const branch = unwrapSdkResponse<BranchRecord>(
    resp,
    "No se pudo crear la sucursal.",
    correlationId
  );

  await writeAuditLog({
    adminClient: params.adminClient,
    organizationId: businessId,
    actorUserId: params.actorUserId,
    action: "branch.created",
    resourceType: "branch",
    resourceId: branch.id,
    correlationId,
    metadata: { name: branch.name },
  });

  return branch;
}

export async function updateBusinessBranch(params: {
  userClient: InsForgeClient;
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  input: unknown;
  correlationId?: string;
}): Promise<BranchRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const parsed = updateBranchSchema.parse(params.input);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: businessId,
    permissionKey: "organization.branches.manage",
    branchId: parsed.branchId,
    correlationId,
  });

  const patch: Record<string, unknown> = {};
  if (parsed.name !== undefined) patch.name = parsed.name;
  if (parsed.address !== undefined) patch.address = parsed.address;
  if (parsed.latitude !== undefined) patch.latitude = parsed.latitude;
  if (parsed.longitude !== undefined) patch.longitude = parsed.longitude;
  if (parsed.phone !== undefined) patch.phone = parsed.phone;
  if (parsed.timezone !== undefined) patch.timezone = parsed.timezone;
  if (parsed.status !== undefined) patch.status = parsed.status;

  const resp = await params.userClient.database
    .from("branches")
    .update(patch)
    .eq("business_id", businessId)
    .eq("id", parsed.branchId)
    .select("*")
    .single();

  const branch = unwrapSdkResponse<BranchRecord>(
    resp,
    "No se pudo actualizar la sucursal.",
    correlationId
  );

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: "branch.updated",
      resource_type: "branch",
      resource_id: branch.id,
      correlation_id: correlationId,
      metadata: { updated_fields: Object.keys(patch) },
    },
  ]);

  return branch;
}

export async function archiveBusinessBranch(params: {
  userClient: InsForgeClient;
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  branchId: string;
  correlationId?: string;
}): Promise<BranchRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const branchId = uuidSchema.parse(params.branchId);

  await requirePermission({
    adminClient: params.adminClient,
    userId: params.actorUserId,
    organizationId: businessId,
    permissionKey: "organization.branches.manage",
    branchId,
    correlationId,
  });

  const resp = await params.userClient.database
    .from("branches")
    .update({ status: "ARCHIVED" })
    .eq("business_id", businessId)
    .eq("id", branchId)
    .select("*")
    .single();

  const branch = unwrapSdkResponse<BranchRecord>(
    resp,
    "Sucursal no encontrada o sin permisos para archivar.",
    correlationId
  );

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: "branch.archived",
      resource_type: "branch",
      resource_id: branch.id,
      correlation_id: correlationId,
      metadata: { name: branch.name },
    },
  ]);

  return branch;
}
