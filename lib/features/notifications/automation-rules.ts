import type { InsForgeClient } from "@insforge/sdk";
import { z } from "zod";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import type { CommunicationChannel } from "@/lib/types/domain";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  getChannelProviderReadiness,
  type ChannelReadiness,
} from "./notification-guards";

export const PHASE1_AUTOMATION_TRIGGERS = [
  "BIRTHDAY",
  "INACTIVE_CUSTOMER",
] as const;

export type Phase1AutomationTrigger =
  (typeof PHASE1_AUTOMATION_TRIGGERS)[number];

export interface AutomationChannelConfig {
  email: boolean;
  googleWallet: boolean;
  appleWallet: boolean;
}

export interface AutomationTemplateConfig {
  title: string;
  message: string;
}

export interface BirthdayAutomationConditions {
  daysBefore: number;
}

export interface InactiveCustomerAutomationConditions {
  inactivityDays: number;
}

export type Phase1AutomationConditions =
  | BirthdayAutomationConditions
  | InactiveCustomerAutomationConditions;

export interface Phase1AutomationRule {
  id: string | null;
  businessId: string;
  triggerType: Phase1AutomationTrigger;
  enabled: boolean;
  conditions: Phase1AutomationConditions;
  templateConfig: AutomationTemplateConfig;
  channelConfig: AutomationChannelConfig;
  persisted: boolean;
  updatedAt: string | null;
}

export const DEFAULT_BUSINESS_TIMEZONE = "America/Mexico_City";

export const PHASE1_AUTOMATION_DEFAULTS: Record<
  Phase1AutomationTrigger,
  {
    label: string;
    description: string;
    enabled: false;
    conditions: Phase1AutomationConditions;
    templateConfig: AutomationTemplateConfig;
    channelConfig: AutomationChannelConfig;
  }
> = {
  BIRTHDAY: {
    label: "Cumpleaños",
    description:
      "Saluda automáticamente al cliente en su cumpleaños (o con días de anticipación) usando la zona horaria del negocio.",
    enabled: false,
    conditions: { daysBefore: 0 },
    templateConfig: {
      title: "¡Feliz cumpleaños!",
      message:
        "Celebra con nosotros y disfruta tu beneficio especial de cumpleaños.",
    },
    channelConfig: {
      email: true,
      googleWallet: true,
      appleWallet: false,
    },
  },
  INACTIVE_CUSTOMER: {
    label: "Última visita",
    description:
      "Envía un recordatorio por ciclo de inactividad cuando el cliente cumple los días configurados sin volver a visitar.",
    enabled: false,
    conditions: { inactivityDays: 21 },
    templateConfig: {
      title: "¡Te extrañamos!",
      message:
        "Hace tiempo que no nos visitas. Regresa pronto y sigue acumulando beneficios en tu tarjeta.",
    },
    channelConfig: {
      email: true,
      googleWallet: true,
      appleWallet: false,
    },
  },
};

export const automationChannelConfigSchema = z.object({
  email: z.boolean().default(false),
  googleWallet: z.boolean().default(false),
  appleWallet: z.boolean().default(false),
});

export const automationTemplateConfigSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, "El título debe tener al menos 2 caracteres.")
    .max(120, "El título no puede superar 120 caracteres."),
  message: z
    .string()
    .trim()
    .min(5, "El mensaje debe tener al menos 5 caracteres.")
    .max(800, "El mensaje no puede superar 800 caracteres."),
});

export const birthdayConditionsSchema = z.object({
  daysBefore: z.coerce
    .number()
    .int("Los días de anticipación deben ser un número entero.")
    .min(0, "Los días de anticipación no pueden ser negativos.")
    .max(30, "Máximo 30 días antes del cumpleaños."),
});

export const inactiveCustomerConditionsSchema = z.object({
  inactivityDays: z.coerce
    .number()
    .int("Los días desde la última visita deben ser un número entero.")
    .min(1, "Debe ser al menos 1 día desde la última visita.")
    .max(365, "Máximo 365 días desde la última visita."),
});

export const savePhase1AutomationRuleSchema = z
  .object({
    businessId: uuidSchema,
    triggerType: z.enum(PHASE1_AUTOMATION_TRIGGERS),
    enabled: z.boolean(),
    conditions: z.record(z.string(), z.unknown()).optional(),
    templateConfig: automationTemplateConfigSchema,
    channelConfig: automationChannelConfigSchema,
  })
  .superRefine((val, ctx) => {
    const hasAnyChannel =
      val.channelConfig.email ||
      val.channelConfig.googleWallet ||
      val.channelConfig.appleWallet;
    if (val.enabled && !hasAnyChannel) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["channelConfig"],
        message:
          "Selecciona al menos un canal (correo, Google Wallet o Apple Wallet) antes de activar la regla.",
      });
    }
    if (val.triggerType === "BIRTHDAY") {
      const parsed = birthdayConditionsSchema.safeParse({
        daysBefore: val.conditions?.daysBefore ?? 0,
      });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            ...issue,
            path: ["conditions", ...issue.path],
          });
        }
      }
    } else {
      const parsed = inactiveCustomerConditionsSchema.safeParse({
        inactivityDays: val.conditions?.inactivityDays ?? 21,
      });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            ...issue,
            path: ["conditions", ...issue.path],
          });
        }
      }
    }
  });

export function isPhase1AutomationTrigger(
  value: unknown
): value is Phase1AutomationTrigger {
  return value === "BIRTHDAY" || value === "INACTIVE_CUSTOMER";
}

export function resolveEnabledChannels(
  config: AutomationChannelConfig
): CommunicationChannel[] {
  const list: CommunicationChannel[] = [];
  if (config.email) list.push("EMAIL");
  if (config.googleWallet) list.push("GOOGLE_WALLET");
  if (config.appleWallet) list.push("APPLE_WALLET");
  return list;
}

export function normalizePhase1Conditions(
  triggerType: Phase1AutomationTrigger,
  rawConditions: unknown
): Phase1AutomationConditions {
  const obj =
    rawConditions && typeof rawConditions === "object"
      ? (rawConditions as Record<string, unknown>)
      : {};
  if (triggerType === "BIRTHDAY") {
    const rawDays = Number(obj.daysBefore ?? obj.days_before ?? 0);
    const daysBefore = Number.isFinite(rawDays)
      ? Math.max(0, Math.min(30, Math.trunc(rawDays)))
      : 0;
    return { daysBefore };
  }
  const rawInactivity = Number(
    obj.inactivityDays ?? obj.inactivity_days ?? 21
  );
  const inactivityDays = Number.isFinite(rawInactivity)
    ? Math.max(1, Math.min(365, Math.trunc(rawInactivity)))
    : 21;
  return { inactivityDays };
}

export function normalizeAutomationChannelConfig(
  raw: unknown,
  fallback: AutomationChannelConfig
): AutomationChannelConfig {
  if (!raw || typeof raw !== "object") {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  return {
    email: typeof obj.email === "boolean" ? obj.email : fallback.email,
    googleWallet:
      typeof obj.googleWallet === "boolean"
        ? obj.googleWallet
        : fallback.googleWallet,
    appleWallet:
      typeof obj.appleWallet === "boolean"
        ? obj.appleWallet
        : fallback.appleWallet,
  };
}

export function normalizeAutomationTemplateConfig(
  raw: unknown,
  fallback: AutomationTemplateConfig
): AutomationTemplateConfig {
  if (!raw || typeof raw !== "object") {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const title =
    typeof obj.title === "string" && obj.title.trim().length >= 2
      ? obj.title.trim()
      : fallback.title;
  const message =
    typeof obj.message === "string" && obj.message.trim().length >= 5
      ? obj.message.trim()
      : fallback.message;
  return { title, message };
}

export function normalizePhase1AutomationRow(
  businessId: string,
  triggerType: Phase1AutomationTrigger,
  rawRow?: Record<string, unknown> | null
): Phase1AutomationRule {
  const defaults = PHASE1_AUTOMATION_DEFAULTS[triggerType];
  if (!rawRow) {
    return {
      id: null,
      businessId,
      triggerType,
      enabled: false,
      conditions: { ...defaults.conditions },
      templateConfig: { ...defaults.templateConfig },
      channelConfig: { ...defaults.channelConfig },
      persisted: false,
      updatedAt: null,
    };
  }

  return {
    id: typeof rawRow.id === "string" ? rawRow.id : null,
    businessId,
    triggerType,
    enabled: Boolean(rawRow.enabled),
    conditions: normalizePhase1Conditions(triggerType, rawRow.conditions),
    templateConfig: normalizeAutomationTemplateConfig(
      rawRow.template_config,
      defaults.templateConfig
    ),
    channelConfig: normalizeAutomationChannelConfig(
      rawRow.channel_config,
      defaults.channelConfig
    ),
    persisted: true,
    updatedAt:
      typeof rawRow.updated_at === "string" ? rawRow.updated_at : null,
  };
}

export function sanitizeBusinessTimezone(rawTz: unknown): string {
  const candidate =
    typeof rawTz === "string" && rawTz.trim().length > 0
      ? rawTz.trim()
      : DEFAULT_BUSINESS_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: candidate }).format(
      new Date()
    );
    return candidate;
  } catch {
    return DEFAULT_BUSINESS_TIMEZONE;
  }
}

export async function getPhase1AutomationRules(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  correlationId?: string;
}): Promise<{
  businessId: string;
  businessTimezone: string;
  rules: Phase1AutomationRule[];
  channelReadiness: Record<CommunicationChannel, ChannelReadiness>;
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const [bizResp, autoResp] = await Promise.all([
    params.adminClient.database
      .from("businesses")
      .select("id, timezone")
      .eq("id", businessId)
      .maybeSingle(),
    params.adminClient.database
      .from("notification_automations")
      .select("*")
      .eq("business_id", businessId)
      .in("trigger_type", [...PHASE1_AUTOMATION_TRIGGERS]),
  ]);

  if (autoResp.error) {
    throw normalizeInsForgeError(
      autoResp.error,
      "No fue posible cargar las automatizaciones del negocio.",
      correlationId
    );
  }

  const rows = (autoResp.data ?? []) as Array<Record<string, unknown>>;
  const byTrigger = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (typeof row.trigger_type === "string") {
      byTrigger.set(row.trigger_type, row);
    }
  }

  const businessTimezone = sanitizeBusinessTimezone(
    (bizResp.data as { timezone?: string } | null)?.timezone
  );

  return {
    businessId,
    businessTimezone,
    rules: PHASE1_AUTOMATION_TRIGGERS.map((trigger) =>
      normalizePhase1AutomationRow(
        businessId,
        trigger,
        byTrigger.get(trigger) ?? null
      )
    ),
    channelReadiness: {
      EMAIL: getChannelProviderReadiness("EMAIL"),
      GOOGLE_WALLET: getChannelProviderReadiness("GOOGLE_WALLET"),
      APPLE_WALLET: getChannelProviderReadiness("APPLE_WALLET"),
    },
  };
}

export async function savePhase1AutomationRule(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  input: unknown;
  correlationId?: string;
}): Promise<Phase1AutomationRule> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const parsed = savePhase1AutomationRuleSchema.parse(params.input);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId: parsed.businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  const normalizedConditions = normalizePhase1Conditions(
    parsed.triggerType,
    parsed.conditions
  );

  const resp = await params.adminClient.database
    .from("notification_automations")
    .upsert(
      [
        {
          business_id: parsed.businessId,
          trigger_type: parsed.triggerType,
          enabled: parsed.enabled,
          conditions: normalizedConditions,
          template_config: parsed.templateConfig,
          channel_config: parsed.channelConfig,
        },
      ],
      { onConflict: "business_id,trigger_type" }
    )
    .select("*")
    .single();

  if (resp.error || !resp.data) {
    throw normalizeInsForgeError(
      resp.error ??
        new PulsoBackendError({
          code: "INTERNAL_ERROR",
          message: "No se pudo guardar la regla de automatización.",
          correlationId,
        }),
      "No se pudo guardar la regla de automatización.",
      correlationId
    );
  }

  return normalizePhase1AutomationRow(
    parsed.businessId,
    parsed.triggerType,
    resp.data as Record<string, unknown>
  );
}
