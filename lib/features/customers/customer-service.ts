import {
  buildPulsoEmailHtml,
  getResendConfig,
  isResendConfigured,
  sendEmailViaResend,
} from "@/lib/features/notifications/resend-provider";
import { getPulsoAppEnv } from "@/lib/insforge/env";
import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import {
  emailOptionalSchema,
  normalizePhoneToE164,
  uuidSchema,
} from "@/lib/validation/pulso-schemas";
import { z } from "zod";

export const createManualCustomerSchema = z
  .object({
    businessId: uuidSchema,
    fullName: z.string().trim().min(1, "El nombre es obligatorio.").max(120),
    email: emailOptionalSchema,
    phone: z.string().trim().max(32).optional(),
    birthDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
  })
  .refine((d) => Boolean(d.email || normalizePhoneToE164(d.phone)), {
    message: "Ingresa un correo electrónico válido o un teléfono móvil válido.",
    path: ["email"],
  });

export async function listBusinessCustomers(params: {
  userClient: InsForgeClient;
  businessId: string;
  limit?: number;
  offset?: number;
  search?: string;
  status?: "ACTIVE" | "BLOCKED" | "ALL";
  correlationId?: string;
}): Promise<{ customers: Array<Record<string, unknown>>; limit: number; offset: number }> {
  const businessId = uuidSchema.parse(params.businessId);
  const limit = Math.min(100, Math.max(1, params.limit ?? 25));
  const offset = Math.max(0, params.offset ?? 0);

  let query = params.userClient.database
    .from("customers")
    .select(
      "id, full_name, email, phone, birth_date, status, created_at, loyalty_accounts(id, program_id, status, balance, lifetime_earned, lifetime_redeemed, enrolled_at, loyalty_programs(name, type, enrollment_slug))"
    )
    .eq("business_id", businessId)
    .neq("status", "DELETED")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (params.status && params.status !== "ALL") {
    query = query.eq("status", params.status);
  }

  const term = params.search?.trim();
  if (term) {
    query = query.or(
      `full_name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%`
    );
  }

  const { data, error } = await query;
  if (error) {
    throw normalizeInsForgeError(
      error,
      "No se pudo consultar el listado de clientes.",
      params.correlationId
    );
  }

  return {
    customers: (data ?? []) as Array<Record<string, unknown>>,
    limit,
    offset,
  };
}

export interface CustomerProfilePayload {
  customer: Record<string, unknown>;
  accounts: Array<Record<string, unknown>>;
  operations: Array<Record<string, unknown>>;
  entitlements: Array<Record<string, unknown>>;
  consents: Array<Record<string, unknown>>;
}

export async function getCustomerProfile(params: {
  userClient: InsForgeClient;
  businessId: string;
  customerId: string;
  correlationId?: string;
}): Promise<CustomerProfilePayload> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const customerId = uuidSchema.parse(params.customerId);

  const custResp = await params.userClient.database
    .from("customers")
    .select("*")
    .eq("business_id", businessId)
    .eq("id", customerId)
    .neq("status", "DELETED")
    .maybeSingle();

  if (custResp.error || !custResp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Cliente no encontrado en este negocio.",
      correlationId,
      cause: custResp.error,
    });
  }

  const [accResp, opsResp, entResp, consResp] = await Promise.all([
    params.userClient.database
      .from("loyalty_accounts")
      .select("*, loyalty_programs(id, name, type, enrollment_slug, status)")
      .eq("business_id", businessId)
      .eq("customer_id", customerId)
      .order("enrolled_at", { ascending: false }),
    params.userClient.database
      .from("commercial_operations")
      .select(
        "id, operation_type, purchase_amount_minor, currency, status, receipt_reference, occurred_at, branches(name), employees(full_name), loyalty_programs(name, type)"
      )
      .eq("business_id", businessId)
      .eq("customer_id", customerId)
      .order("occurred_at", { ascending: false })
      .limit(30),
    params.userClient.database
      .from("reward_entitlements")
      .select("id, loyalty_account_id, reward_snapshot, status, unlocked_at, redeemed_at, expires_at")
      .eq("business_id", businessId)
      .eq("status", "AVAILABLE")
      .order("unlocked_at", { ascending: false }),
    params.userClient.database
      .from("customer_consents")
      .select("channel, purpose, consent_status, granted_at, revoked_at")
      .eq("business_id", businessId)
      .eq("customer_id", customerId),
  ]);

  const accounts = (accResp.data ?? []) as Array<Record<string, unknown>>;
  const accountIds = new Set(accounts.map((a) => String(a.id)));
  const entitlements = ((entResp.data ?? []) as Array<Record<string, unknown>>).filter(
    (e) => accountIds.has(String(e.loyalty_account_id))
  );

  return {
    customer: custResp.data as Record<string, unknown>,
    accounts,
    operations: (opsResp.data ?? []) as Array<Record<string, unknown>>,
    entitlements,
    consents: (consResp.data ?? []) as Array<Record<string, unknown>>,
  };
}

export async function resendCustomerCardLink(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  customerId: string;
  enrollmentSlug: string;
  programName: string;
  correlationId?: string;
}): Promise<{ accepted: boolean; providerId: string | null }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const customerId = uuidSchema.parse(params.customerId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  if (!isResendConfigured()) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message:
        "El envío de correo aún no está disponible. Revisa la configuración de correo e intenta de nuevo.",
      correlationId,
    });
  }

  const custResp = await params.adminClient.database
    .from("customers")
    .select("id, full_name, email, status")
    .eq("business_id", businessId)
    .eq("id", customerId)
    .maybeSingle();

  if (custResp.error || !custResp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Cliente no encontrado.",
      correlationId,
    });
  }

  const email = custResp.data.email as string | null;
  if (!email) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "Este cliente no tiene correo electrónico registrado.",
      correlationId,
    });
  }

  const cardUrl = `${getPulsoAppEnv().appUrl}/enroll/${encodeURIComponent(params.enrollmentSlug)}`;
  const config = getResendConfig();
  const recipientName = String(custResp.data.full_name);
  const sendRes = await sendEmailViaResend({
    config,
    to: email,
    subject: `Tu tarjeta digital: ${params.programName}`,
    html: buildPulsoEmailHtml({
      businessName: params.programName,
      recipientName,
      title: "Enlace de tu tarjeta digital",
      message: `Aquí tienes el enlace seguro para recuperar o guardar tu tarjeta digital:\n${cardUrl}`,
    }),
    text: `Hola ${recipientName}, accede a tu tarjeta digital (${params.programName}) en: ${cardUrl}`,
    idempotencyKey: `resend-card-${customerId}-${params.enrollmentSlug}-${correlationId}`,
  });

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: "customer.card_link_resent",
      resource_type: "customer",
      resource_id: customerId,
      correlation_id: correlationId,
      metadata: {
        provider: "resend",
        provider_reference: sendRes.providerReference,
        enrollment_slug: params.enrollmentSlug,
      },
    },
  ]);

  return { accepted: true, providerId: sendRes.providerReference };
}

export async function createManualCustomer(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = createManualCustomerSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const phoneE164 = normalizePhoneToE164(parsed.phone);
  const resp = await params.adminClient.database
    .from("customers")
    .insert([
      {
        business_id: parsed.businessId,
        full_name: parsed.fullName,
        email: parsed.email ?? null,
        phone: parsed.phone ?? null,
        phone_e164: phoneE164,
        birth_date: parsed.birthDate ?? null,
        status: "ACTIVE",
      },
    ])
    .select("*")
    .single();

  const created = unwrapSdkResponse<Record<string, unknown>>(
    resp,
    "No se pudo registrar el cliente.",
    correlationId
  );

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: parsed.businessId,
      actor_user_id: params.actorUserId,
      action: "customer.created_manual",
      resource_type: "customer",
      resource_id: String(created.id),
      correlation_id: correlationId,
      metadata: { has_email: Boolean(parsed.email), has_phone: Boolean(phoneE164) },
    },
  ]);

  return created;
}

export async function updateCustomerStatus(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  customerId: string;
  status: "ACTIVE" | "BLOCKED";
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const customerId = uuidSchema.parse(params.customerId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const resp = await params.adminClient.database
    .from("customers")
    .update({ status: params.status })
    .eq("business_id", businessId)
    .eq("id", customerId)
    .select("*")
    .single();

  if (resp.error || !resp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Cliente no encontrado en este negocio.",
      correlationId,
      cause: resp.error,
    });
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: `customer.status_${params.status.toLowerCase()}`,
      resource_type: "customer",
      resource_id: customerId,
      correlation_id: correlationId,
      metadata: { status: params.status },
    },
  ]);

  return resp.data as Record<string, unknown>;
}
