import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
  unwrapSdkResponse,
} from "@/lib/insforge/errors";
import { generateOpaqueToken } from "@/lib/security/pin";
import type { LoyaltyAccountRecord, LoyaltyProgramType } from "@/lib/types/domain";
import {
  customerEnrollmentSchema,
  normalizePhoneToE164,
} from "@/lib/validation/pulso-schemas";
import {
  computeOperationFingerprint,
  resolvePublishedWelcomeBonus,
} from "./rules-calculator";
import { signWalletPromotionalConsentToken } from "./wallet-promotional-consent";

export interface EnrollmentResult {
  customerId: string;
  loyaltyAccount: LoyaltyAccountRecord;
  qrCardToken: string;
  alreadyEnrolled: boolean;
  walletPromotionalConsentToken: string | null;
}

const WELCOME_BONUS_SYSTEM_USERNAME = "appca_welcome_system";
const WELCOME_BONUS_SYSTEM_FULL_NAME = "Bono automático Appca";
const WELCOME_BONUS_REASON = "Bono de bienvenida por inscripción";

/**
 * In-process per-(business, program, contact) mutex serializing concurrent enrollments
 * for the same customer so simultaneous taps/devices never race on creation or welcome bonus.
 */
const enrollmentQueues = new Map<string, Promise<unknown>>();

function runSerializedByEnrollmentKey<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = enrollmentQueues.get(key) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  const tracked = next
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (enrollmentQueues.get(key) === tracked) {
        enrollmentQueues.delete(key);
      }
    });
  enrollmentQueues.set(key, tracked);
  return next;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; statusCode?: unknown };
  if (String(e.code ?? "") === "23505" || e.statusCode === 409) return true;
  const msg = String(e.message ?? "").toLowerCase();
  return msg.includes("duplicate key") || msg.includes("unique constraint");
}

function isMissingRpcError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = String(e.code ?? "");
  if (code === "PGRST202" || code === "42883") return true;
  const msg = String(e.message ?? "").toLowerCase();
  return (
    msg.includes("could not find the function") ||
    msg.includes("function public.rpc_enroll_account_with_welcome_bonus") ||
    msg.includes("unexpected rpc")
  );
}

export function buildWelcomeBonusIdempotencyKey(loyaltyAccountId: string): string {
  return `welcome-bonus:${loyaltyAccountId}`;
}

async function resolveWelcomeBonusBranchId(params: {
  adminClient: InsForgeClient;
  businessId: string;
  programId: string;
}): Promise<string | null> {
  const linked = await params.adminClient.database
    .from("loyalty_program_branches")
    .select("branch_id")
    .eq("business_id", params.businessId)
    .eq("program_id", params.programId)
    .limit(1)
    .maybeSingle();

  if (linked.data?.branch_id) {
    return String(linked.data.branch_id);
  }

  const fallback = await params.adminClient.database
    .from("branches")
    .select("id")
    .eq("business_id", params.businessId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  return fallback.data?.id ? String(fallback.data.id) : null;
}

async function resolveWelcomeBonusSystemEmployeeId(params: {
  adminClient: InsForgeClient;
  businessId: string;
  correlationId: string;
}): Promise<string> {
  const readExisting = async (): Promise<string | null> => {
    const resp = await params.adminClient.database
      .from("employees")
      .select("id")
      .eq("business_id", params.businessId)
      .eq("username", WELCOME_BONUS_SYSTEM_USERNAME)
      .maybeSingle();

    if (resp.error) {
      throw normalizeInsForgeError(
        resp.error,
        "No fue posible preparar el registro del bono de bienvenida.",
        params.correlationId
      );
    }
    return resp.data?.id ? String(resp.data.id) : null;
  };

  const existingId = await readExisting();
  if (existingId) return existingId;

  const insertResp = await params.adminClient.database
    .from("employees")
    .insert([
      {
        business_id: params.businessId,
        full_name: WELCOME_BONUS_SYSTEM_FULL_NAME,
        username: WELCOME_BONUS_SYSTEM_USERNAME,
        status: "ARCHIVED",
        deactivated_at: new Date().toISOString(),
      },
    ])
    .select("id")
    .single();

  if (insertResp.error) {
    if (isUniqueConstraintError(insertResp.error)) {
      const racedId = await readExisting();
      if (racedId) return racedId;
    }
    throw normalizeInsForgeError(
      insertResp.error,
      "No fue posible preparar el registro del bono de bienvenida.",
      params.correlationId
    );
  }

  if (!insertResp.data?.id) {
    throw new PulsoBackendError({
      code: "INTERNAL_ERROR",
      message: "No fue posible preparar el registro del bono de bienvenida.",
      correlationId: params.correlationId,
    });
  }

  return String(insertResp.data.id);
}

async function reloadLoyaltyAccount(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  correlationId: string;
}): Promise<LoyaltyAccountRecord> {
  const resp = await params.adminClient.database
    .from("loyalty_accounts")
    .select("*")
    .eq("business_id", params.businessId)
    .eq("id", params.loyaltyAccountId)
    .single();

  return unwrapSdkResponse<LoyaltyAccountRecord>(
    resp,
    "No fue posible consultar el saldo actualizado de la cuenta.",
    params.correlationId
  );
}

async function applyWelcomeBonusOnce(params: {
  adminClient: InsForgeClient;
  businessId: string;
  programId: string;
  programVersionId: string;
  branchId: string;
  employeeId: string;
  account: LoyaltyAccountRecord;
  welcomeBonus: number;
  correlationId: string;
}): Promise<LoyaltyAccountRecord> {
  const idempotencyKey = buildWelcomeBonusIdempotencyKey(params.account.id);
  const fingerprint = computeOperationFingerprint({
    action: "welcome_bonus",
    businessId: params.businessId,
    loyaltyAccountId: params.account.id,
    programId: params.programId,
    programVersionId: params.programVersionId,
    deltaAmount: params.welcomeBonus,
  });

  const rpcResp = await params.adminClient.database.rpc("rpc_loyalty_adjust", {
    p_business_id: params.businessId,
    p_actor_user_id: null,
    p_branch_id: params.branchId,
    p_employee_id: params.employeeId,
    p_loyalty_account_id: params.account.id,
    p_delta_amount: params.welcomeBonus,
    p_reason: WELCOME_BONUS_REASON,
    p_idempotency_key: idempotencyKey,
    p_request_fingerprint: fingerprint,
    p_correlation_id: params.correlationId,
  });

  if (rpcResp.error) {
    // Concurrent cross-instance race on uq_commercial_operations_idempotency -> reload committed balance
    if (isUniqueConstraintError(rpcResp.error)) {
      return reloadLoyaltyAccount({
        adminClient: params.adminClient,
        businessId: params.businessId,
        loyaltyAccountId: params.account.id,
        correlationId: params.correlationId,
      });
    }
    throw normalizeInsForgeError(
      rpcResp.error,
      "No fue posible acreditar el bono de bienvenida.",
      params.correlationId
    );
  }

  const payload = rpcResp.data as
    | { idempotentReplay?: boolean; account?: LoyaltyAccountRecord }
    | null;

  if (!payload || payload.idempotentReplay || !payload.account) {
    return reloadLoyaltyAccount({
      adminClient: params.adminClient,
      businessId: params.businessId,
      loyaltyAccountId: params.account.id,
      correlationId: params.correlationId,
    });
  }

  return payload.account;
}

async function markWelcomeBonusCredited(params: {
  adminClient: InsForgeClient;
  businessId: string;
  loyaltyAccountId: string;
  correlationId: string;
}): Promise<LoyaltyAccountRecord> {
  const resp = await params.adminClient.database
    .from("loyalty_accounts")
    .update({ welcome_bonus_status: "CREDITED" })
    .eq("business_id", params.businessId)
    .eq("id", params.loyaltyAccountId)
    .select("*")
    .single();

  return unwrapSdkResponse<LoyaltyAccountRecord>(
    resp,
    "No fue posible confirmar el estado del bono de bienvenida.",
    params.correlationId
  );
}

async function completePendingWelcomeBonus(params: {
  adminClient: InsForgeClient;
  businessId: string;
  programId: string;
  branchId: string;
  employeeId: string;
  fallbackProgramVersionId: string;
  account: LoyaltyAccountRecord;
  correlationId: string;
}): Promise<LoyaltyAccountRecord> {
  if (params.account.welcome_bonus_status !== "PENDING") {
    return params.account;
  }

  const pendingAmount = Number(params.account.welcome_bonus_amount ?? 0);
  if (!Number.isFinite(pendingAmount) || pendingAmount <= 0) {
    return params.account;
  }

  const programVersionId =
    params.account.welcome_bonus_program_version_id ||
    params.fallbackProgramVersionId;

  const adjusted = await applyWelcomeBonusOnce({
    adminClient: params.adminClient,
    businessId: params.businessId,
    programId: params.programId,
    programVersionId,
    branchId: params.branchId,
    employeeId: params.employeeId,
    account: params.account,
    welcomeBonus: pendingAmount,
    correlationId: params.correlationId,
  });

  return markWelcomeBonusCredited({
    adminClient: params.adminClient,
    businessId: params.businessId,
    loyaltyAccountId: adjusted.id,
    correlationId: params.correlationId,
  });
}

async function tryAtomicEnrollWithWelcomeBonusRpc(params: {
  adminClient: InsForgeClient;
  businessId: string;
  customerId: string;
  programId: string;
  branchId: string | null;
  employeeId: string | null;
  programVersionId: string | null;
  welcomeBonus: number;
  correlationId: string;
}): Promise<
  | {
      usedRpc: true;
      alreadyEnrolled: boolean;
      welcomeBonusApplied: boolean;
      account: LoyaltyAccountRecord;
    }
  | { usedRpc: false }
> {
  let rpcResp: { data: unknown; error: unknown };
  try {
    rpcResp = await params.adminClient.database.rpc(
      "rpc_enroll_account_with_welcome_bonus",
      {
        p_business_id: params.businessId,
        p_customer_id: params.customerId,
        p_program_id: params.programId,
        p_branch_id: params.branchId,
        p_employee_id: params.employeeId,
        p_program_version_id: params.programVersionId,
        p_welcome_bonus: params.welcomeBonus,
        p_reason: WELCOME_BONUS_REASON,
        p_request_fingerprint: null,
        p_correlation_id: params.correlationId,
      }
    );
  } catch (err) {
    if (isMissingRpcError(err)) {
      return { usedRpc: false };
    }
    throw normalizeInsForgeError(
      err,
      "No fue posible completar el alta y el bono de bienvenida.",
      params.correlationId
    );
  }

  if (rpcResp.error) {
    if (isMissingRpcError(rpcResp.error)) {
      return { usedRpc: false };
    }
    throw normalizeInsForgeError(
      rpcResp.error,
      "No fue posible completar el alta y el bono de bienvenida.",
      params.correlationId
    );
  }

  const payload = rpcResp.data as {
    alreadyEnrolled?: boolean;
    welcomeBonusApplied?: boolean;
    account?: LoyaltyAccountRecord;
  } | null;

  if (!payload?.account) {
    throw new PulsoBackendError({
      code: "INTERNAL_ERROR",
      message: "La transacción de inscripción no devolvió la cuenta creada.",
      correlationId: params.correlationId,
    });
  }

  return {
    usedRpc: true,
    alreadyEnrolled: Boolean(payload.alreadyEnrolled),
    welcomeBonusApplied: Boolean(payload.welcomeBonusApplied),
    account: payload.account,
  };
}

/**
 * Public customer enrollment flow:
 * 1. Validates active program via enrollment_slug.
 * 2. Deduplicates customer by email_normalized or phone_e164 inside business_id.
 * 3. Creates the loyalty_account and credits the published welcome bonus (if > 0)
 *    in ONE PostgreSQL transaction via `rpc_enroll_account_with_welcome_bonus`
 *    (migration 0015), or via persistent `welcome_bonus_status = 'PENDING'` state
 *    with deterministic idempotency key `welcome-bonus:<accountId>` so retries
 *    complete pending bonuses without ever using `balance = 0` or backfilling legacy accounts.
 * 4. Refuses to mint QR tokens or emit `wallet.pass.requested` while a bonus is `PENDING`
 *    so the first Wallet pass is never issued with a provisional balance.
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
  const programType = progResp.data.type as LoyaltyProgramType;
  const emailNormalized = parsed.email ? parsed.email.trim().toLowerCase() : null;
  const phoneE164 = normalizePhoneToE164(parsed.phone);
  const contactKey = emailNormalized
    ? `email:${emailNormalized}`
    : `phone:${phoneE164 ?? "unknown"}`;

  return runSerializedByEnrollmentKey(
    `${businessId}:${programId}:${contactKey}`,
    async () => {
      const lookupCustomer = async (): Promise<string | null> => {
        if (emailNormalized) {
          const byEmail = await params.adminClient.database
            .from("customers")
            .select("id")
            .eq("business_id", businessId)
            .eq("email_normalized", emailNormalized)
            .neq("status", "DELETED")
            .maybeSingle();
          if (byEmail.data?.id) return String(byEmail.data.id);
        }

        if (phoneE164) {
          const byPhone = await params.adminClient.database
            .from("customers")
            .select("id")
            .eq("business_id", businessId)
            .eq("phone_e164", phoneE164)
            .neq("status", "DELETED")
            .maybeSingle();
          if (byPhone.data?.id) return String(byPhone.data.id);
        }

        return null;
      };

      // Deduplicate existing customer strictly by verified contact identifier (never by name)
      let customerId = await lookupCustomer();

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

        if (custResp.error && isUniqueConstraintError(custResp.error)) {
          customerId = await lookupCustomer();
          if (!customerId) {
            throw normalizeInsForgeError(
              custResp.error,
              "No se pudo registrar el perfil del cliente.",
              correlationId
            );
          }
        } else {
          const createdCust = unwrapSdkResponse<{ id: string }>(
            custResp,
            "No se pudo registrar el perfil del cliente.",
            correlationId
          );
          customerId = createdCust.id;
        }
      }

      // Check if customer already has a loyalty_account for this program
      const existingAccResp = await params.adminClient.database
        .from("loyalty_accounts")
        .select("*")
        .eq("business_id", businessId)
        .eq("customer_id", customerId)
        .eq("program_id", programId)
        .maybeSingle();

      if (existingAccResp.error) {
        throw normalizeInsForgeError(
          existingAccResp.error,
          "No se pudo consultar la cuenta de fidelización.",
          correlationId
        );
      }

      const loadActiveVersion = async () => {
        const versionResp = await params.adminClient.database
          .from("loyalty_program_versions")
          .select("id, version, rules")
          .eq("business_id", businessId)
          .eq("program_id", programId)
          .is("effective_until", null)
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle();

        return (versionResp.data as
          | { id?: string; version?: number; rules?: Record<string, unknown> }
          | null) ?? null;
      };

      const prepareBonusContext = async (programVersionId: string) => {
        const branchId = await resolveWelcomeBonusBranchId({
          adminClient: params.adminClient,
          businessId,
          programId,
        });
        if (!branchId) {
          throw new PulsoBackendError({
            code: "INTERNAL_ERROR",
            message: "El programa no tiene una sucursal activa para acreditar el bono.",
            correlationId,
          });
        }

        const employeeId = await resolveWelcomeBonusSystemEmployeeId({
          adminClient: params.adminClient,
          businessId,
          correlationId,
        });

        return {
          programVersionId,
          branchId,
          employeeId,
        };
      };

      let account: LoyaltyAccountRecord;
      let alreadyEnrolled = false;

      if (existingAccResp.data) {
        const existingAccount = existingAccResp.data as LoyaltyAccountRecord;

        // Strictly check explicit persistent state (`welcome_bonus_status === 'PENDING'`),
        // NEVER `balance === 0`. Legacy/pre-existing accounts default to 'NOT_APPLICABLE'
        // and are NEVER retroactively credited.
        if (
          existingAccount.welcome_bonus_status === "PENDING" &&
          Number(existingAccount.welcome_bonus_amount ?? 0) > 0
        ) {
          const frozenVersionId =
            existingAccount.welcome_bonus_program_version_id ||
            (await loadActiveVersion())?.id;
          if (!frozenVersionId) {
            throw new PulsoBackendError({
              code: "INTERNAL_ERROR",
              message: "El programa no cuenta con una versión de reglas vigente.",
              correlationId,
            });
          }

          const bonusContext = await prepareBonusContext(String(frozenVersionId));
          const pendingAmount = Number(existingAccount.welcome_bonus_amount ?? 0);

          const atomicRetry = await tryAtomicEnrollWithWelcomeBonusRpc({
            adminClient: params.adminClient,
            businessId,
            customerId,
            programId,
            branchId: bonusContext.branchId,
            employeeId: bonusContext.employeeId,
            programVersionId: bonusContext.programVersionId,
            welcomeBonus: pendingAmount,
            correlationId,
          });

          if (atomicRetry.usedRpc) {
            account = atomicRetry.account;
          } else {
            account = await completePendingWelcomeBonus({
              adminClient: params.adminClient,
              businessId,
              programId,
              branchId: bonusContext.branchId,
              employeeId: bonusContext.employeeId,
              fallbackProgramVersionId: bonusContext.programVersionId,
              account: existingAccount,
              correlationId,
            });
          }
          // Prior attempt failed before completing enrollment & emitting QR/Wallet events
          alreadyEnrolled = false;
        } else {
          // Existing completed/legacy account: never adjust or backfill balance
          account = existingAccount;
          alreadyEnrolled = true;
        }
      } else {
        // Inspect active published rules before creating the account
        const activeVersion = await loadActiveVersion();
        const welcomeBonus = resolvePublishedWelcomeBonus(
          programType,
          activeVersion?.rules
        );

        let bonusContext: {
          programVersionId: string;
          branchId: string;
          employeeId: string;
        } | null = null;

        if (welcomeBonus > 0) {
          if (!activeVersion?.id) {
            throw new PulsoBackendError({
              code: "INTERNAL_ERROR",
              message: "El programa no cuenta con una versión de reglas vigente.",
              correlationId,
            });
          }
          bonusContext = await prepareBonusContext(String(activeVersion.id));
        }

        // Preferred path: single PostgreSQL transaction (migration 0015)
        const atomicResult = await tryAtomicEnrollWithWelcomeBonusRpc({
          adminClient: params.adminClient,
          businessId,
          customerId,
          programId,
          branchId: bonusContext?.branchId ?? null,
          employeeId: bonusContext?.employeeId ?? null,
          programVersionId: bonusContext?.programVersionId ?? null,
          welcomeBonus,
          correlationId,
        });

        if (atomicResult.usedRpc) {
          account = atomicResult.account;
          alreadyEnrolled =
            atomicResult.alreadyEnrolled && !atomicResult.welcomeBonusApplied;
        } else {
          // Persistent-state fallback path: persist explicit PENDING state before crediting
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
                welcome_bonus_status: welcomeBonus > 0 ? "PENDING" : "NOT_APPLICABLE",
                welcome_bonus_amount: welcomeBonus > 0 ? welcomeBonus : 0,
                welcome_bonus_program_version_id:
                  welcomeBonus > 0 ? bonusContext?.programVersionId ?? null : null,
              },
            ])
            .select("*")
            .single();

          if (accResp.error && isUniqueConstraintError(accResp.error)) {
            const racedAccResp = await params.adminClient.database
              .from("loyalty_accounts")
              .select("*")
              .eq("business_id", businessId)
              .eq("customer_id", customerId)
              .eq("program_id", programId)
              .single();

            account = unwrapSdkResponse<LoyaltyAccountRecord>(
              racedAccResp,
              "No se pudo recuperar la cuenta de fidelización.",
              correlationId
            );
            alreadyEnrolled = true;
          } else {
            account = unwrapSdkResponse<LoyaltyAccountRecord>(
              accResp,
              "No se pudo crear la cuenta de fidelización.",
              correlationId
            );
          }

          // Credit ONLY when the account's explicit persistent state is PENDING.
          // If this fails, we throw BEFORE minting QR tokens or emitting wallet.pass.requested,
          // leaving welcome_bonus_status='PENDING' so retries reconcile without duplicating.
          if (
            account.welcome_bonus_status === "PENDING" &&
            Number(account.welcome_bonus_amount ?? 0) > 0
          ) {
            const effectiveVersionId =
              account.welcome_bonus_program_version_id ||
              bonusContext?.programVersionId;
            if (!effectiveVersionId) {
              throw new PulsoBackendError({
                code: "INTERNAL_ERROR",
                message: "El programa no cuenta con una versión de reglas vigente.",
                correlationId,
              });
            }
            const effectiveContext =
              bonusContext ?? (await prepareBonusContext(String(effectiveVersionId)));

            account = await completePendingWelcomeBonus({
              adminClient: params.adminClient,
              businessId,
              programId,
              branchId: effectiveContext.branchId,
              employeeId: effectiveContext.employeeId,
              fallbackProgramVersionId: effectiveContext.programVersionId,
              account,
              correlationId,
            });
          }
        }
      }

      // Hard invariant: never mint a QR card token or request a Wallet pass while a welcome bonus is pending
      if (account.welcome_bonus_status === "PENDING") {
        throw new PulsoBackendError({
          code: "CONFLICT",
          status: 409,
          message:
            "Tu bono de bienvenida aún se está acreditando. Intenta de nuevo en unos segundos.",
          correlationId,
        });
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

      // Record operational communication consents only.
      // - Balance/reward operational Wallet updates are preserved (GRANTED by default).
      // - Email promotional consent is NEVER enabled during enrollment.
      // - Wallet PROMOTIONAL consent is NEVER granted here before the customer selects
      //   Apple Wallet or Google Wallet; when opted in, a signed token bound to this
      //   enrollment & QR token allows `POST /api/wallet/issue` to record PROMOTIONAL
      //   strictly for the platform the customer chooses when issuing their pass.
      // - Prior permissions (operational or legacy email) are NEVER converted into
      //   Wallet PROMOTIONAL consent.
      const nowIso = new Date().toISOString();
      const walletOperationalGranted = parsed.consents.walletUpdates ?? true;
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
          channel: "APPLE_WALLET",
          purpose: "OPERATIONAL",
          consent_status: walletOperationalGranted ? "GRANTED" : "REVOKED",
          granted_at: walletOperationalGranted ? nowIso : null,
          revoked_at: walletOperationalGranted ? null : nowIso,
          source: "enrollment_form",
        },
        {
          business_id: businessId,
          customer_id: customerId,
          channel: "GOOGLE_WALLET",
          purpose: "OPERATIONAL",
          consent_status: walletOperationalGranted ? "GRANTED" : "REVOKED",
          granted_at: walletOperationalGranted ? nowIso : null,
          revoked_at: walletOperationalGranted ? null : nowIso,
          source: "enrollment_form",
        },
      ];

      // Upsert operational consents safely
      await params.adminClient.database
        .from("customer_consents")
        .upsert(consentRows, { onConflict: "business_id,customer_id,channel,purpose" });

      const walletPromotionalConsentToken = parsed.consents.walletPromotional
        ? signWalletPromotionalConsentToken({
            businessId,
            customerId,
            loyaltyAccountId: account.id,
            qrCardTokenHash: tokenHash,
          })
        : null;

      // Emit outbox events for async Wallet issuance & welcome workflows
      if (!alreadyEnrolled) {
        const currentVersion = Number(account.balance_version ?? 0);
        await params.adminClient.database.from("outbox_events").insert([
          {
            business_id: businessId,
            event_type: "customer.enrolled",
            aggregate_type: "loyalty_account",
            aggregate_id: account.id,
            aggregate_version: currentVersion,
            correlation_id: correlationId,
            payload: {
              customer_id: customerId,
              program_id: programId,
              loyalty_account_id: account.id,
              initial_balance: Number(account.balance ?? 0),
            },
          },
          {
            business_id: businessId,
            event_type: "wallet.pass.requested",
            aggregate_type: "loyalty_account",
            aggregate_id: account.id,
            aggregate_version: currentVersion,
            correlation_id: correlationId,
            payload: {
              customer_id: customerId,
              program_id: programId,
              loyalty_account_id: account.id,
              balance: Number(account.balance ?? 0),
              balance_version: currentVersion,
            },
          },
        ]);
      }

      return {
        customerId,
        loyaltyAccount: account,
        qrCardToken: rawToken,
        alreadyEnrolled,
        walletPromotionalConsentToken,
      };
    }
  );
}
