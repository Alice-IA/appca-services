"use client";

import {
  BarChart3,
  Bell,
  CalendarClock,
  CheckCircle2,
  Copy,
  History,
  Megaphone,
  PauseCircle,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Ticket,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { BranchItem } from "@/components/dashboard-branches";
import {
  apiRequest,
  formatMinorCurrencyMxn,
} from "@/lib/api/dashboard-client";
import type { CardDraft } from "@/lib/card-builder-types";
import { invalidateBillingOverviewCacheForBusiness } from "@/lib/features/billing/billing-overview-cache";
import type {
  AudienceSegment,
  AutomationTriggerType,
  CampaignType,
} from "@/lib/features/campaigns/campaign-center-service";
import { extractCampaignAudienceMetrics } from "@/lib/features/campaigns/notification-history";
import type {
  CouponAllocationMode,
  PromotionBenefitType,
} from "@/lib/features/coupons/coupon-engine-service";

type CenterTab = "resumen" | "campanas" | "automatizaciones" | "historial";

interface CenterPayload {
  summary: {
    days: number;
    deliveriesAccepted: number;
    deliveriesFailed: number;
    activeCampaigns: number;
    scheduledCampaigns: number;
    couponsClaimed: number;
    couponsRedeemed: number;
    campaignsQuotaUsed: number;
    campaignsQuotaLimit: number;
  };
  channelReadiness: {
    EMAIL: { configured: boolean; note: string };
    GOOGLE_WALLET: { configured: boolean; note: string };
    APPLE_WALLET: { configured: boolean; note: string };
  };
  campaigns: Array<{
    id: string;
    name: string;
    campaign_type: CampaignType;
    title: string | null;
    message: string;
    status: string;
    audience_snapshot?: Record<string, unknown> | null;
    scheduled_at: string | null;
    created_at: string;
    promotions?: Array<{
      id: string;
      name: string;
      benefit_type: PromotionBenefitType;
      allocation_mode: CouponAllocationMode;
      total_limit: number | null;
      claimed_count: number;
      redeemed_count: number;
      status: string;
      expires_at: string;
    }>;
  }>;
  automations: Array<{
    id: string;
    trigger_type: AutomationTriggerType;
    enabled: boolean;
    template_config?: { title?: string; message?: string };
    channel_config?: { email?: boolean; googleWallet?: boolean; appleWallet?: boolean };
  }>;
  deliveries: Array<{
    id: string;
    channel: string;
    status: string;
    raw_status?: string;
    source?: "notification_deliveries" | "notifications" | "campaign_queue";
    attempts: number;
    last_error: string | null;
    provider_reference: string | null;
    created_at: string;
    campaigns?: { name?: string } | null;
    customers?: { full_name?: string; email?: string | null } | null;
  }>;
}

interface CampaignAnalyticsData {
  campaignName: string;
  eligibleRecipients: number;
  deliveriesAttempted: number;
  deliveriesAccepted: number;
  deliveriesFailed: number;
  hasPromotion: boolean;
  couponsClaimed: number;
  couponsRedeemed: number;
  remainingInventory: number | null;
  uniqueRedeemers: number;
  directlyLinkedPurchases: number;
  directlyLinkedRevenueMinor: number;
  redemptionRatePct: number | null;
  postCampaignActivityCustomers14d: number;
  methodologyNote: string;
}

export interface NotificationCenterProps {
  businessId: string | null;
  branches: BranchItem[];
  programs: CardDraft[];
  backendConfigured: boolean;
}

const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Borrador",
  SCHEDULED: "Programada",
  DISPATCHING: "En cola / Despachando",
  COMPLETED: "Finalizada",
  FAILED: "Fallida",
  CANCELLED: "Cancelada",
};

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  PENDING: "En cola",
  ACCEPTED: "Aceptado por proveedor",
  SENT: "Aceptado por proveedor",
  DELIVERED: "Entregado",
  FAILED: "Fallido",
  SKIPPED: "Omitido",
  SKIPPED_NO_CONSENT: "Omitido",
  SKIPPED_RATE_LIMIT: "Omitido",
};

const DELIVERY_STATUS_STYLES: Record<string, string> = {
  PENDING: "bg-amber-50 text-amber-800 border border-amber-500/20",
  ACCEPTED: "bg-emerald-50 text-emerald-800 border border-emerald-500/20",
  DELIVERED: "bg-emerald-50 text-emerald-800 border border-emerald-500/20",
  FAILED: "bg-[#fef2f2] text-[#b91c1c] border border-[#dc2626]/20",
  SKIPPED: "bg-[#f4f1f3] text-[#17171d]/70 border border-[#18181f]/10",
};

const HISTORY_SOURCE_LABELS: Record<string, string> = {
  notification_deliveries: "Campañas",
  campaign_queue: "Campañas",
  notifications: "Informes",
};

function generateClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `camp-${crypto.randomUUID()}`;
  }
  return `camp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3 py-2 text-[13px] text-[#17171d] placeholder:text-[#17171d]/35 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/15";

const CAMPAIGN_TYPE_OPTIONS: Array<{ id: CampaignType; label: string }> = [
  { id: "ANNOUNCEMENT", label: "Aviso general" },
  { id: "FLASH_PROMOTION", label: "Promoción temporal (flash)" },
  { id: "LIMITED_COUPON", label: "Cupón con disponibilidad limitada" },
  { id: "DISCOUNT_COUPON", label: "Cupón de descuento" },
  { id: "FREE_PRODUCT", label: "Regalo o producto gratuito" },
  { id: "REWARD_MULTIPLIER", label: "Multiplicador de recompensas" },
  { id: "CUSTOMER_RECOVERY", label: "Recuperación de clientes" },
];

const AUDIENCE_OPTIONS: Array<{ id: AudienceSegment; label: string }> = [
  { id: "ALL", label: "Todos los clientes con consentimiento" },
  { id: "PROGRAM", label: "Clientes de un programa específico" },
  { id: "BRANCH", label: "Clientes de una sucursal" },
  { id: "INACTIVE", label: "Clientes inactivos (+21 días)" },
  { id: "NEAR_REWARD", label: "Clientes cerca del premio" },
  { id: "NEW_CUSTOMERS", label: "Clientes nuevos (últimos 14 días)" },
  { id: "RETURNING", label: "Clientes recurrentes" },
  { id: "WITH_BALANCE", label: "Clientes con saldo disponible" },
  { id: "TIER_SILVER", label: "Nivel Plata" },
  { id: "TIER_GOLD", label: "Nivel Oro" },
  { id: "MANUAL", label: "Selección manual" },
];

const BENEFIT_OPTIONS: Array<{ id: PromotionBenefitType; label: string }> = [
  { id: "PERCENT_DISCOUNT", label: "Descuento porcentual (%)" },
  { id: "FIXED_DISCOUNT", label: "Descuento de importe fijo (MXN)" },
  { id: "FREE_PRODUCT", label: "Producto gratuito" },
  { id: "BOGO_2X1", label: "Promoción 2x1" },
  { id: "POINTS_MULTIPLIER", label: "Multiplicador de puntos" },
  { id: "CASHBACK_MULTIPLIER", label: "Multiplicador de cashback" },
  { id: "BONUS_STAMPS", label: "Sellos adicionales" },
  { id: "CUSTOM_REWARD", label: "Recompensa personalizada" },
];

const AUTOMATION_CATALOG: Array<{
  type: AutomationTriggerType;
  title: string;
  description: string;
  defaultTitle: string;
  defaultMessage: string;
}> = [
  {
    type: "REWARD_AVAILABLE",
    title: "Premio disponible",
    description: "Avisa al cliente cuando desbloquea una recompensa lista para canjear.",
    defaultTitle: "¡Tu premio está listo!",
    defaultMessage: "Ya alcanzaste la meta en tu tarjeta digital. Muéstrala en caja para canjear tu premio.",
  },
  {
    type: "BIRTHDAY",
    title: "Cumpleaños",
    description: "Saluda al cliente en su cumpleaños cuando registró su fecha de nacimiento.",
    defaultTitle: "¡Feliz cumpleaños!",
    defaultMessage: "Celebra con nosotros esta semana y disfruta tu beneficio de cumpleaños.",
  },
  {
    type: "INACTIVE_CUSTOMER",
    title: "Clientes inactivos",
    description: "Invita a regresar a clientes que llevan más de 21 días sin visitarte.",
    defaultTitle: "¡Te echamos de menos!",
    defaultMessage: "Visítanos nuevamente y sigue acumulando recompensas en tu tarjeta.",
  },
  {
    type: "NEAR_REWARD",
    title: "Cerca del premio",
    description: "Recuerda al cliente cuando le faltan 1–2 sellos o superó el 80% de puntos.",
    defaultTitle: "¡Estás muy cerca de tu premio!",
    defaultMessage: "Te falta muy poco para desbloquear tu siguiente recompensa. ¡Te esperamos!",
  },
  {
    type: "CASHBACK_AVAILABLE",
    title: "Cashback disponible",
    description: "Recuerda a clientes con saldo cashback vigente que pueden usarlo en caja.",
    defaultTitle: "Tienes saldo cashback disponible",
    defaultMessage: "Recuerda que puedes usar tu saldo acumulado en tu próxima visita.",
  },
  {
    type: "GOOGLE_REVIEW",
    title: "Solicitud de reseña en Google",
    description: "Invita a clientes satisfechos tras un canje a dejar una reseña.",
    defaultTitle: "¿Cómo fue tu experiencia?",
    defaultMessage: "Nos encantaría leer tu opinión en Google Maps. ¡Gracias por tu preferencia!",
  },
  {
    type: "NEARBY_PROXIMITY",
    title: "Proximidad al establecimiento",
    description: "Aviso de ubicación cuando Apple/Google Wallet y el dispositivo lo permiten.",
    defaultTitle: "Estás cerca de nosotros",
    defaultMessage: "Pásate hoy y suma en tu tarjeta digital.",
  },
];

export function NotificationCenter({
  businessId,
  branches,
  programs,
  backendConfigured,
}: NotificationCenterProps) {
  const [tab, setTab] = useState<CenterTab>("resumen");
  const [data, setData] = useState<CenterPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // History filters
  const [histChannel, setHistChannel] = useState("ALL");
  const [histStatus, setHistStatus] = useState("ALL");

  // Campaign Analytics modal
  const [analytics, setAnalytics] = useState<CampaignAnalyticsData | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);

  // Campaign Builder modal state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [confirmStep, setConfirmStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [builderIdempotencyKey, setBuilderIdempotencyKey] = useState<string>(() =>
    generateClientIdempotencyKey()
  );

  const [cName, setCName] = useState("");
  const [cType, setCType] = useState<CampaignType>("LIMITED_COUPON");
  const [cTitle, setCTitle] = useState("");
  const [cMessage, setCMessage] = useState("");
  const [cSegment, setCSegment] = useState<AudienceSegment>("ALL");
  const [cProgramId, setCProgramId] = useState<string>("");
  const [chEmail, setChEmail] = useState(true);
  const [chGoogle, setChGoogle] = useState(true);
  const [chApple, setChApple] = useState(false);
  const [dispatchMode, setDispatchMode] = useState<"DRAFT" | "SEND_NOW" | "SCHEDULE">("SEND_NOW");
  const [scheduledLocal, setScheduledLocal] = useState("");

  // Optional structured promotion/coupon
  const [attachPromo, setAttachPromo] = useState(true);
  const [promoBenefit, setPromoBenefit] = useState<PromotionBenefitType>("FREE_PRODUCT");
  const [promoMode, setPromoMode] = useState<CouponAllocationMode>("FIRST_TO_REDEEM");
  const [promoLimit, setPromoLimit] = useState("100");
  const [promoPerCustomer, setPromoPerCustomer] = useState("1");
  const [promoDaysValid, setPromoDaysValid] = useState("7");
  const [promoProduct, setPromoProduct] = useState("Postre de la casa");
  const [promoPercent, setPromoPercent] = useState("20");
  const [promoMinSpendMxn, setPromoMinSpendMxn] = useState("");

  const loadCenter = useCallback(
    async (signal?: AbortSignal) => {
      if (!backendConfigured || !businessId) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const qs = new URLSearchParams({
          businessId,
          days: "30",
          channel: histChannel,
          status: histStatus,
        });
        const res = await apiRequest<CenterPayload>(
          `/api/notifications/center?${qs.toString()}`,
          { method: "GET", signal }
        );
        if (signal?.aborted) return;
        if (!res.ok) {
          setErrorMsg(res.error.message);
        } else {
          setData(res.data);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setErrorMsg("No fue posible cargar el centro de notificaciones.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [backendConfigured, businessId, histChannel, histStatus]
  );

  useEffect(() => {
    if (!backendConfigured || !businessId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadCenter(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [backendConfigured, businessId, loadCenter]);

  const effectiveData = backendConfigured && businessId ? data : null;

  const handleToggleAutomation = async (
    item: (typeof AUTOMATION_CATALOG)[number],
    nextEnabled: boolean
  ) => {
    if (!businessId || !backendConfigured) return;
    setErrorMsg(null);
    setStatusNotice(null);
    const res = await apiRequest("/api/notifications/automations", {
      method: "PUT",
      body: JSON.stringify({
        businessId,
        triggerType: item.type,
        enabled: nextEnabled,
        templateConfig: {
          title: item.defaultTitle,
          message: item.defaultMessage,
        },
        channelConfig: { email: true, googleWallet: true, appleWallet: false },
      }),
    });
    if (!res.ok) {
      setErrorMsg(res.error.message);
      return;
    }
    setStatusNotice(
      `Automatización «${item.title}» ${nextEnabled ? "activada" : "pausada"}.`
    );
    await loadCenter();
  };

  const handleCampaignAction = async (
    campaignId: string,
    action: "CANCEL" | "DUPLICATE" | "DEACTIVATE_PROMOTION" | "LAUNCH_DRAFT"
  ) => {
    if (!businessId || !backendConfigured) return;
    setErrorMsg(null);
    setStatusNotice(null);
    const res = await apiRequest("/api/campaigns", {
      method: "PATCH",
      body: JSON.stringify({
        businessId,
        campaignId,
        action,
        ...(action === "LAUNCH_DRAFT"
          ? { idempotencyKey: `launch-draft:${campaignId}` }
          : {}),
      }),
    });
    if (!res.ok) {
      setErrorMsg(res.error.message);
      return;
    }
    if (action === "LAUNCH_DRAFT") {
      invalidateBillingOverviewCacheForBusiness(businessId);
    }
    setStatusNotice("Acción aplicada correctamente sobre la campaña.");
    await loadCenter();
  };

  const handleOpenAnalytics = async (campaignId: string) => {
    if (!businessId || !backendConfigured) return;
    setLoadingAnalytics(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<CampaignAnalyticsData>(
        `/api/campaigns/${encodeURIComponent(campaignId)}/analytics?businessId=${encodeURIComponent(businessId)}`,
        { method: "GET" }
      );
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      setAnalytics(res.data);
    } finally {
      setLoadingAnalytics(false);
    }
  };

  const handleSubmitCampaign = async () => {
    if (!businessId || !backendConfigured) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusNotice(null);

    try {
      const now = new Date();
      const validDays = Math.max(1, Number(promoDaysValid) || 7);
      const expiresAt = new Date(
        now.getTime() + validDays * 24 * 60 * 60 * 1000
      ).toISOString();

      const res = await apiRequest<{
        eligibleCount: number;
        excludedNoConsent: number;
      }>("/api/campaigns", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          name: cName.trim(),
          campaignType: cType,
          title: cTitle.trim(),
          message: cMessage.trim(),
          audience: {
            segment: cSegment,
            programId: cSegment === "PROGRAM" && cProgramId ? cProgramId : null,
          },
          channels: {
            email: chEmail,
            googleWallet: chGoogle,
            appleWallet: chApple,
          },
          dispatchMode,
          idempotencyKey: builderIdempotencyKey,
          scheduledAt:
            dispatchMode === "SCHEDULE" && scheduledLocal
              ? new Date(scheduledLocal).toISOString()
              : null,
          promotion: attachPromo
            ? {
                name: cTitle.trim() || cName.trim(),
                benefitType: promoBenefit,
                benefitConfig: {
                  percentOff: Number(promoPercent) || 20,
                  productName: promoProduct.trim() || "Cortesía",
                  multiplier: 2,
                  bonusStamps: 1,
                },
                eligibilityConfig: {
                  minPurchaseMinor: promoMinSpendMxn.trim()
                    ? Math.round(Number(promoMinSpendMxn) * 100)
                    : null,
                  requiredTier:
                    cSegment === "TIER_GOLD"
                      ? "GOLD"
                      : cSegment === "TIER_SILVER"
                        ? "SILVER"
                        : "ANY",
                  stackable: false,
                },
                startsAt: now.toISOString(),
                expiresAt,
                totalLimit: promoLimit.trim() ? Number(promoLimit) : null,
                perCustomerLimit: Math.max(1, Number(promoPerCustomer) || 1),
                allocationMode: promoMode,
                claimReservationMinutes: promoMode === "FIRST_TO_CLAIM" ? 1440 : null,
                branchIds: branches.map((b) => b.id),
              }
            : null,
        }),
      });

      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }

      setBuilderOpen(false);
      setConfirmStep(false);
      setBuilderIdempotencyKey(generateClientIdempotencyKey());
      setCName("");
      setCTitle("");
      setCMessage("");
      if (dispatchMode !== "DRAFT" && res.data.eligibleCount > 0) {
        invalidateBillingOverviewCacheForBusiness(businessId);
      }
      setStatusNotice(
        dispatchMode === "DRAFT"
          ? "Borrador de campaña guardado. No consume cuota mensual."
          : res.data.eligibleCount > 0
            ? `Campaña encolada en Outbox para ${res.data.eligibleCount} destinatarios elegibles (${res.data.excludedNoConsent} excluidos sin consentimiento promocional). El envío real depende de la ejecución del worker Outbox y la aceptación del proveedor.`
            : `Campaña registrada sin destinatarios elegibles (${res.data.excludedNoConsent} excluidos sin consentimiento promocional). No se encolaron envíos ni se consumió cuota mensual.`
      );
      await loadCenter();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation 4 Tabs + Create Campaign CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#18181f]/8 pb-3">
        <div className="inline-flex flex-wrap rounded-xl border border-[#18181f]/10 bg-[#fbf4f6] p-1 text-[12.5px]">
          {(
            [
              { id: "resumen", label: "Resumen", icon: BarChart3 },
              { id: "campanas", label: "Campañas", icon: Megaphone },
              { id: "automatizaciones", label: "Automatizaciones", icon: Bell },
              { id: "historial", label: "Historial", icon: History },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  active
                    ? "bg-white text-[#17171d] shadow-2xs"
                    : "text-[#17171d]/60 hover:text-[#17171d]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {backendConfigured && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadCenter()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#18181f]/12 bg-white px-3 py-2 text-[12.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Actualizar</span>
            </button>
          )}
          <button
            type="button"
            disabled={!backendConfigured}
            onClick={() => {
              setConfirmStep(false);
              setBuilderIdempotencyKey(generateClientIdempotencyKey());
              setBuilderOpen(true);
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#d94f26] px-3.5 py-2 text-[12.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.22)] hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Nueva campaña</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
        >
          {errorMsg}
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusNotice}</span>
        </div>
      )}

      {/* TAB 1: RESUMEN */}
      {tab === "resumen" && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-3">
            {[
              {
                label: "Envíos aceptados (30 días)",
                value: effectiveData
                  ? String(effectiveData.summary.deliveriesAccepted)
                  : "—",
                sub: "Aceptados por proveedor (no equivale a leídos)",
              },
              {
                label: "Campañas activas / programadas",
                value: effectiveData
                  ? `${effectiveData.summary.activeCampaigns} / ${effectiveData.summary.scheduledCampaigns}`
                  : "—",
                sub: "En despacho y calendarizadas",
              },
              {
                label: "Cupones reclamados / canjeados",
                value: effectiveData
                  ? `${effectiveData.summary.couponsClaimed} / ${effectiveData.summary.couponsRedeemed}`
                  : "—",
                sub: "Últimos 30 días en caja",
              },
              {
                label: "Errores de envío",
                value: effectiveData
                  ? String(effectiveData.summary.deliveriesFailed)
                  : "—",
                sub: "Revisa detalles en Historial",
              },
              {
                label: "Cuota mensual de campañas del plan",
                value: effectiveData
                  ? `${effectiveData.summary.campaignsQuotaUsed} / ${effectiveData.summary.campaignsQuotaLimit}`
                  : "—",
                sub: "Según tu plan actual",
              },
              {
                label: "Canales configurados",
                value: effectiveData
                  ? [
                      effectiveData.channelReadiness.EMAIL.configured && "Email",
                      effectiveData.channelReadiness.GOOGLE_WALLET.configured &&
                        "Google Wallet",
                      effectiveData.channelReadiness.APPLE_WALLET.configured &&
                        "Apple Wallet",
                    ]
                      .filter(Boolean)
                      .join(", ") || "Ninguno"
                  : "—",
                sub: "Solo se habilitan proveedores con credenciales válidas",
              },
            ].map((card) => (
              <div
                key={card.label}
                className="rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa] p-4"
              >
                <p className="text-[12px] text-[#17171d]/60">{card.label}</p>
                <p className="mt-1.5 text-[22px] font-semibold tracking-[-0.02em] text-[#17171d]">
                  {card.value}
                </p>
                <p className="mt-1 text-[11px] text-[#17171d]/45">{card.sub}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: CAMPAÑAS */}
      {tab === "campanas" && (
        <div className="space-y-3">
          {!effectiveData || effectiveData.campaigns.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#18181f]/12 bg-[#fcf9fa] px-6 py-14 text-center">
              <p className="text-[15px] font-semibold text-[#17171d]">
                Aún no has creado campañas promocionales
              </p>
              <p className="mt-1 text-[13px] text-[#17171d]/55">
                {backendConfigured
                  ? "Crea una campaña con o sin cupón limitado para incentivar visitas en horarios clave."
                  : "Las campañas promocionales no están disponibles por ahora."}
              </p>
            </div>
          ) : (
            effectiveData.campaigns.map((camp) => {
              const promo = camp.promotions?.[0] ?? null;
              const audienceMetrics = extractCampaignAudienceMetrics(
                camp.audience_snapshot
              );
              const hasZeroRecipients =
                camp.status !== "DRAFT" &&
                camp.status !== "CANCELLED" &&
                audienceMetrics.eligibleCount === 0;
              return (
                <div
                  key={camp.id}
                  className="rounded-2xl border border-[#18181f]/10 bg-white p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-[#17171d]">
                          {camp.name}
                        </h3>
                        <span className="rounded-full bg-[#fbf4f6] px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-[#17171d]/70">
                          {CAMPAIGN_STATUS_LABELS[camp.status] ?? camp.status}
                        </span>
                        <span className="rounded-full bg-[#fef2ed] px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-[#c84b28]">
                          {camp.campaign_type}
                        </span>
                        {hasZeroRecipients && (
                          <span className="rounded-full border border-amber-500/25 bg-amber-50 px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800">
                            Sin destinatarios elegibles
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[13px] text-[#17171d]/70">
                        {camp.message}
                      </p>
                      {hasZeroRecipients ? (
                        <p className="mt-1.5 text-[12px] text-amber-800">
                          Sin destinatarios elegibles
                          {audienceMetrics.excludedNoConsent > 0
                            ? ` (${audienceMetrics.excludedNoConsent} sin consentimiento promocional)`
                            : ""}
                          {audienceMetrics.skippedRateLimit > 0
                            ? ` (${audienceMetrics.skippedRateLimit} por límite de frecuencia)`
                            : ""}
                          . No se encolaron envíos.
                        </p>
                      ) : audienceMetrics.eligibleCount !== null ? (
                        <p className="mt-1.5 text-[12px] text-[#17171d]/55">
                          {audienceMetrics.eligibleCount}{" "}
                          {audienceMetrics.eligibleCount === 1
                            ? "destinatario elegible"
                            : "destinatarios elegibles"}
                          {audienceMetrics.excludedNoConsent > 0
                            ? ` · ${audienceMetrics.excludedNoConsent} sin consentimiento`
                            : ""}
                        </p>
                      ) : null}
                      {promo && (
                        <p className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] text-[#c84b28]">
                          <Ticket className="h-3.5 w-3.5" />
                          <span>
                            Promoción ({promo.allocation_mode === "FIRST_TO_CLAIM" ? "Modalidad B: Reclamo" : "Modalidad A: Canje"}):{" "}
                            {promo.redeemed_count}
                            {promo.total_limit ? ` / ${promo.total_limit}` : ""} canjes · Estado: {promo.status}
                          </span>
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={loadingAnalytics}
                        onClick={() => void handleOpenAnalytics(camp.id)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 px-2.5 py-1.5 text-[11.5px] font-medium text-[#17171d]/80 hover:border-[#d94f26]"
                      >
                        <BarChart3 className="h-3.5 w-3.5" />
                        <span>Resultados</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCampaignAction(camp.id, "DUPLICATE")}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 px-2.5 py-1.5 text-[11.5px] font-medium text-[#17171d]/80 hover:border-[#d94f26]"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>Duplicar</span>
                      </button>
                      {camp.status === "DRAFT" && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCampaignAction(camp.id, "LAUNCH_DRAFT")
                          }
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#d94f26] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#c84b28]"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>Enviar</span>
                        </button>
                      )}
                      {(camp.status === "DRAFT" || camp.status === "SCHEDULED") && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignAction(camp.id, "CANCEL")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#dc2626]/25 px-2.5 py-1.5 text-[11.5px] font-medium text-[#b91c1c] hover:bg-[#fef2f2]"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Cancelar</span>
                        </button>
                      )}
                      {promo?.status === "ACTIVE" && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCampaignAction(camp.id, "DEACTIVATE_PROMOTION")
                          }
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-500/35 px-2.5 py-1.5 text-[11.5px] font-medium text-amber-800 hover:bg-amber-50"
                        >
                          <PauseCircle className="h-3.5 w-3.5" />
                          <span>Pausar cupón</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: AUTOMATIZACIONES (7 triggers clearly separated from manual campaigns) */}
      {tab === "automatizaciones" && (
        <div className="space-y-3">
          <p className="text-[12.5px] text-[#17171d]/60">
            Las automatizaciones se ejecutan por eventos o reglas del negocio y
            son independientes de las campañas promocionales manuales.
          </p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {AUTOMATION_CATALOG.map((item) => {
              const saved = effectiveData?.automations.find(
                (a) => a.trigger_type === item.type
              );
              const enabled = Boolean(saved?.enabled);
              return (
                <div
                  key={item.type}
                  className="flex items-start justify-between gap-3 rounded-2xl border border-[#18181f]/10 bg-white p-4"
                >
                  <div>
                    <p className="text-[14px] font-semibold text-[#17171d]">
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[#17171d]/60">
                      {item.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!backendConfigured}
                    onClick={() => void handleToggleAutomation(item, !enabled)}
                    className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors disabled:opacity-45 ${
                      enabled
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-[#f4f1f3] text-[#17171d]/60 hover:bg-[#fef2ed] hover:text-[#c84b28]"
                    }`}
                  >
                    {enabled ? "Activa" : "Inactiva"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 4: HISTORIAL */}
      {tab === "historial" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filtrar por canal"
              value={histChannel}
              onChange={(e) => setHistChannel(e.target.value)}
              className="rounded-lg border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12.5px]"
            >
              <option value="ALL">Todos los canales</option>
              <option value="EMAIL">Correo electrónico</option>
              <option value="GOOGLE_WALLET">Google Wallet</option>
              <option value="APPLE_WALLET">Apple Wallet</option>
            </select>
            <select
              aria-label="Filtrar por estado"
              value={histStatus}
              onChange={(e) => setHistStatus(e.target.value)}
              className="rounded-lg border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12.5px]"
            >
              <option value="ALL">Todos los estados</option>
              <option value="PENDING">En cola</option>
              <option value="ACCEPTED">Aceptado por proveedor</option>
              <option value="SKIPPED">Omitido</option>
              <option value="FAILED">Fallido</option>
              <option value="DELIVERED">Entregado</option>
            </select>
          </div>

          {!effectiveData || effectiveData.deliveries.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[#18181f]/12 bg-[#fcf9fa] py-12 text-center text-[13px] text-[#17171d]/50">
              No hay envíos registrados con los filtros seleccionados.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-[#18181f]/10 bg-white">
              <table className="w-full text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[#18181f]/8 font-mono text-[10px] uppercase tracking-[0.08em] text-[#17171d]/50">
                    <th className="px-4 py-3">Fecha</th>
                    <th className="px-4 py-3">Campaña</th>
                    <th className="px-4 py-3">Destinatario</th>
                    <th className="px-4 py-3">Canal</th>
                    <th className="px-4 py-3">Estado</th>
                    <th className="px-4 py-3">Intentos / Ref</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#18181f]/6">
                  {effectiveData.deliveries.map((del) => (
                    <tr key={del.id}>
                      <td className="px-4 py-2.5 font-mono text-[11.5px] text-[#17171d]/60">
                        {new Date(del.created_at).toLocaleString("es-MX", {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-[#17171d]">
                        <div>{del.campaigns?.name ?? "Automatización"}</div>
                        {del.source && HISTORY_SOURCE_LABELS[del.source] && (
                          <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#17171d]/45">
                            {HISTORY_SOURCE_LABELS[del.source]}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-[#17171d]/75">
                        {del.customers?.full_name ?? "Cliente"}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">
                        {del.channel}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 font-mono text-[10.5px] font-medium ${
                            DELIVERY_STATUS_STYLES[del.status] ??
                            "bg-[#fbf4f6] text-[#17171d]/75"
                          }`}
                        >
                          {DELIVERY_STATUS_LABELS[del.status] ?? del.status}
                        </span>
                        {del.last_error && (
                          <p className="mt-0.5 text-[11px] text-[#b91c1c]">
                            {del.last_error}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#17171d]/55">
                        {del.attempts} · {del.provider_reference ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* CAMPAIGN ANALYTICS MODAL */}
      {analytics && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={() => setAnalytics(null)}
          />
          <div className="relative z-10 w-full max-w-[560px] space-y-4 rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#c84b28]">
                  Analítica de campaña
                </p>
                <h2 className="text-[18px] font-semibold text-[#17171d]">
                  {analytics.campaignName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAnalytics(null)}
                className="cursor-pointer rounded-lg p-1 text-[#17171d]/55"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[
                { label: "Destinatarios elegibles", value: String(analytics.eligibleRecipients) },
                { label: "Aceptados / Fallidos", value: `${analytics.deliveriesAccepted} / ${analytics.deliveriesFailed}` },
                { label: "Cupones reclamados", value: String(analytics.couponsClaimed) },
                { label: "Cupones canjeados", value: String(analytics.couponsRedeemed) },
                {
                  label: "Disponibilidad restante",
                  value:
                    analytics.remainingInventory === null
                      ? "Ilimitado"
                      : String(analytics.remainingInventory),
                },
                {
                  label: "Tasa de canje directa",
                  value:
                    analytics.redemptionRatePct !== null
                      ? `${analytics.redemptionRatePct}%`
                      : "—",
                },
                {
                  label: "Compras vinculadas a canje",
                  value: `${analytics.directlyLinkedPurchases} (${formatMinorCurrencyMxn(analytics.directlyLinkedRevenueMinor)})`,
                },
                {
                  label: "Actividad posterior (14d)",
                  value: `${analytics.postCampaignActivityCustomers14d} clientes`,
                },
              ].map((m) => (
                <div key={m.label} className="rounded-xl bg-[#fcf9fa] p-3">
                  <p className="text-[11px] text-[#17171d]/55">{m.label}</p>
                  <p className="mt-1 text-[16px] font-semibold text-[#17171d]">
                    {m.value}
                  </p>
                </div>
              ))}
            </div>

            <p className="rounded-xl bg-[#fbf4f6] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-[#17171d]/65">
              {analytics.methodologyNote}
            </p>
          </div>
        </div>
      )}

      {/* CAMPAIGN BUILDER MODAL */}
      {builderOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={() => setBuilderOpen(false)}
          />
          <div className="relative z-10 max-h-[90vh] w-full max-w-[680px] overflow-y-auto rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-[#18181f]/8 pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#d94f26]" />
                <h2 className="text-[18px] font-semibold text-[#17171d]">
                  {confirmStep
                    ? "Confirmar lanzamiento de campaña"
                    : "Constructor de campaña promocional"}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-[#17171d]/55"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!confirmStep ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                      Nombre interno *
                    </label>
                    <input
                      type="text"
                      value={cName}
                      onChange={(e) => setCName(e.target.value)}
                      placeholder="Ej. Café gratis primeros 100"
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                      Tipo de campaña
                    </label>
                    <select
                      value={cType}
                      onChange={(e) => setCType(e.target.value as CampaignType)}
                      className={INPUT_CLASS}
                    >
                      {CAMPAIGN_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                    Título del mensaje *
                  </label>
                  <input
                    type="text"
                    value={cTitle}
                    onChange={(e) => setCTitle(e.target.value)}
                    placeholder="Ej. Hoy tenemos 2x1 en bebidas"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                    Mensaje *
                  </label>
                  <textarea
                    rows={3}
                    value={cMessage}
                    onChange={(e) => setCMessage(e.target.value)}
                    placeholder="Describe el beneficio y las condiciones con claridad..."
                    className={INPUT_CLASS}
                  />
                </div>

                {/* Audience */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                      Audiencia objetivo
                    </label>
                    <select
                      value={cSegment}
                      onChange={(e) => setCSegment(e.target.value as AudienceSegment)}
                      className={INPUT_CLASS}
                    >
                      {AUDIENCE_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {cSegment === "PROGRAM" && (
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                        Programa
                      </label>
                      <select
                        value={cProgramId}
                        onChange={(e) => setCProgramId(e.target.value)}
                        className={INPUT_CLASS}
                      >
                        <option value="">Selecciona un programa</option>
                        {programs.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.cardName}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Optional Structured Promotion & Limited Coupon */}
                <div className="space-y-3 rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] p-4">
                  <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-[#17171d]">
                    <input
                      type="checkbox"
                      checked={attachPromo}
                      onChange={(e) => setAttachPromo(e.target.checked)}
                      className="accent-[#d94f26]"
                    />
                    <span>Adjuntar promoción o cupón canjeable</span>
                  </label>

                  {attachPromo && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                          Tipo de beneficio
                        </label>
                        <select
                          value={promoBenefit}
                          onChange={(e) =>
                            setPromoBenefit(e.target.value as PromotionBenefitType)
                          }
                          className={INPUT_CLASS}
                        >
                          {BENEFIT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                          Modalidad de cupón limitado
                        </label>
                        <select
                          value={promoMode}
                          onChange={(e) =>
                            setPromoMode(e.target.value as CouponAllocationMode)
                          }
                          className={INPUT_CLASS}
                        >
                          <option value="FIRST_TO_REDEEM">
                            Modalidad A — Primeros en canjear en caja
                          </option>
                          <option value="FIRST_TO_CLAIM">
                            Modalidad B — Primeros en reclamar cupón QR
                          </option>
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                          Límite total de canjes (vacío = ilimitado)
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={promoLimit}
                          onChange={(e) => setPromoLimit(e.target.value)}
                          className={INPUT_CLASS}
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                            Límite/cliente
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={promoPerCustomer}
                            onChange={(e) => setPromoPerCustomer(e.target.value)}
                            className={INPUT_CLASS}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                            Vigencia (días)
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={promoDaysValid}
                            onChange={(e) => setPromoDaysValid(e.target.value)}
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>

                      {promoBenefit === "PERCENT_DISCOUNT" ? (
                        <div>
                          <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                            Porcentaje (%)
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={promoPercent}
                            onChange={(e) => setPromoPercent(e.target.value)}
                            className={INPUT_CLASS}
                          />
                        </div>
                      ) : (
                        <div>
                          <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                            Producto o detalle del beneficio
                          </label>
                          <input
                            type="text"
                            value={promoProduct}
                            onChange={(e) => setPromoProduct(e.target.value)}
                            className={INPUT_CLASS}
                          />
                        </div>
                      )}

                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#17171d]/75">
                          Compra mínima MXN (opcional)
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={promoMinSpendMxn}
                          onChange={(e) => setPromoMinSpendMxn(e.target.value)}
                          placeholder="Ej. 150"
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Channels & Scheduling */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-2 rounded-xl border border-[#18181f]/10 p-3.5 text-[12.5px]">
                    <p className="font-medium text-[#17171d]">Canales</p>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={chEmail}
                        onChange={(e) => setChEmail(e.target.checked)}
                        className="accent-[#d94f26]"
                      />
                      <span>
                        Correo electrónico (Resend)
                        {effectiveData && !effectiveData.channelReadiness.EMAIL.configured
                          ? " · No configurado"
                          : ""}
                      </span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={chGoogle}
                        onChange={(e) => setChGoogle(e.target.checked)}
                        className="accent-[#d94f26]"
                      />
                      <span>
                        Google Wallet (addMessage)
                        {effectiveData && !effectiveData.channelReadiness.GOOGLE_WALLET.configured
                          ? " · No configurado"
                          : ""}
                      </span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={chApple}
                        onChange={(e) => setChApple(e.target.checked)}
                        className="accent-[#d94f26]"
                      />
                      <span>
                        Apple Wallet (PassKit + APNs)
                        {effectiveData && !effectiveData.channelReadiness.APPLE_WALLET.configured
                          ? ` · ${effectiveData.channelReadiness.APPLE_WALLET.note}`
                          : ""}
                      </span>
                    </label>
                    <p className="pt-1 text-[11px] leading-snug text-[#17171d]/55">
                      «Aceptado por proveedor» confirma recepción por Resend, Google o APNs; el aviso visible en pantalla depende del sistema operativo y permisos del dispositivo.
                    </p>
                  </div>

                  <div className="space-y-2 rounded-xl border border-[#18181f]/10 p-3.5 text-[12.5px]">
                    <p className="flex items-center gap-1.5 font-medium text-[#17171d]">
                      <CalendarClock className="h-3.5 w-3.5 text-[#d94f26]" />
                      <span>Programación</span>
                    </p>
                    <select
                      value={dispatchMode}
                      onChange={(e) =>
                        setDispatchMode(
                          e.target.value as "DRAFT" | "SEND_NOW" | "SCHEDULE"
                        )
                      }
                      className={INPUT_CLASS}
                    >
                      <option value="SEND_NOW">Enviar ahora</option>
                      <option value="SCHEDULE">Programar fecha y hora</option>
                      <option value="DRAFT">Guardar como borrador</option>
                    </select>
                    {dispatchMode === "SCHEDULE" && (
                      <input
                        type="datetime-local"
                        value={scheduledLocal}
                        onChange={(e) => setScheduledLocal(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    )}
                  </div>
                </div>

                {/* Visual Preview */}
                <div className="rounded-xl border border-[#18181f]/10 bg-[#fbf4f6]/60 p-4">
                  <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#17171d]/50">
                    Vista previa orientativa (la presentación real varía por plataforma)
                  </p>
                  <p className="mt-1.5 text-[14px] font-semibold text-[#17171d]">
                    {cTitle.trim() || "Título de tu promoción"}
                  </p>
                  <p className="mt-1 text-[12.5px] text-[#17171d]/75">
                    {cMessage.trim() || "Aquí aparecerá el mensaje para tus clientes."}
                  </p>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setBuilderOpen(false)}
                    className="cursor-pointer rounded-lg border border-[#18181f]/14 px-4 py-2 text-[12.5px]"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={!cName.trim() || !cTitle.trim() || cMessage.trim().length < 5}
                    onClick={() => setConfirmStep(true)}
                    className="cursor-pointer rounded-lg bg-[#d94f26] px-4 py-2 text-[12.5px] font-medium text-white hover:bg-[#c84b28] disabled:opacity-45"
                  >
                    Revisar y confirmar →
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 text-[13px]">
                <div className="space-y-2 rounded-xl bg-[#fcf9fa] p-4">
                  <p>
                    <strong>Campaña:</strong> {cName} ({cType})
                  </p>
                  <p>
                    <strong>Audiencia:</strong> {cSegment} (se excluyen automáticamente
                    clientes sin consentimiento promocional)
                  </p>
                  <p>
                    <strong>Modalidad de envío:</strong> {dispatchMode}
                  </p>
                  {attachPromo && (
                    <p>
                      <strong>Cupón / Promoción:</strong> {promoBenefit} ·{" "}
                      {promoMode === "FIRST_TO_CLAIM" ? "Modalidad B (Reclamo)" : "Modalidad A (Canje)"} ·
                      Límite global: {promoLimit || "Ilimitado"}
                    </p>
                  )}
                  <p className="text-[12px] text-[#c84b28]">
                    {dispatchMode === "DRAFT"
                      ? "Guardar como borrador no consume tu cuota mensual de campañas."
                      : "Confirmar este envío consumirá 1 campaña promocional de tu cuota mensual del plan."}
                  </p>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmStep(false)}
                    className="cursor-pointer rounded-lg border border-[#18181f]/14 px-4 py-2 text-[12.5px]"
                  >
                    ← Volver a editar
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleSubmitCampaign()}
                    className="cursor-pointer rounded-lg bg-[#d94f26] px-5 py-2 text-[12.5px] font-semibold text-white hover:bg-[#c84b28] disabled:opacity-45"
                  >
                    {submitting
                      ? "Procesando..."
                      : dispatchMode === "DRAFT"
                        ? "Guardar borrador"
                        : "Confirmar y lanzar campaña"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
