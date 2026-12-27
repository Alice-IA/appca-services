import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { isInsForgeAdminConfigured } from "@/lib/insforge/env";
import { PulsoBackendError, createCorrelationId } from "@/lib/insforge/errors";

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> }
): Promise<Response> {
  const correlationId = createCorrelationId();
  try {
    if (!isInsForgeAdminConfigured()) {
      throw new PulsoBackendError({
        code: "CONFIGURATION_ERROR",
        status: 503,
        message: "El servicio de inscripción todavía no está configurado.",
        correlationId,
      });
    }

    const { slug } = await context.params;
    const cleanSlug = slug.trim().toLowerCase();
    if (!cleanSlug || cleanSlug.length > 80) {
      throw new PulsoBackendError({
        code: "VALIDATION_ERROR",
        message: "Enlace de programa inválido.",
        correlationId,
      });
    }

    const adminClient = createInsForgeAdminClient();
    const resp = await adminClient.database
      .from("loyalty_programs")
      .select(
        "id, name, description, type, status, enrollment_slug, businesses(name, logo_url), card_designs(background_color, foreground_color, label_color, logo_url, strip_image_url, is_current, design_config), rewards(name, required_balance, status)"
      )
      .eq("enrollment_slug", cleanSlug)
      .maybeSingle();

    if (resp.error || !resp.data) {
      throw new PulsoBackendError({
        code: "NOT_FOUND",
        message: "No encontramos una tarjeta activa con este enlace.",
        correlationId,
      });
    }

    const row = resp.data as Record<string, unknown>;
    if (row.status !== "ACTIVE") {
      throw new PulsoBackendError({
        code: "FORBIDDEN",
        message: "Este programa no está aceptando nuevas inscripciones por ahora.",
        correlationId,
      });
    }

    const designs = Array.isArray(row.card_designs)
      ? (row.card_designs as Array<Record<string, unknown>>)
      : [];
    const currentDesign = designs.find((d) => d.is_current) ?? designs[0] ?? null;
    const business = row.businesses as { name?: string; logo_url?: string | null } | null;
    const rewards = Array.isArray(row.rewards)
      ? (row.rewards as Array<Record<string, unknown>>)
          .filter((r) => r.status === "ACTIVE")
          .map((r) => ({
            name: String(r.name),
            requiredBalance: Number(r.required_balance),
          }))
      : [];

    return jsonSuccess(
      {
        enrollmentSlug: String(row.enrollment_slug),
        programName: String(row.name),
        description: row.description ? String(row.description) : null,
        programType: String(row.type),
        businessName: business?.name ?? "Negocio Pulso",
        businessLogoUrl: business?.logo_url ?? null,
        design: currentDesign
          ? {
              backgroundColor: String(currentDesign.background_color ?? "#d94f26"),
              foregroundColor: String(currentDesign.foreground_color ?? "#ffffff"),
              labelColor: String(currentDesign.label_color ?? "#ffe7dc"),
              logoUrl: (currentDesign.logo_url as string | null) ?? null,
              stripImageUrl: (currentDesign.strip_image_url as string | null) ?? null,
              terms:
                ((currentDesign.design_config as Record<string, unknown> | null)
                  ?.terms as string | undefined) ?? null,
            }
          : null,
        rewards,
      },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(
      error,
      "No fue posible cargar la información del programa.",
      correlationId
    );
  }
}
