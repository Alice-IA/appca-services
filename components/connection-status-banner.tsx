"use client";

import { AlertTriangle, CheckCircle2, CloudOff, ShieldAlert } from "lucide-react";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { getLandingUrl } from "@/lib/config/public-urls";
import type { SystemConfigStatus } from "@/lib/insforge/config-status";

export function ServiceUnavailableView() {
  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center bg-[#fbf4f6] px-5 text-center text-[#17171d]">
      <div className="w-full max-w-md rounded-2xl border border-[#18181f]/10 bg-white p-8 shadow-[0_14px_38px_rgba(24,24,31,0.06)]">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2ed] text-[#d94f26]">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <div className="mt-4 flex justify-center">
          <AppcaWordmark className="h-[20px] w-auto text-[#17171d]" />
        </div>
        <h1 className="mt-4 text-[20px] font-semibold tracking-[-0.02em] text-[#17171d]">
          Servicio temporalmente no disponible
        </h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-[#17171d]/65">
          Estamos preparando la conexión segura con la plataforma. Por favor
          intenta nuevamente en unos minutos.
        </p>
        <a
          href={getLandingUrl()}
          className="mt-6 inline-flex items-center justify-center rounded-[8px] bg-[#17171d] px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#d94f26]"
        >
          Volver al inicio
        </a>
      </div>
    </div>
  );
}

export interface ConnectionStatusBannerProps {
  status: SystemConfigStatus | null;
  onRetry?: () => void;
}

export function ConnectionStatusBanner({
  status,
  onRetry,
}: ConnectionStatusBannerProps) {
  if (!status || status.state === "CONNECTED") return null;

  const isUnreachable = status.state === "INSFORGE_UNREACHABLE";

  return (
    <div
      role="status"
      className={`mx-3 mt-3 rounded-xl border px-4 py-3 text-[12.5px] sm:mx-5 ${
        isUnreachable
          ? "border-red-200 bg-red-50 text-red-900"
          : "border-[#d94f26]/25 bg-[#fef8f6] text-[#7c2d12]"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {isUnreachable ? (
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#d94f26]" />
          )}
          <div className="space-y-1">
            <p className="font-semibold">
              {isUnreachable
                ? "Sin conexión con InsForge"
                : "Configuración de backend pendiente (modo solo lectura)"}
            </p>
            <p className="text-[12px] opacity-85">{status.userMessage}</p>

            {status.environment !== "production" && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                <IntegrationChip
                  label="InsForge"
                  ready={
                    status.insforge.publicConfigured &&
                    status.insforge.adminConfigured
                  }
                />
                <IntegrationChip
                  label="Stripe"
                  ready={status.integrations.stripe.configured}
                />
                <IntegrationChip
                  label="Resend"
                  ready={status.integrations.resend.configured}
                />
                <IntegrationChip
                  label="Google Wallet"
                  ready={status.integrations.googleWallet.configured}
                />
                <IntegrationChip
                  label="Apple Wallet"
                  ready={status.integrations.appleWallet.configured}
                />
              </div>
            )}
          </div>
        </div>

        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 cursor-pointer rounded-lg border border-current/20 bg-white px-3 py-1 text-[12px] font-medium hover:bg-white/80"
          >
            Reintentar
          </button>
        )}
      </div>
    </div>
  );
}

function IntegrationChip({ label, ready }: { label: string; ready: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] ${
        ready
          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
          : "border-[#18181f]/12 bg-white text-[#17171d]/60"
      }`}
    >
      {ready ? (
        <CheckCircle2 className="h-3 w-3 text-emerald-600" />
      ) : (
        <span className="h-1.5 w-1.5 rounded-full bg-[#17171d]/30" />
      )}
      <span>{label}</span>
    </span>
  );
}
