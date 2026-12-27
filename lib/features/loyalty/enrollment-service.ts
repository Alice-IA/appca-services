import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { generateOpaqueToken } from "@/lib/security/pin";
import type { LoyaltyAccountRecord } from "@/lib/types/domain";
import {
  customerEnrollmentSchema,
  normalizePhoneToE164,
} from "@/lib/validation/pulso-schemas";

export interface EnrollmentResult {
  customerId: string;
  loyaltyAccount: LoyaltyAccountRecord;
  qrCardToken: string;
  alreadyEnrolled: boolean;
}

/**
 * Public customer enrollment flow:
 * 1. Validates active program via enrollment_slug.
 * 2. Deduplicates customer by email_normalized or phone_e164 inside business_id.
 * 3. Creates or returns existing loyalty_account (idempotent).
 * 4. Generates cryptographically secure opaque QR token (stores only SHA-256 hash).
 * 5. Persists communication consents (operational vs. promotional).
 * 6. Emits `customer.enrolled` and `wallet.pass.requested` in outbox_events.
 */
export async function enrollCustomerInProgram(params: {
  adminClient: InsForgeClient;
  input: unknown;
  correlationId?: string;
}): Promise<EnrollmentResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = customerEnrollmentSchema.parse(params.input);

  const progResp = await params.adminClient.database
    .from("loyalty_programs")
    .select("id, business_id, name, type, status")
    .eq("enrollment_slug", parsed.enrollmentSlug)
    .maybeSingle();

  if (progResp.error || !progResp.data) {
    throw new PulsoBackendError({
      code: "NOT_FOUND",
      message: "Programa de fidelización no encontrado.",
      correlationId,
    });
  }

  if (progResp.data.status !== "ACTIVE") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message: "Este programa no está aceptando nuevas inscripciones en este momento.",
      correlationId,
    });
  }

  const businessId = String(progResp.data.business_id);
  const programId = String(progResp.data.id);
  const emailNormalized = parsed.email ? parsed.email.trim().toLowerCase() : null;
  const phoneE164 = normalizePhoneToE164(parsed.phone);

  // Deduplicate existing customer strictly by verified contact identifier (never by name)
  let customerId: string | null = null;
  if (emailNormalized) {
    const byEmail = await params.adminClient.database
      .from("customers")
      .select("id")
      .eq("business_id", businessId)
      .eq("email_normalized", emailNormalized)
      .neq("status", "DELETED")
      .maybeSingle();
    if (byEmail.data?.id) customerId = String(byEmail.data.id);
  }

  if (!customerId && phoneE164) {
    const byPhone = await params.adminClient.database
      .from("customers")
      .select("id")
      .eq("business_id", businessId)
      .eq("phone_e164", phoneE164)
      .neq("status", "DELETED")
      .maybeSingle();
    if (byPhone.data?.id) customerId = String(byPhone.data.id);
  }

  if (!customerId) {
    const custResp = await params.adminClient.database
      .from("customers")
      .insert([
        {
          business_id: businessId,
          full_name: parsed.fullName,
          email: emailNormalized,
          phone: parsed.phone ?? null,
          phone_e164: phoneE164,
          birth_date: parsed.birthDate ?? null,
          status: "ACTIVE",
        },
      ])
      .select("id")
      .single();

    const createdCust = unwrapSdkResponse<{ id: string }>(
      custResp,
      "No se pudo registrar el perfil del cliente.",
      correlationId
    );
    customerId = createdCust.id;
  }

  // Check if customer already has a loyalty_account for this program
  const existingAccResp = await params.adminClient.database
    .from("loyalty_accounts")
    .select("*")
    .eq("business_id", businessId)
    .eq("customer_id", customerId)
    .eq("program_id", programId)
    .maybeSingle();

  let account: LoyaltyAccountRecord;
  let alreadyEnrolled = false;

  if (existingAccResp.data) {
    account = existingAccResp.data as LoyaltyAccountRecord;
    alreadyEnrolled = true;
  } else {
    const accResp = await params.adminClient.database
      .from("loyalty_accounts")
      .insert([
        {
          business_id: businessId,
          customer_id: customerId,
          program_id: programId,
          status: "ACTIVE",
          balance: 0,
          lifetime_earned: 0,
          lifetime_redeemed: 0,
          balance_version: 0,
        },
      ])
      .select("*")
      .single();

    account = unwrapSdkResponse<LoyaltyAccountRecord>(
      accResp,
      "No se pudo crear la cuenta de fidelización.",
      correlationId
    );
  }

  // Generate fresh opaque QR token (only SHA-256 hash stored in DB)
  const { rawToken, tokenHash } = generateOpaqueToken();
  const tokenResp = await params.adminClient.database
    .from("loyalty_card_tokens")
    .insert([
      {
        business_id: businessId,
        loyalty_account_id: account.id,
        token_hash: tokenHash,
        status: "ACTIVE",
      },
    ]);

  if (tokenResp.error) {
    throw normalizeInsForgeError(
      tokenResp.error,
      "No se pudo emitir el identificador QR de la tarjeta.",
      correlationId
    );
  }

  // Record communication consents
  const nowIso = new Date().toISOString();
  const consentRows = [
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "EMAIL",
      purpose: "OPERATIONAL",
      consent_status: emailNormalized ? "GRANTED" : "REVOKED",
      granted_at: emailNormalized ? nowIso : null,
      revoked_at: emailNormalized ? null : nowIso,
      source: "enrollment_form",
    },
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "EMAIL",
      purpose: "PROMOTIONAL",
      consent_status:
        emailNormalized && parsed.consents.emailPromotional ? "GRANTED" : "REVOKED",
      granted_at: emailNormalized && parsed.consents.emailPromotional ? nowIso : null,
      revoked_at: emailNormalized && parsed.consents.emailPromotional ? null : nowIso,
      source: "enrollment_form",
    },
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "APPLE_WALLET",
      purpose: "OPERATIONAL",
      consent_status: parsed.consents.walletUpdates ? "GRANTED" : "REVOKED",
      granted_at: parsed.consents.walletUpdates ? nowIso : null,
      revoked_at: parsed.consents.walletUpdates ? null : nowIso,
      source: "enrollment_form",
    },
    {
      business_id: businessId,
      customer_id: customerId,
      channel: "GOOGLE_WALLET",
      purpose: "OPERATIONAL",
      consent_status: parsed.consents.walletUpdates ? "GRANTED" : "REVOKED",
      granted_at: parsed.consents.walletUpdates ? nowIso : null,
      revoked_at: parsed.consents.walletUpdates ? null : nowIso,
      source: "enrollment_form",
    },
  ];

  // Upsert consents safely
  await params.adminClient.database
    .from("customer_consents")
    .upsert(consentRows, { onConflict: "business_id,customer_id,channel,purpose" });

  // Emit outbox events for async Wallet issuance & welcome workflows
  if (!alreadyEnrolled) {
    await params.adminClient.database.from("outbox_events").insert([
      {
        business_id: businessId,
        event_type: "customer.enrolled",
        aggregate_type: "loyalty_account",
        aggregate_id: account.id,
        aggregate_version: 0,
        correlation_id: correlationId,
        payload: {
          customer_id: customerId,
          program_id: programId,
          loyalty_account_id: account.id,
        },
      },
      {
        business_id: businessId,
        event_type: "wallet.pass.requested",
        aggregate_type: "loyalty_account",
        aggregate_id: account.id,
        aggregate_version: 0,
        correlation_id: correlationId,
        payload: {
          customer_id: customerId,
          program_id: programId,
          loyalty_account_id: account.id,
        },
      },
    ]);
  }

  return {
    customerId,
    loyaltyAccount: account,
    qrCardToken: rawToken,
    alreadyEnrolled,
  };
}
