"use client";

import {
  AlertTriangle,
  Building2,
  Check,
  CreditCard,
  ExternalLink,
  FileText,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiRequest,
  formatMinorCurrencyMxn,
} from "@/lib/api/dashboard-client";
import {
  getBillingOverviewCache,
  invalidateBillingOverviewCache,
  setBillingOverviewCache,
  shouldRevalidateBillingOverviewCache,
} from "@/lib/features/billing/billing-overview-cache";
import {
  PLAN_CATALOG_LIST,
  SUBSCRIPTION_STATUS_LABELS,
  classifyPlanChange,
  isOperationalSubscriptionStatus,
  type BillingInterval,
  type BillingPlanCode,
} from "@/lib/features/billing/plan-catalog";
import type {
  BillingOverviewPayload,
  ChangePlanResult,
} from "@/lib/features/billing/stripe-service";
import type { MembershipRole } from "@/lib/types/domain";

export interface DashboardBillingProps {
  businessId: string | null;
  sessionKey?: string | null;
  activeRole: MembershipRole | null;
  backendConfigured: boolean;
}

function formatMxnWhole(minor: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(minor / 100);
}

export function DashboardBilling({
  businessId,
  sessionKey = null,
  activeRole,
  backendConfigured,
}: DashboardBillingProps) {
  const initialCached =
    backendConfigured && businessId
      ? getBillingOverviewCache(sessionKey, businessId)?.data ?? null
      : null;

  const [interval, setInterval] = useState<BillingInterval>("MONTHLY");
  const [overview, setOverview] = useState<BillingOverviewPayload | null>(
    initialCached
  );
  const [loading, setLoading] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [refreshErrorMsg, setRefreshErrorMsg] = useState<string | null>(null);
  const [busyPlan, setBusyPlan] = useState<BillingPlanCode | null>(null);
  const [busyPortal, setBusyPortal] = useState(false);
  const [planChangeNotice, setPlanChangeNotice] = useState<string | null>(null);
  const [confirmPlanChange, setConfirmPlanChange] = useState<{
    planCode: BillingPlanCode;
    planName: string;
    productCode: string;
    interval: BillingInterval;
    amountMinor: number;
    changeType: "UPGRADE" | "DOWNGRADE";
  } | null>(null);
  const [selectedRetainedBranches, setSelectedRetainedBranches] = useState<string[]>(() => {
    if (!initialCached?.pendingDowngrade) return [];
    return (
      initialCached.pendingDowngrade.retainedBranchIds ??
      initialCached.enabledProductBranches
        .slice(0, initialCached.pendingDowngrade.targetMaxBranches)
        .map((b) => b.branchId)
    );
  });
  const [savingDowngrade, setSavingDowngrade] = useState(false);
  const [downgradeSavedMsg, setDowngradeSavedMsg] = useState<string | null>(null);

  const overviewRef = useRef<BillingOverviewPayload | null>(initialCached);
  useEffect(() => {
    overviewRef.current = overview;
  }, [overview]);

  const isOwner = activeRole === "OWNER";
  const canCheckout = activeRole === "OWNER" || activeRole === "ADMIN";

  const applyDowngradeSelection = useCallback((data: BillingOverviewPayload) => {
    if (data.pendingDowngrade) {
      const initialSelection =
        data.pendingDowngrade.retainedBranchIds ??
        data.enabledProductBranches
          .slice(0, data.pendingDowngrade.targetMaxBranches)
          .map((b) => b.branchId);
      setSelectedRetainedBranches(initialSelection);
    }
  }, []);

  const loadOverview = useCallback(
    async (options?: { signal?: AbortSignal; background?: boolean }) => {
      if (!backendConfigured || !businessId) return;
      const signal = options?.signal;
      const hasExistingData = Boolean(
        overviewRef.current ?? getBillingOverviewCache(sessionKey, businessId)?.data
      );
      const isBackground = Boolean(options?.background && hasExistingData);

      if (isBackground) {
        setRevalidating(true);
      } else {
        setLoading(true);
        setErrorMsg(null);
      }

      try {
        const res = await apiRequest<BillingOverviewPayload>(
          `/api/billing/overview?businessId=${encodeURIComponent(businessId)}`,
          { method: "GET", signal }
        );
        if (signal?.aborted) return;

        if (!res.ok) {
          if (hasExistingData) {
            setRefreshErrorMsg(
              "No se pudo actualizar el resumen de facturación. Mostrando los últimos datos consultados."
            );
          } else {
            setErrorMsg(res.error.message);
          }
          return;
        }

        setErrorMsg(null);
        setRefreshErrorMsg(null);
        const { changed, entry } = setBillingOverviewCache(
          sessionKey,
          businessId,
          res.data
        );
        const nextData = entry?.data ?? res.data;

        // Only replace displayed overview if no data was shown yet or the payload actually changed
        if (!overviewRef.current || changed) {
          overviewRef.current = nextData;
          setOverview(nextData);
          applyDowngradeSelection(nextData);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (hasExistingData) {
          setRefreshErrorMsg(
            "No se pudo actualizar el resumen de facturación. Mostrando los últimos datos consultados."
          );
        } else {
          setErrorMsg("No fue posible consultar el estado de facturación.");
        }
      } finally {
        if (!signal?.aborted) {
          if (isBackground) {
            setRevalidating(false);
          } else {
            setLoading(false);
          }
        }
      }
    },
    [applyDowngradeSelection, backendConfigured, businessId, sessionKey]
  );

  useEffect(() => {
    if (!backendConfigured || !businessId) return;

    const cachedEntry = getBillingOverviewCache(sessionKey, businessId);
    const params =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search)
        : null;
    const returnedFromCheckout = params?.get("billing") === "success";

    if (!returnedFromCheckout && !shouldRevalidateBillingOverviewCache(cachedEntry)) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        if (returnedFromCheckout && isOwner) {
          invalidateBillingOverviewCache(sessionKey, businessId);
          await apiRequest("/api/billing/reconcile", {
            method: "POST",
            body: JSON.stringify({ organizationId: businessId, businessId }),
            signal: controller.signal,
          }).catch(() => {});
          if (typeof window !== "undefined" && !controller.signal.aborted) {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete("billing");
            cleanUrl.searchParams.delete("product");
            window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search);
          }
        }
        await loadOverview({
          signal: controller.signal,
          background: Boolean(cachedEntry),
        });
      })();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [backendConfigured, businessId, isOwner, loadOverview, sessionKey]);

  const handleCheckout = async (planCode: BillingPlanCode, productCode = "loyalty") => {
    if (!businessId || !backendConfigured || !canCheckout) return;
    setBusyPlan(planCode);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ checkoutUrl: string }>(
        "/api/billing/checkout",
        {
          method: "POST",
          body: JSON.stringify({
            organizationId: businessId,
            businessId,
            productCode,
            planCode,
            interval,
          }),
        }
      );
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      window.location.assign(res.data.checkoutUrl);
    } catch {
      setErrorMsg("No fue posible redirigir a Stripe Checkout.");
    } finally {
      setBusyPlan(null);
    }
  };

  const handleConfirmPlanChange = async () => {
    if (!confirmPlanChange || !businessId || !backendConfigured || !isOwner) return;
    setBusyPlan(confirmPlanChange.planCode);
    setErrorMsg(null);
    setPlanChangeNotice(null);
    try {
      const res = await apiRequest<ChangePlanResult>("/api/billing/change-plan", {
        method: "POST",
        body: JSON.stringify({
          organizationId: businessId,
          businessId,
          productCode: confirmPlanChange.productCode,
          planCode: confirmPlanChange.planCode,
          interval: confirmPlanChange.interval,
        }),
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        setConfirmPlanChange(null);
        return;
      }
      setPlanChangeNotice(res.data.message);
      setConfirmPlanChange(null);
      invalidateBillingOverviewCache(sessionKey, businessId);
      await loadOverview({ background: Boolean(overviewRef.current) });
    } catch {
      setErrorMsg("No fue posible procesar el cambio de plan. Intenta de nuevo.");
      setConfirmPlanChange(null);
    } finally {
      setBusyPlan(null);
    }
  };

  const handleOpenPortal = async () => {
    if (!businessId || !backendConfigured || !isOwner) return;
    setBusyPortal(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ portalUrl: string }>(
        "/api/billing/portal",
        {
          method: "POST",
          body: JSON.stringify({ organizationId: businessId, businessId }),
        }
      );
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      window.location.assign(res.data.portalUrl);
    } catch {
      setErrorMsg("No fue posible abrir el Portal de Facturación de Stripe.");
    } finally {
      setBusyPortal(false);
    }
  };

  const handleSyncAndReconcile = async () => {
    if (!businessId || !backendConfigured) return;
    const hasExisting = Boolean(overviewRef.current);
    if (hasExisting) {
      setRevalidating(true);
    } else {
      setLoading(true);
    }
    setErrorMsg(null);
    setRefreshErrorMsg(null);
    invalidateBillingOverviewCache(sessionKey, businessId);
    try {
      if (effectiveOverview?.hasBillingCustomer && effectiveOverview?.stripeConfigured) {
        await apiRequest("/api/billing/reconcile", {
          method: "POST",
          body: JSON.stringify({ organizationId: businessId, businessId }),
        }).catch(() => {});
      }
      await loadOverview({ background: hasExisting });
    } finally {
      setLoading(false);
      setRevalidating(false);
    }
  };

  const handleSaveDowngradeBranches = async () => {
    if (!businessId || !backendConfigured || !isOwner) return;
    setSavingDowngrade(true);
    setDowngradeSavedMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiRequest("/api/billing/downgrade-selection", {
        method: "POST",
        body: JSON.stringify({
          organizationId: businessId,
          productCode: "loyalty",
          retainedBranchIds: selectedRetainedBranches,
        }),
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      setDowngradeSavedMsg(
        "Selección guardada. Tus sucursales actuales seguirán operando hasta la fecha efectiva del cambio."
      );
      invalidateBillingOverviewCache(sessionKey, businessId);
      await loadOverview({ background: Boolean(overviewRef.current) });
    } finally {
      setSavingDowngrade(false);
    }
  };

  const effectiveOverview = backendConfigured && businessId ? overview : null;
  const pendingDowngrade = effectiveOverview?.pendingDowngrade ?? null;
  const pendingPlanChange = effectiveOverview?.pendingPlanChange ?? null;
  const planChangePolicy = effectiveOverview?.planChangePolicy ?? null;
  const enabledProductBranches = effectiveOverview?.enabledProductBranches ?? [];
  const ent = effectiveOverview?.entitlements ?? null;
  const subscriptions = effectiveOverview?.subscriptions ?? [];
  const subStatus = ent?.subscriptionStatus ?? null;
  const hasOperationalSub = isOperationalSubscriptionStatus(subStatus);
  const hasLinkedStripeSubscription =
    effectiveOverview?.hasLinkedStripeSubscription ?? hasOperationalSub;
  const canChangePlanInApp = hasOperationalSub && hasLinkedStripeSubscription;
  const statusMeta = subStatus ? SUBSCRIPTION_STATUS_LABELS[subStatus] : null;
  const plans =
    effectiveOverview?.plans ??
    PLAN_CATALOG_LIST.map((p) => ({
      ...p,
      monthlyPriceReady: false,
      yearlyPriceReady: false,
    }));

  const maxBranches =
    ent?.entitlements?.["loyalty.branches.max"]?.limit ??
    ent?.entitlements?.["branches.max"]?.limit ??
    1;
  const productBranches = ent?.productBranches ?? ent?.activeBranches ?? 0;
  const maxCampaigns =
    ent?.entitlements?.["loyalty.campaigns.monthly_limit"]?.limit ??
    ent?.entitlements?.["campaigns.manual_monthly_limit"]?.limit ??
    0;

  const isBusySyncing = loading || revalidating;
  const showInitialLoading = loading && !effectiveOverview;

  if (showInitialLoading) {
    return (
      <div className="space-y-4" role="status" aria-label="Cargando resumen de facturación">
        <div className="h-44 animate-pulse rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="h-64 animate-pulse rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa]" />
          <div className="h-64 animate-pulse rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa]" />
          <div className="h-64 animate-pulse rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {refreshErrorMsg && effectiveOverview && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-50/85 px-4 py-3 text-[12.5px] text-amber-900"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>{refreshErrorMsg}</span>
          </span>
          {backendConfigured && (
            <button
              type="button"
              disabled={isBusySyncing}
              onClick={() => void loadOverview({ background: true })}
              className="cursor-pointer font-semibold underline disabled:opacity-50"
            >
              Reintentar
            </button>
          )}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
        >
          <span>{errorMsg}</span>
          {backendConfigured && (
            <button
              type="button"
              onClick={() => void loadOverview({ background: Boolean(effectiveOverview) })}
              className="cursor-pointer font-semibold underline"
            >
              Reintentar
            </button>
          )}
        </div>
      )}

      {planChangeNotice && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/25 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800"
        >
          {planChangeNotice}
        </div>
      )}

      {effectiveOverview && !effectiveOverview.stripeConfigured && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-50/80 px-4 py-3 text-[12.5px] text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">Stripe pendiente de configuración</p>
            <p className="mt-0.5 text-amber-800/90">
              Los pagos aún no están habilitados en este entorno. Cuando la
              configuración de Stripe esté lista podrás gestionar tu plan y
              facturación aquí.
            </p>
          </div>
        </div>
      )}

      {/* Manual reconciliation bar when customer exists in Stripe but subscription has not synced yet */}
      {effectiveOverview &&
        !ent?.hasSubscription &&
        effectiveOverview.hasBillingCustomer &&
        isOwner && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] px-4 py-3 text-[12.5px] text-[#17171d]/80">
            <span>
              ¿Ya realizaste un pago en Stripe y aún no aparece tu suscripción?
              Sincroniza tu estado directamente desde Stripe.
            </span>
            <button
              type="button"
              disabled={isBusySyncing}
              onClick={() => void handleSyncAndReconcile()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#18181f]/14 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d] hover:border-[#d94f26] disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isBusySyncing ? "animate-spin" : ""}`} />
              <span>{isBusySyncing ? "Sincronizando..." : "Sincronizar con Stripe"}</span>
            </button>
          </div>
        )}

      {/* Active or Managed Subscriptions Overview (multi-product ready) */}
      {ent?.hasSubscription && statusMeta && (
        <section className="rounded-2xl border border-[#18181f]/10 bg-[#fcf9fa] p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-[#c84b28]">
                  {(ent.productName?.replace(/^Pulso\b/i, "Appca") ?? "Appca Loyalty").toUpperCase()} · SUSCRIPCIÓN ACTUAL
                </span>
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    statusMeta.tone === "ok"
                      ? "bg-emerald-50 text-emerald-700"
                      : statusMeta.tone === "warn"
                        ? "bg-amber-50 text-amber-800"
                        : statusMeta.tone === "error"
                          ? "bg-red-50 text-red-700"
                          : "bg-[#ede8eb] text-[#17171d]/70"
                  }`}
                >
                  {statusMeta.label}
                </span>
              </div>

              <h2 className="mt-1.5 text-[22px] font-semibold tracking-[-0.02em] text-[#17171d]">
                {ent.planName ?? ent.planCode} ·{" "}
                {ent.billingInterval === "YEARLY" ? "Anual" : "Mensual"}
              </h2>
              <p className="mt-1 text-[13px] text-[#17171d]/65">
                {statusMeta.description}
              </p>

              {ent.currentPeriodEnd && (
                <p className="mt-1.5 font-mono text-[11.5px] text-[#17171d]/55">
                  {ent.cancelAtPeriodEnd
                    ? "Finaliza el "
                    : "Próxima renovación: "}
                  {new Date(ent.currentPeriodEnd).toLocaleDateString("es-MX", {
                    day: "2-digit",
                    month: "long",
                    year: "numeric",
                  })}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isBusySyncing}
                onClick={() => void handleSyncAndReconcile()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#18181f]/12 bg-white px-3 py-2 text-[12.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isBusySyncing ? "animate-spin" : ""}`}
                />
                <span>{revalidating ? "Actualizando..." : "Sincronizar"}</span>
              </button>

              {effectiveOverview?.hasBillingCustomer && (
                <button
                  type="button"
                  disabled={!isOwner || busyPortal || !effectiveOverview.stripeConfigured}
                  onClick={() => void handleOpenPortal()}
                  title={
                    isOwner
                      ? "Actualizar método de pago, datos fiscales o descargar facturas en Stripe"
                      : "Solo el propietario (OWNER) puede abrir el portal"
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#17171d] px-4 py-2 text-[12.5px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  <span>
                    {busyPortal
                      ? "Abriendo portal..."
                      : "Métodos de pago y facturas"}
                  </span>
                </button>
              )}
            </div>
          </div>

          {subscriptions.length > 1 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {subscriptions.map((sub) => {
                const meta = SUBSCRIPTION_STATUS_LABELS[sub.status];
                return (
                  <div
                    key={sub.subscriptionId}
                    className="flex items-center justify-between rounded-xl border border-[#18181f]/8 bg-white px-4 py-3 text-[12.5px]"
                  >
                    <div>
                      <p className="font-semibold text-[#17171d]">{sub.productName}</p>
                      <p className="text-[#17171d]/60">
                        {sub.planName} · {sub.billingInterval === "YEARLY" ? "Anual" : "Mensual"}
                      </p>
                    </div>
                    <span className="rounded-full bg-[#fbf4f6] px-2.5 py-0.5 text-[11px] font-semibold text-[#17171d]/75">
                      {meta?.label ?? sub.status}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Real Plan Usage Meters */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="rounded-xl border border-[#18181f]/8 bg-white p-4">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium text-[#17171d]/75">
                  Sucursales habilitadas en Loyalty
                </span>
                <span className="font-mono font-semibold text-[#17171d]">
                  {productBranches} / {maxBranches}
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#f4ecee]">
                <div
                  className="h-full rounded-full bg-[#d94f26] transition-all"
                  style={{
                    width: `${Math.min(100, (productBranches / Math.max(1, maxBranches)) * 100)}%`,
                  }}
                />
              </div>
              {ent.activeBranches > productBranches && (
                <p className="mt-1.5 text-[11px] text-[#17171d]/50">
                  {ent.activeBranches} sucursales registradas en la organización
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[#18181f]/8 bg-white p-4">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium text-[#17171d]/75">
                  Campañas manuales del periodo
                </span>
                <span className="font-mono font-semibold text-[#17171d]">
                  {ent.campaignsUsed} / {maxCampaigns}
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#f4ecee]">
                <div
                  className="h-full rounded-full bg-[#17171d] transition-all"
                  style={{
                    width:
                      maxCampaigns > 0
                        ? `${Math.min(100, (ent.campaignsUsed / maxCampaigns) * 100)}%`
                        : "0%",
                  }}
                />
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Pending Plan Change Notice (when no branch reduction panel is already displayed) */}
      {pendingPlanChange && !pendingDowngrade && (
        <section className="rounded-2xl border border-amber-500/35 bg-amber-50/60 p-5 space-y-1.5">
          <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-amber-800">
            CAMBIO DE PLAN PROGRAMADO
          </span>
          <h3 className="text-[16px] font-semibold text-[#17171d]">
            Tu plan cambiará a {pendingPlanChange.targetPlanName} (
            {pendingPlanChange.targetInterval === "YEARLY" ? "Anual" : "Mensual"}) al renovar
          </h3>
          <p className="text-[12.5px] text-[#17171d]/70">
            El cambio entrará en vigor el{" "}
            <strong>
              {new Date(pendingPlanChange.effectiveAt).toLocaleDateString("es-MX", {
                day: "2-digit",
                month: "long",
                year: "numeric",
              })}
            </strong>
            . Hasta esa fecha conservas tu plan y límites actuales. La nueva tarifa
            aplicará en tu factura de renovación.
          </p>
        </section>
      )}

      {/* Scheduled Plan Downgrade — Branch Selection Panel (§5) */}
      {pendingDowngrade && (
        <section className="rounded-2xl border border-amber-500/35 bg-amber-50/60 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-amber-800">
                CAMBIO DE PLAN PROGRAMADO · REDUCCIÓN DE SUCURSALES
              </span>
              <h3 className="mt-1 text-[17px] font-semibold text-[#17171d]">
                Selecciona hasta {pendingDowngrade.targetMaxBranches} sucursal(es) para{" "}
                {pendingDowngrade.targetPlanName ?? pendingDowngrade.targetPlanCode ?? "tu nuevo plan"}
              </h3>
              <p className="mt-1 text-[12.5px] leading-relaxed text-[#17171d]/70">
                El cambio entrará en vigor el{" "}
                <strong>
                  {new Date(pendingDowngrade.effectiveAt).toLocaleDateString("es-MX", {
                    day: "2-digit",
                    month: "long",
                    year: "numeric",
                  })}
                </strong>
                . Hasta esa fecha conservas todas tus operaciones y límites actuales.
                Las sucursales excedentes se deshabilitarán únicamente en Appca Loyalty
                sin eliminar sucursales, clientes, tarjetas ni historial, y podrás
                reactivarlas cuando amplíes tu plan.
              </p>
            </div>
            <span className="rounded-full bg-white px-3 py-1 font-mono text-[11.5px] font-semibold text-amber-900 border border-amber-500/25">
              {selectedRetainedBranches.length} / {pendingDowngrade.targetMaxBranches} seleccionadas
            </span>
          </div>

          {downgradeSavedMsg && (
            <p className="rounded-xl border border-emerald-500/25 bg-emerald-50 px-3.5 py-2 text-[12.5px] text-emerald-800">
              {downgradeSavedMsg}
            </p>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {enabledProductBranches.map((branch) => {
              const checked = selectedRetainedBranches.includes(branch.branchId);
              const atLimit =
                !checked &&
                selectedRetainedBranches.length >= pendingDowngrade.targetMaxBranches;
              return (
                <label
                  key={branch.branchId}
                  className={`flex items-start gap-3 rounded-xl border bg-white p-3.5 text-[12.5px] transition-colors ${
                    checked
                      ? "border-[#d94f26]/50 bg-[#fef2ed]/40"
                      : "border-[#18181f]/10"
                  } ${atLimit ? "opacity-55 cursor-not-allowed" : "cursor-pointer"}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!isOwner || atLimit || savingDowngrade}
                    onChange={(e) => {
                      setDowngradeSavedMsg(null);
                      if (e.target.checked) {
                        setSelectedRetainedBranches((prev) =>
                          prev.length < pendingDowngrade.targetMaxBranches
                            ? [...prev, branch.branchId]
                            : prev
                        );
                      } else {
                        setSelectedRetainedBranches((prev) =>
                          prev.filter((id) => id !== branch.branchId)
                        );
                      }
                    }}
                    className="mt-0.5 h-4 w-4 accent-[#d94f26]"
                  />
                  <div className="min-w-0">
                    <p className="font-semibold text-[#17171d] truncate">
                      {branch.name}
                      {branch.isPrimary && (
                        <span className="ml-2 rounded-full bg-[#fbf4f6] px-2 py-0.5 font-mono text-[10px] font-medium text-[#c84b28]">
                          Principal
                        </span>
                      )}
                    </p>
                    <p className="text-[11.5px] text-[#17171d]/55 truncate">
                      {branch.address}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-[11.5px] text-[#17171d]/60">
              Si no guardas una selección, se conservará prioritariamente la sucursal
              principal y posteriormente las habilitadas más antiguas.
            </p>
            <button
              type="button"
              disabled={!isOwner || savingDowngrade}
              onClick={() => void handleSaveDowngradeBranches()}
              className="cursor-pointer rounded-[8px] bg-[#17171d] px-4 py-2 text-[12.5px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {savingDowngrade ? "Guardando..." : "Guardar selección de sucursales"}
            </button>
          </div>
        </section>
      )}

      {/* Plan Selector (shown when no operational subscription, or as reference catalog) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16.5px] font-semibold text-[#17171d]">
              {hasOperationalSub
                ? "Planes disponibles de Appca Loyalty"
                : "Appca Loyalty — Elige tu plan en pesos mexicanos (MXN)"}
            </h2>
            <p className="text-[13px] text-[#17171d]/60">
              {hasOperationalSub
                ? "Cambia de plan desde aquí: las mejoras aplican al instante y los cambios a un plan inferior al término de tu periodo actual. La factura se ajusta al renovar."
                : "Sin permanencia: mejora o cambia de plan cuando quieras directamente desde tu panel."}
            </p>
            {hasOperationalSub && !hasLinkedStripeSubscription && (
              <p className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-50/70 px-3 py-2 text-[12px] text-amber-900">
                Tu plan actual está asignado localmente sin una suscripción vinculada en Stripe. Los cambios automáticos de plan desde este panel no están disponibles para planes sin Stripe.
              </p>
            )}
            {canChangePlanInApp && planChangePolicy && !planChangePolicy.canDowngradeThisMonth && (
              <p className="mt-1 text-[12px] font-medium text-amber-800">
                {planChangePolicy.reason}
              </p>
            )}
          </div>

          {/* Monthly / Yearly Toggle */}
          <div className="inline-flex items-center rounded-xl border border-[#18181f]/12 bg-[#fbf4f6] p-1 text-[12.5px]">
            <button
              type="button"
              onClick={() => setInterval("MONTHLY")}
              className={`cursor-pointer rounded-lg px-3.5 py-1.5 font-medium transition-colors ${
                interval === "MONTHLY"
                  ? "bg-white text-[#17171d] shadow-2xs"
                  : "text-[#17171d]/60 hover:text-[#17171d]"
              }`}
            >
              Mensual
            </button>
            <button
              type="button"
              onClick={() => setInterval("YEARLY")}
              className={`cursor-pointer rounded-lg px-3.5 py-1.5 font-medium transition-colors ${
                interval === "YEARLY"
                  ? "bg-white text-[#17171d] shadow-2xs"
                  : "text-[#17171d]/60 hover:text-[#17171d]"
              }`}
            >
              Anual{" "}
              <span className="ml-1 font-mono text-[10.5px] font-semibold text-[#c84b28]">
                -10%
              </span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {plans.map((plan) => {
            const amountMinor =
              interval === "YEARLY"
                ? plan.yearlyAmountMinor
                : plan.monthlyAmountMinor;
            const currentInterval: BillingInterval =
              ent?.billingInterval === "YEARLY" ? "YEARLY" : "MONTHLY";
            const isCurrentPlan =
              hasOperationalSub &&
              ent?.planCode === plan.code &&
              currentInterval === interval;
            const isScheduledTarget =
              hasOperationalSub &&
              pendingPlanChange?.targetPlanCode === plan.code &&
              pendingPlanChange?.targetInterval === interval;
            const changeKind =
              hasOperationalSub && ent?.planCode
                ? classifyPlanChange({
                    currentPlanCode: ent.planCode,
                    currentInterval,
                    targetPlanCode: plan.code,
                    targetInterval: interval,
                  })
                : "NO_CHANGE";
            const downgradeBlocked =
              changeKind === "DOWNGRADE" &&
              planChangePolicy !== null &&
              !planChangePolicy.canDowngradeThisMonth;
            const priceReady =
              interval === "YEARLY"
                ? plan.yearlyPriceReady
                : plan.monthlyPriceReady;

            return (
              <div
                key={plan.code}
                className={`relative flex flex-col justify-between rounded-2xl border p-5 transition-all ${
                  plan.recommended
                    ? "border-[#d94f26]/50 bg-[#fef2ed]/45 shadow-[0_8px_28px_rgba(217,79,38,0.08)]"
                    : "border-[#18181f]/10 bg-white"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[17px] font-semibold text-[#17171d]">
                      {plan.name}
                    </h3>
                    {plan.recommended && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#d94f26] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-white">
                        <Sparkles className="h-3 w-3" />
                        Recomendado
                      </span>
                    )}
                  </div>

                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#17171d]/60">
                    {plan.description}
                  </p>

                  <div className="mt-4 flex items-baseline gap-1.5">
                    <span className="text-[28px] font-bold tracking-[-0.03em] text-[#17171d]">
                      {formatMxnWhole(amountMinor)}
                    </span>
                    <span className="text-[12.5px] text-[#17171d]/55">
                      MXN / {interval === "YEARLY" ? "año" : "mes"}
                    </span>
                  </div>

                  <ul className="mt-4 space-y-2 border-t border-[#18181f]/8 pt-4 text-[12.5px] text-[#17171d]/80">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d94f26]" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-6">
                  {isCurrentPlan ? (
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-50 py-2.5 text-center text-[12.5px] font-semibold text-emerald-800">
                      Plan activo actual
                    </div>
                  ) : isScheduledTarget ? (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-50 py-2.5 text-center text-[12.5px] font-semibold text-amber-800">
                      Cambio programado
                    </div>
                  ) : hasOperationalSub && !hasLinkedStripeSubscription ? (
                    <div
                      title="Este plan está asignado sin suscripción activa en Stripe."
                      className="rounded-xl border border-[#18181f]/12 bg-[#fcf9fa] py-2.5 text-center text-[12px] font-medium text-[#17171d]/55"
                    >
                      Plan sin suscripción en Stripe
                    </div>
                  ) : canChangePlanInApp ? (
                    <button
                      type="button"
                      disabled={
                        !isOwner ||
                        busyPlan !== null ||
                        !effectiveOverview?.stripeConfigured ||
                        !priceReady ||
                        downgradeBlocked
                      }
                      title={
                        downgradeBlocked
                          ? (planChangePolicy?.reason ??
                            "Solo puedes bajar de plan una vez por mes.")
                          : !isOwner
                            ? "Solo el propietario (OWNER) puede cambiar de plan"
                            : undefined
                      }
                      onClick={() =>
                        setConfirmPlanChange({
                          planCode: plan.code,
                          planName: plan.name,
                          productCode: plan.productCode,
                          interval,
                          amountMinor,
                          changeType:
                            changeKind === "UPGRADE" ? "UPGRADE" : "DOWNGRADE",
                        })
                      }
                      className={`w-full cursor-pointer rounded-xl py-2.5 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                        changeKind === "UPGRADE"
                          ? "bg-[#d94f26] text-white hover:bg-[#c84b28]"
                          : "border border-[#18181f]/14 bg-white text-[#17171d] hover:border-[#d94f26] hover:text-[#c84b28]"
                      }`}
                    >
                      {busyPlan === plan.code
                        ? "Aplicando cambio..."
                        : changeKind === "UPGRADE"
                          ? "Mejorar plan (inmediato)"
                          : "Cambiar al renovar"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={
                        !backendConfigured ||
                        !canCheckout ||
                        !effectiveOverview?.stripeConfigured ||
                        !priceReady ||
                        busyPlan === plan.code
                      }
                      onClick={() => void handleCheckout(plan.code, plan.productCode)}
                      className={`w-full cursor-pointer rounded-xl py-2.5 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                        plan.recommended
                          ? "bg-[#d94f26] text-white hover:bg-[#c84b28]"
                          : "bg-[#17171d] text-white hover:bg-[#d94f26]"
                      }`}
                    >
                      {busyPlan === plan.code
                        ? "Redirigiendo a Stripe..."
                        : "Comienza hoy"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* >10 Branches Commercial Contact */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#18181f]/10 bg-[#fbf4f6]/65 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-[#d94f26] shadow-2xs">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <p className="text-[13.5px] font-semibold text-[#17171d]">
                ¿Operas más de 10 sucursales o franquicias?
              </p>
              <p className="text-[12px] text-[#17171d]/60">
                Diseñamos un plan Enterprise a medida con acompañamiento de
                puesta en marcha y capacitación.
              </p>
            </div>
          </div>
          <a
            href="mailto:ventas@appca.app?subject=Plan%20Enterprise%20(%2B10%20sucursales)"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#18181f]/14 bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#17171d] hover:border-[#d94f26] hover:text-[#c84b28]"
          >
            <span>Contacto comercial</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </section>

      {/* Invoices History */}
      <section className="rounded-2xl border border-[#18181f]/10 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#18181f]/8 pb-3">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#d94f26]" />
            <h2 className="text-[15px] font-semibold text-[#17171d]">
              Historial de recibos y facturas Stripe
            </h2>
          </div>
          <span className="font-mono text-[11px] text-[#17171d]/45">
            {effectiveOverview?.invoices.length ?? 0} registros
          </span>
        </div>

        {!effectiveOverview || effectiveOverview.invoices.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-[#17171d]/50">
            Aún no hay recibos o facturas registradas para este negocio.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#18181f]/8 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#17171d]/50">
                  <th className="pb-2.5 pr-3">Fecha</th>
                  <th className="pb-2.5 pr-3">Producto</th>
                  <th className="pb-2.5 pr-3">Folio Stripe</th>
                  <th className="pb-2.5 pr-3">Importe</th>
                  <th className="pb-2.5 pr-3">Estado</th>
                  <th className="pb-2.5 text-right">Comprobante</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18181f]/6">
                {effectiveOverview.invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-3 pr-3 font-mono text-[12px] text-[#17171d]/65">
                      {new Date(inv.paidAt ?? inv.createdAt).toLocaleDateString(
                        "es-MX",
                        { day: "2-digit", month: "short", year: "numeric" }
                      )}
                    </td>
                    <td className="py-3 pr-3 text-[12px] font-medium text-[#17171d]/80">
                      {inv.productName?.replace(/^Pulso\b/i, "Appca") ?? "Appca Loyalty"}
                    </td>
                    <td className="py-3 pr-3 font-mono text-[12px] text-[#17171d]">
                      {inv.invoiceNumber ?? inv.stripeInvoiceId}
                    </td>
                    <td className="py-3 pr-3 font-mono text-[12px] font-medium text-[#17171d]">
                      {formatMinorCurrencyMxn(
                        inv.amountPaidMinor || inv.amountDueMinor
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          inv.status === "paid"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-amber-50 text-amber-800"
                        }`}
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {inv.hostedInvoiceUrl && (
                          <a
                            href={inv.hostedInvoiceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[12px] font-medium text-[#c84b28] hover:underline"
                          >
                            Ver
                          </a>
                        )}
                        {inv.invoicePdfUrl && (
                          <a
                            href={inv.invoicePdfUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[12px] font-medium text-[#17171d]/70 hover:underline"
                          >
                            PDF
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Explicit Mexican CFDI vs Stripe Receipt Separation Notice */}
        <p className="mt-4 rounded-xl bg-[#fcf9fa] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-[#17171d]/60">
          <strong>Nota fiscal (México):</strong> Los documentos descargables en
          esta tabla corresponden a recibos y facturas emitidos por Stripe. La
          emisión de <strong>CFDI (SAT)</strong> es independiente y, en caso de
          requerirlo, se solicita por separado con tus datos fiscales (RFC,
          régimen fiscal y uso de CFDI).
        </p>
      </section>
      {/* In-app Plan Change Confirmation Modal */}
      {confirmPlanChange && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={() => {
              if (!busyPlan) setConfirmPlanChange(null);
            }}
          />
          <div className="relative z-10 w-full max-w-[440px] rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-[0_24px_60px_rgba(23,23,29,0.22)]">
            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[#c84b28]">
              {confirmPlanChange.changeType === "UPGRADE"
                ? "MEJORA DE PLAN INMEDIATA"
                : "CAMBIO AL TÉRMINO DEL PERIODO"}
            </span>
            <h3 className="mt-1.5 text-[18px] font-semibold text-[#17171d]">
              Cambiar a {confirmPlanChange.planName} (
              {confirmPlanChange.interval === "YEARLY" ? "Anual" : "Mensual"})
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#17171d]/70">
              {confirmPlanChange.changeType === "UPGRADE" ? (
                <>
                  Tu acceso a las funciones y límites de{" "}
                  <strong>{confirmPlanChange.planName}</strong> se activará de
                  inmediato. No se genera un cargo hoy: la nueva tarifa de{" "}
                  <strong>
                    {formatMxnWhole(confirmPlanChange.amountMinor)} MXN /{" "}
                    {confirmPlanChange.interval === "YEARLY" ? "año" : "mes"}
                  </strong>{" "}
                  aplicará en tu próxima factura de renovación.
                </>
              ) : (
                <>
                  Mantendrás tu plan y límites actuales hasta{" "}
                  <strong>
                    {ent?.currentPeriodEnd
                      ? new Date(ent.currentPeriodEnd).toLocaleDateString("es-MX", {
                          day: "2-digit",
                          month: "long",
                          year: "numeric",
                        })
                      : "el término de tu periodo actual"}
                  </strong>
                  . Al renovar, cambiarás a{" "}
                  <strong>{confirmPlanChange.planName}</strong> (
                  <strong>
                    {formatMxnWhole(confirmPlanChange.amountMinor)} MXN /{" "}
                    {confirmPlanChange.interval === "YEARLY" ? "año" : "mes"}
                  </strong>
                  ). Recuerda que solo se permite un cambio a un plan inferior por mes.
                </>
              )}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={busyPlan !== null}
                onClick={() => setConfirmPlanChange(null)}
                className="cursor-pointer rounded-xl border border-[#18181f]/14 bg-white px-4 py-2 text-[13px] font-medium text-[#17171d] hover:border-[#18181f]/30 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busyPlan !== null}
                onClick={() => void handleConfirmPlanChange()}
                className="cursor-pointer rounded-xl bg-[#d94f26] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#c84b28] disabled:opacity-50"
              >
                {busyPlan !== null
                  ? "Aplicando..."
                  : confirmPlanChange.changeType === "UPGRADE"
                    ? "Confirmar mejora inmediata"
                    : "Programar cambio"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
