import crypto from "node:crypto";
import type { InsForgeClient } from "@insforge/sdk";
import { getInsForgeAdminEnv } from "@/lib/insforge/env";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { buildStructuredLog, emitStructuredLog } from "@/lib/observability/logger";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

export const ALLOWED_BRAND_ASSET_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const MAX_BRAND_ASSET_BYTES = 2 * 1024 * 1024; // 2 MB
export const BRAND_ASSETS_BUCKET = "business-assets";

export type BrandAssetKind = "logo-horizontal" | "logo-square" | "strip-image" | "business-logo";

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function validateBrandAssetInput(params: {
  mimeType: string;
  byteLength: number;
  correlationId?: string;
}): { extension: string } {
  const normalizedMime = params.mimeType.toLowerCase().trim();
  const ext = EXT_BY_MIME[normalizedMime];
  if (!ext) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "Formato no permitido. Sube una imagen PNG, JPG o WEBP.",
      correlationId: params.correlationId,
    });
  }
  if (params.byteLength <= 0 || params.byteLength > MAX_BRAND_ASSET_BYTES) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: "La imagen debe pesar máximo 2 MB.",
      correlationId: params.correlationId,
    });
  }
  return { extension: ext };
}

export function buildTenantAssetObjectPath(params: {
  businessId: string;
  assetKind: BrandAssetKind;
  extension: string;
}): string {
  const businessId = uuidSchema.parse(params.businessId);
  const safeId = crypto.randomUUID();
  return `${businessId}/${params.assetKind}/${Date.now()}-${safeId}.${params.extension}`;
}

function normalizeStoragePublicUrl(rawUrl: string, configuredBaseUrl: string): string {
  const baseOrigin = new URL(configuredBaseUrl).origin;
  if (!rawUrl) return baseOrigin;

  if (!/^https?:\/\//i.test(rawUrl)) {
    return `${baseOrigin}${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`;
  }

  try {
    const parsed = new URL(rawUrl);
    const isInternalHost =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "0.0.0.0" ||
      parsed.hostname === "::1";
    if (isInternalHost) {
      return `${baseOrigin}${parsed.pathname}${parsed.search}`;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

async function uploadViaDirectInsForgePut(params: {
  bucket: string;
  objectPath: string;
  file: Blob;
  extension: string;
}): Promise<{ url: string; key: string } | { errorMessage: string }> {
  try {
    const { baseUrl, apiKey } = getInsForgeAdminEnv();
    const formData = new FormData();
    formData.append("file", params.file, `asset.${params.extension}`);

    const response = await fetch(
      `${baseUrl.replace(/\/$/, "")}/api/storage/buckets/${encodeURIComponent(params.bucket)}/objects/${encodeURIComponent(params.objectPath)}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
      }
    );

    const payload = (await response.json().catch(() => null)) as
      | { url?: string; key?: string; message?: string; error?: string }
      | null;

    if (!response.ok || !payload) {
      return {
        errorMessage:
          payload?.message ||
          payload?.error ||
          `Direct storage upload failed (HTTP ${response.status})`,
      };
    }

    const key = payload.key || params.objectPath;
    const rawUrl =
      payload.url ||
      `/api/storage/buckets/${encodeURIComponent(params.bucket)}/objects/${encodeURIComponent(key)}`;
    const url = normalizeStoragePublicUrl(rawUrl, baseUrl);

    return { url, key };
  } catch (err) {
    return {
      errorMessage:
        err instanceof Error ? err.message : "Direct storage upload failed.",
    };
  }
}

export async function uploadBrandAsset(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  assetKind: BrandAssetKind;
  file: Blob;
  mimeType: string;
  correlationId?: string;
}): Promise<{ url: string; key: string; bucket: string }> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const { extension } = validateBrandAssetInput({
    mimeType: params.mimeType,
    byteLength: params.file.size,
    correlationId,
  });

  const objectPath = buildTenantAssetObjectPath({
    businessId,
    assetKind: params.assetKind,
    extension,
  });

  const uploadResp = await params.adminClient.storage
    .from(BRAND_ASSETS_BUCKET)
    .upload(objectPath, params.file);

  const { baseUrl } = getInsForgeAdminEnv();
  let uploadedUrl: string | null = uploadResp.data?.url
    ? normalizeStoragePublicUrl(uploadResp.data.url, baseUrl)
    : null;
  let uploadedKey: string | null = uploadResp.data?.key ?? null;

  if (uploadResp.error || !uploadedUrl || !uploadedKey) {
    // Fallback to direct PUT (required when InsForge uses Cloudflare R2, which rejects S3 presigned POST)
    const directResult = await uploadViaDirectInsForgePut({
      bucket: BRAND_ASSETS_BUCKET,
      objectPath,
      file: params.file,
      extension,
    });

    if ("errorMessage" in directResult) {
      emitStructuredLog(
        buildStructuredLog({
          level: "error",
          module: "brand-asset-service",
          action: "upload_failed",
          correlationId,
          message: directResult.errorMessage || uploadResp.error?.message || "Brand asset upload failed.",
          metadata: {
            bucket: BRAND_ASSETS_BUCKET,
            assetKind: params.assetKind,
            objectPath,
          },
        })
      );
      throw new PulsoBackendError({
        code: "INTERNAL_ERROR",
        message: "No se pudo cargar la imagen. Intenta de nuevo.",
        correlationId,
        cause: uploadResp.error,
      });
    }

    uploadedUrl = directResult.url;
    uploadedKey = directResult.key;
  }

  await params.adminClient.database.from("audit_logs").insert([
    {
      business_id: businessId,
      actor_user_id: params.actorUserId,
      action: "storage.brand_asset_uploaded",
      resource_type: "storage_object",
      resource_id: objectPath,
      correlation_id: correlationId,
      metadata: {
        bucket: BRAND_ASSETS_BUCKET,
        asset_kind: params.assetKind,
        mime_type: params.mimeType,
        size_bytes: params.file.size,
      },
    },
  ]);

  return {
    url: uploadedUrl,
    key: uploadedKey,
    bucket: BRAND_ASSETS_BUCKET,
  };
}
