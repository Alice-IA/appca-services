-- ============================================================================
-- Migration 0016: Additive Dedicated Apple Wallet APNs Push Queue
-- ============================================================================
-- Zero-downtime & rollback-safe design:
--   - 100% ADDITIVE: does NOT alter, drop, or replace `public.outbox_events`
--     columns, nor any existing outbox RPCs (`rpc_claim_outbox_events`,
--     `rpc_complete_outbox_event`, `rpc_fail_outbox_event`,
--     `rpc_requeue_failed_outbox_event`), nor any loyalty engine RPCs.
--   - Google Wallet, campaigns, notifications, and legacy Dashboard code continue
--     operating identically before, during, and after rollout or code rollback.
--   - Enqueues an `apple_wallet_push_jobs` row in the EXACT same PostgreSQL
--     transaction that commits a confirmed balance movement (`loyalty.balance.updated`).
--   - Apply AFTER `0015_welcome_bonus_atomic_enrollment.sql` with a verified backup.
-- ============================================================================

BEGIN;

-- 1. Additive per-device APNs acceptance tracking on `wallet_device_registrations`
--    (safe defaults so previous Dashboard/PassKit code works untouched on rollout & rollback)
ALTER TABLE public.wallet_device_registrations
  ADD COLUMN IF NOT EXISTS last_apns_accepted_version BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public.wallet_device_registrations
  ADD COLUMN IF NOT EXISTS last_apns_accepted_at TIMESTAMPTZ;

-- 2. Dedicated Apple Wallet APNs push queue table (completely separate from `outbox_events`)
CREATE TABLE IF NOT EXISTS public.apple_wallet_push_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  loyalty_account_id UUID NOT NULL REFERENCES public.loyalty_accounts(id) ON DELETE CASCADE,
  source_outbox_event_id UUID UNIQUE REFERENCES public.outbox_events(id) ON DELETE SET NULL,
  balance_version BIGINT NOT NULL DEFAULT 0,
  correlation_id UUID NOT NULL DEFAULT gen_random_uuid(),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 8,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  lease_token UUID,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_apple_wallet_push_jobs_claimable
  ON public.apple_wallet_push_jobs (status, next_attempt_at, created_at)
  WHERE status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_apple_wallet_push_jobs_account
  ON public.apple_wallet_push_jobs (business_id, loyalty_account_id, balance_version DESC);

ALTER TABLE public.apple_wallet_push_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.apple_wallet_push_jobs FROM PUBLIC;
REVOKE ALL ON TABLE public.apple_wallet_push_jobs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.apple_wallet_push_jobs TO project_admin;

-- 3. Transactional enqueue trigger: runs inside the exact same DB transaction
--    as `rpc_loyalty_earn`, `rpc_loyalty_redeem`, `rpc_loyalty_adjust`, and `rpc_loyalty_reverse`
--    without modifying any existing loyalty or outbox RPCs.
CREATE OR REPLACE FUNCTION public.trg_enqueue_apple_wallet_push_job()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  IF NEW.event_type = 'loyalty.balance.updated'
     AND NEW.aggregate_type = 'loyalty_account'
     AND NEW.aggregate_id IS NOT NULL THEN
    INSERT INTO public.apple_wallet_push_jobs (
      business_id,
      loyalty_account_id,
      source_outbox_event_id,
      balance_version,
      correlation_id
    ) VALUES (
      NEW.business_id,
      NEW.aggregate_id,
      NEW.id,
      COALESCE(NEW.aggregate_version, 0),
      COALESCE(NEW.correlation_id, gen_random_uuid())
    )
    ON CONFLICT (source_outbox_event_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_outbox_enqueue_apple_wallet_push ON public.outbox_events;
CREATE TRIGGER trg_outbox_enqueue_apple_wallet_push
  AFTER INSERT ON public.outbox_events
  FOR EACH ROW
  WHEN (NEW.event_type = 'loyalty.balance.updated')
  EXECUTE FUNCTION public.trg_enqueue_apple_wallet_push_job();

-- 4. Dedicated fenced RPCs exclusively for `public.apple_wallet_push_jobs`
CREATE OR REPLACE FUNCTION public.rpc_claim_apple_wallet_push_jobs(
  p_batch_size integer DEFAULT 25,
  p_lock_seconds integer DEFAULT 120,
  p_lease_token uuid DEFAULT gen_random_uuid()
)
RETURNS SETOF public.apple_wallet_push_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit INT := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100));
  v_lock INT := GREATEST(15, LEAST(COALESCE(p_lock_seconds, 120), 900));
  v_lease UUID := COALESCE(p_lease_token, gen_random_uuid());
BEGIN
  RETURN QUERY
  WITH claimable AS (
    SELECT j.id
    FROM public.apple_wallet_push_jobs j
    WHERE (
      j.status = 'PENDING'
      AND j.next_attempt_at <= now()
    ) OR (
      j.status = 'PROCESSING'
      AND j.locked_until IS NOT NULL
      AND j.locked_until <= now()
    )
    ORDER BY j.next_attempt_at ASC, j.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.apple_wallet_push_jobs j
  SET
    status = 'PROCESSING',
    attempts = j.attempts + 1,
    locked_until = now() + make_interval(secs => v_lock),
    lease_token = v_lease
  FROM claimable c
  WHERE j.id = c.id
  RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_renew_apple_wallet_push_lease(
  p_job_id uuid,
  p_lease_token uuid,
  p_lock_seconds integer DEFAULT 120
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_lock INT := GREATEST(15, LEAST(COALESCE(p_lock_seconds, 120), 900));
  v_locked_until TIMESTAMPTZ;
BEGIN
  IF p_lease_token IS NULL THEN
    RETURN jsonb_build_object('renewed', false, 'reason', 'LEASE_TOKEN_REQUIRED');
  END IF;

  UPDATE public.apple_wallet_push_jobs
  SET locked_until = now() + make_interval(secs => v_lock)
  WHERE id = p_job_id
    AND status = 'PROCESSING'
    AND lease_token = p_lease_token
    AND locked_until IS NOT NULL
    AND locked_until > now()
  RETURNING locked_until INTO v_locked_until;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('renewed', false, 'reason', 'LEASE_LOST');
  END IF;

  RETURN jsonb_build_object(
    'renewed', true,
    'jobId', p_job_id,
    'lockedUntil', v_locked_until
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_complete_apple_wallet_push_job(
  p_job_id uuid,
  p_lease_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_lease_token IS NULL THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'LEASE_TOKEN_REQUIRED');
  END IF;

  UPDATE public.apple_wallet_push_jobs
  SET
    status = 'COMPLETED',
    locked_until = NULL,
    lease_token = NULL,
    last_error = NULL,
    processed_at = now()
  WHERE id = p_job_id
    AND status = 'PROCESSING'
    AND lease_token = p_lease_token
    AND locked_until IS NOT NULL
    AND locked_until > now();

  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'LEASE_LOST');
  END IF;

  RETURN jsonb_build_object(
    'updated', true,
    'jobId', p_job_id,
    'status', 'COMPLETED'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_fail_apple_wallet_push_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_error_message text,
  p_backoff_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.apple_wallet_push_jobs%ROWTYPE;
  v_next_status TEXT;
  v_backoff INT := GREATEST(10, LEAST(COALESCE(p_backoff_seconds, 60), 86400));
BEGIN
  IF p_lease_token IS NULL THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'LEASE_TOKEN_REQUIRED');
  END IF;

  SELECT * INTO v_row
  FROM public.apple_wallet_push_jobs
  WHERE id = p_job_id
    AND status = 'PROCESSING'
    AND lease_token = p_lease_token
    AND locked_until IS NOT NULL
    AND locked_until > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'LEASE_LOST');
  END IF;

  IF v_row.attempts >= v_row.max_attempts THEN
    v_next_status := 'FAILED';
    UPDATE public.apple_wallet_push_jobs
    SET
      status = 'FAILED',
      locked_until = NULL,
      lease_token = NULL,
      last_error = left(COALESCE(p_error_message, 'Unknown error'), 1000)
    WHERE id = p_job_id
      AND lease_token = p_lease_token;
  ELSE
    v_next_status := 'PENDING';
    UPDATE public.apple_wallet_push_jobs
    SET
      status = 'PENDING',
      locked_until = NULL,
      lease_token = NULL,
      next_attempt_at = now() + make_interval(secs => v_backoff),
      last_error = left(COALESCE(p_error_message, 'Unknown error'), 1000)
    WHERE id = p_job_id
      AND lease_token = p_lease_token;
  END IF;

  RETURN jsonb_build_object(
    'updated', true,
    'jobId', p_job_id,
    'status', v_next_status,
    'attempts', v_row.attempts,
    'maxAttempts', v_row.max_attempts
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_enqueue_apple_wallet_push_job() FROM PUBLIC;

REVOKE ALL ON FUNCTION public.rpc_claim_apple_wallet_push_jobs(integer, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_claim_apple_wallet_push_jobs(integer, integer, uuid) TO project_admin;

REVOKE ALL ON FUNCTION public.rpc_renew_apple_wallet_push_lease(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_renew_apple_wallet_push_lease(uuid, uuid, integer) TO project_admin;

REVOKE ALL ON FUNCTION public.rpc_complete_apple_wallet_push_job(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_complete_apple_wallet_push_job(uuid, uuid) TO project_admin;

REVOKE ALL ON FUNCTION public.rpc_fail_apple_wallet_push_job(uuid, uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_fail_apple_wallet_push_job(uuid, uuid, text, integer) TO project_admin;

COMMIT;
