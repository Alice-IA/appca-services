"use client";

import {
  AlertTriangle,
  ArrowUpRight,
  Award,
  Clock,
  CreditCard,
  Gift,
  Info,
  Receipt,
  RefreshCw,
  Repeat2,
  Send,
  Sparkles,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  apiRequest,
  formatAccountBalance,
  formatMinorCurrencyMxn,
} from "@/lib/api/dashboard-client";
import {
  PRESET_LABELS,
  buildReportsOverviewRequestPath,
  validateCustomDateRangeInput,
} from "@/lib/features/reports/period-window";
import type {
  DeltaTone,
  EmployeeActivityRow,
  InactiveCustomerRow,
  NearRewardCustomerRow,
  RelativeDelta,
  ReportComparisonMode,
  ReportDatePreset,
  ReportsOverviewPayload,
} from "@/lib/features/reports/types";
import {
  RecoveryActionModal,
  type RecoveryRecipient,
} from "./recovery-action-modal";
import { RetentionTrendChart } from "./retention-trend-chart";

export interface ReportsViewProps {
  businessId?: string | null;
  embedded?: boolean;
}

const PRESET_ORDER: ReportDatePreset[] = [
  "TODAY",
  "YESTERDAY",
  "THIS_WEEK",
  "LAST_WEEK",
  "LAST_7_DAYS",
  "LAST_30_DAYS",
  "THIS_MONTH",
  "LAST_MONTH",
  "CUSTOM",
];

function toneClasses(tone: DeltaTone): string {
  if (tone === "positive") return "bg-emerald-50 text-emerald-700 border-emerald-200/70";
  if (tone === "negative") return "bg-red-50 text-red-700 border-red-200/70";
  return "bg-[#f5f1f3] text-[#17171d]/65 border-[#18181f]/10";
}

function DeltaBadge({ delta }: { delta: RelativeDelta | null }) {
  if (!delta) return null;
  if (delta.noPreviousReference || delta.deltaPct === null) {
    return (
      <span className="inline-flex items-center rounded-full border border-[#18181f]/10 bg-[#f5f1f3] px-2 py-0.5 text-[11px] font-medium text-[#17171d]/60">
        Sin referencia previa
      </span>
    );
  }
  const sign = delta.deltaPct > 0 ? "+" : "";
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${toneClasses(delta.tone)}`}
    >
      {delta.deltaPct > 0 ? (
        <TrendingUp className="h-3 w-3" />
      ) : delta.deltaPct < 0 ? (
        <TrendingDown className="h-3 w-3" />
      ) : null}
      <span>
        {sign}
        {delta.deltaPct}%
      </span>
    </span>
  );
}

export function KpiComparison({
  comparisonEnabled,
  previousLabel,
  delta,
  compact = false,
}: {
  comparisonEnabled: boolean;
  previousLabel: string | null;
  delta: RelativeDelta | null;
  compact?: boolean;
}) {
  if (!comparisonEnabled) return null;

  const hasComparablePrevious =
    previousLabel !== null &&
    delta !== null &&
    !delta.noPreviousReference &&
    delta.deltaPct !== null;

  if (!hasComparablePrevious) {
    return (
      <div className={compact ? "flex items-center gap-1.5" : "mt-2.5 flex flex-wrap items-center gap-1.5"}>
        <DeltaBadge
          delta={
            delta ?? {
              deltaPct: null,
              noPreviousReference: true,
              tone: "neutral",
            }
          }
        />
      </div>
    );
  }

  return (
    <div
      className={
        compact
          ? "flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[#17171d]/55"
          : "mt-2.5 flex flex-wrap items-center justify-between gap-1.5"
      }
    >
      <span className="text-[11px] font-medium text-[#17171d]/55">
        Anterior:{" "}
        <span className="font-mono font-semibold text-[#17171d]/75">
          {previousLabel}
        </span>
      </span>
      <DeltaBadge delta={delta} />
    </div>
  );
}

export function ReportsKpiGrid({
  kpis,
  comparisonEnabled,
}: {
  kpis: ReportsOverviewPayload["kpis"];
  comparisonEnabled: boolean;
}) {
  const prev = comparisonEnabled ? kpis.previous : null;
  const showVisitsRow =
    kpis.current.rewardsIssued.visits > 0 || (prev?.rewardsIssued.visits ?? 0) > 0;
  const showPointsRow =
    kpis.current.rewardsIssued.points > 0 || (prev?.rewardsIssued.points ?? 0) > 0;
  const showCashbackRow =
    kpis.current.rewardsIssued.cashbackMinor > 0 ||
    (prev?.rewardsIssued.cashbackMinor ?? 0) > 0;

  return (
    <section
      aria-label="Indicadores principales"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5"
    >
      {/* 1. Tarjetas activas */}
      <article className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-4 shadow-[0_2px_10px_rgba(24,24,31,0.03)]">
        <div className="flex items-center justify-between">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fef2ed] text-[#d94f26]">
            <CreditCard className="h-4 w-4" />
          </span>
          <span
            title="Cuentas de fidelización activas y válidas al cierre del periodo (no cuenta pases duplicados en Wallet)."
            className="text-[#17171d]/35 hover:text-[#17171d]/70"
          >
            <Info className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-3">
          <p className="text-[12px] font-medium text-[#17171d]/60">
            Tarjetas activas
          </p>
          <p className="mt-1 text-[26px] font-semibold tracking-[-0.02em] text-[#17171d]">
            {kpis.current.activeAccounts.toLocaleString("es-MX")}
          </p>
        </div>
        <KpiComparison
          comparisonEnabled={comparisonEnabled && prev !== null}
          previousLabel={
            prev !== null ? prev.activeAccounts.toLocaleString("es-MX") : null
          }
          delta={kpis.deltas.activeAccounts}
        />
      </article>

      {/* 2. Clientes nuevos */}
      <article className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-4 shadow-[0_2px_10px_rgba(24,24,31,0.03)]">
        <div className="flex items-center justify-between">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fef2ed] text-[#d94f26]">
            <UserPlus className="h-4 w-4" />
          </span>
          <span
            title="Clientes únicos que se incorporaron por primera vez al programa durante el periodo."
            className="text-[#17171d]/35 hover:text-[#17171d]/70"
          >
            <Info className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-3">
          <p className="text-[12px] font-medium text-[#17171d]/60">
            Clientes nuevos
          </p>
          <p className="mt-1 text-[26px] font-semibold tracking-[-0.02em] text-[#17171d]">
            {kpis.current.newCustomers.toLocaleString("es-MX")}
          </p>
        </div>
        <KpiComparison
          comparisonEnabled={comparisonEnabled && prev !== null}
          previousLabel={
            prev !== null ? prev.newCustomers.toLocaleString("es-MX") : null
          }
          delta={kpis.deltas.newCustomers}
        />
      </article>

      {/* 3. Recompensas emitidas (STRICTLY separated by unit) */}
      <article className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-4 shadow-[0_2px_10px_rgba(24,24,31,0.03)]">
        <div className="flex items-center justify-between">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fef2ed] text-[#d94f26]">
            <Award className="h-4 w-4" />
          </span>
          <span
            title="Recompensas netas emitidas separadas por unidad (sellos, puntos y cashback MXN nunca se suman entre sí)."
            className="text-[#17171d]/35 hover:text-[#17171d]/70"
          >
            <Info className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-3">
          <p className="text-[12px] font-medium text-[#17171d]/60">
            Recompensas emitidas
          </p>
          <div className="mt-1.5 space-y-2 text-[13.5px] font-semibold text-[#17171d]">
            {showVisitsRow && (
              <div className="space-y-0.5">
                <div>{kpis.current.rewardsIssued.visits} sellos</div>
                <KpiComparison
                  compact
                  comparisonEnabled={comparisonEnabled && prev !== null}
                  previousLabel={
                    prev !== null ? `${prev.rewardsIssued.visits} sellos` : null
                  }
                  delta={kpis.deltas.visitsIssued}
                />
              </div>
            )}
            {showPointsRow && (
              <div className="space-y-0.5">
                <div>
                  {kpis.current.rewardsIssued.points.toLocaleString("es-MX")} pts
                </div>
                <KpiComparison
                  compact
                  comparisonEnabled={comparisonEnabled && prev !== null}
                  previousLabel={
                    prev !== null
                      ? `${prev.rewardsIssued.points.toLocaleString("es-MX")} pts`
                      : null
                  }
                  delta={kpis.deltas.pointsIssued}
                />
              </div>
            )}
            {showCashbackRow && (
              <div className="space-y-0.5">
                <div>
                  {formatMinorCurrencyMxn(kpis.current.rewardsIssued.cashbackMinor)}
                </div>
                <KpiComparison
                  compact
                  comparisonEnabled={comparisonEnabled && prev !== null}
                  previousLabel={
                    prev !== null
                      ? formatMinorCurrencyMxn(prev.rewardsIssued.cashbackMinor)
                      : null
                  }
                  delta={kpis.deltas.cashbackIssued}
                />
              </div>
            )}
            {!showVisitsRow && !showPointsRow && !showCashbackRow && (
              <div>
                <p className="text-[22px] font-semibold text-[#17171d]/40">0</p>
                {comparisonEnabled && prev !== null && (
                  <div className="mt-2">
                    <DeltaBadge
                      delta={{
                        deltaPct: null,
                        noPreviousReference: true,
                        tone: "neutral",
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </article>

      {/* 4. Premios canjeados */}
      <article className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-4 shadow-[0_2px_10px_rgba(24,24,31,0.03)]">
        <div className="flex items-center justify-between">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fef2ed] text-[#d94f26]">
            <Gift className="h-4 w-4" />
          </span>
          <span
            title="Operaciones de canje válidas (excluyendo reversiones). Incluye importe MXN utilizado en cashback."
            className="text-[#17171d]/35 hover:text-[#17171d]/70"
          >
            <Info className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-3">
          <p className="text-[12px] font-medium text-[#17171d]/60">
            Premios canjeados
          </p>
          <p className="mt-1 text-[26px] font-semibold tracking-[-0.02em] text-[#17171d]">
            {kpis.current.redemptionsCount.toLocaleString("es-MX")}
          </p>
          {kpis.current.cashbackRedeemedMinor > 0 && (
            <p className="mt-0.5 font-mono text-[11px] text-[#17171d]/60">
              Cashback usado:{" "}
              {formatMinorCurrencyMxn(kpis.current.cashbackRedeemedMinor)}
            </p>
          )}
        </div>
        <KpiComparison
          comparisonEnabled={comparisonEnabled && prev !== null}
          previousLabel={
            prev !== null ? prev.redemptionsCount.toLocaleString("es-MX") : null
          }
          delta={kpis.deltas.redemptionsCount}
        />
      </article>

      {/* 5. Ticket promedio de clientes recurrentes */}
      <article className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-4 shadow-[0_2px_10px_rgba(24,24,31,0.03)]">
        <div className="flex items-center justify-between">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fef2ed] text-[#d94f26]">
            <Receipt className="h-4 w-4" />
          </span>
          <span
            title="Importe promedio de compras válidas realizadas por clientes recurrentes. Nunca se sustituye con cero cuando faltan importes."
            className="text-[#17171d]/35 hover:text-[#17171d]/70"
          >
            <Info className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-3">
          <p className="text-[12px] font-medium text-[#17171d]/60">
            Ticket promedio recurrente
          </p>
          {kpis.current.returningAvgTicketMinor !== null ? (
            <>
              <p className="mt-1 text-[24px] font-semibold tracking-[-0.02em] text-[#17171d]">
                {formatMinorCurrencyMxn(kpis.current.returningAvgTicketMinor)}
              </p>
              {kpis.current.purchaseAmountCoveragePct !== null && (
                <p className="mt-0.5 text-[11px] text-[#17171d]/55">
                  Calculado sobre el {kpis.current.purchaseAmountCoveragePct}% de las
                  compras registradas.
                </p>
              )}
            </>
          ) : (
            <>
              <p className="mt-1.5 text-[15px] font-semibold text-[#17171d]/65">
                Datos insuficientes
              </p>
              <p className="mt-0.5 text-[11px] leading-snug text-[#17171d]/50">
                Captura el importe del ticket al sellar o acreditar para
                habilitar esta métrica.
              </p>
            </>
          )}
        </div>
        {kpis.current.returningAvgTicketMinor !== null && (
          <KpiComparison
            comparisonEnabled={comparisonEnabled && prev !== null}
            previousLabel={
              prev?.returningAvgTicketMinor !== null &&
              prev?.returningAvgTicketMinor !== undefined
                ? formatMinorCurrencyMxn(prev.returningAvgTicketMinor)
                : null
            }
            delta={kpis.deltas.returningAvgTicket}
          />
        )}
      </article>
    </section>
  );
}

function InitialsAvatar({ name }: { name: string }) {
  const parts = name.trim().split(/\s+/);
  const initials = ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "OP";
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#fef2ed] font-mono text-[11px] font-semibold text-[#c84b28]">
      {initials}
    </span>
  );
}

export function ReportsView({ businessId = null, embedded = false }: ReportsViewProps) {
  const [preset, setPreset] = useState<ReportDatePreset>("THIS_WEEK");
  const [comparison, setComparison] = useState<ReportComparisonMode>("PREVIOUS_PERIOD");
  const [branchId, setBranchId] = useState<string>("");
  const [programId, setProgramId] = useState<string>("");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");

  const [data, setData] = useState<ReportsOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [expandedEmployeeId, setExpandedEmployeeId] = useState<string | null>(null);
  const [showAllInactive, setShowAllInactive] = useState(false);
  const [showAllNear, setShowAllNear] = useState(false);
  const [selectedInactiveIds, setSelectedInactiveIds] = useState<string[]>([]);
  const [selectedNearIds, setSelectedNearIds] = useState<string[]>([]);

  const [recoveryModal, setRecoveryModal] = useState<{
    open: boolean;
    audienceType: "INACTIVE" | "NEAR_REWARD" | "MANUAL";
    recipients: RecoveryRecipient[];
  }>({ open: false, audienceType: "INACTIVE", recipients: [] });

  const customRangeValidation =
    preset === "CUSTOM"
      ? validateCustomDateRangeInput(customStart, customEnd)
      : null;
  const isCustomRangeInvalid = customRangeValidation?.status === "invalid";
  const displayErrorMessage =
    customRangeValidation?.errorMessage ?? errorMessage;

  const fetchReport = useCallback(
    async (signal?: AbortSignal, silentStart = false) => {
      const plan = buildReportsOverviewRequestPath({
        preset,
        comparison,
        businessId,
        branchId,
        programId,
        customStart,
        customEnd,
      });

      if (!plan.shouldFetch || !plan.path) {
        setLoading(false);
        return;
      }

      setErrorMessage(null);
      if (!silentStart) {
        setLoading(true);
      }

      try {
        const res = await apiRequest<ReportsOverviewPayload>(plan.path, {
          method: "GET",
          signal,
        });
        if (signal?.aborted) return;

        if (!res.ok) {
          setErrorMessage(res.error.message);
          return;
        }
        setErrorMessage(null);
        setData(res.data);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setErrorMessage("No fue posible cargar el informe. Verifica tu conexión e intenta nuevamente.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [businessId, preset, comparison, branchId, programId, customStart, customEnd]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchReport(controller.signal, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [fetchReport]);

  const openInactiveModal = (items: InactiveCustomerRow[]) => {
    setRecoveryModal({
      open: true,
      audienceType: "INACTIVE",
      recipients: items.map((c) => ({
        customerId: c.customerId,
        loyaltyAccountId: c.loyaltyAccountId,
        fullName: c.fullName,
        email: c.email,
        contextLabel: `${c.daysInactive} días sin visita`,
      })),
    });
  };

  const openNearModal = (items: NearRewardCustomerRow[]) => {
    setRecoveryModal({
      open: true,
      audienceType: "NEAR_REWARD",
      recipients: items.map((c) => ({
        customerId: c.customerId,
        loyaltyAccountId: c.loyaltyAccountId,
        fullName: c.fullName,
        email: c.email,
        contextLabel:
          c.programType === "VISITS"
            ? `${c.currentProgress}/${c.targetValue} sellos`
            : c.rewardLabel,
      })),
    });
  };

  const maxEmployeeOps = Math.max(
    1,
    ...(data?.employeeActivity.map((e) => e.operationsCount) ?? [1])
  );

  const visibleInactive = data
    ? showAllInactive
      ? data.inactiveCustomers.items
      : data.inactiveCustomers.items.slice(0, 5)
    : [];

  const visibleNear = data
    ? showAllNear
      ? data.nearRewardCustomers.items
      : data.nearRewardCustomers.items.slice(0, 5)
    : [];

  const highlightTitle =
    preset === "THIS_WEEK"
      ? "Lo más relevante esta semana"
      : `Lo más relevante · ${PRESET_LABELS[preset]}`;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#17171d]">
              Informes
            </h1>
            {data?.period.isPartial && data.period.comparison?.matchedElapsedMs && (
              <span className="rounded-full border border-[#18181f]/10 bg-[#fbf4f6] px-2.5 py-0.5 text-[11px] font-medium text-[#17171d]/65">
                Comparación justa (mismo lapso transcurrido)
              </span>
            )}
          </div>
          <p className="mt-1 text-[13.5px] text-[#17171d]/65">
            Conoce el rendimiento de tu programa de fidelización y la actividad
            de tu negocio.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {embedded && (
            <Link
              href="/dashboard/reports"
              className="inline-flex items-center gap-1 rounded-[8px] border border-[#18181f]/12 bg-white px-3 py-2 text-[12.5px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26]/45 hover:text-[#c84b28]"
            >
              <span>Vista completa</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          )}
          <button
            type="button"
            onClick={() => void fetchReport()}
            disabled={loading || isCustomRangeInvalid}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#18181f]/12 bg-white px-3 py-2 text-[12.5px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26]/45 hover:text-[#17171d] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <section
        aria-label="Filtros de informe"
        className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa] p-3.5"
      >
        <select
          aria-label="Periodo"
          value={preset}
          onChange={(e) => setPreset(e.target.value as ReportDatePreset)}
          className="rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] font-medium text-[#17171d] focus:border-[#d94f26] focus:outline-none"
        >
          {PRESET_ORDER.map((key) => (
            <option key={key} value={key}>
              {PRESET_LABELS[key]}
            </option>
          ))}
        </select>

        {preset === "CUSTOM" && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              aria-label="Fecha de inicio"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1.5 text-[12.5px] text-[#17171d]"
            />
            <span className="text-[12px] text-[#17171d]/45">a</span>
            <input
              type="date"
              aria-label="Fecha de fin"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1.5 text-[12.5px] text-[#17171d]"
            />
          </div>
        )}

        <select
          aria-label="Sucursal"
          value={branchId}
          onChange={(e) => setBranchId(e.target.value)}
          className="rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26] focus:outline-none"
        >
          <option value="">Todas las sucursales</option>
          {(data?.filters.branches ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Programa"
          value={programId}
          onChange={(e) => setProgramId(e.target.value)}
          className="rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26] focus:outline-none"
        >
          <option value="">Todos los programas</option>
          {(data?.filters.programs ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Comparación de periodo"
          value={comparison}
          onChange={(e) => setComparison(e.target.value as ReportComparisonMode)}
          className="rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26] focus:outline-none"
        >
          <option value="PREVIOUS_PERIOD">Comparar con periodo anterior</option>
          <option value="NONE">Sin comparación</option>
        </select>
      </section>

      {/* Error state */}
      {displayErrorMessage && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-[13.5px] text-red-800"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{displayErrorMessage}</span>
          </div>
          {!isCustomRangeInvalid && (
            <button
              type="button"
              onClick={() => void fetchReport()}
              className="cursor-pointer rounded-lg border border-red-300 bg-white px-3 py-1.5 text-[12.5px] font-semibold text-red-800 hover:bg-red-100"
            >
              Reintentar
            </button>
          )}
        </div>
      )}

      {/* Non-applicable state when custom range is invalid or last fetch errored */}
      {isCustomRangeInvalid ? (
        <section
          role="status"
          aria-label="Indicadores no aplicables por rango inválido"
          className="rounded-2xl border border-dashed border-[#18181f]/16 bg-[#fcf9fa] px-6 py-10 text-center"
        >
          <p className="text-[15px] font-semibold text-[#17171d]">
            Indicadores no aplicables para este rango de fechas
          </p>
          <p className="mt-1.5 text-[13px] text-[#17171d]/60">
            Ajusta la fecha de inicio y fin para consultar las cifras del periodo
            seleccionado.
          </p>
        </section>
      ) : loading && !data ? (
        <div className="space-y-5" aria-busy="true">
          <div className="h-24 animate-pulse rounded-2xl bg-[#fbf4f6]" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-32 animate-pulse rounded-2xl bg-[#fbf4f6]" />
            ))}
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="h-72 animate-pulse rounded-2xl bg-[#fbf4f6] lg:col-span-2" />
            <div className="h-72 animate-pulse rounded-2xl bg-[#fbf4f6]" />
          </div>
        </div>
      ) : data && !errorMessage ? (
        <>
          {/* Executive Summary Horizontal Card */}
          <section className="rounded-2xl border border-[#d94f26]/18 bg-[#fef8f6] px-5 py-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#c84b28]">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Resumen · {data.period.label}</span>
                </div>
                <p className="text-[17px] font-semibold tracking-[-0.015em] text-[#17171d]">
                  {data.summary.headline}
                </p>
                <p className="text-[13px] text-[#17171d]/65">
                  {data.summary.subheadline}
                </p>
              </div>
              {data.source === "unconfigured" && (
                <span className="rounded-full border border-[#d94f26]/25 bg-white px-3 py-1 font-mono text-[10.5px] text-[#c84b28]">
                  Servicio no disponible por ahora
                </span>
              )}
            </div>
          </section>

          {/* Empty state when no transactions */}
          {!data.hasEnoughData && (
            <section className="rounded-2xl border border-dashed border-[#18181f]/14 bg-[#fcf9fa] px-6 py-10 text-center">
              <p className="text-[15.5px] font-semibold text-[#17171d]">
                Todavía no tienes suficientes transacciones para generar este informe.
              </p>
              <p className="mt-1.5 text-[13px] text-[#17171d]/60">
                En cuanto tu equipo registre visitas, compras o canjes en el periodo
                seleccionado, verás aquí las métricas reales de tu negocio.
              </p>
            </section>
          )}

          {/* KPI Cards Grid (5 Core Indicators) */}
          <ReportsKpiGrid
            kpis={data.kpis}
            comparisonEnabled={data.filters.comparison === "PREVIOUS_PERIOD"}
          />

          {/* Featured Retention Card + Period Highlights */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <section className="rounded-2xl border border-[#18181f]/8 bg-white p-5 shadow-[0_2px_12px_rgba(24,24,31,0.03)] lg:col-span-2">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Repeat2 className="h-4 w-4 text-[#d94f26]" />
                    <h2 className="text-[16px] font-semibold text-[#17171d]">
                      Clientes que regresan
                    </h2>
                    <span
                      title="Proporción de clientes recurrentes: clientes que visitaron en este periodo y ya tenían al menos una visita válida previa, dividido entre los clientes únicos activos del periodo. No es una tasa de retención por cohortes."
                      className="text-[#17171d]/35 hover:text-[#17171d]/70"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[#17171d]/55">
                    Proporción de clientes recurrentes sobre visitantes únicos
                    del periodo
                  </p>
                </div>

                <div className="text-right">
                  <div className="flex items-baseline justify-end gap-2">
                    <span className="text-[28px] font-semibold tracking-[-0.02em] text-[#17171d]">
                      {data.retention.current.returningSharePct !== null
                        ? `${data.retention.current.returningSharePct}%`
                        : "—"}
                    </span>
                    {data.retention.deltaPercentagePoints !== null && (
                      <span
                        className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${toneClasses(
                          data.retention.deltaPercentagePoints > 0
                            ? "positive"
                            : data.retention.deltaPercentagePoints < 0
                              ? "negative"
                              : "neutral"
                        )}`}
                      >
                        {data.retention.deltaPercentagePoints > 0 ? "+" : ""}
                        {data.retention.deltaPercentagePoints} pp
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] text-[#17171d]/55">
                    {data.retention.current.returningCustomers} recurrentes de{" "}
                    {data.retention.current.activeCustomers} clientes activos
                  </p>
                  {data.filters.comparison === "PREVIOUS_PERIOD" &&
                    data.retention.previous && (
                      <p className="mt-0.5 text-[11px] text-[#17171d]/55">
                        {data.retention.previous.returningSharePct !== null ? (
                          <>
                            Anterior:{" "}
                            <span className="font-mono font-semibold text-[#17171d]/75">
                              {data.retention.previous.returningSharePct}%
                            </span>
                          </>
                        ) : (
                          "Sin referencia previa"
                        )}
                      </p>
                    )}
                </div>
              </div>

              <div className="mt-4">
                <RetentionTrendChart points={data.retention.trend} />
              </div>
            </section>

            {/* Period Highlights */}
            <section className="rounded-2xl border border-[#18181f]/8 bg-white p-5 shadow-[0_2px_12px_rgba(24,24,31,0.03)]">
              <h2 className="text-[16px] font-semibold text-[#17171d]">
                {highlightTitle}
              </h2>
              <p className="mt-0.5 text-[12px] text-[#17171d]/55">
                Observaciones generadas directamente a partir de tus datos.
              </p>

              {data.highlights.length === 0 ? (
                <p className="mt-6 text-[13px] text-[#17171d]/50">
                  Aún no hay suficientes variaciones relevantes en este periodo.
                </p>
              ) : (
                <ul className="mt-4 space-y-2.5">
                  {data.highlights.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-start gap-2.5 rounded-xl border border-[#18181f]/6 bg-[#fcf9fa] px-3.5 py-2.5 text-[13px] leading-snug text-[#17171d]/85"
                    >
                      <span
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                          item.tone === "positive"
                            ? "bg-emerald-500"
                            : item.tone === "negative"
                              ? "bg-red-500"
                              : "bg-[#17171d]/35"
                        }`}
                      />
                      <span>{item.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Employee Activity Card */}
          <section className="rounded-2xl border border-[#18181f]/8 bg-white p-5 shadow-[0_2px_12px_rgba(24,24,31,0.03)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-[#d94f26]" />
                  <h2 className="text-[16px] font-semibold text-[#17171d]">
                    Actividad por empleado
                  </h2>
                </div>
                <p className="mt-0.5 text-[12px] text-[#17171d]/55">
                  Operaciones válidas netas por turno y sucursal (excluye
                  reversiones; un mayor volumen refleja horario y flujo de caja).
                </p>
              </div>
            </div>

            {data.employeeActivity.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-[#17171d]/50">
                No se registraron operaciones por empleados en este periodo.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {data.employeeActivity.map((emp: EmployeeActivityRow) => {
                  const pct = Math.max(
                    6,
                    Math.round((emp.operationsCount / maxEmployeeOps) * 100)
                  );
                  const expanded = expandedEmployeeId === emp.employeeId;
                  return (
                    <div
                      key={emp.employeeId}
                      className="rounded-xl border border-[#18181f]/8 bg-[#fcf9fa] p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <InitialsAvatar name={emp.fullName} />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-[13.5px] font-semibold text-[#17171d]">
                                {emp.fullName}
                              </span>
                              {emp.status !== "ACTIVE" && (
                                <span className="rounded-full bg-[#18181f]/8 px-2 py-0.5 text-[10.5px] font-medium text-[#17171d]/60">
                                  Inactivo
                                </span>
                              )}
                            </div>
                            <p className="text-[12px] text-[#17171d]/55">
                              {emp.branchName}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 text-[12.5px]">
                          <span className="font-mono font-semibold text-[#17171d]">
                            {emp.operationsCount} ops
                          </span>
                          <span className="text-[#17171d]/65">
                            {emp.redemptionsCount} canjes
                          </span>
                          {emp.registeredSalesMinor !== null && (
                            <span className="font-mono text-[#17171d]/75">
                              {formatMinorCurrencyMxn(emp.registeredSalesMinor)}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedEmployeeId(expanded ? null : emp.employeeId)
                            }
                            className="cursor-pointer text-[12px] font-medium text-[#c84b28] hover:underline"
                          >
                            {expanded ? "Ocultar" : "Detalle"}
                          </button>
                        </div>
                      </div>

                      <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#18181f]/8">
                        <div
                          className="h-full rounded-full bg-[#d94f26]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>

                      {expanded && (
                        <div className="mt-3 flex flex-wrap gap-3 border-t border-[#18181f]/8 pt-2.5 text-[12px] text-[#17171d]/70">
                          {emp.emitted.visits > 0 && (
                            <span>Sellos emitidos: {emp.emitted.visits}</span>
                          )}
                          {emp.emitted.points > 0 && (
                            <span>
                              Puntos emitidos:{" "}
                              {emp.emitted.points.toLocaleString("es-MX")}
                            </span>
                          )}
                          {emp.emitted.cashbackMinor > 0 && (
                            <span>
                              Cashback emitido:{" "}
                              {formatMinorCurrencyMxn(emp.emitted.cashbackMinor)}
                            </span>
                          )}
                          <span>Canjes procesados: {emp.redemptionsCount}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Actionable Recovery Segments: Inactive Customers + Near Reward */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Inactive Customers (> 21 days as of TODAY) */}
            <section className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-5 shadow-[0_2px_12px_rgba(24,24,31,0.03)]">
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Clock className="h-4 w-4 text-[#d94f26]" />
                      <h2 className="text-[16px] font-semibold text-[#17171d]">
                        Clientes inactivos ({data.inactiveCustomers.totalCount})
                      </h2>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-[#17171d]/55">
                      Calculado al día de hoy (más de{" "}
                      {data.inactiveCustomers.thresholdDays} días sin visita,
                      independiente del rango histórico).
                    </p>
                  </div>

                  {data.inactiveCustomers.items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const target =
                          selectedInactiveIds.length > 0
                            ? data.inactiveCustomers.items.filter((i) =>
                                selectedInactiveIds.includes(i.loyaltyAccountId)
                              )
                            : data.inactiveCustomers.items;
                        openInactiveModal(target);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#d94f26] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#c84b28]"
                    >
                      <Send className="h-3 w-3" />
                      <span>
                        Invitar a regresar
                        {selectedInactiveIds.length > 0
                          ? ` (${selectedInactiveIds.length})`
                          : ""}
                      </span>
                    </button>
                  )}
                </div>

                {data.inactiveCustomers.items.length === 0 ? (
                  <p className="py-10 text-center text-[13px] text-[#17171d]/55">
                    Por ahora no tienes clientes que lleven más de tres semanas sin
                    regresar.
                  </p>
                ) : (
                  <div className="mt-4 space-y-2.5">
                    {visibleInactive.map((c) => {
                      const checked = selectedInactiveIds.includes(
                        c.loyaltyAccountId
                      );
                      return (
                        <div
                          key={c.loyaltyAccountId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#18181f]/8 bg-[#fcf9fa] px-3.5 py-2.5"
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              aria-label={`Seleccionar a ${c.fullName}`}
                              onChange={() =>
                                setSelectedInactiveIds((prev) =>
                                  checked
                                    ? prev.filter((id) => id !== c.loyaltyAccountId)
                                    : [...prev, c.loyaltyAccountId]
                                )
                              }
                              className="h-4 w-4 accent-[#d94f26]"
                            />
                            <div>
                              <p className="text-[13.5px] font-medium text-[#17171d]">
                                {c.fullName}
                              </p>
                              <p className="text-[11.5px] text-[#17171d]/55">
                                {c.programName} ·{" "}
                                {formatAccountBalance(c.balance, c.programType)} ·{" "}
                                <span className="font-medium text-red-700">
                                  hace {c.daysInactive} días
                                </span>
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => openInactiveModal([c])}
                            className="cursor-pointer rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26] hover:text-[#c84b28]"
                          >
                            Recordar
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {data.inactiveCustomers.items.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllInactive((p) => !p)}
                  className="mt-3 cursor-pointer text-left text-[12.5px] font-medium text-[#c84b28] hover:underline"
                >
                  {showAllInactive
                    ? "Mostrar menos"
                    : `Ver todos (${data.inactiveCustomers.totalCount})`}
                </button>
              )}
            </section>

            {/* Near Reward Customers */}
            <section className="flex flex-col justify-between rounded-2xl border border-[#18181f]/8 bg-white p-5 shadow-[0_2px_12px_rgba(24,24,31,0.03)]">
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Gift className="h-4 w-4 text-[#d94f26]" />
                      <h2 className="text-[16px] font-semibold text-[#17171d]">
                        Clientes cerca del premio ({data.nearRewardCustomers.totalCount})
                      </h2>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-[#17171d]/55">
                      Visitas a 1–2 sellos, puntos ≥{" "}
                      {data.nearRewardCustomers.pointsThresholdPct}% o cashback
                      disponible.
                    </p>
                  </div>

                  {data.nearRewardCustomers.items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const target =
                          selectedNearIds.length > 0
                            ? data.nearRewardCustomers.items.filter((i) =>
                                selectedNearIds.includes(i.loyaltyAccountId)
                              )
                            : data.nearRewardCustomers.items;
                        openNearModal(target);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#17171d] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#d94f26]"
                    >
                      <Send className="h-3 w-3" />
                      <span>
                        Invitar a regresar
                        {selectedNearIds.length > 0
                          ? ` (${selectedNearIds.length})`
                          : ""}
                      </span>
                    </button>
                  )}
                </div>

                {data.nearRewardCustomers.items.length === 0 ? (
                  <p className="py-10 text-center text-[13px] text-[#17171d]/55">
                    Todavía no hay clientes cerca de desbloquear una recompensa.
                  </p>
                ) : (
                  <div className="mt-4 space-y-2.5">
                    {visibleNear.map((c) => {
                      const checked = selectedNearIds.includes(c.loyaltyAccountId);
                      return (
                        <div
                          key={c.loyaltyAccountId}
                          className="rounded-xl border border-[#18181f]/8 bg-[#fcf9fa] px-3.5 py-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                aria-label={`Seleccionar a ${c.fullName}`}
                                onChange={() =>
                                  setSelectedNearIds((prev) =>
                                    checked
                                      ? prev.filter((id) => id !== c.loyaltyAccountId)
                                      : [...prev, c.loyaltyAccountId]
                                  )
                                }
                                className="h-4 w-4 accent-[#d94f26]"
                              />
                              <div>
                                <div className="flex items-center gap-2">
                                  <p className="text-[13.5px] font-medium text-[#17171d]">
                                    {c.fullName}
                                  </p>
                                  {c.segmentKind === "CASHBACK_AVAILABLE" && (
                                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                                      Cashback disponible
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11.5px] text-[#17171d]/55">
                                  {c.programName} ·{" "}
                                  {c.programType === "VISITS"
                                    ? `${c.currentProgress} de ${c.targetValue} sellos (falta ${c.remainingValue})`
                                    : c.programType === "POINTS"
                                      ? `${c.currentProgress.toLocaleString("es-MX")} / ${c.targetValue?.toLocaleString("es-MX")} pts (faltan ${c.remainingValue} pts)`
                                      : c.targetValue
                                        ? `${formatMinorCurrencyMxn(c.currentProgress)} / ${formatMinorCurrencyMxn(c.targetValue)}`
                                        : formatMinorCurrencyMxn(c.currentProgress)}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => openNearModal([c])}
                              className="cursor-pointer rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26] hover:text-[#c84b28]"
                            >
                              Contactar
                            </button>
                          </div>

                          {/* Stamp dots for VISITS, progress bar for POINTS/CASHBACK */}
                          {c.programType === "VISITS" && c.targetValue ? (
                            <div className="mt-2 flex items-center gap-1.5 pl-6">
                              {Array.from(
                                { length: Math.min(c.targetValue, 12) },
                                (_, i) => (
                                  <span
                                    key={i}
                                    className={`h-2.5 w-2.5 rounded-full ${
                                      i < c.currentProgress
                                        ? "bg-[#d94f26]"
                                        : "border border-[#d94f26]/35 bg-white"
                                    }`}
                                  />
                                )
                              )}
                            </div>
                          ) : (
                            <div className="mt-2 pl-6">
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#18181f]/10">
                                <div
                                  className="h-full rounded-full bg-[#d94f26]"
                                  style={{
                                    width: `${Math.min(100, c.completionPct)}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {data.nearRewardCustomers.items.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllNear((p) => !p)}
                  className="mt-3 cursor-pointer text-left text-[12.5px] font-medium text-[#c84b28] hover:underline"
                >
                  {showAllNear
                    ? "Mostrar menos"
                    : `Ver todos (${data.nearRewardCustomers.totalCount})`}
                </button>
              )}
            </section>
          </div>
        </>
      ) : null}

      <RecoveryActionModal
        open={recoveryModal.open}
        businessId={data?.businessId ?? businessId}
        audienceType={recoveryModal.audienceType}
        recipients={recoveryModal.recipients}
        onClose={() => setRecoveryModal((p) => ({ ...p, open: false }))}
      />
    </div>
  );
}
