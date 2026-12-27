import type { InsForgeClient } from "@insforge/sdk";
import {
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import type {
  BranchRecord,
  BusinessRecord,
  BusinessSettings,
  MembershipRole,
} from "@/lib/types/domain";
import { updateBusinessSettingsSchema } from "@/lib/validation/identity-schemas";
import { businessOnboardingSchema } from "@/lib/validation/pulso-schemas";

export interface OnboardingResult {
  business: BusinessRecord;
  membership: {
    id: string;
    business_id: string;
    user_id: string;
    role: MembershipRole;
    status: string;
  };
  branch: BranchRecord;
}

export interface UserBusinessSummary {
  membershipId: string;
  role: MembershipRole;
  business: BusinessRecord;
}

export async function onboardBusiness(params: {
  userClient: InsForgeClient;
  input: unknown;
  ownerFullName?: string;
  correlationId?: string;
}): Promise<OnboardingResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = businessOnboardingSchema.parse(params.input);

  const response = await params.userClient.database.rpc("rpc_business_onboarding", {
    p_name: parsed.name,
    p_branch_name: parsed.defaultBranch.name,
    p_branch_address: parsed.defaultBranch.address,
    p_slug: parsed.slug ?? null,
    p_legal_name: parsed.legalName ?? null,
    p_industry: parsed.industry ?? null,
    p_email: parsed.email ?? null,
    p_phone: parsed.phone ?? null,
    p_currency: parsed.currency,
    p_timezone: parsed.timezone,
    p_branch_lat: parsed.defaultBranch.latitude ?? null,
    p_branch_lng: parsed.defaultBranch.longitude ?? null,
    p_owner_full_name: params.ownerFullName ?? null,
    p_correlation_id: correlationId,
  });

  return unwrapSdkResponse<OnboardingResult>(
    response,
    "No se pudo completar el alta del negocio.",
    correlationId
  );
}

export async function listUserBusinesses(params: {
  userClient: InsForgeClient;
  userId: string;
  correlationId?: string;
}): Promise<UserBusinessSummary[]> {
  const { data, error } = await params.userClient.database
    .from("business_memberships")
    .select("id, role, status, businesses(*)")
    .eq("user_id", params.userId)
    .eq("status", "ACTIVE");

  if (error) {
    throw normalizeInsForgeError(
      error,
      "No se pudieron obtener los negocios del usuario.",
      params.correlationId
    );
  }

  return (data ?? [])
    .filter((row) => row.businesses)
    .map((row) => ({
      membershipId: String(row.id),
      role: row.role as MembershipRole,
      business: row.businesses as unknown as BusinessRecord,
    }));
}

export async function updateBusinessSettings(params: {
  userClient: InsForgeClient;
  adminClient: InsForgeClient;
  userId: string;
  input: unknown;
  correlationId?: string;
}): Promise<BusinessRecord> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = updateBusinessSettingsSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.userId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const currentResp = await params.userClient.database
    .from("businesses")
    .select("settings")
    .eq("id", parsed.businessId)
    .single();

  const current = unwrapSdkResponse<{ settings?: Partial<BusinessSettings> }>(
    currentResp,
    "Negocio no encontrado.",
    correlationId
  );

  const patch: Record<string, unknown> = {};
  if (parsed.name !== undefined) patch.name = parsed.name;
  if (parsed.legalName !== undefined) patch.legal_name = parsed.legalName;
  if (parsed.industry !== undefined) patch.industry = parsed.industry;
  if (parsed.email !== undefined) patch.email = parsed.email;
  if (parsed.phone !== undefined) patch.phone = parsed.phone;
  if (parsed.logoUrl !== undefined) patch.logo_url = parsed.logoUrl;
  if (parsed.currency !== undefined) patch.currency = parsed.currency.toUpperCase();
  if (parsed.timezone !== undefined) patch.timezone = parsed.timezone;
  if (parsed.settings !== undefined) {
    patch.settings = {
      ...(current.settings ?? {}),
      ...parsed.settings,
    };
  }

  const updateResp = await params.userClient.database
    .from("businesses")
    .update(patch)
    .eq("id", parsed.businessId)
    .select("*")
    .single();

  const updated = unwrapSdkResponse<BusinessRecord>(
    updateResp,
    "No se pudo actualizar la configuración del negocio.",
    correlationId
  );

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.userId,
      action: "business.settings_updated",
      resource_type: "business",
      resource_id: parsed.businessId,
      correlation_id: correlationId,
      metadata: { updated_fields: Object.keys(patch) },
    },
  ]);

  return updated;
}
