import { z } from "zod";
import { PulsoBackendError } from "./errors";

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, "La URL de InsForge es obligatoria.")
  .url("La URL de InsForge debe ser una URL válida (https://...).")
  .refine(
    (value) => value.startsWith("https://") || value.startsWith("http://"),
    "La URL debe usar protocolo http o https."
  );

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_INSFORGE_URL: httpUrlSchema,
  NEXT_PUBLIC_INSFORGE_ANON_KEY: z
    .string()
    .trim()
    .min(1, "NEXT_PUBLIC_INSFORGE_ANON_KEY es obligatoria."),
});

export interface InsForgePublicEnv {
  baseUrl: string;
  anonKey: string;
}

type PublicEnvSource = Record<string, string | undefined>;

function readPublicEnv(source?: PublicEnvSource): PublicEnvSource {
  if (source) return source;
  return {
    NEXT_PUBLIC_INSFORGE_URL: process.env.NEXT_PUBLIC_INSFORGE_URL,
    NEXT_PUBLIC_INSFORGE_ANON_KEY: process.env.NEXT_PUBLIC_INSFORGE_ANON_KEY,
  };
}

export function isInsForgePublicConfigured(source?: PublicEnvSource): boolean {
  const env = readPublicEnv(source);
  return publicEnvSchema.safeParse(env).success;
}

export function getInsForgePublicEnv(
  source?: PublicEnvSource
): InsForgePublicEnv {
  const env = readPublicEnv(source);
  const parsed = publicEnvSchema.safeParse(env);

  if (!parsed.success) {
    const missingFields = parsed.error.issues.map((issue) =>
      issue.path.join(".")
    );
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      message:
        "Faltan variables públicas de configuración de InsForge. Revisa `.env.local` tomando como base `.env.example`.",
      details: { missingFields },
    });
  }

  return {
    baseUrl: parsed.data.NEXT_PUBLIC_INSFORGE_URL.replace(/\/+$/, ""),
    anonKey: parsed.data.NEXT_PUBLIC_INSFORGE_ANON_KEY,
  };
}
