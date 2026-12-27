import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import {
  PulsoBackendError,
  createCorrelationId,
} from "@/lib/insforge/errors";
import { createInsForgeServerAuthActions } from "@/lib/insforge/server-client";
import { authLoginSchema } from "@/lib/validation/identity-schemas";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const parsed = authLoginSchema.parse(body);

    const cookieStore = await cookies();
    const auth = createInsForgeServerAuthActions({ cookies: cookieStore });
    const { data, error } = await auth.signInWithPassword({
      email: parsed.email,
      password: parsed.password,
    });

    if (error || !data?.user) {
      throw new PulsoBackendError({
        code: "UNAUTHORIZED",
        message: "Correo o contraseña incorrectos.",
        correlationId,
        cause: error,
      });
    }

    return jsonSuccess({ user: data.user }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible iniciar sesión.", correlationId);
  }
}
