import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
  requireBusinessRole,
} from "@/lib/security/tenant-auth";
import { manageMemberSchema } from "@/lib/validation/identity-schemas";
import { uuidSchema } from "@/lib/validation/pulso-schemas";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const url = new URL(request.url);
    const businessId = uuidSchema.parse(url.searchParams.get("businessId"));

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    await requireBusinessRole({
      client: adminClient,
      userId: user.userId,
      businessId,
      allowedRoles: ["OWNER", "ADMIN"],
      correlationId,
    });

    const { data, error } = await adminClient.database
      .from("business_memberships")
      .select("id, user_id, role, status, joined_at, created_at")
      .eq("business_id", businessId)
      .neq("status", "REMOVED")
      .order("created_at", { ascending: true });

    if (error) {
      throw normalizeInsForgeError(
        error,
        "No se pudieron consultar los miembros del negocio.",
        correlationId
      );
    }

    const rows = (data ?? []) as Array<Record<string, unknown>>;
    const userIds = rows.map((r) => String(r.user_id));

    let profilesMap = new Map<string, { full_name: string | null; phone: string | null }>();
    if (userIds.length > 0) {
      const profResp = await adminClient.database
        .from("profiles")
        .select("auth_user_id, full_name, phone")
        .in("auth_user_id", userIds);
      if (profResp.data) {
        profilesMap = new Map(
          (profResp.data as Array<{ auth_user_id: string; full_name: string | null; phone: string | null }>).map(
            (p) => [p.auth_user_id, { full_name: p.full_name, phone: p.phone }]
          )
        );
      }
    }

    const members = rows.map((r) => {
      const uid = String(r.user_id);
      const prof = profilesMap.get(uid);
      return {
        id: String(r.id),
        userId: uid,
        fullName: prof?.full_name ?? `Usuario ${uid.slice(0, 8)}`,
        phone: prof?.phone ?? null,
        role: String(r.role),
        status: String(r.status),
        joinedAt: (r.joined_at as string | null) ?? String(r.created_at),
      };
    });

    return jsonSuccess({ members }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible obtener los miembros y roles.",
      correlationId
    );
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const parsed = manageMemberSchema.parse(await request.json());

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const adminClient = createInsForgeAdminClient();
    const user = await requireAuthenticatedUser(userClient, correlationId);

    // Only OWNER can change roles or suspend/remove members
    await requireBusinessRole({
      client: adminClient,
      userId: user.userId,
      businessId: parsed.businessId,
      allowedRoles: ["OWNER"],
      correlationId,
    });

    // Prevent demoting or removing the last active OWNER
    if (parsed.role !== "OWNER" || parsed.status !== "ACTIVE") {
      const ownersResp = await adminClient.database
        .from("business_memberships")
        .select("user_id")
        .eq("business_id", parsed.businessId)
        .eq("role", "OWNER")
        .eq("status", "ACTIVE");

      const activeOwnerIds = ((ownersResp.data ?? []) as Array<{ user_id: string }>).map(
        (r) => r.user_id
      );
      if (activeOwnerIds.length <= 1 && activeOwnerIds.includes(parsed.userId)) {
        throw new PulsoBackendError({
          code: "CONFLICT",
          message:
            "No puedes quitar el rol de propietario al único OWNER activo del negocio.",
          correlationId,
        });
      }
    }

    const updateResp = await adminClient.database
      .from("business_memberships")
      .update({
        role: parsed.role,
        status: parsed.status,
      })
      .eq("business_id", parsed.businessId)
      .eq("user_id", parsed.userId)
      .select("id, user_id, role, status")
      .single();

    if (updateResp.error || !updateResp.data) {
      throw normalizeInsForgeError(
        updateResp.error ?? new Error("Membership not found"),
        "No se pudo actualizar el rol del miembro.",
        correlationId
      );
    }

    await adminClient.database.from("audit_logs").insert([
      {
        business_id: parsed.businessId,
        actor_user_id: user.userId,
        action: "membership.role_updated",
        resource_type: "business_membership",
        resource_id: String(updateResp.data.id),
        correlation_id: correlationId,
        metadata: {
          target_user_id: parsed.userId,
          role: parsed.role,
          status: parsed.status,
        },
      },
    ]);

    return jsonSuccess({ membership: updateResp.data }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible actualizar la membresía.",
      correlationId
    );
  }
}
