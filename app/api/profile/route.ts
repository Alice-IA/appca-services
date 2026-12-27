import { cookies } from "next/headers";
import { z } from "zod";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import {
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";

const patchProfileSchema = z.object({
  fullName: z.string().trim().min(2, "Ingresa tu nombre completo.").max(120),
  phone: z.string().trim().max(32).nullable().optional(),
  avatarUrl: z.string().url().nullable().optional(),
});

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const { data, error } = await userClient.database
      .from("profiles")
      .select("id, auth_user_id, full_name, avatar_url, phone, updated_at")
      .eq("auth_user_id", user.userId)
      .maybeSingle();

    if (error) {
      throw normalizeInsForgeError(
        error,
        "No se pudo consultar el perfil del usuario.",
        correlationId
      );
    }

    return jsonSuccess(
      {
        profile: data ?? {
          auth_user_id: user.userId,
          full_name: user.email?.split("@")[0] ?? "Usuario",
          phone: null,
          avatar_url: null,
        },
        email: user.email,
      },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(error, "No fue posible obtener el perfil.", correlationId);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const parsed = patchProfileSchema.parse(await request.json());

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });
    const user = await requireAuthenticatedUser(userClient, correlationId);

    const existing = await userClient.database
      .from("profiles")
      .select("id")
      .eq("auth_user_id", user.userId)
      .maybeSingle();

    const resp = existing.data
      ? await userClient.database
          .from("profiles")
          .update({
            full_name: parsed.fullName,
            phone: parsed.phone ?? null,
            avatar_url: parsed.avatarUrl ?? null,
          })
          .eq("auth_user_id", user.userId)
          .select("*")
          .single()
      : await userClient.database
          .from("profiles")
          .insert([
            {
              auth_user_id: user.userId,
              full_name: parsed.fullName,
              phone: parsed.phone ?? null,
              avatar_url: parsed.avatarUrl ?? null,
            },
          ])
          .select("*")
          .single();

    if (resp.error) {
      throw normalizeInsForgeError(
        resp.error,
        "No se pudo actualizar tu perfil.",
        correlationId
      );
    }

    return jsonSuccess({ profile: resp.data }, 200, correlationId);
  } catch (error) {
    return jsonError(
      error,
      "No fue posible guardar los cambios del perfil.",
      correlationId
    );
  }
}
