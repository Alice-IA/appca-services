import type { InsForgeClient } from "@insforge/sdk";
import {
  PulsoBackendError,
  createCorrelationId,
  normalizeInsForgeError,
} from "@/lib/insforge/errors";
import { requireBusinessRole } from "@/lib/security/tenant-auth";
import type { CommunicationChannel } from "@/lib/types/domain";
import { uuidSchema } from "@/lib/validation/pulso-schemas";
import {
  PHASE1_AUTOMATION_TRIGGERS,
  normalizeAutomationChannelConfig,
  normalizeAutomationTemplateConfig,
  normalizePhase1AutomationRow,
  normalizePhase1Conditions,
  resolveEnabledChannels,
  sanitizeBusinessTimezone,
  type AutomationChannelConfig,
  type AutomationTemplateConfig,
  type BirthdayAutomationConditions,
  type InactiveCustomerAutomationConditions,
  type Phase1AutomationRule,
  type Phase1AutomationTrigger,
} from "./automation-rules";

export interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  isoDate: string;
}

export type AutomationSkipReasonCode =
  | "RULE_DISABLED"
  | "NO_CHANNELS_ENABLED"
  | "MISSING_BIRTH_DATE"
  | "NO_RECORDED_VISIT"
  | "NO_PROMOTIONAL_CONSENT"
  | "MISSING_CHANNEL_DESTINATION"
  | "ALREADY_NOTIFIED";

export interface AutomationPreviewRecipient {
  customerId: string;
  customerName: string;
  customerEmail: string | null;
  loyaltyAccountId: string | null;
  channels: CommunicationChannel[];
  reason: string;
  detail: string;
  cycleKey: string;
  birthDate?: string | null;
  birthdayDate?: string | null;
  lastVisitAt?: string | null;
  daysSinceLastVisit?: number | null;
}

export interface AutomationSkippedItem {
  customerId: string;
  customerName: string;
  channel?: CommunicationChannel;
  reasonCode: AutomationSkipReasonCode;
  reason: string;
}

export interface RuleEvaluationCounts {
  totalActiveCustomers: number;
  matchedTrigger: number;
  notDueCount: number;
  wouldNotifyCustomers: number;
  wouldNotifyDeliveries: number;
  enqueuedDeliveries: number;
  deduplicatedConcurrent: number;
  skippedMissingDate: number;
  skippedNoVisit: number;
  skippedNoConsent: number;
  skippedNoDestination: number;
  skippedAlreadyNotified: number;
}

export interface RuleEvaluationReport {
  triggerType: Phase1AutomationTrigger;
  rule: Phase1AutomationRule;
  dryRun: boolean;
  evaluated: boolean;
  skipRuleReason?: string;
  wouldNotify: AutomationPreviewRecipient[];
  skipped: AutomationSkippedItem[];
  counts: RuleEvaluationCounts;
}

export interface BusinessAutomationEvaluationResult {
  businessId: string;
  businessName: string;
  businessTimezone: string;
  evaluatedAt: string;
  localDate: string;
  dryRun: boolean;
  rules: RuleEvaluationReport[];
  totalEnqueued: number;
  totalDeduplicatedConcurrent: number;
}

export interface AutomationRuleOverrideInput {
  triggerType: Phase1AutomationTrigger;
  conditions?: Record<string, unknown>;
  templateConfig?: Partial<AutomationTemplateConfig>;
  channelConfig?: Partial<AutomationChannelConfig>;
}

const MS_PER_DAY = 86_400_000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function formatIsoDate(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getLocalDatePartsInTimezone(
  date: Date,
  timeZone: string
): LocalDateParts {
  const safeTz = sanitizeBusinessTimezone(timeZone);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = Number(parts.find((p) => p.type === "year")?.value ?? 1970);
  const month = Number(parts.find((p) => p.type === "month")?.value ?? 1);
  const day = Number(parts.find((p) => p.type === "day")?.value ?? 1);
  return {
    year,
    month,
    day,
    isoDate: formatIsoDate(year, month, day),
  };
}

export function addCalendarDays(
  parts: Pick<LocalDateParts, "year" | "month" | "day">,
  days: number
): LocalDateParts {
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  const year = utc.getUTCFullYear();
  const month = utc.getUTCMonth() + 1;
  const day = utc.getUTCDate();
  return {
    year,
    month,
    day,
    isoDate: formatIsoDate(year, month, day),
  };
}

export function diffCalendarDays(
  from: Pick<LocalDateParts, "year" | "month" | "day">,
  to: Pick<LocalDateParts, "year" | "month" | "day">
): number {
  const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
  const toUtc = Date.UTC(to.year, to.month - 1, to.day);
  return Math.floor((toUtc - fromUtc) / MS_PER_DAY);
}

export function parseBirthDate(raw: unknown): LocalDateParts | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    year,
    month,
    day,
    isoDate: formatIsoDate(year, month, day),
  };
}

export function matchesBirthdayOnLocalDate(params: {
  birthDate: LocalDateParts;
  todayLocal: LocalDateParts;
  daysBefore: number;
}): { matched: true; occurrenceYear: number; birthdayDateIso: string } | { matched: false } {
  const target = addCalendarDays(params.todayLocal, Math.max(0, Math.trunc(params.daysBefore)));
  const effectiveDay =
    params.birthDate.month === 2 &&
    params.birthDate.day === 29 &&
    !isLeapYear(target.year)
      ? 28
      : params.birthDate.day;

  if (
    params.birthDate.month === target.month &&
    effectiveDay === target.day
  ) {
    return {
      matched: true,
      occurrenceYear: target.year,
      birthdayDateIso: target.isoDate,
    };
  }
  return { matched: false };
}

export function buildBirthdayAutomationDedupKey(params: {
  occurrenceYear: number;
  customerId: string;
  channel: CommunicationChannel;
}): string {
  return `auto:BIRTHDAY:${params.occurrenceYear}:${params.customerId}:${params.channel}`;
}

export function buildInactivityAutomationDedupKey(params: {
  lastVisitIso: string;
  customerId: string;
  channel: CommunicationChannel;
}): string {
  return `auto:INACTIVE_CUSTOMER:${params.lastVisitIso}:${params.customerId}:${params.channel}`;
}

function isMissingAutomationRpcError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = String(e.code ?? "");
  if (code === "PGRST202" || code === "42883") return true;
  const msg = String(e.message ?? "").toLowerCase();
  return (
    msg.includes("could not find the function") ||
    msg.includes("rpc_enqueue_automation_notification") ||
    msg.includes("unexpected rpc") ||
    msg === "not found"
  );
}

function buildAtomicAutomationMigrationRequiredError(
  correlationId: string
): PulsoBackendError {
  return new PulsoBackendError({
    code: "CONFIGURATION_ERROR",
    status: 503,
    message:
      "El encolado atómico de automatizaciones requiere la migración 0018 (rpc_enqueue_automation_notification), que aún no está disponible en la base de datos. No se creó ninguna notificación ni se encoló ningún envío.",
    correlationId,
  });
}

function formatChannelLabel(channel: CommunicationChannel): string {
  if (channel === "EMAIL") return "Correo electrónico";
  if (channel === "GOOGLE_WALLET") return "Google Wallet";
  return "Apple Wallet";
}

function createEmptyCounts(totalActiveCustomers: number): RuleEvaluationCounts {
  return {
    totalActiveCustomers,
    matchedTrigger: 0,
    notDueCount: 0,
    wouldNotifyCustomers: 0,
    wouldNotifyDeliveries: 0,
    enqueuedDeliveries: 0,
    deduplicatedConcurrent: 0,
    skippedMissingDate: 0,
    skippedNoVisit: 0,
    skippedNoConsent: 0,
    skippedNoDestination: 0,
    skippedAlreadyNotified: 0,
  };
}

/**
 * Evaluates Phase-1 automations (BIRTHDAY and INACTIVE_CUSTOMER) for a single business
 * using the business's IANA timezone (`businesses.timezone`).
 *
 * Guarantees:
 * - Dry-run (`dryRun: true`) performs ZERO writes and sends ZERO external messages.
 * - Live run (`dryRun: false`) enqueues `public.notifications` + `public.outbox_events`
 *   (`notification.requested`) strictly for enabled rules, reusing the existing Outbox
 *   dispatcher without deducting manual campaign quota or mutating balances/QR.
 * - Explicit per-channel PROMOTIONAL consent is required here AND re-verified live inside
 *   `processNotificationOutboxEvent` right before sending.
 * - Concurrent live runs are deduplicated via PostgreSQL's `uq_notifications_dedup`
 *   (`(business_id, deduplication_key)`), preventing duplicate notifications or outbox events.
 */
export async function evaluateBusinessAutomations(params: {
  adminClient: InsForgeClient;
  businessId: string;
  triggerType?: Phase1AutomationTrigger;
  dryRun: boolean;
  includeDisabledInDryRun?: boolean;
  ruleOverride?: AutomationRuleOverrideInput | null;
  now?: Date;
  actorUserId?: string | null;
  correlationId?: string;
}): Promise<BusinessAutomationEvaluationResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);
  const now = params.now ?? new Date();
  const dryRun = params.dryRun;
  const includeDisabledInDryRun = params.includeDisabledInDryRun ?? true;

  const targetTriggers: Phase1AutomationTrigger[] = params.triggerType
    ? [params.triggerType]
    : [...PHASE1_AUTOMATION_TRIGGERS];

  const bizResp = await params.adminClient.database
    .from("businesses")
    .select("id, name, timezone, status")
    .eq("id", businessId)
    .maybeSingle();

  if (bizResp.error) {
    throw normalizeInsForgeError(
      bizResp.error,
      "No fue posible consultar la configuración del negocio.",
      correlationId
    );
  }

  const business = bizResp.data as {
    id: string;
    name?: string;
    timezone?: string;
    status?: string;
  } | null;

  const businessTimezone = sanitizeBusinessTimezone(business?.timezone);
  const localToday = getLocalDatePartsInTimezone(now, businessTimezone);
  const businessName = business?.name?.trim() || "Negocio";

  if (!business || (business.status && business.status !== "ACTIVE")) {
    return {
      businessId,
      businessName,
      businessTimezone,
      evaluatedAt: now.toISOString(),
      localDate: localToday.isoDate,
      dryRun,
      rules: [],
      totalEnqueued: 0,
      totalDeduplicatedConcurrent: 0,
    };
  }

  const needInactivity = targetTriggers.includes("INACTIVE_CUSTOMER");

  const [
    autoResp,
    customersResp,
    consentsResp,
    accountsResp,
    passesResp,
    opsResp,
    existingNotifsResp,
  ] = await Promise.all([
    params.adminClient.database
      .from("notification_automations")
      .select("*")
      .eq("business_id", businessId)
      .in("trigger_type", targetTriggers),
    params.adminClient.database
      .from("customers")
      .select("id, full_name, email, birth_date, status")
      .eq("business_id", businessId)
      .eq("status", "ACTIVE"),
    params.adminClient.database
      .from("customer_consents")
      .select("customer_id, channel, purpose, consent_status")
      .eq("business_id", businessId),
    params.adminClient.database
      .from("loyalty_accounts")
      .select("id, customer_id, program_id, status")
      .eq("business_id", businessId)
      .eq("status", "ACTIVE"),
    params.adminClient.database
      .from("wallet_passes")
      .select("loyalty_account_id, platform, status")
      .eq("business_id", businessId)
      .eq("status", "ACTIVE"),
    needInactivity
      ? params.adminClient.database
          .from("commercial_operations")
          .select("customer_id, loyalty_account_id, operation_type, status, occurred_at")
          .eq("business_id", businessId)
          .eq("status", "COMPLETED")
          .in("operation_type", ["PURCHASE", "VISIT"])
      : Promise.resolve({ data: [], error: null }),
    params.adminClient.database
      .from("notifications")
      .select("id, deduplication_key, status")
      .eq("business_id", businessId),
  ]);

  if (autoResp.error) {
    throw normalizeInsForgeError(
      autoResp.error,
      "No fue posible consultar las automatizaciones.",
      correlationId
    );
  }
  if (customersResp.error) {
    throw normalizeInsForgeError(
      customersResp.error,
      "No fue posible consultar los clientes activos.",
      correlationId
    );
  }

  const rawAutoMap = new Map<string, Record<string, unknown>>();
  for (const row of (autoResp.data ?? []) as Array<Record<string, unknown>>) {
    if (typeof row.trigger_type === "string") {
      rawAutoMap.set(row.trigger_type, row);
    }
  }

  const customers = (customersResp.data ?? []) as Array<{
    id: string;
    full_name: string;
    email?: string | null;
    birth_date?: string | null;
    status?: string;
  }>;

  // Build explicit per-channel consent maps (no cross-channel fallback)
  const promoConsent = new Map<string, string>();
  const opConsent = new Map<string, string>();
  for (const c of (consentsResp.data ?? []) as Array<{
    customer_id: string;
    channel?: string;
    purpose?: string;
    consent_status?: string;
  }>) {
    if (!c.customer_id || !c.channel || !c.consent_status) continue;
    const purpose = c.purpose ?? "PROMOTIONAL";
    if (purpose === "PROMOTIONAL") {
      promoConsent.set(`${c.customer_id}:${c.channel}`, c.consent_status);
    } else if (purpose === "OPERATIONAL") {
      opConsent.set(`${c.customer_id}:${c.channel}`, c.consent_status);
    }
  }

  const hasPromotionalConsent = (
    customerId: string,
    channel: CommunicationChannel
  ): boolean => {
    if (promoConsent.get(`${customerId}:${channel}`) !== "GRANTED") {
      return false;
    }
    if (channel === "GOOGLE_WALLET" || channel === "APPLE_WALLET") {
      if (opConsent.get(`${customerId}:${channel}`) === "REVOKED") {
        return false;
      }
    }
    return true;
  };

  // Map active accounts and active wallet passes per customer
  const accountsByCustomer = new Map<string, string[]>();
  for (const acc of (accountsResp.data ?? []) as Array<{
    id: string;
    customer_id: string;
  }>) {
    const list = accountsByCustomer.get(acc.customer_id) ?? [];
    list.push(acc.id);
    accountsByCustomer.set(acc.customer_id, list);
  }

  const activeGooglePassAccounts = new Set<string>();
  const activeApplePassAccounts = new Set<string>();
  for (const wp of (passesResp.data ?? []) as Array<{
    loyalty_account_id?: string;
    platform?: string;
  }>) {
    const accId = String(wp.loyalty_account_id ?? "");
    if (!accId) continue;
    if (wp.platform === "GOOGLE") activeGooglePassAccounts.add(accId);
    if (wp.platform === "APPLE") activeApplePassAccounts.add(accId);
  }

  const resolveAccountForChannel = (
    customerId: string,
    channel: CommunicationChannel,
    preferredAccountId?: string | null
  ): string | null => {
    const accounts = accountsByCustomer.get(customerId) ?? [];
    if (channel === "EMAIL") {
      return preferredAccountId ?? accounts[0] ?? null;
    }
    const passSet =
      channel === "GOOGLE_WALLET"
        ? activeGooglePassAccounts
        : activeApplePassAccounts;
    if (preferredAccountId && passSet.has(preferredAccountId)) {
      return preferredAccountId;
    }
    return accounts.find((id) => passSet.has(id)) ?? null;
  };

  // Map latest completed PURCHASE/VISIT per customer (for INACTIVE_CUSTOMER)
  const latestVisitByCustomer = new Map<
    string,
    { occurredAtIso: string; occurredAtMs: number; loyaltyAccountId: string | null }
  >();
  for (const op of (opsResp.data ?? []) as Array<{
    customer_id?: string;
    loyalty_account_id?: string | null;
    operation_type?: string;
    status?: string;
    occurred_at?: string;
  }>) {
    if (!op.customer_id || !op.occurred_at) continue;
    if (op.status && op.status !== "COMPLETED") continue;
    if (
      op.operation_type &&
      op.operation_type !== "PURCHASE" &&
      op.operation_type !== "VISIT"
    ) {
      continue;
    }
    const ms = Date.parse(op.occurred_at);
    if (!Number.isFinite(ms)) continue;
    const prev = latestVisitByCustomer.get(op.customer_id);
    if (!prev || ms > prev.occurredAtMs) {
      latestVisitByCustomer.set(op.customer_id, {
        occurredAtIso: new Date(ms).toISOString(),
        occurredAtMs: ms,
        loyaltyAccountId: op.loyalty_account_id ?? null,
      });
    }
  }

  // Existing automation deduplication keys already persisted in public.notifications
  const existingDedupKeys = new Set<string>();
  for (const n of (existingNotifsResp.data ?? []) as Array<{
    deduplication_key?: string | null;
  }>) {
    if (typeof n.deduplication_key === "string" && n.deduplication_key.startsWith("auto:")) {
      existingDedupKeys.add(n.deduplication_key);
    }
  }

  const ruleReports: RuleEvaluationReport[] = [];
  let totalEnqueued = 0;
  let totalDeduplicatedConcurrent = 0;

  for (const trigger of targetTriggers) {
    let rule = normalizePhase1AutomationRow(
      businessId,
      trigger,
      rawAutoMap.get(trigger) ?? null
    );

    if (dryRun && params.ruleOverride && params.ruleOverride.triggerType === trigger) {
      rule = {
        ...rule,
        conditions: params.ruleOverride.conditions
          ? normalizePhase1Conditions(trigger, params.ruleOverride.conditions)
          : rule.conditions,
        templateConfig: params.ruleOverride.templateConfig
          ? normalizeAutomationTemplateConfig(
              {
                ...rule.templateConfig,
                ...params.ruleOverride.templateConfig,
              },
              rule.templateConfig
            )
          : rule.templateConfig,
        channelConfig: params.ruleOverride.channelConfig
          ? normalizeAutomationChannelConfig(
              {
                ...rule.channelConfig,
                ...params.ruleOverride.channelConfig,
              },
              rule.channelConfig
            )
          : rule.channelConfig,
      };
    }

    const counts = createEmptyCounts(customers.length);
    const wouldNotify: AutomationPreviewRecipient[] = [];
    const skipped: AutomationSkippedItem[] = [];

    if (!rule.enabled && (!dryRun || !includeDisabledInDryRun)) {
      ruleReports.push({
        triggerType: trigger,
        rule,
        dryRun,
        evaluated: false,
        skipRuleReason: "La regla está desactivada.",
        wouldNotify,
        skipped,
        counts,
      });
      continue;
    }

    const enabledChannels = resolveEnabledChannels(rule.channelConfig);
    if (enabledChannels.length === 0) {
      ruleReports.push({
        triggerType: trigger,
        rule,
        dryRun,
        evaluated: false,
        skipRuleReason: "No hay canales habilitados en la regla.",
        wouldNotify,
        skipped,
        counts,
      });
      continue;
    }

    const notificationType =
      trigger === "BIRTHDAY" ? "BIRTHDAY_GREETING" : "INACTIVE_REMINDER";

    for (const customer of customers) {
      let cycleKey = "";
      let matchReason = "";
      let matchDetail = "";
      let birthDateIso: string | null = null;
      let birthdayDateIso: string | null = null;
      let lastVisitAt: string | null = null;
      let daysSinceLastVisit: number | null = null;
      let preferredAccountId: string | null = null;

      if (trigger === "BIRTHDAY") {
        const parsedBirth = parseBirthDate(customer.birth_date);
        if (!parsedBirth) {
          counts.skippedMissingDate += 1;
          skipped.push({
            customerId: customer.id,
            customerName: customer.full_name,
            reasonCode: "MISSING_BIRTH_DATE",
            reason: "Sin fecha de cumpleaños registrada.",
          });
          continue;
        }
        const daysBefore = (rule.conditions as BirthdayAutomationConditions).daysBefore;
        const match = matchesBirthdayOnLocalDate({
          birthDate: parsedBirth,
          todayLocal: localToday,
          daysBefore,
        });
        if (!match.matched) {
          counts.notDueCount += 1;
          continue;
        }
        counts.matchedTrigger += 1;
        birthDateIso = parsedBirth.isoDate;
        birthdayDateIso = match.birthdayDateIso;
        cycleKey = `BIRTHDAY:${match.occurrenceYear}`;
        matchReason =
          daysBefore === 0
            ? `Cumple años hoy (${match.birthdayDateIso}, zona horaria ${businessTimezone}).`
            : `Cumple años en ${daysBefore} día(s) (${match.birthdayDateIso}, zona horaria ${businessTimezone}).`;
        matchDetail = `Ocurrencia ${match.occurrenceYear}`;
      } else {
        const latestVisit = latestVisitByCustomer.get(customer.id);
        if (!latestVisit) {
          counts.skippedNoVisit += 1;
          skipped.push({
            customerId: customer.id,
            customerName: customer.full_name,
            reasonCode: "NO_RECORDED_VISIT",
            reason: "Sin visitas registradas.",
          });
          continue;
        }
        const inactivityDays = (
          rule.conditions as InactiveCustomerAutomationConditions
        ).inactivityDays;
        const lastVisitLocal = getLocalDatePartsInTimezone(
          new Date(latestVisit.occurredAtMs),
          businessTimezone
        );
        const daysInactive = diffCalendarDays(lastVisitLocal, localToday);
        if (daysInactive < inactivityDays) {
          counts.notDueCount += 1;
          continue;
        }
        counts.matchedTrigger += 1;
        lastVisitAt = latestVisit.occurredAtIso;
        daysSinceLastVisit = daysInactive;
        preferredAccountId = latestVisit.loyaltyAccountId;
        cycleKey = `INACTIVE_CUSTOMER:${latestVisit.occurredAtIso}`;
        matchReason = `Lleva ${daysInactive} día(s) sin visitar (umbral: ${inactivityDays} días, última visita: ${lastVisitLocal.isoDate}).`;
        matchDetail = `Ciclo desde ${lastVisitLocal.isoDate}`;
      }

      const eligibleChannels: CommunicationChannel[] = [];
      let chosenAccountId: string | null = preferredAccountId;

      for (const channel of enabledChannels) {
        const deduplicationKey =
          trigger === "BIRTHDAY"
            ? buildBirthdayAutomationDedupKey({
                occurrenceYear: Number(cycleKey.split(":")[1]),
                customerId: customer.id,
                channel,
              })
            : buildInactivityAutomationDedupKey({
                lastVisitIso: lastVisitAt!,
                customerId: customer.id,
                channel,
              });

        if (existingDedupKeys.has(deduplicationKey)) {
          counts.skippedAlreadyNotified += 1;
          skipped.push({
            customerId: customer.id,
            customerName: customer.full_name,
            channel,
            reasonCode: "ALREADY_NOTIFIED",
            reason:
              trigger === "BIRTHDAY"
                ? `Ya se avisó por ${formatChannelLabel(channel)} para este cumpleaños (${matchDetail}).`
                : `Ya se envió el recordatorio por ${formatChannelLabel(channel)} en este ciclo de inactividad (${matchDetail}).`,
          });
          continue;
        }

        if (!hasPromotionalConsent(customer.id, channel)) {
          counts.skippedNoConsent += 1;
          skipped.push({
            customerId: customer.id,
            customerName: customer.full_name,
            channel,
            reasonCode: "NO_PROMOTIONAL_CONSENT",
            reason: `Sin consentimiento promocional explícito en ${formatChannelLabel(channel)}.`,
          });
          continue;
        }

        // Verify valid destination per channel
        const accountIdForChannel = resolveAccountForChannel(
          customer.id,
          channel,
          preferredAccountId
        );
        if (channel === "EMAIL") {
          const email = customer.email?.trim();
          if (!email) {
            counts.skippedNoDestination += 1;
            skipped.push({
              customerId: customer.id,
              customerName: customer.full_name,
              channel,
              reasonCode: "MISSING_CHANNEL_DESTINATION",
              reason: "El cliente no tiene correo electrónico registrado.",
            });
            continue;
          }
        } else if (!accountIdForChannel) {
          counts.skippedNoDestination += 1;
          skipped.push({
            customerId: customer.id,
            customerName: customer.full_name,
            channel,
            reasonCode: "MISSING_CHANNEL_DESTINATION",
            reason:
              channel === "GOOGLE_WALLET"
                ? "El cliente no tiene pase activo de Google Wallet."
                : "El cliente no tiene pase activo de Apple Wallet.",
          });
          continue;
        }

        if (!chosenAccountId && accountIdForChannel) {
          chosenAccountId = accountIdForChannel;
        }

        if (dryRun) {
          eligibleChannels.push(channel);
          continue;
        }

        // Live enqueue: ONE single PostgreSQL transaction (migration 0018) that
        // atomically deduplicates & inserts `public.notifications` AND publishes
        // `notification.requested` to `public.outbox_events`. Fails closed if 0018
        // is not available (no non-atomic fallback).
        if (typeof params.adminClient.database.rpc !== "function") {
          throw buildAtomicAutomationMigrationRequiredError(correlationId);
        }

        let rpcResp: { data: unknown; error: unknown } | null = null;
        try {
          rpcResp = await params.adminClient.database.rpc(
            "rpc_enqueue_automation_notification",
            {
              p_business_id: businessId,
              p_customer_id: customer.id,
              p_loyalty_account_id: accountIdForChannel,
              p_channel: channel,
              p_notification_type: notificationType,
              p_deduplication_key: deduplicationKey,
              p_title: rule.templateConfig.title,
              p_message: rule.templateConfig.message,
              p_automation_id: rule.id,
              p_automation_trigger: trigger,
              p_actor_user_id: params.actorUserId ?? null,
              p_correlation_id: correlationId,
            }
          );
        } catch (rpcThrown) {
          if (isMissingAutomationRpcError(rpcThrown)) {
            throw buildAtomicAutomationMigrationRequiredError(correlationId);
          }
          throw normalizeInsForgeError(
            rpcThrown,
            "No fue posible encolar atómicamente la notificación automática.",
            correlationId
          );
        }

        if (!rpcResp) {
          throw buildAtomicAutomationMigrationRequiredError(correlationId);
        }

        if (rpcResp.error) {
          if (isMissingAutomationRpcError(rpcResp.error)) {
            throw buildAtomicAutomationMigrationRequiredError(correlationId);
          }
          throw normalizeInsForgeError(
            rpcResp.error,
            "No fue posible encolar atómicamente la notificación automática.",
            correlationId
          );
        }

        if (!rpcResp.data || typeof rpcResp.data !== "object") {
          throw buildAtomicAutomationMigrationRequiredError(correlationId);
        }

        const rpcResult = rpcResp.data as {
          enqueued?: boolean;
          deduplicated?: boolean;
          notificationId?: string | null;
        };

        if (rpcResult.deduplicated || !rpcResult.enqueued) {
          counts.deduplicatedConcurrent += 1;
          totalDeduplicatedConcurrent += 1;
          existingDedupKeys.add(deduplicationKey);
          continue;
        }

        existingDedupKeys.add(deduplicationKey);
        eligibleChannels.push(channel);
        counts.enqueuedDeliveries += 1;
        totalEnqueued += 1;
      }

      if (eligibleChannels.length > 0) {
        counts.wouldNotifyCustomers += 1;
        counts.wouldNotifyDeliveries += eligibleChannels.length;
        wouldNotify.push({
          customerId: customer.id,
          customerName: customer.full_name,
          customerEmail: customer.email ?? null,
          loyaltyAccountId: chosenAccountId,
          channels: eligibleChannels,
          reason: matchReason,
          detail: matchDetail,
          cycleKey,
          birthDate: birthDateIso,
          birthdayDate: birthdayDateIso,
          lastVisitAt,
          daysSinceLastVisit,
        });
      }
    }

    ruleReports.push({
      triggerType: trigger,
      rule,
      dryRun,
      evaluated: true,
      wouldNotify,
      skipped,
      counts,
    });
  }

  return {
    businessId,
    businessName,
    businessTimezone,
    evaluatedAt: now.toISOString(),
    localDate: localToday.isoDate,
    dryRun,
    rules: ruleReports,
    totalEnqueued,
    totalDeduplicatedConcurrent,
  };
}

/**
 * Authenticated Dashboard dry-run preview (OWNER / ADMIN).
 * Always runs with `dryRun: true` and NEVER sends or persists messages.
 */
export async function previewBusinessAutomations(params: {
  adminClient: InsForgeClient;
  actorUserId: string;
  businessId: string;
  triggerType?: Phase1AutomationTrigger;
  ruleOverride?: AutomationRuleOverrideInput | null;
  referenceDate?: Date;
  correlationId?: string;
}): Promise<BusinessAutomationEvaluationResult> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const businessId = uuidSchema.parse(params.businessId);

  await requireBusinessRole({
    client: params.adminClient,
    userId: params.actorUserId,
    businessId,
    allowedRoles: ["OWNER", "ADMIN"],
    correlationId,
  });

  return evaluateBusinessAutomations({
    adminClient: params.adminClient,
    businessId,
    triggerType: params.triggerType,
    dryRun: true,
    includeDisabledInDryRun: true,
    ruleOverride: params.ruleOverride,
    now: params.referenceDate,
    actorUserId: params.actorUserId,
    correlationId,
  });
}

/**
 * Scheduled multi-tenant runner (invoked by cron endpoint with secret when enabled).
 * Evaluates ONLY businesses with at least one enabled Phase-1 rule (unless `dryRun: true`
 * with an explicit `businessId`).
 */
export async function runScheduledAutomationsEvaluation(params: {
  adminClient: InsForgeClient;
  businessId?: string;
  triggerType?: Phase1AutomationTrigger;
  dryRun?: boolean;
  now?: Date;
  correlationId?: string;
}): Promise<{
  dryRun: boolean;
  evaluatedAt: string;
  businessesEvaluated: number;
  totalEnqueued: number;
  totalDeduplicatedConcurrent: number;
  results: BusinessAutomationEvaluationResult[];
}> {
  const correlationId = params.correlationId ?? createCorrelationId();
  const now = params.now ?? new Date();
  const dryRun = params.dryRun ?? false;

  let businessIds: string[];
  if (params.businessId) {
    businessIds = [uuidSchema.parse(params.businessId)];
  } else {
    const enabledRulesResp = await params.adminClient.database
      .from("notification_automations")
      .select("business_id, trigger_type")
      .eq("enabled", true)
      .in(
        "trigger_type",
        params.triggerType ? [params.triggerType] : [...PHASE1_AUTOMATION_TRIGGERS]
      );

    if (enabledRulesResp.error) {
      throw normalizeInsForgeError(
        enabledRulesResp.error,
        "No fue posible listar negocios con automatizaciones activas.",
        correlationId
      );
    }

    businessIds = Array.from(
      new Set(
        ((enabledRulesResp.data ?? []) as Array<{ business_id?: string }>)
          .map((r) => String(r.business_id ?? ""))
          .filter(Boolean)
      )
    );
  }

  const results: BusinessAutomationEvaluationResult[] = [];
  let totalEnqueued = 0;
  let totalDeduplicatedConcurrent = 0;

  for (const bizId of businessIds) {
    const res = await evaluateBusinessAutomations({
      adminClient: params.adminClient,
      businessId: bizId,
      triggerType: params.triggerType,
      dryRun,
      includeDisabledInDryRun: dryRun,
      now,
      correlationId,
    });
    results.push(res);
    totalEnqueued += res.totalEnqueued;
    totalDeduplicatedConcurrent += res.totalDeduplicatedConcurrent;
  }

  return {
    dryRun,
    evaluatedAt: now.toISOString(),
    businessesEvaluated: results.length,
    totalEnqueued,
    totalDeduplicatedConcurrent,
    results,
  };
}
