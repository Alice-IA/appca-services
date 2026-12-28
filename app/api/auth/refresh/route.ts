import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeRefreshRouter } from "@/lib/insforge/server-client";
import { jsonError } from "@/lib/http/api-response";

export async function POST(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    const router = createInsForgeRefreshRouter();
    return await router.POST(request);
  } catch (error) {
    return jsonError(
      error,
      "No pudimos renovar tu sesión. Inicia sesión de nuevo.",
      correlationId
    );
  }
}
