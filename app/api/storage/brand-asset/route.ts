import { cookies } from "next/headers";
import {
  uploadBrandAsset,
  type BrandAssetKind,
} from "@/lib/features/storage/brand-asset-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

const ALLOWED_KINDS = new Set<BrandAssetKind>([
  "logo-horizontal",
  "logo-square",
  "strip-image",
  "business-logo",
]);

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const formData = await request.formData();
    const businessId = String(formData.get("businessId") ?? "").trim();
    const assetKind = String(formData.get("assetKind") ?? "logo-horizontal").trim() as BrandAssetKind;
    const fileEntry = formData.get("file");

    if (!businessId || !ALLOWED_KINDS.has(assetKind)) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId y assetKind válidos son obligatorios.",
        correlationId,
      });
    }

    if (!(fileEntry instanceof Blob)) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "Debes adjuntar un archivo de imagen válido.",
        correlationId,
      });
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const uploaded = await uploadBrandAsset({
      adminClient,
      actorUserId: user.userId,
      businessId,
      assetKind,
      file: fileEntry,
      mimeType: fileEntry.type || "application/octet-stream",
      correlationId,
    });

    return jsonSuccess(uploaded, 201, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible subir la imagen del negocio.",
      correlationId
    );
  }
}
