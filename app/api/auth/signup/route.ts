import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import {
  PulsoBackendError,
  createCorrelationId,
} from "@/lib/insforge/errors";
import { createInsForgeServerAuthActions } from "@/lib/insforge/server-client";
import { authSignupSchema } from "@/lib/validation/identity-schemas";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const body: unknown = await request.json();
    const parsed = authSignupSchema.parse(body);

    const cookieStore = await cookies();
    const auth = createInsForgeServerAuthActions({ cookies: cookieStore });
    const { data, error } = await auth.signUp({
      email: parsed.email,
      password: parsed.password,
      name: parsed.fullName,
    });

    if (error || !data) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: error?.message || "No fue posible crear la cuenta.",
        correlationId,
        cause: error,
      });
    }

    return jsonSuccess(
      {
        user: data.user ?? null,
        requireEmailVerification: data.requireEmailVerification ?? false,
      },
      201,
      correlationId
    );
  } catch (error) {
    return jsonError(error, "No fue posible registrar la cuenta.", correlationId);
  }
}
