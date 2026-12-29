-- ============================================================================
-- Migration 0015: Persistent Welcome Bonus State & Atomic Enrollment RPC
-- Appca / Pulso — Eliminate Partial-Failure 0-Balance Accounts on Welcome Bonus
-- ============================================================================
-- Application order:
--   Apply strictly AFTER 0014_multiproduct_core_billing_rbac.sql
--   and BEFORE deploying the updated Appca Dashboard enrollment code.
--
-- Guarantees:
-- 1. Existing/legacy loyalty_accounts rows default to welcome_bonus_status =
--    'NOT_APPLICABLE' and welcome_bonus_amount = 0 (NEVER retroactively credited,
--    even when their legitimate balance is 0).
-- 2. New enrollments with a published welcome bonus (> 0) execute account creation,
--    rpc_loyalty_adjust (+welcome_bonus with deterministic idempotency key), and
--    transition to 'CREDITED' inside ONE single PostgreSQL transaction via
--    public.rpc_enroll_account_with_welcome_bonus.
-- 3. Even if an account is ever persisted in 'PENDING' state (e.g., mid-flight
--    interruption outside the atomic RPC), retries identify it strictly by
--    welcome_bonus_status = 'PENDING' (never by balance = 0) and reconcile via
--    the same deterministic idempotency key without double-crediting.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Persistent Welcome Bonus Lifecycle Enum
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type WHERE typname = 'welcome_bonus_status'
  ) THEN
    CREATE TYPE public.welcome_bonus_status AS ENUM (
      'NOT_APPLICABLE',
      'PENDING',
      'CREDITED'
    );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. Explicit Persistent Welcome Bonus State on loyalty_accounts
--    All pre-existing accounts default safely to 'NOT_APPLICABLE' (no backfill).
-- ----------------------------------------------------------------------------
ALTER TABLE public.loyalty_accounts
  ADD COLUMN IF NOT EXISTS welcome_bonus_status public.welcome_bonus_status
    NOT NULL DEFAULT 'NOT_APPLICABLE',
  ADD COLUMN IF NOT EXISTS welcome_bonus_amount BIGINT
    NOT NULL DEFAULT 0 CHECK (welcome_bonus_amount >= 0),
  ADD COLUMN IF NOT EXISTS welcome_bonus_program_version_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_loyalty_accounts_welcome_version'
      AND conrelid = 'public.loyalty_accounts'::regclass
  ) THEN
    ALTER TABLE public.loyalty_accounts
      ADD CONSTRAINT fk_loyalty_accounts_welcome_version
      FOREIGN KEY (business_id, welcome_bonus_program_version_id)
      REFERENCES public.loyalty_program_versions (business_id, id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_pending_welcome_bonus
  ON public.loyalty_accounts (business_id, id)
  WHERE welcome_bonus_status = 'PENDING';

-- ----------------------------------------------------------------------------
-- 3. Atomic Single-Transaction Enrollment + Welcome Bonus RPC
--    Strictly backend/service_role execution only (REVOKE ALL FROM PUBLIC).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_enroll_account_with_welcome_bonus(
  p_business_id UUID,
  p_customer_id UUID,
  p_program_id UUID,
  p_branch_id UUID DEFAULT NULL,
  p_employee_id UUID DEFAULT NULL,
  p_program_version_id UUID DEFAULT NULL,
  p_welcome_bonus BIGINT DEFAULT 0,
  p_reason TEXT DEFAULT 'Bono de bienvenida por inscripción',
  p_request_fingerprint TEXT DEFAULT NULL,
  p_correlation_id UUID DEFAULT gen_random_uuid()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account public.loyalty_accounts%ROWTYPE;
  v_created BOOLEAN := false;
  v_welcome_bonus_applied BOOLEAN := false;
  v_pending_amount BIGINT := 0;
  v_idempotency_key TEXT;
  v_fingerprint TEXT;
  v_effective_reason TEXT;
  v_adjust_result JSONB;
BEGIN
  IF p_welcome_bonus IS NULL OR p_welcome_bonus < 0 THEN
    RAISE EXCEPTION 'El bono de bienvenida debe ser un entero mayor o igual a cero.'
      USING ERRCODE = '22023';
  END IF;

  -- Step 1: Atomically create the loyalty_account or lock the existing row FOR UPDATE
  INSERT INTO public.loyalty_accounts (
    business_id,
    customer_id,
    program_id,
    status,
    balance,
    lifetime_earned,
    lifetime_redeemed,
    balance_version,
    welcome_bonus_status,
    welcome_bonus_amount,
    welcome_bonus_program_version_id
  ) VALUES (
    p_business_id,
    p_customer_id,
    p_program_id,
    'ACTIVE',
    0,
    0,
    0,
    0,
    CASE
      WHEN p_welcome_bonus > 0 THEN 'PENDING'::public.welcome_bonus_status
      ELSE 'NOT_APPLICABLE'::public.welcome_bonus_status
    END,
    p_welcome_bonus,
    CASE
      WHEN p_welcome_bonus > 0 THEN p_program_version_id
      ELSE NULL
    END
  )
  ON CONFLICT (business_id, customer_id, program_id) DO NOTHING
  RETURNING * INTO v_account;

  IF FOUND THEN
    v_created := true;
  ELSE
    v_created := false;
    SELECT * INTO v_account
    FROM public.loyalty_accounts
    WHERE business_id = p_business_id
      AND customer_id = p_customer_id
      AND program_id = p_program_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'No se pudo recuperar la cuenta de fidelización.'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- Step 2: Credit welcome bonus ONLY when welcome_bonus_status = 'PENDING'.
  -- NEVER inspect balance = 0 (legacy/existing accounts have 'NOT_APPLICABLE'
  -- and are NEVER retroactively credited).
  IF v_account.welcome_bonus_status = 'PENDING'
     AND v_account.welcome_bonus_amount > 0 THEN
    IF p_branch_id IS NULL OR p_employee_id IS NULL THEN
      RAISE EXCEPTION 'Se requieren sucursal y operador de sistema para acreditar el bono de bienvenida.'
        USING ERRCODE = '22023';
    END IF;

    v_pending_amount := v_account.welcome_bonus_amount;
    v_idempotency_key := 'welcome-bonus:' || v_account.id::TEXT;
    v_effective_reason := COALESCE(
      NULLIF(trim(COALESCE(p_reason, '')), ''),
      'Bono de bienvenida por inscripción'
    );
    v_fingerprint := COALESCE(
      NULLIF(trim(COALESCE(p_request_fingerprint, '')), ''),
      encode(
        digest(
          'welcome-bonus:' || p_business_id::TEXT || ':' || v_account.id::TEXT
            || ':' || p_program_id::TEXT || ':'
            || COALESCE(v_account.welcome_bonus_program_version_id::TEXT, '')
            || ':' || v_pending_amount::TEXT,
          'sha256'
        ),
        'hex'
      )
    );

    -- Executes inside the EXACT SAME transaction as the loyalty_accounts INSERT.
    -- If rpc_loyalty_adjust fails, PostgreSQL rolls back the entire transaction.
    v_adjust_result := public.rpc_loyalty_adjust(
      p_business_id,
      NULL,
      p_branch_id,
      p_employee_id,
      v_account.id,
      v_pending_amount,
      v_effective_reason,
      v_idempotency_key,
      v_fingerprint,
      COALESCE(p_correlation_id, gen_random_uuid())
    );

    UPDATE public.loyalty_accounts
    SET welcome_bonus_status = 'CREDITED'::public.welcome_bonus_status
    WHERE business_id = p_business_id
      AND id = v_account.id
    RETURNING * INTO v_account;

    v_welcome_bonus_applied := NOT COALESCE(
      (v_adjust_result ->> 'idempotentReplay')::BOOLEAN,
      false
    );
  END IF;

  RETURN jsonb_build_object(
    'alreadyEnrolled', NOT v_created,
    'welcomeBonusApplied', v_welcome_bonus_applied,
    'account', to_jsonb(v_account)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_enroll_account_with_welcome_bonus(
  UUID, UUID, UUID, UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID
) FROM PUBLIC;

COMMIT;
