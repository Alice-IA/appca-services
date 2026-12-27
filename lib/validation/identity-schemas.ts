import { z } from "zod";
import {
  emailOptionalSchema,
  pinCodeSchema,
  uuidSchema,
} from "./pulso-schemas";

export const authLoginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Ingresa un correo válido."),
  password: z.string().min(1, "Ingresa tu contraseña."),
});

export const authSignupSchema = z.object({
  email: z.string().trim().toLowerCase().email("Ingresa un correo válido."),
  password: z
    .string()
    .min(8, "La contraseña debe tener al menos 8 caracteres.")
    .max(128, "La contraseña es demasiado larga."),
  fullName: z.string().trim().min(2, "Ingresa tu nombre completo.").max(120),
  phone: z.string().trim().max(32).optional(),
});

export const updateBusinessSettingsSchema = z.object({
  businessId: uuidSchema,
  name: z.string().trim().min(2).max(120).optional(),
  legalName: z.string().trim().max(160).nullable().optional(),
  industry: z.string().trim().max(80).nullable().optional(),
  email: emailOptionalSchema,
  phone: z.string().trim().max(32).nullable().optional(),
  logoUrl: z.string().url().nullable().optional(),
  currency: z.string().trim().length(3).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  settings: z
    .object({
      inactivity_days: z.number().int().min(7).max(365).optional(),
      points_near_reward_pct: z.number().int().min(50).max(99).optional(),
      operator_session_ttl_hours: z.number().int().min(1).max(24).optional(),
    })
    .optional(),
});

export const manageMemberSchema = z.object({
  businessId: uuidSchema,
  userId: uuidSchema,
  role: z.enum(["OWNER", "ADMIN", "EMPLOYEE"]),
  status: z.enum(["ACTIVE", "INVITED", "SUSPENDED", "REMOVED"]).default("ACTIVE"),
});

export const employeePinAuthSchema = z.object({
  businessId: uuidSchema,
  branchId: uuidSchema,
  identifier: z
    .string()
    .trim()
    .min(2, "Indica el usuario o identificador del empleado.")
    .max(64),
  pin: pinCodeSchema,
  deviceLabel: z
    .string()
    .trim()
    .min(1, "Etiqueta de dispositivo requerida.")
    .max(80)
    .default("Caja principal"),
});

export const employeePinResetSchema = z.object({
  businessId: uuidSchema,
  employeeId: uuidSchema,
});

export const employeeSessionRevokeSchema = z.object({
  businessId: uuidSchema,
  sessionId: uuidSchema,
});
