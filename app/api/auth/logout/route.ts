import { cookies } from "next/headers";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerAuthActions } from "@/lib/insforge/server-client";

export async function POST(): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const cookieStore = await cookies();
    const auth = createInsForgeServerAuthActions({ cookies: cookieStore });
    await auth.signOut();
    return jsonSuccess({ signedOut: true }, 200, correlationId);
  } catch (error) {
    return jsonError(error, "No fue posible cerrar sesión.", correlationId);
  }
}
