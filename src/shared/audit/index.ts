import type { InsForgeClient } from "@insforge/sdk";
import { createCorrelationId } from "@/lib/insforge/errors";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WriteAuditLogParams {
  adminClient: InsForgeClient;
  organizationId: string;
  productId?: string | null;
  actorUserId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  correlationId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Centralized append-only audit log writer shared by Core, Billing, and all Products.
 * Safely keeps `resource_id` strictly UUID-typed (matching `public.audit_logs.resource_id UUID`)
 * and stores external provider IDs (e.g. Stripe `sub_...`, `cus_...`, `in_...`) in `metadata.external_resource_id`.
 */
export async function writeAuditLog(params: WriteAuditLogParams): Promise<void> {
  const isUuidResource = Boolean(
    params.resourceId && UUID_REGEX.test(params.resourceId)
  );
  const metadata: Record<string, unknown> = {
    ...(params.metadata ?? {}),
    ...(!isUuidResource && params.resourceId
      ? { external_resource_id: params.resourceId }
      : {}),
  };

  const rawCorr = params.correlationId ?? createCorrelationId();
  const safeCorr = UUID_REGEX.test(rawCorr) ? rawCorr : createCorrelationId();

  const payload: Record<string, unknown> = {
    business_id: params.organizationId,
    actor_user_id: params.actorUserId ?? null,
    action: params.action,
    resource_type: params.resourceType,
    resource_id: isUuidResource ? params.resourceId : null,
    correlation_id: safeCorr,
    metadata,
  };

  if (params.productId && UUID_REGEX.test(params.productId)) {
    payload.product_id = params.productId;
  }

  await params.adminClient.database.from("audit_logs").insert([payload]);
}
