"use client";

import { QrCode } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ConnectionStatusBanner,
  ServiceUnavailableView,
} from "@/components/connection-status-banner";
import {
  DashboardBranches,
  type BranchItem,
} from "@/components/dashboard-branches";
import { DashboardBilling } from "@/components/dashboard-billing";
import { DashboardCardBuilder } from "@/components/dashboard-card-builder";
import { DashboardCardDetail } from "@/components/dashboard-card-detail";
import { WalletCardFace } from "@/components/dashboard-card-preview";
import { DashboardCustomers } from "@/components/dashboard-customers";
import { DashboardOnboarding } from "@/components/dashboard-onboarding";
import { DashboardScanner } from "@/components/dashboard-scanner";
import { DashboardSettings } from "@/components/dashboard-settings";
import { DashboardUsers } from "@/components/dashboard-users";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { NotificationCenter } from "@/components/notifications/notification-center";
import { ReportsView } from "@/components/reports/reports-view";
import { getLandingUrl } from "@/lib/config/public-urls";
import {
  buildCreateProgramPayloadFromDraft,
  mapProgramRowToCardDraft,
} from "@/lib/api/card-program-mapper";
import {
  apiRequest,
  fetchDashboardBootstrap,
  type DashboardCustomerRow,
  type DashboardEmployeeRow,
  type DashboardOperationRow,
} from "@/lib/api/dashboard-client";
import {
  clearDemoSession,
  type DemoSession,
} from "@/lib/auth-session";
import type { CardDraft } from "@/lib/card-builder-types";
import {
  clearAllBillingOverviewCache,
  invalidateBillingOverviewCacheForBusiness,
} from "@/lib/features/billing/billing-overview-cache";
import type { SystemConfigStatus } from "@/lib/insforge/config-status";
import type { BusinessRecord, MembershipRole } from "@/lib/types/domain";

type NavSection =
  | "tarjetas"
  | "escaner"
  | "informes"
  | "clientes"
  | "notificaciones"
  | "sucursales"
  | "usuarios"
  | "facturacion"
  | "configuracion";

type ConfirmAction =
  | { type: "toggle_status"; card: CardDraft }
  | { type: "delete_card"; card: CardDraft };

interface SidebarItem {
  id: NavSection;
  label: string;
  icon: ReactNode;
}

const SIDEBAR_ITEMS: SidebarItem[] = [
  {
    id: "tarjetas",
    label: "Tarjetas",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M12 21s-6.7-4.35-9.33-8.15C.55 9.8 2.02 5.5 6.08 4.65c2.25-.47 4.44.48 5.92 2.2 1.48-1.72 3.67-2.67 5.92-2.2 4.06.85 5.53 5.15 3.41 8.2C18.7 16.65 12 21 12 21Z" />
      </svg>
    ),
  },
  {
    id: "escaner",
    label: "Escáner",
    icon: <QrCode className="h-[17px] w-[17px]" aria-hidden="true" />,
  },
  {
    id: "informes",
    label: "Informes",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M18 20V10" />
        <path d="M12 20V4" />
        <path d="M6 20v-6" />
      </svg>
    ),
  },
  {
    id: "clientes",
    label: "Clientes",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="8" r="4" />
        <path d="M20 21a8 8 0 1 0-16 0" />
      </svg>
    ),
  },
  {
    id: "notificaciones",
    label: "Notificaciones",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="m22 7-10 6L2 7" />
      </svg>
    ),
  },
  {
    id: "sucursales",
    label: "Sucursales",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
        <circle cx="12" cy="10" r="3" />
      </svg>
    ),
  },
  {
    id: "usuarios",
    label: "Usuarios",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </svg>
    ),
  },
  {
    id: "facturacion",
    label: "Facturación",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <line x1="2" y1="10" x2="22" y2="10" />
      </svg>
    ),
  },
  {
    id: "configuracion",
    label: "Configuración",
    icon: (
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
      </svg>
    ),
  },
];

export function DashboardShell() {
  const router = useRouter();
  const [session, setSession] = useState<DemoSession | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [activeTab, setActiveTab] = useState<NavSection>(() => {
    if (typeof window !== "undefined") {
      const billingParam = new URLSearchParams(window.location.search).get("billing");
      if (billingParam === "success" || billingParam === "cancelled") {
        return "facturacion";
      }
    }
    return "tarjetas";
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const [cards, setCards] = useState<CardDraft[]>([]);
  const [branches, setBranches] = useState<BranchItem[]>([]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<CardDraft | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const [deleteConfirmInput, setDeleteConfirmInput] = useState("");

  // Centralized connection & live InsForge backend state
  const [systemStatus, setSystemStatus] = useState<SystemConfigStatus | null>(
    null,
  );
  const [backendConfigured, setBackendConfigured] = useState(false);
  const [backendLoading, setBackendLoading] = useState(true);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [savingCard, setSavingCard] = useState(false);
  const [businesses, setBusinesses] = useState<
    Array<{ membershipId: string; role: MembershipRole; business: BusinessRecord }>
  >([]);
  const [activeBusinessId, setActiveBusinessId] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<MembershipRole | null>(null);
  const [loyaltyEnabledBranchIds, setLoyaltyEnabledBranchIds] = useState<string[]>([]);
  const [remoteEmployees, setRemoteEmployees] = useState<DashboardEmployeeRow[]>([]);
  const [remoteCustomers, setRemoteCustomers] = useState<DashboardCustomerRow[]>([]);
  const [remoteOperations, setRemoteOperations] = useState<DashboardOperationRow[]>([]);

  const loadBootstrap = useCallback(
    async (
      requestedBizId?: string | null,
      signal?: AbortSignal,
      options?: { silentStart?: boolean }
    ) => {
      if (!options?.silentStart) {
        setBackendLoading(true);
        setBackendError(null);
      }
      try {
        const [statusRes, res] = await Promise.all([
          apiRequest<SystemConfigStatus>("/api/system/status", {
            method: "GET",
            signal,
          }),
          fetchDashboardBootstrap(requestedBizId, signal),
        ]);
        if (signal?.aborted) return;

        if (statusRes.ok) {
          setSystemStatus(statusRes.data);
        }

        if (!res.ok) {
          if (res.error.code === "UNAUTHORIZED") {
            clearAllBillingOverviewCache();
            router.replace("/login");
            return;
          }
          setBackendError(res.error.message);
          setAuthChecked(true);
          return;
        }

        const payload = res.data;
        setBackendConfigured(payload.configured);

        if (!payload.configured) {
          // Unconfigured mode: show empty read-only layout without fake records or balances
          setCards([]);
          setBranches([]);
          setRemoteEmployees([]);
          setRemoteCustomers([]);
          setRemoteOperations([]);
          setSession({
            email: "configuracion-pendiente",
            name: "Sin conexión",
            initial: "A",
          });
          setAuthChecked(true);
          return;
        }

        // Live InsForge authenticated session
        const email = payload.user?.email ?? "usuario@appca.app";
        const name = email.split("@")[0] || "Usuario";
        setSession({
          email,
          name,
          initial: (name[0] || "A").toUpperCase(),
        });
        setBusinesses(payload.businesses);
        setActiveBusinessId(payload.activeBusinessId);
        setActiveRole(payload.activeRole ?? null);

        if (payload.activeBusinessId) {
          setBranches(
            payload.branches.map((b, idx) => ({
              id: b.id,
              name: b.name,
              address: b.address,
              phone: b.phone ?? null,
              timezone: b.timezone ?? null,
              status: b.status,
              latitude:
                b.latitude !== null && b.latitude !== undefined
                  ? Number(b.latitude)
                  : null,
              longitude:
                b.longitude !== null && b.longitude !== undefined
                  ? Number(b.longitude)
                  : null,
              pinX: 40 + ((idx * 17) % 40),
              pinY: 36 + ((idx * 13) % 36),
            }))
          );
          setCards(payload.programs.map(mapProgramRowToCardDraft));
          setLoyaltyEnabledBranchIds(
            Array.isArray(payload.loyaltyEnabledBranchIds)
              ? payload.loyaltyEnabledBranchIds
              : []
          );
          setRemoteEmployees(payload.employees);
          setRemoteCustomers(payload.customers);
          setRemoteOperations(payload.operations);
        }

        setAuthChecked(true);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setBackendError("No fue posible conectar con el servidor del panel.");
        setAuthChecked(true);
      } finally {
        if (!signal?.aborted) {
          setBackendLoading(false);
        }
      }
    },
    [router]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadBootstrap(null, controller.signal, { silentStart: true });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadBootstrap]);

  const handleLogout = async () => {
    clearAllBillingOverviewCache();
    if (backendConfigured) {
      await apiRequest("/api/auth/logout", { method: "POST" }).catch(() => {});
    }
    clearDemoSession();
    router.replace("/login");
  };

  const handleOpenNewCard = () => {
    setSelectedCardId(null);
    setEditingCard(null);
    setBuilderOpen(true);
  };

  const handleOpenCardDetail = (card: CardDraft) => {
    setBuilderOpen(false);
    setEditingCard(null);
    setSelectedCardId(card.id);
  };

  const handleEditCard = (card: CardDraft) => {
    setEditingCard(card);
    setBuilderOpen(true);
  };

  const handleSaveCard = async (saved: CardDraft) => {
    if (savingCard) return;
    if (!backendConfigured || !activeBusinessId) {
      setBackendError(
        "No fue posible guardar la tarjeta en este momento. Intenta de nuevo en unos minutos.",
      );
      return;
    }

    setSavingCard(true);
    setBackendError(null);
    try {
      const enabledSet = new Set(loyaltyEnabledBranchIds);
      const isExisting = cards.some((c) => c.id === saved.id);
      const branchIds =
        saved.branchIds && saved.branchIds.length > 0
          ? saved.branchIds.filter((id) => enabledSet.has(id))
          : branches.filter((b) => enabledSet.has(b.id)).map((b) => b.id);
      const payload = buildCreateProgramPayloadFromDraft({
        businessId: activeBusinessId,
        branchIds,
        draft: saved,
      });

      if (!isExisting) {
        let res = await apiRequest("/api/loyalty/programs", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (
          !res.ok &&
          res.error.code === "FORBIDDEN" &&
          payload.publishImmediately !== false
        ) {
          // Without an active subscription, automatically save the card as a DRAFT
          res = await apiRequest("/api/loyalty/programs", {
            method: "POST",
            body: JSON.stringify({
              ...payload,
              publishImmediately: false,
            }),
          });
        }
        if (!res.ok) {
          setBackendError(res.error.message);
          return;
        }
        await loadBootstrap(activeBusinessId);
      } else {
        const nextStatus = saved.active
          ? "ACTIVE"
          : saved.programStatus === "DRAFT"
            ? "DRAFT"
            : "PAUSED";
        const res = await apiRequest(`/api/loyalty/programs/${saved.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            businessId: activeBusinessId,
            name: payload.name,
            description: payload.description,
            status: nextStatus,
            rules: payload.rules,
            design: payload.design,
            rewards: payload.rewards,
            branchIds,
          }),
        });
        if (!res.ok) {
          setBackendError(res.error.message);
          return;
        }
        await loadBootstrap(activeBusinessId);
      }
      setBuilderOpen(false);
      setEditingCard(null);
      setSelectedCardId(null);
      setActiveTab("tarjetas");
    } finally {
      setSavingCard(false);
    }
  };

  const handleDuplicateCard = async (card: CardDraft) => {
    if (!backendConfigured || !activeBusinessId) {
      setBackendError("No fue posible duplicar el programa en este momento. Intenta de nuevo en unos minutos.");
      return;
    }
    setBackendError(null);
    const res = await apiRequest(
      `/api/loyalty/programs/${encodeURIComponent(card.id)}/duplicate`,
      {
        method: "POST",
        body: JSON.stringify({ businessId: activeBusinessId }),
      }
    );
    if (!res.ok) {
      setBackendError(res.error.message);
      return;
    }
    await loadBootstrap(activeBusinessId);
  };

  const closeConfirmModal = () => {
    setConfirmAction(null);
    setDeleteConfirmInput("");
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    if (!backendConfigured || !activeBusinessId) {
      setBackendError(
        "No fue posible aplicar este cambio en este momento. Intenta de nuevo en unos minutos.",
      );
      closeConfirmModal();
      return;
    }

    if (confirmAction.type === "toggle_status") {
      const targetId = confirmAction.card.id;
      const res = await apiRequest(`/api/loyalty/programs/${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({
          businessId: activeBusinessId,
          status: confirmAction.card.active ? "PAUSED" : "ACTIVE",
        }),
      });
      if (!res.ok) {
        setBackendError(res.error.message);
        closeConfirmModal();
        return;
      }
      await loadBootstrap(activeBusinessId);
    } else if (confirmAction.type === "delete_card") {
      if (
        deleteConfirmInput.trim() !== confirmAction.card.cardName.trim()
      ) {
        return;
      }
      const targetId = confirmAction.card.id;
      const res = await apiRequest(`/api/loyalty/programs/${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({
          businessId: activeBusinessId,
          status: "ARCHIVED",
        }),
      });
      if (!res.ok) {
        setBackendError(res.error.message);
        closeConfirmModal();
        return;
      }
      await loadBootstrap(activeBusinessId);
      if (selectedCardId === targetId) {
        setSelectedCardId(null);
      }
    }

    closeConfirmModal();
  };

  const handleAddBranch = async (branch: BranchItem) => {
    if (!backendConfigured || !activeBusinessId) {
      setBackendError(
        "No fue posible registrar la sucursal en este momento. Intenta de nuevo en unos minutos.",
      );
      return;
    }
    setBackendError(null);
    const res = await apiRequest("/api/branches", {
      method: "POST",
      body: JSON.stringify({
        businessId: activeBusinessId,
        name: branch.name,
        address: branch.address,
        latitude: branch.latitude ?? null,
        longitude: branch.longitude ?? null,
        phone: branch.phone ?? undefined,
        timezone: branch.timezone ?? undefined,
      }),
    });
    if (!res.ok) {
      setBackendError(res.error.message);
      return;
    }
    invalidateBillingOverviewCacheForBusiness(activeBusinessId);
    await loadBootstrap(activeBusinessId);
  };

  const handleSaveBranch = async (branch: BranchItem) => {
    if (!backendConfigured || !activeBusinessId) {
      setBackendError(
        "No fue posible actualizar la sucursal en este momento. Intenta de nuevo en unos minutos.",
      );
      return;
    }
    setBackendError(null);
    const res = await apiRequest("/api/branches", {
      method: "PATCH",
      body: JSON.stringify({
        businessId: activeBusinessId,
        branchId: branch.id,
        name: branch.name,
        address: branch.address,
        latitude: branch.latitude ?? null,
        longitude: branch.longitude ?? null,
        phone: branch.phone ?? null,
        timezone: branch.timezone ?? null,
        status: branch.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
      }),
    });
    if (!res.ok) {
      setBackendError(res.error.message);
      return;
    }
    invalidateBillingOverviewCacheForBusiness(activeBusinessId);
    await loadBootstrap(activeBusinessId);
  };

  const handleDeleteBranch = async (id: string) => {
    if (!backendConfigured || !activeBusinessId) {
      setBackendError(
        "No fue posible desactivar la sucursal en este momento. Intenta de nuevo en unos minutos.",
      );
      return;
    }
    setBackendError(null);
    const res = await apiRequest(
      `/api/branches?businessId=${encodeURIComponent(activeBusinessId)}&branchId=${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      setBackendError(res.error.message);
      return;
    }
    invalidateBillingOverviewCacheForBusiness(activeBusinessId);
    await loadBootstrap(activeBusinessId);
  };

  const selectSidebarTab = (tab: NavSection) => {
    setActiveTab(tab);
    setBuilderOpen(false);
    setEditingCard(null);
    setSelectedCardId(null);
  };

  if (!authChecked || !session) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#f8f4f5] text-[#17171d]/55">
        <span className="font-mono text-[12px] uppercase tracking-[0.12em]">
          Verificando acceso...
        </span>
      </div>
    );
  }

  if (
    systemStatus &&
    systemStatus.environment === "production" &&
    systemStatus.state === "INSFORGE_UNCONFIGURED"
  ) {
    return <ServiceUnavailableView />;
  }

  if (backendConfigured && businesses.length === 0) {
    return (
      <div className="flex min-h-screen w-full flex-col bg-[#fbf4f6] text-[#17171d]">
        <header className="flex h-[60px] items-center justify-between border-b border-[#18181f]/8 bg-white/80 px-6 backdrop-blur-md">
          <div className="flex items-center gap-2.5">
            <AppcaWordmark className="h-[23px] w-auto text-[#17171d]" />
            <span className="hidden items-center rounded-md border border-[#18181f]/10 bg-[#f5f1f3] px-2 py-0.5 text-[11px] font-medium tracking-[0.02em] text-[#17171d]/65 sm:inline-flex">
              Loyalty
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="cursor-pointer text-[13px] font-medium text-[#c84b28] hover:underline"
          >
            Cerrar sesión
          </button>
        </header>
        <DashboardOnboarding
          userEmail={session.email}
          onCompleted={(bizId) => void loadBootstrap(bizId)}
        />
      </div>
    );
  }

  const visibleSidebarItems =
    activeRole === "EMPLOYEE"
      ? SIDEBAR_ITEMS.filter(
          (item) =>
            item.id !== "facturacion" &&
            item.id !== "configuracion" &&
            item.id !== "informes"
        )
      : SIDEBAR_ITEMS;

  const activeItem =
    visibleSidebarItems.find((item) => item.id === activeTab) ??
    visibleSidebarItems[0];
  const activeBusiness =
    businesses.find((b) => b.business.id === activeBusinessId)?.business ?? null;
  const branchAssignedCounts = branches.reduce<
    Record<string, { employees: number; programs: number }>
  >((acc, branch) => {
    acc[branch.id] = {
      employees: remoteEmployees.filter((emp) =>
        (emp.employee_branches ?? []).some((eb) => eb.branch_id === branch.id)
      ).length,
      programs: cards.filter((c) => (c.branchIds ?? []).includes(branch.id)).length,
    };
    return acc;
  }, {});
  const selectedCard = selectedCardId
    ? (cards.find((c) => c.id === selectedCardId) ?? null)
    : null;

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#f5f1f3] text-[#17171d]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 flex h-[60px] items-center justify-between bg-[#f5f1f3]/95 px-4 backdrop-blur-md sm:px-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen((prev) => !prev)}
            aria-label="Abrir menú lateral"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[#18181f]/12 bg-white text-[#17171d] md:hidden"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </svg>
          </button>

          <Link
            href="/dashboard"
            aria-label="Appca — Panel"
            className="inline-flex items-center text-[#17171d] transition-opacity hover:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/35 rounded-md"
          >
            <AppcaWordmark className="h-[23px] w-auto" />
          </Link>

          <span className="hidden items-center rounded-md border border-[#18181f]/10 bg-white/80 px-2 py-0.5 text-[11px] font-medium tracking-[0.02em] text-[#17171d]/65 sm:inline-flex">
            Loyalty
          </span>

          {!(backendConfigured && businesses.length > 0) && (
            <span className="hidden rounded-full border border-[#d94f26]/20 bg-[#fef2ed] px-2.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[#c84b28] sm:inline-block">
              Servicio no disponible
            </span>
          )}
        </div>

        <div className="relative flex items-center gap-3 sm:gap-5">
          {backendConfigured && businesses.length > 0 && (
            <select
              aria-label="Negocio activo"
              value={activeBusinessId ?? ""}
              onChange={(e) => void loadBootstrap(e.target.value)}
              className="max-w-[160px] truncate rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-[#17171d] transition-colors hover:border-[#18181f]/25 focus:border-[#d94f26] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/25 sm:max-w-[200px]"
            >
              {businesses.map((item) => (
                <option key={item.business.id} value={item.business.id}>
                  {item.business.name}
                </option>
              ))}
            </select>
          )}

          <a
            href={`${getLandingUrl()}/faq`}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden text-[13.5px] font-normal text-[#17171d]/65 transition-colors hover:text-[#c84b28] sm:inline-block"
          >
            Soporte
          </a>
          <button
            type="button"
            onClick={() => selectSidebarTab("configuracion")}
            className="hidden cursor-pointer text-[13.5px] font-normal text-[#17171d]/65 transition-colors hover:text-[#c84b28] sm:inline-block"
          >
            Configuración
          </button>

          <button
            type="button"
            onClick={() => setUserMenuOpen((prev) => !prev)}
            aria-expanded={userMenuOpen}
            aria-label="Menú de cuenta"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[#d94f26] text-[14px] font-semibold text-white shadow-[0_2px_8px_rgba(217,79,38,0.28)] transition-transform hover:scale-105"
          >
            {session.initial}
          </button>

          {userMenuOpen && (
            <div className="absolute right-0 top-12 z-40 w-56 rounded-xl border border-[#18181f]/10 bg-white p-3 shadow-[0_12px_32px_rgba(24,24,31,0.12)]">
              <p className="truncate text-[13.5px] font-semibold text-[#17171d]">
                {session.name}
              </p>
              <p className="truncate text-[12px] text-[#17171d]/55">
                {session.email}
              </p>
              <div className="my-2.5 h-px bg-[#18181f]/8" />
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium text-[#c84b28] transition-colors hover:bg-[#fef2ed]"
              >
                <span>Cerrar sesión</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Centralized Connection Status Banner */}
      <ConnectionStatusBanner
        status={systemStatus}
        onRetry={() => void loadBootstrap(activeBusinessId)}
      />

      {/* Body: Left Sidebar + Main Rounded White Workspace */}
      <div className="flex flex-1 gap-4 px-3 pb-4 sm:px-5 sm:pb-5">
        {/* Desktop Sidebar */}
        <aside className="hidden w-[220px] shrink-0 flex-col pt-1 md:flex">
          <nav aria-label="Navegación del panel" className="space-y-1">
            {visibleSidebarItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSidebarTab(item.id)}
                  className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-[14px] transition-colors duration-150 ${
                    isActive
                      ? "bg-[#e7dfe3] font-medium text-[#17171d]"
                      : "font-normal text-[#17171d]/65 hover:bg-[#ece6e9]/70 hover:text-[#17171d]"
                  }`}
                >
                  <span
                    className={
                      isActive ? "text-[#17171d]" : "text-[#17171d]/55"
                    }
                  >
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Mobile Drawer Sidebar */}
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-40 flex md:hidden">
            <div
              className="fixed inset-0 bg-black/25 backdrop-blur-[1px]"
              onClick={() => setMobileSidebarOpen(false)}
            />
            <aside className="relative z-50 flex w-[240px] flex-col bg-[#f5f1f3] p-4 shadow-xl">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AppcaWordmark className="h-[22px] w-auto text-[#17171d]" />
                  <span className="inline-flex items-center rounded-md border border-[#18181f]/10 bg-white/80 px-1.5 py-0.5 text-[10.5px] font-medium text-[#17171d]/65">
                    Loyalty
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(false)}
                  aria-label="Cerrar menú"
                  className="rounded-lg p-1 text-[#17171d]/65 hover:text-[#17171d]"
                >
                  ✕
                </button>
              </div>
              <nav className="space-y-1">
                {visibleSidebarItems.map((item) => {
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        selectSidebarTab(item.id);
                        setMobileSidebarOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-[14px] ${
                        isActive
                          ? "bg-[#e7dfe3] font-medium text-[#17171d]"
                          : "text-[#17171d]/65 hover:bg-[#ece6e9]"
                      }`}
                    >
                      <span>{item.icon}</span>
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </aside>
          </div>
        )}

        {/* Main Content Surface */}
        <main className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-[#18181f]/8 bg-white shadow-[0_6px_28px_rgba(24,24,31,0.03)]">
          {activeTab === "tarjetas" && builderOpen ? (
            <DashboardCardBuilder
              initialCard={editingCard}
              businessId={activeBusinessId}
              backendConfigured={backendConfigured}
              availableBranches={branches.map((b) => ({
                id: b.id,
                name: b.name,
                enabled: loyaltyEnabledBranchIds.includes(b.id),
              }))}
              saving={savingCard}
              errorMessage={backendError}
              onCancel={() => {
                setBuilderOpen(false);
                setEditingCard(null);
                setBackendError(null);
              }}
              onSave={handleSaveCard}
            />
          ) : activeTab === "tarjetas" && selectedCard ? (
            <DashboardCardDetail
              card={selectedCard}
              businessId={activeBusinessId}
              backendConfigured={backendConfigured}
              onBack={() => setSelectedCardId(null)}
              onRequestDelete={() => {
                setDeleteConfirmInput("");
                setConfirmAction({ type: "delete_card", card: selectedCard });
              }}
            />
          ) : activeTab === "sucursales" ? (
            <DashboardBranches
              businessId={activeBusinessId}
              branches={branches}
              backendConfigured={backendConfigured}
              assignedCounts={branchAssignedCounts}
              onAddBranch={(branch) => void handleAddBranch(branch)}
              onSaveBranch={(updated) => handleSaveBranch(updated)}
              onDeleteBranch={(id) => void handleDeleteBranch(id)}
              onAssignmentsChanged={() => {
                invalidateBillingOverviewCacheForBusiness(activeBusinessId);
                void loadBootstrap(activeBusinessId);
              }}
            />
          ) : activeTab === "usuarios" ? (
            <DashboardUsers
              branches={branches}
              enabledBranchIds={loyaltyEnabledBranchIds}
              businessId={activeBusinessId}
              activeRole={activeRole}
              backendConfigured={backendConfigured}
              remoteEmployees={remoteEmployees}
              onMutated={() => void loadBootstrap(activeBusinessId)}
            />
          ) : (
            <>
              {/* Inner Panel Header */}
              <div className="flex items-center justify-between border-b border-[#18181f]/8 px-5 py-4 sm:px-7">
                <h1 className="text-[19px] font-medium tracking-[-0.015em] text-[#17171d]">
                  {activeItem.label}
                </h1>

                {activeTab === "tarjetas" && (
                  <button
                    type="button"
                    disabled={!backendConfigured}
                    onClick={handleOpenNewCard}
                    title={
                      backendConfigured
                        ? "Crear una nueva tarjeta"
                        : "Servicio no disponible por ahora"
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.25)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <span aria-hidden="true">+</span>
                    <span>Agregar</span>
                  </button>
                )}
              </div>

              {/* Active Section Content */}
              <div className="flex-1 p-5 sm:p-7">
                {backendError && (
                  <div
                    role="alert"
                    className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
                  >
                    <span>{backendError}</span>
                    <button
                      type="button"
                      onClick={() => void loadBootstrap(activeBusinessId)}
                      className="cursor-pointer font-semibold underline"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {activeTab === "escaner" && (
                  <DashboardScanner
                    businessId={activeBusinessId}
                    activeRole={activeRole}
                    branches={branches}
                    enabledBranchIds={loyaltyEnabledBranchIds}
                    operations={remoteOperations}
                    backendConfigured={backendConfigured}
                    onRefreshOperations={() => void loadBootstrap(activeBusinessId)}
                  />
                )}

                {activeTab === "tarjetas" && (
                  <>
                    {cards.length === 0 ? (
                      <div className="flex min-h-[260px] flex-col items-center justify-center rounded-2xl border border-dashed border-[#18181f]/14 bg-[#fbf4f6]/45 p-8 text-center">
                        <p className="text-[15px] font-medium text-[#17171d]">
                          Aún no tienes tarjetas creadas
                        </p>
                        <p className="mt-1 text-[13px] text-[#17171d]/55">
                          Crea tu primera tarjeta digital de visitas, puntos o
                          cashback.
                        </p>
                        <button
                          type="button"
                          disabled={!backendConfigured}
                          onClick={handleOpenNewCard}
                          className="mt-4 cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          + Agregar tarjeta
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-7">
                        {cards.map((card) => (
                          <div
                            key={card.id}
                            className="group flex w-[236px] flex-col items-center"
                          >
                            {/* Clicking the card opens its Detail view */}
                            <button
                              type="button"
                              onClick={() => handleOpenCardDetail(card)}
                              title={`Ver detalles de ${card.cardName}`}
                              className="w-full cursor-pointer rounded-[18px] text-left transition-transform duration-200 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/50"
                            >
                              <WalletCardFace draft={card} compact />
                            </button>

                            {/* Floating status & delete pills below the card */}
                            <div className="mt-3 flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({
                                    type: "toggle_status",
                                    card,
                                  })
                                }
                                title={
                                  card.active
                                    ? "Desactivar tarjeta"
                                    : "Activar tarjeta"
                                }
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#18181f]/10 bg-white px-3 py-1 text-[11.5px] font-medium text-[#17171d]/70 shadow-2xs transition-colors hover:border-[#d94f26]/40 hover:text-[#17171d]"
                              >
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    card.active
                                      ? "bg-emerald-500"
                                      : card.programStatus === "DRAFT"
                                        ? "bg-amber-500"
                                        : "bg-[#d94f26]"
                                  }`}
                                />
                                <span>
                                  {card.active
                                    ? "Activo"
                                    : card.programStatus === "DRAFT"
                                      ? "Borrador"
                                      : "Inactivo"}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleEditCard(card)}
                                className="cursor-pointer rounded-full border border-[#18181f]/10 bg-[#fbf4f6] px-2.5 py-1 text-[11px] font-medium text-[#17171d]/65 transition-colors hover:border-[#d94f26]/45 hover:bg-[#fef2ed] hover:text-[#c84b28]"
                              >
                                Editar
                              </button>

                              <button
                                type="button"
                                disabled={!backendConfigured}
                                onClick={() => void handleDuplicateCard(card)}
                                className="cursor-pointer rounded-full border border-[#18181f]/10 bg-white px-2.5 py-1 text-[11px] font-medium text-[#17171d]/60 transition-colors hover:border-[#d94f26]/45 hover:text-[#c84b28] disabled:opacity-40"
                              >
                                Duplicar
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {activeTab === "informes" && (
                  <ReportsView businessId={activeBusinessId} embedded />
                )}

                {activeTab === "clientes" && (
                  <DashboardCustomers
                    businessId={activeBusinessId}
                    activeRole={activeRole}
                    customers={remoteCustomers}
                    loading={backendLoading}
                    errorMessage={backendError}
                    backendConfigured={backendConfigured}
                    onRefresh={() => void loadBootstrap(activeBusinessId)}
                  />
                )}

                {activeTab === "notificaciones" && (
                  <NotificationCenter
                    businessId={activeBusinessId}
                    branches={branches}
                    programs={cards}
                    backendConfigured={backendConfigured}
                  />
                )}

                {activeTab === "facturacion" && (
                  <DashboardBilling
                    key={`${session.email}:${activeBusinessId ?? "none"}`}
                    businessId={activeBusinessId}
                    sessionKey={session.email}
                    activeRole={activeRole}
                    backendConfigured={backendConfigured}
                  />
                )}

                {activeTab === "configuracion" && (
                  <DashboardSettings
                    key={activeBusiness?.id ?? "none"}
                    business={activeBusiness}
                    activeRole={activeRole}
                    userEmail={session.email}
                    userName={session.name}
                    backendConfigured={backendConfigured}
                    onSaved={() => void loadBootstrap(activeBusinessId)}
                    onLogout={() => void handleLogout()}
                  />
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* Confirmation Popup Modal (Activate / Deactivate & Type-to-Delete) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={closeConfirmModal}
          />
          <div className="relative z-10 w-full max-w-[420px] rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-[0_24px_60px_rgba(23,23,29,0.22)]">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fef2ed] text-[#d94f26]">
              {confirmAction.type === "delete_card" ? (
                <svg
                  width="19"
                  height="19"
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
              ) : (
                <svg
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                  <line x1="12" y1="2" x2="12" y2="12" />
                </svg>
              )}
            </div>

            <h2
              id="confirm-modal-title"
              className="mt-4 text-[17px] font-semibold tracking-[-0.015em] text-[#17171d]"
            >
              {confirmAction.type === "delete_card"
                ? "¿Eliminar tarjeta?"
                : confirmAction.card.active
                  ? "¿Desactivar tarjeta?"
                  : "¿Activar tarjeta?"}
            </h2>

            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#17171d]/65">
              {confirmAction.type === "delete_card"
                ? "Esta acción quitará la tarjeta de tu panel de forma permanente. Para confirmar, escribe el nombre exacto de la tarjeta:"
                : confirmAction.card.active
                  ? `¿Estás seguro de que deseas desactivar «${confirmAction.card.cardName}»? Los clientes no podrán escanearla hasta que la vuelvas a activar.`
                  : `¿Estás seguro de que deseas activar «${confirmAction.card.cardName}»? Quedará disponible de inmediato para tus clientes.`}
            </p>

            {confirmAction.type === "delete_card" && (
              <div className="mt-4 space-y-2">
                <div className="rounded-lg border border-[#18181f]/8 bg-[#fbf4f6] px-3 py-1.5 font-mono text-[12px] font-medium text-[#17171d] select-all">
                  {confirmAction.card.cardName}
                </div>
                <input
                  type="text"
                  autoFocus
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder={`Escribe "${confirmAction.card.cardName}"`}
                  aria-label="Nombre de la tarjeta para confirmar eliminación"
                  className="w-full rounded-[8px] border border-[#18181f]/15 bg-white px-3.5 py-2 text-[13.5px] text-[#17171d] placeholder:text-[#17171d]/35 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/18"
                />
              </div>
            )}

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={closeConfirmModal}
                className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2 text-[13px] font-medium text-[#17171d]/75 transition-colors hover:border-[#18181f]/30 hover:text-[#17171d]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmAction}
                disabled={
                  confirmAction.type === "delete_card" &&
                  deleteConfirmInput.trim() !==
                    confirmAction.card.cardName.trim()
                }
                className="cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white shadow-[0_3px_10px_rgba(217,79,38,0.28)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {confirmAction.type === "delete_card"
                  ? "Sí, eliminar"
                  : confirmAction.card.active
                    ? "Sí, desactivar"
                    : "Sí, activar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
