import { z } from "zod";
import {
  hexColorSchema,
  loyaltyProgramRulesSchema,
  slugSchema,
  uuidSchema,
} from "./pulso-schemas";

export const cardDesignInputSchema = z.object({
  backgroundColor: hexColorSchema.default("#d94f26"),
  foregroundColor: hexColorSchema.default("#ffffff"),
  labelColor: hexColorSchema.default("#ffe7dc"),
  logoUrl: z.string().trim().url().nullable().optional(),
  stripImageUrl: z.string().trim().url().nullable().optional(),
  iconUrl: z.string().trim().url().nullable().optional(),
  designConfig: z.record(z.string(), z.unknown()).default({}),
});

export const rewardInputSchema = z.object({
  name: z.string().trim().min(1, "Nombre de recompensa requerido.").max(120),
  description: z.string().trim().max(300).nullable().optional(),
  requiredBalance: z.number().int().min(1, "El saldo requerido debe ser mayor a 0."),
});

export const createLoyaltyProgramSchema = z.object({
  businessId: uuidSchema,
  name: z.string().trim().min(2, "El nombre del programa es obligatorio.").max(120),
  description: z.string().trim().max(400).nullable().optional(),
  enrollmentSlug: slugSchema,
  rules: loyaltyProgramRulesSchema,
  branchIds: z.array(uuidSchema).min(1, "Selecciona al menos una sucursal."),
  design: cardDesignInputSchema.optional(),
  rewards: z.array(rewardInputSchema).default([]),
  publishImmediately: z.boolean().default(false),
});

export const updateProgramRulesSchema = z.object({
  businessId: uuidSchema,
  programId: uuidSchema,
  rules: loyaltyProgramRulesSchema,
});

export const loyaltyScanSchema = z.object({
  cardToken: z.string().trim().min(16, "Token QR de tarjeta inválido.").max(128),
});

export const loyaltyEarnSchema = z.object({
  cardToken: z.string().trim().min(16, "Token QR de tarjeta inválido.").max(128),
  operationType: z.enum(["PURCHASE", "VISIT"]).default("PURCHASE"),
  purchaseAmountMinor: z.number().int().min(0).nullable().optional(),
  receiptReference: z.string().trim().max(120).nullable().optional(),
  commercialGroupId: uuidSchema.nullable().optional(),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "Clave de idempotencia requerida (mín. 8 caracteres).")
    .max(128),
});

export const loyaltyRedeemSchema = z
  .object({
    cardToken: z.string().trim().min(16, "Token QR de tarjeta inválido.").max(128),
    rewardId: uuidSchema.nullable().optional(),
    entitlementId: uuidSchema.nullable().optional(),
    cashbackAmountMinor: z.number().int().min(1).nullable().optional(),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, "Clave de idempotencia requerida (mín. 8 caracteres).")
      .max(128),
  })
  .refine(
    (d) =>
      d.rewardId != null ||
      d.entitlementId != null ||
      (d.cashbackAmountMinor != null && d.cashbackAmountMinor > 0),
    {
      message: "Indica un premio, entitlement o monto de cashback a canjear.",
      path: ["rewardId"],
    }
  );

export const loyaltyReverseSchema = z.object({
  businessId: uuidSchema,
  originalOperationId: uuidSchema,
  reason: z.string().trim().min(3, "Indica un motivo para la reversión.").max(300),
  idempotencyKey: z.string().trim().min(8).max(128),
});

export const loyaltyAdjustSchema = z.object({
  businessId: uuidSchema,
  branchId: uuidSchema,
  employeeId: uuidSchema,
  loyaltyAccountId: uuidSchema,
  deltaAmount: z
    .number()
    .int()
    .refine((v) => v !== 0, "El ajuste debe ser distinto de cero."),
  reason: z.string().trim().min(3, "Indica un motivo para el ajuste.").max(300),
  idempotencyKey: z.string().trim().min(8).max(128),
});
