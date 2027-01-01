"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  Mail,
  RefreshCw,
  Save,
  Smartphone,
} from "lucide-react";
import { apiRequest } from "@/lib/api/dashboard-client";
import type {
  AutomationChannelConfig,
  BirthdayAutomationConditions,
  InactiveCustomerAutomationConditions,
  Phase1AutomationRule,
  Phase1AutomationTrigger,
} from "@/lib/features/notifications/automation-rules";
import type {
  BusinessAutomationEvaluationResult,
  RuleEvaluationReport,
} from "@/lib/features/notifications/automation-evaluator";
import type { CommunicationChannel } from "@/lib/types/domain";

interface AutomationsGetPayload {
  businessId: string;
  businessTimezone: string;
  rules: Phase1AutomationRule[];
  channelReadiness: Record<
    CommunicationChannel,
    { channel: CommunicationChannel; configured: boolean; reason?: string }
  >;
}

interface RuleFormState {
  enabled: boolean;
  daysValue: number;
  title: string;
  message: string;
  channelConfig: AutomationChannelConfig;
  persisted: boolean;
  updatedAt: string | null;
}

const RULE_META: Record<
  Phase1AutomationTrigger,
  {
    name: string;
    subtitle: string;
    daysLabel: string;
    daysHint: string;
    minDays: number;
    maxDays: number;
  }
> = {
  BIRTHDAY: {
    name: "Cumpleaños",
    subtitle:
      "Omite clientes sin fecha de cumpleaños y evita repetir el aviso para el mismo cumpleaños.",
    daysLabel: "Días antes del cumpleaños",
    daysHint: "0 = el mismo día del cumpleaños (máximo 30 días antes).",
    minDays: 0,
    maxDays: 30,
  },
  INACTIVE_CUSTOMER: {
    name: "Última visita",
    subtitle:
      "Usa la última visita registrada y envía como máximo un recordatorio por ciclo de inactividad.",
    daysLabel: "Días desde la última visita",
    daysHint:
      "Si el cliente vuelve a visitar, se reinicia el contador para un ciclo nuevo.",
    minDays: 1,
    maxDays: 365,
  },
};

function ruleToFormState(rule: Phase1AutomationRule): RuleFormState {
  const daysValue =
    rule.triggerType === "BIRTHDAY"
      ? (rule.conditions as BirthdayAutomationConditions).daysBefore
      : (rule.conditions as InactiveCustomerAutomationConditions).inactivityDays;
  return {
    enabled: rule.enabled,
    daysValue,
    title: rule.templateConfig.title,
    message: rule.templateConfig.message,
    channelConfig: { ...rule.channelConfig },
    persisted: rule.persisted,
    updatedAt: rule.updatedAt,
  };
}

function channelName(channel: CommunicationChannel): string {
  if (channel === "EMAIL") return "Correo";
  if (channel === "GOOGLE_WALLET") return "Google Wallet";
  return "Apple Wallet";
}

export interface Phase1AutomationsPanelProps {
  businessId: string | null;
  backendConfigured: boolean;
  compact?: boolean;
  onSaved?: () => void;
}

export function Phase1AutomationsPanel({
  businessId,
  backendConfigured,
  compact = false,
  onSaved,
}: Phase1AutomationsPanelProps) {
  const [loading, setLoading] = useState(false);
  const [businessTimezone, setBusinessTimezone] = useState<string>(
    "America/Mexico_City"
  );
  const [channelReadiness, setChannelReadiness] = useState<
    AutomationsGetPayload["channelReadiness"] | null
  >(null);
  const [forms, setForms] = useState<
    Record<Phase1AutomationTrigger, RuleFormState> | null
  >(null);
  const [savingTrigger, setSavingTrigger] =
    useState<Phase1AutomationTrigger | null>(null);
  const [previewingTrigger, setPreviewingTrigger] =
    useState<Phase1AutomationTrigger | null>(null);
  const [previews, setPreviews] = useState<
    Partial<
      Record<
        Phase1AutomationTrigger,
        {
          localDate: string;
          businessTimezone: string;
          report: RuleEvaluationReport;
        }
      >
    >
  >({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const loadRules = useCallback(
    async (signal?: AbortSignal) => {
      if (!backendConfigured || !businessId) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await apiRequest<AutomationsGetPayload>(
          `/api/notifications/automations?businessId=${encodeURIComponent(businessId)}`,
          { method: "GET", signal }
        );
        if (signal?.aborted) return;
        if (!res.ok) {
          setErrorMsg(res.error.message);
          return;
        }
        setBusinessTimezone(res.data.businessTimezone);
        setChannelReadiness(res.data.channelReadiness);
        const birthday = res.data.rules.find(
          (r) => r.triggerType === "BIRTHDAY"
        );
        const inactive = res.data.rules.find(
          (r) => r.triggerType === "INACTIVE_CUSTOMER"
        );
        if (birthday && inactive) {
          setForms({
            BIRTHDAY: ruleToFormState(birthday),
            INACTIVE_CUSTOMER: ruleToFormState(inactive),
          });
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setErrorMsg("No fue posible cargar las reglas de automatización.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [backendConfigured, businessId]
  );

  useEffect(() => {
    if (!backendConfigured || !businessId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadRules(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [backendConfigured, businessId, loadRules]);

  const updateForm = (
    trigger: Phase1AutomationTrigger,
    updater: (prev: RuleFormState) => RuleFormState
  ) => {
    setForms((prev) => {
      if (!prev) return prev;
      return { ...prev, [trigger]: updater(prev[trigger]) };
    });
  };

  const handleSave = async (trigger: Phase1AutomationTrigger) => {
    if (!businessId || !backendConfigured || !forms) return;
    const form = forms[trigger];
    setSavingTrigger(trigger);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const conditions =
        trigger === "BIRTHDAY"
          ? { daysBefore: form.daysValue }
          : { inactivityDays: form.daysValue };

      const res = await apiRequest<{ automation: Record<string, unknown> }>(
        "/api/notifications/automations",
        {
          method: "PUT",
          body: JSON.stringify({
            businessId,
            triggerType: trigger,
            enabled: form.enabled,
            conditions,
            templateConfig: {
              title: form.title,
              message: form.message,
            },
            channelConfig: form.channelConfig,
          }),
        }
      );

      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }

      await loadRules();
      setNoticeMsg(
        `Regla «${RULE_META[trigger].name}» guardada (${form.enabled ? "activa" : "apagada"}). Esta configuración es única y se sincroniza entre el editor de tarjeta y el Centro de Notificaciones.`
      );
      onSaved?.();
    } finally {
      setSavingTrigger(null);
    }
  };

  const handleDryRunPreview = async (trigger: Phase1AutomationTrigger) => {
    if (!businessId || !backendConfigured || !forms) return;
    const form = forms[trigger];
    setPreviewingTrigger(trigger);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const conditions =
        trigger === "BIRTHDAY"
          ? { daysBefore: form.daysValue }
          : { inactivityDays: form.daysValue };

      const res = await apiRequest<BusinessAutomationEvaluationResult>(
        "/api/notifications/automations/preview",
        {
          method: "POST",
          body: JSON.stringify({
            businessId,
            triggerType: trigger,
            ruleOverride: {
              triggerType: trigger,
              conditions,
              templateConfig: {
                title: form.title,
                message: form.message,
              },
              channelConfig: form.channelConfig,
            },
          }),
        }
      );

      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }

      const report = res.data.rules.find((r) => r.triggerType === trigger);
      if (report) {
        setPreviews((prev) => ({
          ...prev,
          [trigger]: {
            localDate: res.data.localDate,
            businessTimezone: res.data.businessTimezone,
            report,
          },
        }));
      }
    } finally {
      setPreviewingTrigger(null);
    }
  };

  if (!backendConfigured || !businessId) {
    return (
      <div className="rounded-2xl border border-dashed border-[#18181f]/15 bg-[#fcf9fa] p-4 text-[12.5px] text-[#17171d]/60">
        Guarda o selecciona un negocio activo para configurar las
        automatizaciones de Cumpleaños y Última visita.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#18181f]/8 bg-[#fcf9fa] px-3.5 py-2.5 text-[12px] text-[#17171d]/70">
        <div className="flex flex-wrap items-center gap-2">
          <Clock className="h-3.5 w-3.5 text-[#c84b28]" />
          <span>
            Zona horaria del negocio:{" "}
            <strong className="font-semibold text-[#17171d]">
              {businessTimezone}
            </strong>
          </span>
          <span className="text-[#17171d]/40">·</span>
          <span>
            Configuración única por regla (compartida con el editor de tarjeta y
            el Centro de Notificaciones).
          </span>
        </div>
        <button
          type="button"
          onClick={() => void loadRules()}
          disabled={loading}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#17171d]/75 hover:bg-[#f7f4f5] disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          <span>Recargar</span>
        </button>
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-500/25 bg-emerald-50 px-3.5 py-2.5 text-[12.5px] text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{noticeMsg}</span>
        </div>
      )}

      {!forms ? (
        <div className="rounded-2xl border border-[#18181f]/10 bg-white p-6 text-center text-[12.5px] text-[#17171d]/55">
          Cargando reglas de Cumpleaños y Última visita...
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 gap-4 ${compact ? "" : "xl:grid-cols-2"}`}
        >
          {(["BIRTHDAY", "INACTIVE_CUSTOMER"] as const).map((trigger) => {
            const meta = RULE_META[trigger];
            const form = forms[trigger];
            const preview = previews[trigger];
            const isSaving = savingTrigger === trigger;
            const isPreviewing = previewingTrigger === trigger;
            const anyChannelSelected =
              form.channelConfig.email ||
              form.channelConfig.googleWallet ||
              form.channelConfig.appleWallet;

            return (
              <div
                key={trigger}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-[#18181f]/10 bg-white p-4"
              >
                <div className="space-y-3.5">
                  {/* Header + Toggle */}
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-[14.5px] font-semibold text-[#17171d]">
                          {meta.name}
                        </h3>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                            form.enabled
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-[#f4f1f3] text-[#17171d]/60"
                          }`}
                        >
                          {form.enabled ? "Activa" : "Apagada"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-[#17171d]/60">
                        {meta.subtitle}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        updateForm(trigger, (prev) => ({
                          ...prev,
                          enabled: !prev.enabled,
                        }))
                      }
                      aria-pressed={form.enabled}
                      className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors ${
                        form.enabled
                          ? "bg-emerald-600 text-white hover:bg-emerald-700"
                          : "bg-[#f4f1f3] text-[#17171d]/70 hover:bg-[#fef2ed] hover:text-[#c84b28]"
                      }`}
                    >
                      {form.enabled ? "Desactivar" : "Activar"}
                    </button>
                  </div>

                  {/* Plazo */}
                  <div className="max-w-[220px]">
                    <label
                      htmlFor={`auto-days-${trigger}`}
                      className="mb-1 block text-[11.5px] font-medium text-[#17171d]/70"
                    >
                      {meta.daysLabel}
                    </label>
                    <input
                      id={`auto-days-${trigger}`}
                      type="number"
                      min={meta.minDays}
                      max={meta.maxDays}
                      value={form.daysValue}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        updateForm(trigger, (prev) => ({
                          ...prev,
                          daysValue: Number.isFinite(n)
                            ? Math.max(meta.minDays, Math.min(meta.maxDays, Math.trunc(n)))
                            : meta.minDays,
                        }));
                      }}
                      className="w-full rounded-xl border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26]/60 focus:outline-none"
                    />
                    <p className="mt-1 text-[11px] text-[#17171d]/50">
                      {meta.daysHint}
                    </p>
                  </div>

                  {/* Título y Mensaje */}
                  <div className="space-y-2.5">
                    <div>
                      <label
                        htmlFor={`auto-title-${trigger}`}
                        className="mb-1 block text-[11.5px] font-medium text-[#17171d]/70"
                      >
                        Título del aviso
                      </label>
                      <input
                        id={`auto-title-${trigger}`}
                        type="text"
                        maxLength={120}
                        value={form.title}
                        onChange={(e) =>
                          updateForm(trigger, (prev) => ({
                            ...prev,
                            title: e.target.value,
                          }))
                        }
                        className="w-full rounded-xl border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26]/60 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`auto-msg-${trigger}`}
                        className="mb-1 block text-[11.5px] font-medium text-[#17171d]/70"
                      >
                        Mensaje
                      </label>
                      <textarea
                        id={`auto-msg-${trigger}`}
                        rows={2}
                        maxLength={800}
                        value={form.message}
                        onChange={(e) =>
                          updateForm(trigger, (prev) => ({
                            ...prev,
                            message: e.target.value,
                          }))
                        }
                        className="w-full rounded-xl border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26]/60 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Canales */}
                  <div className="space-y-1.5">
                    <p className="text-[11.5px] font-medium text-[#17171d]/70">
                      Canales de envío (requiere consentimiento promocional
                      explícito por canal)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          {
                            key: "email" as const,
                            channel: "EMAIL" as const,
                            label: "Correo electrónico",
                            Icon: Mail,
                          },
                          {
                            key: "googleWallet" as const,
                            channel: "GOOGLE_WALLET" as const,
                            label: "Google Wallet",
                            Icon: Smartphone,
                          },
                          {
                            key: "appleWallet" as const,
                            channel: "APPLE_WALLET" as const,
                            label: "Apple Wallet",
                            Icon: Smartphone,
                          },
                        ]
                      ).map(({ key, channel, label, Icon }) => {
                        const checked = form.channelConfig[key];
                        const ready = channelReadiness?.[channel]?.configured;
                        return (
                          <label
                            key={key}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] transition-colors ${
                              checked
                                ? "border-[#d94f26]/40 bg-[#fef6f3] text-[#17171d]"
                                : "border-[#18181f]/12 bg-white text-[#17171d]/65"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                updateForm(trigger, (prev) => ({
                                  ...prev,
                                  channelConfig: {
                                    ...prev.channelConfig,
                                    [key]: e.target.checked,
                                  },
                                }))
                              }
                              className="h-3.5 w-3.5 accent-[#d94f26]"
                            />
                            <Icon className="h-3.5 w-3.5" />
                            <span>{label}</span>
                            {ready === false && (
                              <span
                                title={
                                  channelReadiness?.[channel]?.reason ??
                                  "No habilitado en el servidor"
                                }
                                className="rounded bg-amber-100 px-1 text-[10px] text-amber-800"
                              >
                                Pendiente
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                    {!anyChannelSelected && form.enabled && (
                      <p className="text-[11px] text-rose-700">
                        Selecciona al menos un canal para poder activar esta
                        regla.
                      </p>
                    )}
                    <p className="text-[11px] text-[#17171d]/50">
                      No descuenta cuota de campañas manuales ni modifica el
                      saldo o el código QR de la tarjeta.
                    </p>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2 border-t border-[#18181f]/8 pt-3">
                  <button
                    type="button"
                    disabled={isPreviewing || !anyChannelSelected}
                    onClick={() => void handleDryRunPreview(trigger)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#18181f]/15 bg-white px-3 py-2 text-[12px] font-medium text-[#17171d] hover:bg-[#fcf9fa] disabled:opacity-45"
                  >
                    <Eye className="h-3.5 w-3.5 text-[#c84b28]" />
                    <span>
                      {isPreviewing
                        ? "Evaluando..."
                        : "Ejecución de prueba (sin enviar)"}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={
                      isSaving || (form.enabled && !anyChannelSelected)
                    }
                    onClick={() => void handleSave(trigger)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#d94f26] px-3.5 py-2 text-[12px] font-semibold text-white hover:bg-[#c2441f] disabled:opacity-45"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{isSaving ? "Guardando..." : "Guardar regla"}</span>
                  </button>
                </div>

                {/* Dry-run preview result */}
                {preview && (
                  <div className="space-y-2.5 rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] p-3 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-[#17171d]">
                        Resultado de prueba (sin contactar a nadie)
                      </p>
                      <span className="font-mono text-[11px] text-[#17171d]/55">
                        Fecha local: {preview.localDate} (
                        {preview.businessTimezone})
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-2 text-[11.5px]">
                      <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-medium text-emerald-900">
                        Se avisaría a:{" "}
                        {preview.report.counts.wouldNotifyCustomers} cliente(s) (
                        {preview.report.counts.wouldNotifyDeliveries} envío(s))
                      </span>
                      {preview.report.counts.skippedMissingDate > 0 && (
                        <span className="rounded-md bg-slate-200/70 px-2 py-0.5 text-slate-700">
                          Sin fecha: {preview.report.counts.skippedMissingDate}
                        </span>
                      )}
                      {preview.report.counts.skippedNoVisit > 0 && (
                        <span className="rounded-md bg-slate-200/70 px-2 py-0.5 text-slate-700">
                          Sin visitas: {preview.report.counts.skippedNoVisit}
                        </span>
                      )}
                      {preview.report.counts.skippedNoConsent > 0 && (
                        <span className="rounded-md bg-amber-100 px-2 py-0.5 text-amber-900">
                          Sin consentimiento:{" "}
                          {preview.report.counts.skippedNoConsent}
                        </span>
                      )}
                      {preview.report.counts.skippedAlreadyNotified > 0 && (
                        <span className="rounded-md bg-sky-100 px-2 py-0.5 text-sky-900">
                          Ya avisados:{" "}
                          {preview.report.counts.skippedAlreadyNotified}
                        </span>
                      )}
                    </div>

                    {preview.report.wouldNotify.length === 0 ? (
                      <p className="text-[11.5px] text-[#17171d]/60">
                        Ningún cliente recibiría aviso hoy con esta
                        configuración.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-[#17171d]/55">
                          Clientes a avisar y motivo
                        </p>
                        <ul className="max-h-44 space-y-1 overflow-y-auto">
                          {preview.report.wouldNotify.map((rec) => (
                            <li
                              key={rec.customerId}
                              className="rounded-lg border border-[#18181f]/8 bg-white px-2.5 py-1.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <span className="font-medium text-[#17171d]">
                                  {rec.customerName}
                                </span>
                                <span className="text-[11px] text-[#c84b28]">
                                  {rec.channels.map(channelName).join(" · ")}
                                </span>
                              </div>
                              <p className="text-[11px] text-[#17171d]/65">
                                {rec.reason}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {preview.report.skipped.length > 0 && (
                      <details className="text-[11.5px] text-[#17171d]/70">
                        <summary className="cursor-pointer font-medium hover:text-[#17171d]">
                          Ver omitidos ({preview.report.skipped.length})
                        </summary>
                        <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto">
                          {preview.report.skipped.slice(0, 30).map((sk, idx) => (
                            <li
                              key={`${sk.customerId}-${sk.channel ?? "all"}-${idx}`}
                              className="rounded-md bg-white px-2 py-1 text-[11px]"
                            >
                              <strong>{sk.customerName}</strong>
                              {sk.channel ? ` (${channelName(sk.channel)})` : ""}
                              : {sk.reason}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
