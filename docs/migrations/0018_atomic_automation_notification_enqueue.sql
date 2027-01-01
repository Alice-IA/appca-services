-- ============================================================================
-- Migration 0018: Atomic Automation Notification + Outbox Enqueue RPC
-- Appca / Pulso — Phase 1 Automations (Cumpleaños & Última visita)
-- ============================================================================
-- IMPORTANT: DELIVERED FOR REVIEW — DO NOT APPLY AUTOMATICALLY WITHOUT REVIEW.
--
-- Application order:
--   Apply strictly AFTER 0017_atomic_campaign_launch_and_quota.sql.
--
-- Zero-downtime & rollback-safe design:
--   1. 100% ADDITIVE: does NOT alter `public.notifications`, `public.outbox_events`,
--      `public.feature_usage`, or any existing general queue RPCs
--      (`rpc_claim_outbox_events`, `rpc_complete_outbox_event`,
--      `rpc_fail_outbox_event`, `rpc_requeue_failed_outbox_event`).
--   2. Executes `public.notifications` insertion (deduplicated atomically via
--      `uq_notifications_dedup` on `(business_id, deduplication_key)`) AND
--      `public.outbox_events` (`notification.requested`) publication inside ONE
--      single PostgreSQL transaction.
--   3. If two concurrent evaluator runs race on the same `(business_id, deduplication_key)`,
--      `ON CONFLICT DO NOTHING` ensures strictly ONE notification and ONE outbox
--      event are created. If inserting into `outbox_events` fails, PostgreSQL rolls
--      back BOTH the outbox row and the notification row so a retry succeeds cleanly.
--   4. Strictly backend/service_role execution only (`REVOKE ALL` from `PUBLIC`,
--      `anon`, `authenticated`; `GRANT EXECUTE` to `project_admin`).
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.rpc_enqueue_automation_notification(
  p_business_id UUID,
  p_customer_id UUID,
  p_loyalty_account_id UUID DEFAULT NULL,
  p_channel public.communication_channel DEFAULT 'EMAIL'::public.communication_channel,
  p_notification_type TEXT DEFAULT 'INACTIVE_REMINDER',
  p_deduplication_key TEXT DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_message TEXT DEFAULT NULL,
  p_automation_id UUID DEFAULT NULL,
  p_automation_trigger TEXT DEFAULT NULL,
  p_actor_user_id UUID DEFAULT NULL,
  p_correlation_id UUID DEFAULT gen_random_uuid()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dedup_key TEXT := NULLIF(trim(COALESCE(p_deduplication_key, '')), '');
  v_notif_type TEXT := NULLIF(trim(COALESCE(p_notification_type, '')), '');
  v_title TEXT := NULLIF(trim(COALESCE(p_title, '')), '');
  v_message TEXT := NULLIF(trim(COALESCE(p_message, '')), '');
  v_corr_id UUID := COALESCE(p_correlation_id, gen_random_uuid());
  v_notification_id UUID;
  v_outbox_event_id UUID;
BEGIN
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: business_id es obligatorio.'
      USING ERRCODE = '22023';
  END IF;

  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: customer_id es obligatorio.'
      USING ERRCODE = '22023';
  END IF;

  IF v_dedup_key IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: deduplication_key es obligatorio para encolado idempotente.'
      USING ERRCODE = '22023';
  END IF;

  IF v_notif_type IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: notification_type es obligatorio.'
      USING ERRCODE = '22023';
  END IF;

  IF v_message IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: message es obligatorio.'
      USING ERRCODE = '22023';
  END IF;

  -- Step 1: Atomically claim the unique (business_id, deduplication_key) slot.
  -- Under PostgreSQL concurrency, if two connections race on the same key,
  -- strictly ONE inserts and receives v_notification_id; the other receives NULL.
  INSERT INTO public.notifications (
    business_id,
    customer_id,
    loyalty_account_id,
    campaign_id,
    channel,
    notification_type,
    deduplication_key,
    title,
    message,
    status,
    created_by
  ) VALUES (
    p_business_id,
    p_customer_id,
    p_loyalty_account_id,
    NULL,
    p_channel,
    v_notif_type,
    v_dedup_key,
    v_title,
    v_message,
    'PENDING'::public.notification_status,
    p_actor_user_id
  )
  ON CONFLICT (business_id, deduplication_key)
    WHERE deduplication_key IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_notification_id;

  IF v_notification_id IS NULL THEN
    RETURN jsonb_build_object(
      'enqueued', false,
      'deduplicated', true,
      'notificationId', NULL,
      'outboxEventId', NULL
    );
  END IF;

  -- Step 2: Publish the Outbox event in the EXACT SAME PostgreSQL transaction.
  -- Any error here rolls back Step 1 (public.notifications) automatically!
  INSERT INTO public.outbox_events (
    business_id,
    event_type,
    aggregate_type,
    aggregate_id,
    aggregate_version,
    correlation_id,
    payload
  ) VALUES (
    p_business_id,
    'notification.requested',
    'notification',
    v_notification_id,
    1,
    v_corr_id,
    jsonb_build_object(
      'notification_id', v_notification_id,
      'automation_id', p_automation_id,
      'automation_trigger', p_automation_trigger,
      'deduplication_key', v_dedup_key,
      'channel', p_channel::text
    )
  )
  RETURNING id INTO v_outbox_event_id;

  RETURN jsonb_build_object(
    'enqueued', true,
    'deduplicated', false,
    'notificationId', v_notification_id,
    'outboxEventId', v_outbox_event_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_enqueue_automation_notification(
  UUID, UUID, UUID, public.communication_channel, TEXT, TEXT, TEXT, TEXT,
  UUID, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_enqueue_automation_notification(
  UUID, UUID, UUID, public.communication_channel, TEXT, TEXT, TEXT, TEXT,
  UUID, TEXT, UUID, UUID
) TO project_admin;

COMMIT;
