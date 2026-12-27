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

const publicEnvSchema = z.object({
  NEXT_PUBLIC_INSFORGE_URL: httpUrlSchema,
  NEXT_PUBLIC_INSFORGE_ANON_KEY: z
    .string()
    .trim()
    .min(1, "NEXT_PUBLIC_INSFORGE_ANON_KEY es obligatoria."),
});

const adminEnvSchema = publicEnvSchema.extend({
  INSFORGE_API_KEY: z
    .string()
    .trim()
    .min(1, "INSFORGE_API_KEY es obligatoria en entorno de servidor."),
});

const appEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().trim().url().default("http://localhost:3000"),
  NEXT_PUBLIC_DEFAULT_TIMEZONE: z
    .string()
    .trim()
    .min(1)
    .default("America/Mexico_City"),
  NEXT_PUBLIC_DEFAULT_CURRENCY: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/)
    .default("MXN"),
});

export interface InsForgePublicEnv {
  baseUrl: string;
  anonKey: string;
}

export interface InsForgeAdminEnv extends InsForgePublicEnv {
  apiKey: string;
}

export interface PulsoAppEnv {
  appUrl: string;
  defaultTimezone: string;
  defaultCurrency: string;
}

type EnvSource = Record<string, string | undefined>;

function readRuntimeEnv(source?: EnvSource): EnvSource {
  if (source) return source;
  return {
    NEXT_PUBLIC_INSFORGE_URL: process.env.NEXT_PUBLIC_INSFORGE_URL,
    NEXT_PUBLIC_INSFORGE_ANON_KEY: process.env.NEXT_PUBLIC_INSFORGE_ANON_KEY,
    INSFORGE_API_KEY: process.env.INSFORGE_API_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_DEFAULT_TIMEZONE: process.env.NEXT_PUBLIC_DEFAULT_TIMEZONE,
    NEXT_PUBLIC_DEFAULT_CURRENCY: process.env.NEXT_PUBLIC_DEFAULT_CURRENCY,
  };
}

export function isInsForgePublicConfigured(source?: EnvSource): boolean {
  const env = readRuntimeEnv(source);
  return publicEnvSchema.safeParse(env).success;
}

export function isInsForgeAdminConfigured(source?: EnvSource): boolean {
  if (typeof window !== "undefined") return false;
  const env = readRuntimeEnv(source);
  return adminEnvSchema.safeParse(env).success;
}

export function getInsForgePublicEnv(source?: EnvSource): InsForgePublicEnv {
  const env = readRuntimeEnv(source);
  const parsed = publicEnvSchema.safeParse(env);

  if (!parsed.success) {
    const missingFields = parsed.error.issues.map((issue) => issue.path.join("."));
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

export function getInsForgeAdminEnv(source?: EnvSource): InsForgeAdminEnv {
  if (typeof window !== "undefined") {
    throw new PulsoBackendError({
      code: "FORBIDDEN",
      message:
        "El cliente administrativo de InsForge solo puede utilizarse en entorno de servidor.",
    });
  }

  const env = readRuntimeEnv(source);
  const parsed = adminEnvSchema.safeParse(env);

  if (!parsed.success) {
    const missingFields = parsed.error.issues.map((issue) => issue.path.join("."));
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      message:
        "Faltan variables de servidor de InsForge (NEXT_PUBLIC_INSFORGE_URL, NEXT_PUBLIC_INSFORGE_ANON_KEY, INSFORGE_API_KEY).",
      details: { missingFields },
    });
  }

  return {
    baseUrl: parsed.data.NEXT_PUBLIC_INSFORGE_URL.replace(/\/+$/, ""),
    anonKey: parsed.data.NEXT_PUBLIC_INSFORGE_ANON_KEY,
    apiKey: parsed.data.INSFORGE_API_KEY,
  };
}

export function getPulsoAppEnv(source?: EnvSource): PulsoAppEnv {
  const env = readRuntimeEnv(source);
  const parsed = appEnvSchema.safeParse({
    NEXT_PUBLIC_APP_URL: env.NEXT_PUBLIC_APP_URL || undefined,
    NEXT_PUBLIC_DEFAULT_TIMEZONE: env.NEXT_PUBLIC_DEFAULT_TIMEZONE || undefined,
    NEXT_PUBLIC_DEFAULT_CURRENCY: env.NEXT_PUBLIC_DEFAULT_CURRENCY || undefined,
  });

  if (!parsed.success) {
    return {
      appUrl: "http://localhost:3000",
      defaultTimezone: "America/Mexico_City",
      defaultCurrency: "MXN",
    };
  }

  return {
    appUrl: parsed.data.NEXT_PUBLIC_APP_URL.replace(/\/+$/, ""),
    defaultTimezone: parsed.data.NEXT_PUBLIC_DEFAULT_TIMEZONE,
    defaultCurrency: parsed.data.NEXT_PUBLIC_DEFAULT_CURRENCY,
  };
}
