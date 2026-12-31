import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { BrandAssetPurpose } from "@/lib/types/domain";

// ----------------------------------------------------------------------------
// Primitive / Common Schemas
// ----------------------------------------------------------------------------

export const uuidSchema = z.string().uuid("Identificador UUID inválido.");

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "El identificador solo puede contener letras minúsculas, números y guiones."
  )
  .min(2)
  .max(80);

export const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, "El color debe ser un código hexadecimal #RRGGBB.");

export const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Código de moneda ISO 4217 inválido (ej. MXN).");

export const pinCodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{4,6}$/, "El PIN debe tener entre 4 y 6 dígitos numéricos.");

export const emailOptionalSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Correo electrónico inválido.")
  .optional()
  .or(z.literal("").transform(() => undefined));

/**
 * Normalizes Mexican 10-digit numbers or international E.164 phone numbers.
 */
export function normalizePhoneToE164(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\s\-().]/g, "");
  if (!cleaned) return null;
  if (/^\+[1-9][0-9]{7,14}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^[0-9]{10}$/.test(cleaned)) {
    return `+52${cleaned}`;
  }
  if (/^52[0-9]{10}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  return null;
}

// ----------------------------------------------------------------------------
// Business, Branch & Employee Schemas
// ----------------------------------------------------------------------------

export const createBranchSchema = z.object({
  name: z.string().trim().min(1, "El nombre de la sucursal es obligatorio.").max(120),
  address: z.string().trim().min(3, "La dirección es obligatoria.").max(300),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).nullable().optional(),
});

export const businessOnboardingSchema = z.object({
  name: z.string().trim().min(2, "El nombre del negocio es obligatorio.").max(120),
  slug: slugSchema.optional(),
  legalName: z.string().trim().max(160).optional(),
  industry: z.string().trim().max(80).optional(),
  email: emailOptionalSchema,
  phone: z.string().trim().max(32).optional(),
  currency: currencyCodeSchema.default("MXN"),
  timezone: z.string().trim().min(1).max(64).default("America/Mexico_City"),
  defaultBranch: createBranchSchema,
});

export const createEmployeeSchema = z.object({
  businessId: uuidSchema,
  fullName: z.string().trim().min(1, "El nombre del empleado es obligatorio.").max(120),
  username: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9._-]+$/, "Usuario solo permite letras, números, punto y guiones.")
    .optional(),
  email: emailOptionalSchema,
  branchIds: z
    .array(uuidSchema)
    .min(1, "Debes asignar al menos una sucursal al empleado."),
  generatePin: z.boolean().default(true),
});

// ----------------------------------------------------------------------------
// Customer Enrollment Schema
// ----------------------------------------------------------------------------

function isValidIsoCalendarDate(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export const optionalBirthDateSchema = z.preprocess(
  (val) => {
    if (val === null || val === undefined) return undefined;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? undefined : trimmed;
    }
    return val;
  },
  z
    .string({
      error: "Ingresa una fecha de cumpleaños válida (AAAA-MM-DD).",
    })
    .refine(
      isValidIsoCalendarDate,
      "Ingresa una fecha de cumpleaños válida (AAAA-MM-DD)."
    )
    .optional()
);

export const optionalPhoneSchema = z.preprocess(
  (val) => {
    if (val === null || val === undefined) return undefined;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? undefined : trimmed;
    }
    return val;
  },
  z
    .string({ error: "Ingresa un teléfono móvil válido." })
    .max(32, "El teléfono móvil es demasiado largo.")
    .optional()
);

export const customerEnrollmentSchema = z
  .object({
    enrollmentSlug: slugSchema,
    fullName: z.string().trim().min(1, "Tu nombre es obligatorio.").max(120),
    email: emailOptionalSchema,
    phone: optionalPhoneSchema,
    birthDate: optionalBirthDateSchema,
    consents: z
      .object({
        walletPromotional: z.boolean().default(false),
        // Legacy optional fields kept for backward-compatible parsing only;
        // emailPromotional is never granted on enrollment and never converted to Wallet promo.
        emailPromotional: z.boolean().optional(),
        walletUpdates: z.boolean().optional(),
      })
      .default({ walletPromotional: false }),
  })
  .refine(
    (data) => Boolean(data.email || normalizePhoneToE164(data.phone)),
    {
      message: "Debes proporcionar un correo válido o un teléfono móvil válido.",
      path: ["email"],
    }
  );

// ----------------------------------------------------------------------------
// Loyalty Program Rules (Versioned JSONB Schemas)
// ----------------------------------------------------------------------------

export const roundingStrategySchema = z.enum(["FLOOR", "ROUND_HALF_UP", "CEIL"]);

export const visitsRulesSchema = z
  .object({
    programType: z.literal("VISITS"),
    stampsRequired: z.number().int().min(2).max(50),
    stampsPerVisit: z.number().int().min(1).max(10).default(1),
    welcomeStamps: z.number().int().min(0).max(49).default(0),
    minPurchaseMinor: z.number().int().min(0).nullable().default(null),
    rewardName: z.string().trim().min(1).max(120),
    cooldownMinutes: z.number().int().min(0).max(10080).default(60),
    allowSurplusRollover: z.boolean().default(true),
  })
  .refine((data) => data.welcomeStamps < data.stampsRequired, {
    message: "Los sellos de bienvenida deben ser menores a la meta de sellos.",
    path: ["welcomeStamps"],
  });

export const pointsRulesSchema = z.object({
  programType: z.literal("POINTS"),
  pointsPerUnit: z.number().int().min(1).max(10000),
  currencyUnitMinor: z.number().int().min(100).max(10_000_000), // >= $1.00 MXN
  welcomePoints: z.number().int().min(0).max(1_000_000).default(0),
  rounding: roundingStrategySchema.default("FLOOR"),
  minPurchaseMinor: z.number().int().min(0).nullable().default(null),
  maxPointsPerOperation: z.number().int().min(1).nullable().default(null),
});

export const cashbackRulesSchema = z.object({
  programType: z.literal("CASHBACK"),
  cashbackBps: z.number().int().min(50).max(5000), // 0.50% to 50.00%
  rounding: roundingStrategySchema.default("ROUND_HALF_UP"),
  minPurchaseMinor: z.number().int().min(0).nullable().default(null),
  minRedeemMinor: z.number().int().min(0).nullable().default(null),
  maxEarnPerOperationMinor: z.number().int().min(100).nullable().default(null),
});

export const loyaltyProgramRulesSchema = z.discriminatedUnion("programType", [
  visitsRulesSchema,
  pointsRulesSchema,
  cashbackRulesSchema,
]);

// ----------------------------------------------------------------------------
// Reports Filter Validation
// ----------------------------------------------------------------------------

export const reportDatePresetSchema = z.enum([
  "TODAY",
  "YESTERDAY",
  "THIS_WEEK",
  "LAST_WEEK",
  "LAST_7_DAYS",
  "LAST_30_DAYS",
  "THIS_MONTH",
  "LAST_MONTH",
  "CUSTOM",
]);

export const reportComparisonModeSchema = z.enum(["PREVIOUS_PERIOD", "NONE"]);

export const reportFilterSchema = z
  .object({
    businessId: uuidSchema,
    preset: reportDatePresetSchema.default("THIS_WEEK"),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    branchId: uuidSchema.nullable().optional(),
    programId: uuidSchema.nullable().optional(),
    comparison: reportComparisonModeSchema.default("PREVIOUS_PERIOD"),
    timezone: z.string().trim().min(1).max(64).default("America/Mexico_City"),
  })
  .refine(
    (data) => {
      if (data.preset !== "CUSTOM") return true;
      if (!data.startDate || !data.endDate) return false;
      return new Date(data.endDate).getTime() > new Date(data.startDate).getTime();
    },
    {
      message:
        "Para un rango personalizado debes indicar startDate y endDate válidos (endDate > startDate).",
      path: ["endDate"],
    }
  );

// ----------------------------------------------------------------------------
// Storage Upload Security Helpers
// ----------------------------------------------------------------------------

export const BRAND_ASSET_ALLOWED_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const BRAND_ASSET_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

const MIME_TO_EXTENSION: Record<(typeof BRAND_ASSET_ALLOWED_MIME_TYPES)[number], string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export const brandAssetUploadSchema = z.object({
  businessId: uuidSchema,
  purpose: z.enum(["logos", "cards", "icons", "avatars"]),
  mimeType: z.enum(BRAND_ASSET_ALLOWED_MIME_TYPES),
  sizeBytes: z
    .number()
    .int()
    .min(1, "El archivo está vacío.")
    .max(BRAND_ASSET_MAX_BYTES, "El tamaño máximo permitido es 2 MB."),
});

export function buildSafeBrandAssetKey(params: {
  businessId: string;
  purpose: BrandAssetPurpose;
  mimeType: (typeof BRAND_ASSET_ALLOWED_MIME_TYPES)[number];
}): string {
  const validatedBusinessId = uuidSchema.parse(params.businessId);
  const ext = MIME_TO_EXTENSION[params.mimeType];
  const fileId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : randomUUID();
  return `businesses/${validatedBusinessId}/${params.purpose}/${fileId}.${ext}`;
}
