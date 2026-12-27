import { cookies } from "next/headers";
import {
  archiveBusinessBranch,
  createBusinessBranch,
  listBusinessBranches,
  updateBusinessBranch,
} from "@/lib/features/identity/branch-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const businessId = url.searchParams.get("businessId");
    if (!businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "El parámetro businessId es obligatorio.",
        correlationId,
      });
    }

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    await requireAuthenticatedUser(userClient, correlationId);

    const branches = await listBusinessBranches({
      userClient,
      businessId,
      correlationId,
    });

    return jsonSuccess({ branches }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible obtener las sucursales.", correlationId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body = (await request.json()) as { businessId?: string } & Record<string, unknown>;
    if (!body?.businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId es obligatorio.",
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

    const branch = await createBusinessBranch({
      userClient,
      adminClient,
      actorUserId: user.userId,
      businessId: body.businessId,
      input: body,
      correlationId,
    });

    return jsonSuccess({ branch }, 201, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible crear la sucursal.", correlationId);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body = (await request.json()) as { businessId?: string } & Record<string, unknown>;
    if (!body?.businessId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId es obligatorio.",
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

    const branch = await updateBusinessBranch({
      userClient,
      adminClient,
      actorUserId: user.userId,
      businessId: body.businessId,
      input: body,
      correlationId,
    });

    return jsonSuccess({ branch }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible actualizar la sucursal.", correlationId);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const businessId = url.searchParams.get("businessId");
    const branchId = url.searchParams.get("branchId");
    if (!businessId || !branchId) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "businessId y branchId son obligatorios.",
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

    const branch = await archiveBusinessBranch({
      userClient,
      adminClient,
      actorUserId: user.userId,
      businessId,
      branchId,
      correlationId,
    });

    return jsonSuccess({ branch }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible archivar la sucursal.", correlationId);
  }
}
