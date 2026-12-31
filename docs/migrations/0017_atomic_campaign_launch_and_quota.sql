-- ============================================================================
-- Migration 0017: Atomic Campaign Creation/Launch + Monthly Quota Deduction
-- Appca / Pulso — Close Race Window Between Quota Confirmation & Outbox Dispatch
-- ============================================================================
-- IMPORTANT: DELIVERED FOR REVIEW — DO NOT APPLY AUTOMATICALLY WITHOUT REVIEW.
--
-- Application order:
--   Apply strictly AFTER 0016_apple_wallet_push_queue.sql with a verified backup.
--
-- Zero-downtime & rollback-safe design:
--   1. 100% ADDITIVE: does NOT alter `public.outbox_events` columns or existing
--      general queue RPCs (`rpc_claim_outbox_events`, `rpc_complete_outbox_event`,
--      `rpc_fail_outbox_event`, `rpc_requeue_failed_outbox_event`).
--   2. Adds nullable `idempotency_key` and `launch_idempotency_key` columns with
--      partial unique indexes on `public.campaigns` so retried requests (even when
--      an HTTP response was lost) always resolve to ONE campaign, ONE outbox event,
--      and ONE quota deduction.
--   3. Executes quota validation & deduction (`rpc_consume_product_feature_usage`),
--      campaign persistence/transition, promotion + promotion_branches persistence,
--      `campaign_recipients` insertion, `outbox_events` publication, and `audit_logs`
--      inside ONE PostgreSQL transaction (`rpc_create_and_enqueue_campaign` and
--      `rpc_launch_draft_campaign`).
--   4. Under PostgreSQL MVCC, neither the general Outbox worker nor targeted
--      single-campaign dispatch can see `campaigns` or `outbox_events` until the
--      transaction commits with quota already deducted. If ANY step fails, the
--      entire transaction (including `feature_usage`) rolls back cleanly.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Additive Idempotency Columns & Partial Unique Indexes on public.campaigns
-- ----------------------------------------------------------------------------
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS launch_idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_campaigns_business_idempotency_key
  ON public.campaigns (business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_campaigns_business_launch_idempotency_key
  ON public.campaigns (business_id, launch_idempotency_key)
  WHERE launch_idempotency_key IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Atomic RPC: Create & Optionally Enqueue Campaign + Deduct Monthly Quota
--    Strictly backend/service_role execution only (REVOKE ALL FROM PUBLIC).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_create_and_enqueue_campaign(
  p_business_id UUID,
  p_actor_user_id UUID,
  p_name TEXT,
  p_campaign_type public.campaign_type,
  p_audience_type public.campaign_audience_type,
  p_channel public.communication_channel,
  p_title TEXT,
  p_message TEXT,
  p_image_url TEXT DEFAULT NULL,
  p_audience_config JSONB DEFAULT '{}'::jsonb,
  p_channel_config JSONB DEFAULT '{}'::jsonb,
  p_dispatch_mode TEXT DEFAULT 'DRAFT',
  p_scheduled_at TIMESTAMPTZ DEFAULT NULL,
  p_recipient_ids UUID[] DEFAULT ARRAY[]::uuid[],
  p_excluded_no_consent INTEGER DEFAULT 0,
  p_promotion JSONB DEFAULT NULL,
  p_promotion_branch_ids UUID[] DEFAULT ARRAY[]::uuid[],
  p_idempotency_key TEXT DEFAULT NULL,
  p_correlation_id UUID DEFAULT gen_random_uuid()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_mode TEXT := upper(trim(COALESCE(p_dispatch_mode, 'DRAFT')));
  v_idem_key TEXT := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_corr_id UUID := COALESCE(p_correlation_id, gen_random_uuid());
  v_unique_recipients UUID[];
  v_eligible_count INTEGER := 0;
  v_excluded INTEGER := GREATEST(0, COALESCE(p_excluded_no_consent, 0));
  v_is_live BOOLEAN := false;
  v_should_consume BOOLEAN := false;
  v_status public.campaign_status;
  v_snapshot JSONB;
  v_campaign public.campaigns%ROWTYPE;
  v_promotion public.promotions%ROWTYPE;
  v_has_promotion BOOLEAN := false;
  v_usage JSONB := NULL;
BEGIN
  IF v_mode NOT IN ('DRAFT', 'SEND_NOW', 'SCHEDULE') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Modo de despacho inválido (%).', v_mode
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent campaign launches & idempotent retries for this business
  -- using the exact same lock order as rpc_consume_product_feature_usage.
  PERFORM 1 FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Negocio no encontrado.' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotency check inside the business lock: a retry (even if prior HTTP response
  -- was lost) returns the exact existing campaign without duplicating rows or quota.
  IF v_idem_key IS NOT NULL THEN
    SELECT * INTO v_campaign
    FROM public.campaigns
    WHERE business_id = p_business_id
      AND (
        idempotency_key = v_idem_key
        OR audience_snapshot->>'idempotency_key' = v_idem_key
      )
    ORDER BY created_at DESC
    LIMIT 1;

    IF FOUND THEN
      SELECT * INTO v_promotion
      FROM public.promotions
      WHERE business_id = p_business_id
        AND campaign_id = v_campaign.id
      LIMIT 1;
      v_has_promotion := FOUND;

      RETURN jsonb_build_object(
        'idempotentReplay', true,
        'campaign', to_jsonb(v_campaign),
        'promotion', CASE WHEN v_has_promotion THEN to_jsonb(v_promotion) ELSE NULL END,
        'quotaConsumed', COALESCE((v_campaign.audience_snapshot->>'quota_consumed')::boolean, false),
        'eligibleCount', COALESCE((v_campaign.audience_snapshot->>'eligible_count')::int, 0),
        'excludedNoConsent', COALESCE((v_campaign.audience_snapshot->>'excluded_no_consent')::int, 0)
      );
    END IF;
  END IF;

  -- Deduplicate eligible recipient IDs
  SELECT COALESCE(array_agg(DISTINCT r), ARRAY[]::uuid[])
  INTO v_unique_recipients
  FROM unnest(COALESCE(p_recipient_ids, ARRAY[]::uuid[])) AS r
  WHERE r IS NOT NULL;

  v_eligible_count := COALESCE(array_length(v_unique_recipients, 1), 0);
  v_is_live := (v_mode <> 'DRAFT');
  -- Only live launches that enqueue >= 1 eligible recipient consume monthly quota.
  v_should_consume := v_is_live AND v_eligible_count > 0;

  -- Step 1: Validate & atomically deduct quota INSIDE this single transaction.
  -- If quota is exhausted, raises QUOTA_EXCEEDED and rolls back everything.
  -- If any subsequent INSERT fails, PostgreSQL rolls back this deduction too.
  IF v_should_consume THEN
    v_usage := public.rpc_consume_product_feature_usage(
      p_business_id,
      'loyalty',
      'loyalty.campaigns.monthly_limit',
      1
    );
  END IF;

  v_status := CASE
    WHEN v_mode = 'DRAFT' THEN 'DRAFT'::public.campaign_status
    WHEN v_mode = 'SCHEDULE' AND v_eligible_count > 0 THEN 'SCHEDULED'::public.campaign_status
    WHEN v_mode = 'SEND_NOW' AND v_eligible_count > 0 THEN 'DISPATCHING'::public.campaign_status
    ELSE 'COMPLETED'::public.campaign_status
  END;

  v_snapshot := jsonb_build_object(
    'segment', COALESCE(p_audience_config->>'segment', 'ALL'),
    'eligible_count', v_eligible_count,
    'excluded_no_consent', v_excluded,
    'quota_consumed', v_should_consume
  );
  IF v_idem_key IS NOT NULL THEN
    v_snapshot := v_snapshot || jsonb_build_object('idempotency_key', v_idem_key);
  END IF;

  -- Step 2: Persist campaign row (already marked quota_consumed = true when consumed)
  INSERT INTO public.campaigns (
    business_id,
    name,
    campaign_type,
    audience_type,
    channel,
    title,
    message,
    image_url,
    audience_config,
    channel_config,
    audience_snapshot,
    status,
    created_by,
    scheduled_at,
    started_at,
    completed_at,
    idempotency_key
  ) VALUES (
    p_business_id,
    p_name,
    p_campaign_type,
    p_audience_type,
    p_channel,
    p_title,
    p_message,
    p_image_url,
    COALESCE(p_audience_config, '{}'::jsonb),
    COALESCE(p_channel_config, '{}'::jsonb),
    v_snapshot,
    v_status,
    p_actor_user_id,
    CASE WHEN v_status = 'SCHEDULED' THEN COALESCE(p_scheduled_at, v_now) ELSE NULL END,
    CASE WHEN v_mode = 'SEND_NOW' THEN v_now ELSE NULL END,
    CASE WHEN v_status = 'COMPLETED' THEN v_now ELSE NULL END,
    v_idem_key
  )
  RETURNING * INTO v_campaign;

  -- Step 3: Optional attached promotion & branch assignments
  IF p_promotion IS NOT NULL THEN
    INSERT INTO public.promotions (
      business_id,
      campaign_id,
      name,
      description,
      benefit_type,
      benefit_config,
      eligibility_config,
      starts_at,
      expires_at,
      total_limit,
      per_customer_limit,
      allocation_mode,
      claim_reservation_minutes,
      status,
      created_by
    ) VALUES (
      p_business_id,
      v_campaign.id,
      p_promotion->>'name',
      NULLIF(p_promotion->>'description', ''),
      (p_promotion->>'benefitType')::public.promotion_benefit_type,
      COALESCE(p_promotion->'benefitConfig', '{}'::jsonb),
      COALESCE(p_promotion->'eligibilityConfig', '{}'::jsonb),
      COALESCE((p_promotion->>'startsAt')::timestamptz, v_now),
      (p_promotion->>'expiresAt')::timestamptz,
      CASE
        WHEN p_promotion->>'totalLimit' IS NULL OR p_promotion->>'totalLimit' = '' THEN NULL
        ELSE (p_promotion->>'totalLimit')::integer
      END,
      COALESCE((p_promotion->>'perCustomerLimit')::integer, 1),
      COALESCE((p_promotion->>'allocationMode')::public.coupon_allocation_mode, 'FIRST_TO_REDEEM'::public.coupon_allocation_mode),
      CASE
        WHEN p_promotion->>'claimReservationMinutes' IS NULL OR p_promotion->>'claimReservationMinutes' = '' THEN NULL
        ELSE (p_promotion->>'claimReservationMinutes')::integer
      END,
      CASE WHEN v_is_live THEN 'ACTIVE'::public.promotion_status ELSE 'DRAFT'::public.promotion_status END,
      p_actor_user_id
    )
    RETURNING * INTO v_promotion;
    v_has_promotion := true;

    IF COALESCE(array_length(p_promotion_branch_ids, 1), 0) > 0 THEN
      INSERT INTO public.promotion_branches (business_id, promotion_id, branch_id)
      SELECT DISTINCT p_business_id, v_promotion.id, b_id
      FROM unnest(p_promotion_branch_ids) AS b_id
      WHERE b_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;

  -- Step 4: Persist eligible recipients and publish Outbox event in the SAME transaction
  IF v_should_consume THEN
    INSERT INTO public.campaign_recipients (
      business_id,
      campaign_id,
      customer_id,
      eligibility_status
    )
    SELECT p_business_id, v_campaign.id, r_id, 'ELIGIBLE'
    FROM unnest(v_unique_recipients) AS r_id;

    INSERT INTO public.outbox_events (
      business_id,
      event_type,
      aggregate_type,
      aggregate_id,
      aggregate_version,
      correlation_id,
      next_attempt_at,
      payload
    ) VALUES (
      p_business_id,
      'campaign.dispatch.requested',
      'campaign',
      v_campaign.id,
      1,
      v_corr_id,
      CASE WHEN v_mode = 'SCHEDULE' AND p_scheduled_at IS NOT NULL THEN p_scheduled_at ELSE v_now END,
      jsonb_build_object(
        'campaign_id', v_campaign.id,
        'promotion_id', CASE WHEN v_has_promotion THEN v_promotion.id ELSE NULL END,
        'channels', COALESCE(p_channel_config, '{}'::jsonb),
        'recipient_count', v_eligible_count,
        'quota_confirmed', true
      )
    );
  END IF;

  -- Step 5: Immutable audit log entry in the SAME transaction
  INSERT INTO public.audit_logs (
    business_id,
    actor_user_id,
    action,
    resource_type,
    resource_id,
    correlation_id,
    metadata
  ) VALUES (
    p_business_id,
    p_actor_user_id,
    CASE WHEN v_is_live THEN 'campaign.launched' ELSE 'campaign.draft_created' END,
    'campaign',
    v_campaign.id,
    v_corr_id,
    jsonb_build_object(
      'campaign_type', p_campaign_type::text,
      'dispatch_mode', v_mode,
      'eligible_count', v_eligible_count,
      'has_promotion', v_has_promotion,
      'quota_consumed', v_should_consume
    )
  );

  RETURN jsonb_build_object(
    'idempotentReplay', false,
    'campaign', to_jsonb(v_campaign),
    'promotion', CASE WHEN v_has_promotion THEN to_jsonb(v_promotion) ELSE NULL END,
    'quotaConsumed', v_should_consume,
    'usage', v_usage,
    'eligibleCount', v_eligible_count,
    'excludedNoConsent', v_excluded
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Atomic RPC: Launch Existing DRAFT Campaign + Deduct Monthly Quota
--    Strictly backend/service_role execution only (REVOKE ALL FROM PUBLIC).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_launch_draft_campaign(
  p_business_id UUID,
  p_campaign_id UUID,
  p_actor_user_id UUID,
  p_recipient_ids UUID[] DEFAULT ARRAY[]::uuid[],
  p_excluded_no_consent INTEGER DEFAULT 0,
  p_channel_config JSONB DEFAULT '{}'::jsonb,
  p_idempotency_key TEXT DEFAULT NULL,
  p_correlation_id UUID DEFAULT gen_random_uuid()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_idem_key TEXT := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_corr_id UUID := COALESCE(p_correlation_id, gen_random_uuid());
  v_campaign public.campaigns%ROWTYPE;
  v_unique_recipients UUID[];
  v_eligible_count INTEGER := 0;
  v_excluded INTEGER := GREATEST(0, COALESCE(p_excluded_no_consent, 0));
  v_already_consumed BOOLEAN := false;
  v_already_queued BOOLEAN := false;
  v_should_consume BOOLEAN := false;
  v_next_status public.campaign_status;
  v_next_snapshot JSONB;
  v_usage JSONB := NULL;
BEGIN
  -- Lock business first (same lock order as rpc_consume_product_feature_usage),
  -- then lock the target campaign row FOR UPDATE.
  PERFORM 1 FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Negocio no encontrado.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_campaign
  FROM public.campaigns
  WHERE business_id = p_business_id
    AND id = p_campaign_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Campaña no encontrada.' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent replay when response was lost after an earlier successful LAUNCH_DRAFT
  IF v_campaign.status <> 'DRAFT' THEN
    IF v_idem_key IS NOT NULL AND (
      v_campaign.launch_idempotency_key = v_idem_key
      OR v_campaign.audience_snapshot->>'launch_idempotency_key' = v_idem_key
    ) THEN
      RETURN jsonb_build_object(
        'idempotentReplay', true,
        'campaign', to_jsonb(v_campaign),
        'quotaConsumed', COALESCE((v_campaign.audience_snapshot->>'quota_consumed')::boolean, false)
      );
    END IF;

    RAISE EXCEPTION 'CONFLICT: Solo pueden enviarse campañas en estado borrador.'
      USING ERRCODE = 'P0001';
  END IF;

  v_already_consumed := COALESCE((v_campaign.audience_snapshot->>'quota_consumed')::boolean, false);

  SELECT EXISTS (
    SELECT 1
    FROM public.outbox_events oe
    WHERE oe.business_id = p_business_id
      AND oe.aggregate_type = 'campaign'
      AND oe.aggregate_id = p_campaign_id
      AND oe.event_type = 'campaign.dispatch.requested'
  ) INTO v_already_queued;

  SELECT COALESCE(array_agg(DISTINCT r), ARRAY[]::uuid[])
  INTO v_unique_recipients
  FROM unnest(COALESCE(p_recipient_ids, ARRAY[]::uuid[])) AS r
  WHERE r IS NOT NULL;

  v_eligible_count := COALESCE(array_length(v_unique_recipients, 1), 0);
  v_should_consume := v_eligible_count > 0 AND NOT v_already_consumed AND NOT v_already_queued;

  -- Deduct quota atomically INSIDE this transaction; any error rolls back and keeps DRAFT intact!
  IF v_should_consume THEN
    v_usage := public.rpc_consume_product_feature_usage(
      p_business_id,
      'loyalty',
      'loyalty.campaigns.monthly_limit',
      1
    );
  END IF;

  v_next_status := CASE
    WHEN v_eligible_count > 0 THEN 'DISPATCHING'::public.campaign_status
    ELSE 'COMPLETED'::public.campaign_status
  END;

  v_next_snapshot := COALESCE(v_campaign.audience_snapshot, '{}'::jsonb) || jsonb_build_object(
    'segment', COALESCE(v_campaign.audience_config->>'segment', 'ALL'),
    'eligible_count', v_eligible_count,
    'excluded_no_consent', v_excluded,
    'quota_consumed', (v_already_consumed OR v_should_consume)
  );
  IF v_idem_key IS NOT NULL THEN
    v_next_snapshot := v_next_snapshot || jsonb_build_object('launch_idempotency_key', v_idem_key);
  END IF;

  UPDATE public.campaigns
  SET
    status = v_next_status,
    started_at = v_now,
    completed_at = CASE WHEN v_next_status = 'COMPLETED' THEN v_now ELSE NULL END,
    audience_snapshot = v_next_snapshot,
    launch_idempotency_key = COALESCE(v_idem_key, launch_idempotency_key)
  WHERE business_id = p_business_id
    AND id = p_campaign_id
    AND status = 'DRAFT'
  RETURNING * INTO v_campaign;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONFLICT: Solo pueden enviarse campañas en estado borrador.'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.promotions
  SET status = 'ACTIVE'::public.promotion_status
  WHERE business_id = p_business_id
    AND campaign_id = p_campaign_id
    AND status = 'DRAFT'::public.promotion_status;

  IF v_eligible_count > 0 AND NOT v_already_queued THEN
    INSERT INTO public.campaign_recipients (
      business_id,
      campaign_id,
      customer_id,
      eligibility_status
    )
    SELECT p_business_id, p_campaign_id, r_id, 'ELIGIBLE'
    FROM unnest(v_unique_recipients) AS r_id;

    INSERT INTO public.outbox_events (
      business_id,
      event_type,
      aggregate_type,
      aggregate_id,
      aggregate_version,
      correlation_id,
      next_attempt_at,
      payload
    ) VALUES (
      p_business_id,
      'campaign.dispatch.requested',
      'campaign',
      p_campaign_id,
      1,
      v_corr_id,
      v_now,
      jsonb_build_object(
        'campaign_id', p_campaign_id,
        'channels', COALESCE(p_channel_config, '{}'::jsonb),
        'recipient_count', v_eligible_count,
        'quota_confirmed', true
      )
    );
  END IF;

  INSERT INTO public.audit_logs (
    business_id,
    actor_user_id,
    action,
    resource_type,
    resource_id,
    correlation_id,
    metadata
  ) VALUES (
    p_business_id,
    p_actor_user_id,
    'campaign.launched',
    'campaign',
    p_campaign_id,
    v_corr_id,
    jsonb_build_object(
      'campaign_type', v_campaign.campaign_type::text,
      'dispatch_mode', 'LAUNCH_DRAFT',
      'eligible_count', v_eligible_count,
      'quota_consumed', v_should_consume
    )
  );

  RETURN jsonb_build_object(
    'idempotentReplay', false,
    'campaign', to_jsonb(v_campaign),
    'quotaConsumed', v_should_consume,
    'usage', v_usage
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_and_enqueue_campaign(
  UUID, UUID, TEXT, public.campaign_type, public.campaign_audience_type,
  public.communication_channel, TEXT, TEXT, TEXT, JSONB, JSONB, TEXT,
  TIMESTAMPTZ, UUID[], INTEGER, JSONB, UUID[], TEXT, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_create_and_enqueue_campaign(
  UUID, UUID, TEXT, public.campaign_type, public.campaign_audience_type,
  public.communication_channel, TEXT, TEXT, TEXT, JSONB, JSONB, TEXT,
  TIMESTAMPTZ, UUID[], INTEGER, JSONB, UUID[], TEXT, UUID
) TO project_admin;

REVOKE ALL ON FUNCTION public.rpc_launch_draft_campaign(
  UUID, UUID, UUID, UUID[], INTEGER, JSONB, TEXT, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_launch_draft_campaign(
  UUID, UUID, UUID, UUID[], INTEGER, JSONB, TEXT, UUID
) TO project_admin;

COMMIT;
