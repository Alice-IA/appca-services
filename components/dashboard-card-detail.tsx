"use client";

import { useEffect, useState } from "react";
import { DashboardCardPreview } from "@/components/dashboard-card-preview";
import { EnrollmentQrCode } from "@/components/enrollment-qr-code";
import {
  apiRequest,
  formatMinorCurrencyMxn,
} from "@/lib/api/dashboard-client";
import type { CardDraft } from "@/lib/card-builder-types";
import type { ProgramStatsSummary } from "@/lib/features/loyalty/program-service";
import {
  generateEnrollmentQrPngDataUrl,
  pngDataUrlToBytes,
  resolveEnrollmentShareUrl,
  sanitizeQrDownloadFilename,
} from "@/lib/qr/enrollment-qr";

const PERIOD_OPTIONS = [
  { days: 7, label: "Últimos 7 días" },
  { days: 30, label: "Últimos 30 días" },
  { days: 90, label: "Últimos 90 días" },
] as const;

export interface DashboardCardDetailProps {
  card: CardDraft;
  businessId: string | null;
  backendConfigured: boolean;
  onBack: () => void;
  onRequestDelete: () => void;
}

function buildSparklinePoints(values: number[]): string {
  if (values.length === 0) return "0,24 125,24";
  if (values.length === 1) return "0,14 125,14";
  const max = Math.max(...values, 1);
  return values
    .map((v, idx) => {
      const x = Math.round((idx / (values.length - 1)) * 125);
      const y = Math.round(24 - (v / max) * 20);
      return `${x},${y}`;
    })
    .join(" ");
}

export function DashboardCardDetail({
  card,
  businessId,
  backendConfigured,
  onBack,
  onRequestDelete,
}: DashboardCardDetailProps) {
  const [periodIdx, setPeriodIdx] = useState(1);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [stats, setStats] = useState<ProgramStatsSummary | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [downloadingQr, setDownloadingQr] = useState(false);

  const period = PERIOD_OPTIONS[periodIdx];
  const shareState = resolveEnrollmentShareUrl({
    enrollmentSlug: card.enrollmentSlug,
    configuredDashboardUrl: process.env.NEXT_PUBLIC_DASHBOARD_URL,
    configuredAppUrl: process.env.NEXT_PUBLIC_APP_URL,
    windowOrigin: typeof window !== "undefined" ? window.location.origin : null,
    nodeEnv: process.env.NODE_ENV,
  });
  const shareUrl = shareState.url;
  const shareSlug = shareState.slug ?? card.id;
  const qrActionsEnabled = card.active && shareState.canRenderQr && Boolean(shareUrl);

  useEffect(() => {
    if (!backendConfigured || !businessId) return;

    const controller = new AbortController();
    const load = async () => {
      setLoadingStats(true);
      setStatsError(null);
      try {
        const res = await apiRequest<ProgramStatsSummary>(
          `/api/loyalty/programs/${encodeURIComponent(card.id)}/stats?businessId=${encodeURIComponent(businessId)}&days=${period.days}`,
          { method: "GET", signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setStatsError(res.error.message);
          setStats(null);
        } else {
          setStats(res.data);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setStatsError("No se pudieron consultar las estadísticas de esta tarjeta.");
      } finally {
        if (!controller.signal.aborted) setLoadingStats(false);
      }
    };

    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [backendConfigured, businessId, card.id, period.days]);

  const effectiveStats = backendConfigured && businessId ? stats : null;
  const effectiveError = backendConfigured && businessId ? statsError : null;

  const triggerToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  };

  const handleCopy = () => {
    if (!qrActionsEnabled || !shareUrl) return;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadQr = async () => {
    if (!qrActionsEnabled || !shareUrl || !shareState.slug || downloadingQr) return;
    setDownloadingQr(true);
    try {
      const dataUrl = await generateEnrollmentQrPngDataUrl(shareUrl);
      const bytes = pngDataUrlToBytes(dataUrl);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = sanitizeQrDownloadFilename(shareState.slug);
        anchor.rel = "noopener noreferrer";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
      }
      triggerToast("QR descargado en formato PNG.");
    } catch {
      triggerToast("No fue posible generar el archivo PNG del QR.");
    } finally {
      setDownloadingQr(false);
    }
  };

  const handleExportMovements = async () => {
    if (!backendConfigured || !businessId) {
      triggerToast("La exportación de movimientos no está disponible por ahora. Intenta de nuevo más tarde.");
      return;
    }
    setExportingCsv(true);
    try {
      const response = await fetch(
        `/api/loyalty/programs/${encodeURIComponent(card.id)}/stats?businessId=${encodeURIComponent(businessId)}&days=${period.days}&format=csv`
      );
      if (!response.ok) {
        triggerToast("No fue posible generar el archivo CSV.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `appca-movimientos-${shareSlug}-${period.days}d.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      triggerToast("Archivo CSV descargado.");
    } catch {
      triggerToast("Error al descargar el archivo CSV.");
    } finally {
      setExportingCsv(false);
    }
  };

  const revenueSpark = buildSparklinePoints(
    (effectiveStats?.dailyTrend ?? []).map((d) => d.revenueMinor)
  );
  const visitsSpark = buildSparklinePoints(
    (effectiveStats?.dailyTrend ?? []).map((d) => d.count)
  );

  return (
    <div className="relative flex flex-1 flex-col">
      {/* Inner Top Bar: ONLY Exportar movimientos and Eliminar (per user spec) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#18181f]/8 px-5 py-4 sm:px-7">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            aria-label="Volver a Tarjetas"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#18181f]/12 bg-white text-[#17171d]/70 transition-colors hover:border-[#d94f26] hover:text-[#c84b28]"
          >
            ←
          </button>
          <h1 className="text-[19px] font-medium tracking-[-0.015em] text-[#17171d]">
            {card.cardName || "Tarjeta"}
          </h1>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#18181f]/10 bg-[#fbf4f6] px-2.5 py-0.5 text-[11px] font-medium text-[#17171d]/65">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                card.active ? "bg-emerald-500" : "bg-[#d94f26]"
              }`}
            />
            {card.active ? "Activa" : "Inactiva"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingCsv || !backendConfigured}
            onClick={() => void handleExportMovements()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] border border-[#d94f26]/35 bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#c84b28] transition-colors hover:bg-[#fef2ed] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="8" y1="13" x2="16" y2="13" />
              <line x1="8" y1="17" x2="13" y2="17" />
            </svg>
            <span>{exportingCsv ? "Exportando..." : "Exportar movimientos"}</span>
          </button>

          <button
            type="button"
            disabled={!backendConfigured}
            onClick={onRequestDelete}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] bg-[#d94f26] px-3.5 py-1.5 text-[12.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.25)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <svg
              width="13.5"
              height="13.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 6h18" />
              <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            </svg>
            <span>Eliminar</span>
          </button>
        </div>
      </div>

      {/* Main Split: Left iPhone Preview | Right QR + Real Stats + Real Recent Records */}
      <div className="grid flex-1 grid-cols-1 divide-y divide-[#18181f]/8 lg:grid-cols-[320px_1fr] lg:divide-x lg:divide-y-0">
        <div className="flex flex-col items-center justify-center bg-white p-6 sm:p-8">
          <DashboardCardPreview draft={card} viewMode="front" />
          <p className="mt-3 text-center text-[11px] text-[#17171d]/45">
            Vista previa visual · No representa un pase emitido en Wallet
          </p>
        </div>

        <div className="flex min-w-0 flex-col divide-y divide-[#18181f]/8">
          <div className="grid grid-cols-1 divide-y divide-[#18181f]/8 xl:grid-cols-2 xl:divide-x xl:divide-y-0">
            {/* QR Share Panel */}
            <div className="flex flex-col items-center justify-center bg-[#f4f1f3]/75 px-6 py-8">
              <div className="relative flex min-h-[184px] min-w-[184px] items-center justify-center rounded-2xl bg-white p-4 shadow-[0_6px_22px_rgba(24,24,31,0.06)]">
                {shareState.canRenderQr && shareUrl ? (
                  <>
                    <div className={card.active ? "" : "opacity-20 blur-[0.5px]"}>
                      <EnrollmentQrCode
                        url={shareUrl}
                        size={152}
                        label={`Código QR de inscripción para ${card.cardName || "tarjeta de lealtad"}`}
                      />
                    </div>
                    {!card.active && (
                      <span className="absolute rounded-lg bg-white/92 px-3 py-1.5 text-[14px] font-semibold text-[#17171d] shadow-xs">
                        Tarjeta inactiva
                      </span>
                    )}
                  </>
                ) : (
                  <div className="flex max-w-[170px] flex-col items-center text-center">
                    <span className="rounded-lg bg-[#fbf4f6] px-2.5 py-1 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#c84b28]">
                      QR no disponible
                    </span>
                    <p className="mt-2 text-[12px] leading-snug text-[#17171d]/60">
                      {shareState.warning ??
                        "El enlace de inscripción aún no está disponible para compartir"}
                    </p>
                  </div>
                )}
              </div>

              {shareState.isLocalhost && shareState.warning && (
                <p
                  role="status"
                  className="mt-3 max-w-[320px] rounded-lg border border-amber-500/30 bg-amber-50 px-3 py-2 text-center text-[11.5px] leading-snug text-amber-900"
                >
                  {shareState.warning}
                </p>
              )}

              <div className="mt-5 flex w-full max-w-[320px] items-center gap-2">
                <button
                  type="button"
                  disabled={!qrActionsEnabled}
                  onClick={handleCopy}
                  title={shareUrl ?? "Enlace de inscripción no disponible"}
                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 text-[12px] text-[#17171d]/70 transition-colors hover:border-[#d94f26]/45 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="truncate font-mono text-[11px]">
                    {copied
                      ? "¡Enlace copiado!"
                      : shareUrl ?? "Sin enlace público disponible"}
                  </span>
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="shrink-0"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                </button>

                <a
                  href={qrActionsEnabled && shareUrl ? shareUrl : undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-disabled={!qrActionsEnabled}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 text-[12px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26]/45 hover:text-[#c84b28] ${
                    !qrActionsEnabled ? "pointer-events-none opacity-45" : ""
                  }`}
                >
                  <span>Abrir</span>
                  <span aria-hidden="true">↗</span>
                </a>
              </div>

              <button
                type="button"
                disabled={!qrActionsEnabled || downloadingQr}
                onClick={() => void handleDownloadQr()}
                className="mt-2.5 inline-flex w-full max-w-[320px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#18181f]/12 bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#17171d] transition-colors hover:border-[#d94f26]/45 hover:text-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>{downloadingQr ? "Generando PNG..." : "Descargar QR"}</span>
              </button>
            </div>

            {/* Real Metrics Panel */}
            <div className="flex flex-col justify-between bg-white px-6 py-5">
              <div className="mb-4 flex justify-center">
                <div className="inline-flex items-center gap-3 rounded-lg border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#17171d]/80">
                  <button
                    type="button"
                    onClick={() =>
                      setPeriodIdx(
                        (i) => (i - 1 + PERIOD_OPTIONS.length) % PERIOD_OPTIONS.length
                      )
                    }
                    aria-label="Período anterior"
                    className="cursor-pointer px-1 text-[#17171d]/55 hover:text-[#c84b28]"
                  >
                    ‹
                  </button>
                  <span className="min-w-[104px] text-center">
                    {period.label}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPeriodIdx((i) => (i + 1) % PERIOD_OPTIONS.length)
                    }
                    aria-label="Período siguiente"
                    className="cursor-pointer px-1 text-[#17171d]/55 hover:text-[#c84b28]"
                  >
                    ›
                  </button>
                </div>
              </div>

              {effectiveError ? (
                <div className="rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] p-3 text-[12.5px] text-[#b91c1c]">
                  {effectiveError}
                </div>
              ) : (
                <div className="divide-y divide-[#18181f]/8">
                  {[
                    {
                      label: "Ingresos registrados en el periodo",
                      value: loadingStats
                        ? "..."
                        : effectiveStats
                          ? formatMinorCurrencyMxn(effectiveStats.revenueMinor)
                          : "—",
                      stroke: "#d94f26",
                      points: revenueSpark,
                    },
                    {
                      label: "Visitas / compras registradas",
                      value: loadingStats
                        ? "..."
                        : effectiveStats
                          ? String(effectiveStats.totalVisits)
                          : "—",
                      stroke: "#17171d",
                      points: visitsSpark,
                    },
                    {
                      label: "Clientes activos en este programa",
                      value: loadingStats
                        ? "..."
                        : effectiveStats
                          ? String(effectiveStats.enrolledClients)
                          : "—",
                      stroke: "#c84b28",
                      points: visitsSpark,
                    },
                  ].map((metric) => (
                    <div
                      key={metric.label}
                      className="flex items-end justify-between gap-4 py-3.5 first:pt-1 last:pb-1"
                    >
                      <div>
                        <p className="text-[12px] text-[#17171d]/60">
                          {metric.label}
                        </p>
                        <div className="mt-1 flex items-baseline gap-2">
                          <span className="text-[22px] font-semibold tracking-[-0.02em] text-[#17171d]">
                            {metric.value}
                          </span>
                        </div>
                      </div>

                      <svg
                        viewBox="0 0 125 28"
                        className="h-7 w-[112px] shrink-0"
                        aria-hidden="true"
                      >
                        <polyline
                          fill="none"
                          stroke={metric.stroke}
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={metric.points}
                        />
                      </svg>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Bottom: Real Registros recientes */}
          <div className="flex-1 bg-white px-6 py-5">
            <h2 className="text-[14px] font-semibold text-[#17171d]">
              Registros recientes
            </h2>

            {loadingStats ? (
              <div className="mt-3 space-y-2">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-10 animate-pulse rounded-lg bg-[#fbf4f6]"
                  />
                ))}
              </div>
            ) : !effectiveStats || effectiveStats.recentMovements.length === 0 ? (
              <div className="flex min-h-[140px] items-center justify-center text-center text-[13.5px] text-[#17171d]/45">
                {backendConfigured
                  ? "Todavía no hay movimientos registrados para esta tarjeta en este periodo."
                  : "Los movimientos de esta tarjeta no están disponibles por ahora."}
              </div>
            ) : (
              <div className="mt-3 divide-y divide-[#18181f]/6 text-[13px]">
                {effectiveStats.recentMovements.slice(0, 15).map((row) => (
                  <div
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div>
                      <span className="font-medium text-[#17171d]">
                        {row.customerName}
                      </span>
                      <span className="mx-2 text-[#17171d]/25">·</span>
                      <span className="text-[#17171d]/65">
                        {row.operationType} ({row.branchName})
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-[12px] font-medium text-[#c84b28]">
                        {row.purchaseAmountMinor !== null
                          ? formatMinorCurrencyMxn(row.purchaseAmountMinor)
                          : row.status}
                      </span>
                      <span className="text-[12px] text-[#17171d]/45">
                        {new Date(row.occurredAt).toLocaleString("es-MX", {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {toast && (
        <div
          role="status"
          className="fixed bottom-6 right-6 z-50 rounded-xl border border-[#18181f]/12 bg-[#17171d] px-4 py-2.5 text-[13px] font-medium text-white shadow-[0_10px_30px_rgba(23,23,29,0.22)]"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
