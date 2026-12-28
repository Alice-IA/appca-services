"use client";

import {
  ChevronLeft,
  ChevronRight,
  Mail,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  apiRequest,
  formatAccountBalance,
  formatMinorCurrencyMxn,
  type DashboardCustomerRow,
} from "@/lib/api/dashboard-client";
import type { LoyaltyProgramType, MembershipRole } from "@/lib/types/domain";

interface CustomerProfileData {
  customer: {
    id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
    birth_date: string | null;
    status: string;
    created_at: string;
  };
  accounts: Array<{
    id: string;
    program_id: string;
    status: string;
    balance: number;
    lifetime_earned: number;
    lifetime_redeemed: number;
    enrolled_at: string;
    loyalty_programs?: {
      id: string;
      name: string;
      type: LoyaltyProgramType;
      enrollment_slug: string;
      status: string;
    } | null;
  }>;
  operations: Array<{
    id: string;
    operation_type: string;
    purchase_amount_minor: number | null;
    status: string;
    occurred_at: string;
    branches?: { name: string } | null;
    employees?: { full_name: string } | null;
    loyalty_programs?: { name: string; type: LoyaltyProgramType } | null;
  }>;
  entitlements: Array<{
    id: string;
    status: string;
    unlocked_at: string;
    reward_snapshot?: { name?: string } | null;
  }>;
  consents: Array<{
    channel: string;
    purpose: string;
    consent_status: string;
  }>;
}

export interface DashboardCustomersProps {
  businessId: string | null;
  activeRole?: MembershipRole | null;
  customers: DashboardCustomerRow[];
  loading: boolean;
  errorMessage: string | null;
  backendConfigured: boolean;
  onRefresh: () => void;
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3 py-2 text-[13px] text-[#17171d] placeholder:text-[#17171d]/35 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/15";

const PAGE_SIZE = 15;

export function DashboardCustomers({
  businessId,
  activeRole = null,
  customers,
  loading,
  errorMessage,
  backendConfigured,
  onRefresh,
}: DashboardCustomersProps) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "BLOCKED">("ALL");
  const [page, setPage] = useState(0);

  // Create customer modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newBirth, setNewBirth] = useState("");
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Customer profile drawer
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [profile, setProfile] = useState<CustomerProfileData | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Audited balance adjustment form (via Loyalty Engine)
  const [adjustAccountId, setAdjustAccountId] = useState<string | null>(null);
  const [adjustDelta, setAdjustDelta] = useState("");
  const [adjustReason, setAdjustReason] = useState("");

  const canManage = activeRole === "OWNER" || activeRole === "ADMIN";

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return customers.filter((c) => {
      if (statusFilter !== "ALL" && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.full_name.toLowerCase().includes(q) ||
        (c.email ?? "").toLowerCase().includes(q) ||
        (c.phone ?? "").toLowerCase().includes(q)
      );
    });
  }, [customers, query, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filtered.slice(
    safePage * PAGE_SIZE,
    safePage * PAGE_SIZE + PAGE_SIZE
  );

  const loadProfile = async (customerId: string) => {
    if (!businessId || !backendConfigured) return;
    setProfileLoading(true);
    setProfileError(null);
    setProfileMessage(null);
    try {
      const res = await apiRequest<CustomerProfileData>(
        `/api/customers/${encodeURIComponent(customerId)}?businessId=${encodeURIComponent(businessId)}`,
        { method: "GET" }
      );
      if (!res.ok) {
        setProfileError(res.error.message);
        setProfile(null);
      } else {
        setProfile(res.data);
      }
    } catch {
      setProfileError("No fue posible consultar el perfil del cliente.");
    } finally {
      setProfileLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setTimeout(() => {
      void loadProfile(selectedId);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, businessId]);

  const closeProfileDrawer = () => {
    setSelectedId(null);
    setProfile(null);
    setAdjustAccountId(null);
    setProfileError(null);
    setProfileMessage(null);
  };

  const handleCreateCustomer = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!businessId) return;
    setCreating(true);
    setCreateErr(null);

    try {
      const res = await apiRequest("/api/customers", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          fullName: newName.trim(),
          email: newEmail.trim() || undefined,
          phone: newPhone.trim() || undefined,
          birthDate: newBirth.trim() || null,
        }),
      });
      if (!res.ok) {
        setCreateErr(res.error.message);
        return;
      }
      setCreateOpen(false);
      setNewName("");
      setNewEmail("");
      setNewPhone("");
      setNewBirth("");
      onRefresh();
    } catch {
      setCreateErr("No fue posible registrar el cliente.");
    } finally {
      setCreating(false);
    }
  };

  const handleToggleCustomerStatus = async () => {
    if (!businessId || !profile) return;
    setActionBusy(true);
    setProfileError(null);
    setProfileMessage(null);
    const nextStatus =
      profile.customer.status === "ACTIVE" ? "BLOCKED" : "ACTIVE";
    try {
      const res = await apiRequest(
        `/api/customers/${encodeURIComponent(profile.customer.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ businessId, status: nextStatus }),
        }
      );
      if (!res.ok) {
        setProfileError(res.error.message);
        return;
      }
      setProfileMessage(
        nextStatus === "BLOCKED"
          ? "Cliente desactivado correctamente."
          : "Cliente reactivado correctamente."
      );
      await loadProfile(profile.customer.id);
      onRefresh();
    } finally {
      setActionBusy(false);
    }
  };

  const handleResendLink = async (
    enrollmentSlug: string,
    programName: string
  ) => {
    if (!businessId || !profile) return;
    setActionBusy(true);
    setProfileError(null);
    setProfileMessage(null);
    try {
      const res = await apiRequest(
        `/api/customers/${encodeURIComponent(profile.customer.id)}/resend-link`,
        {
          method: "POST",
          body: JSON.stringify({
            businessId,
            enrollmentSlug,
            programName,
          }),
        }
      );
      if (!res.ok) {
        setProfileError(res.error.message);
        return;
      }
      setProfileMessage(
        `Enlace seguro de «${programName}» enviado por correo electrónico.`
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleAdjustBalance = async (
    e: FormEvent<HTMLFormElement>,
    accountId: string,
    programType: LoyaltyProgramType
  ) => {
    e.preventDefault();
    if (!businessId || !profile) return;
    const rawNum = Number(adjustDelta);
    if (!Number.isFinite(rawNum) || rawNum === 0) return;

    const delta =
      programType === "CASHBACK" ? Math.round(rawNum * 100) : Math.round(rawNum);

    setActionBusy(true);
    setProfileError(null);
    setProfileMessage(null);
    try {
      const res = await apiRequest("/api/loyalty/adjust", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          loyaltyAccountId: accountId,
          delta,
          reason: adjustReason.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      if (!res.ok) {
        setProfileError(res.error.message);
        return;
      }
      setAdjustAccountId(null);
      setAdjustDelta("");
      setAdjustReason("");
      setProfileMessage("Ajuste auditado registrado en el libro mayor.");
      await loadProfile(profile.customer.id);
      onRefresh();
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative min-w-[220px] max-w-sm flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#17171d]/40" />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
              placeholder="Buscar cliente por nombre, correo o teléfono..."
              className="w-full rounded-[8px] border border-[#18181f]/12 bg-white py-2 pl-9 pr-3 text-[13px] text-[#17171d] placeholder:text-[#17171d]/38 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/15"
            />
          </div>

          <div className="inline-flex rounded-lg border border-[#18181f]/12 bg-white p-0.5 text-[12px]">
            {(
              [
                { id: "ALL", label: "Todos" },
                { id: "ACTIVE", label: "Activos" },
                { id: "BLOCKED", label: "Bloqueados" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setStatusFilter(opt.id);
                  setPage(0);
                }}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                  statusFilter === opt.id
                    ? "bg-[#17171d] text-white"
                    : "text-[#17171d]/65 hover:text-[#17171d]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {backendConfigured && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#18181f]/12 bg-white px-3 py-2 text-[12.5px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26]/40 hover:text-[#17171d] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Actualizar</span>
            </button>
          )}
          {canManage && (
            <button
              type="button"
              disabled={!backendConfigured}
              onClick={() => {
                setCreateErr(null);
                setCreateOpen(true);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#d94f26] px-3.5 py-2 text-[12.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.22)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Nuevo cliente</span>
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={onRefresh}
            className="cursor-pointer font-semibold underline"
          >
            Reintentar
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-2.5" aria-busy="true">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-14 animate-pulse rounded-xl bg-[#fbf4f6]"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#18181f]/12 bg-[#fcf9fa] px-6 py-14 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#fef2ed] text-[#d94f26]">
            <Users className="h-5 w-5" />
          </div>
          <p className="mt-3 text-[15px] font-semibold text-[#17171d]">
            {query.trim() || statusFilter !== "ALL"
              ? "Sin clientes que coincidan con tu filtro"
              : "Todavía no hay clientes registrados"}
          </p>
          <p className="mt-1 max-w-sm text-[13px] text-[#17171d]/55">
            {backendConfigured
              ? "Cuando tus clientes escaneen el QR de inscripción de una tarjeta activa o los registres manualmente, aparecerán aquí."
              : "No podemos mostrar tus clientes en este momento. Intenta de nuevo en unos minutos."}
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13.5px]">
              <thead>
                <tr className="border-b border-[#18181f]/8 font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#17171d]/50">
                  <th className="pb-3 pr-4">Cliente</th>
                  <th className="pb-3 pr-4">Contacto</th>
                  <th className="pb-3 pr-4">Programas y saldo</th>
                  <th className="pb-3 pr-4">Estado</th>
                  <th className="pb-3 text-right">Perfil</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18181f]/6">
                {pageRows.map((customer) => (
                  <tr
                    key={customer.id}
                    className="transition-colors hover:bg-[#fcf9fa]"
                  >
                    <td className="py-3.5 pr-4 font-medium text-[#17171d]">
                      {customer.full_name}
                    </td>
                    <td className="py-3.5 pr-4 text-[12.5px] text-[#17171d]/65">
                      <div>{customer.email || "—"}</div>
                      {customer.phone && (
                        <div className="font-mono text-[11.5px] text-[#17171d]/45">
                          {customer.phone}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 pr-4">
                      <div className="flex flex-wrap gap-1.5">
                        {(customer.loyalty_accounts ?? []).length === 0 ? (
                          <span className="text-[12px] text-[#17171d]/45">
                            Sin tarjetas
                          </span>
                        ) : (
                          (customer.loyalty_accounts ?? []).map((acc) => {
                            const pType = acc.loyalty_programs?.type ?? "VISITS";
                            return (
                              <span
                                key={acc.id}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#18181f]/10 bg-[#fbf4f6] px-2.5 py-0.5 text-[12px]"
                              >
                                <span className="text-[#17171d]/75">
                                  {acc.loyalty_programs?.name ?? "Programa"}:
                                </span>
                                <span className="font-mono font-semibold text-[#c84b28]">
                                  {formatAccountBalance(acc.balance, pType)}
                                </span>
                              </span>
                            );
                          })
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 pr-4">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          customer.status === "ACTIVE"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-[#fef2ed] text-[#c84b28]"
                        }`}
                      >
                        {customer.status === "ACTIVE" ? "Activo" : "Bloqueado"}
                      </span>
                    </td>
                    <td className="py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedId(customer.id)}
                        className="cursor-pointer rounded-lg border border-[#18181f]/12 bg-white px-2.5 py-1 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26] hover:text-[#c84b28]"
                      >
                        Ver perfil
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-[#18181f]/8 pt-3 text-[12.5px] text-[#17171d]/60">
              <span>
                Mostrando {safePage * PAGE_SIZE + 1}–
                {Math.min((safePage + 1) * PAGE_SIZE, filtered.length)} de{" "}
                {filtered.length} clientes
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 px-2.5 py-1 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Anterior</span>
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() =>
                    setPage((p) => Math.min(totalPages - 1, p + 1))
                  }
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 px-2.5 py-1 disabled:opacity-40"
                >
                  <span>Siguiente</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Manual Create Customer Modal */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={() => setCreateOpen(false)}
          />
          <form
            onSubmit={handleCreateCustomer}
            className="relative z-10 w-full max-w-[420px] space-y-4 rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[17px] font-semibold text-[#17171d]">
                Registrar cliente
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Cerrar"
                className="cursor-pointer rounded-lg p-1 text-[#17171d]/55 hover:text-[#17171d]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12.5px] text-[#17171d]/60">
              Ingresa nombre y al menos un correo o teléfono móvil. Los saldos
              solo se modifican mediante el motor de fidelización.
            </p>
            {createErr && (
              <p className="rounded-lg border border-[#dc2626]/20 bg-[#fef2f2] px-3 py-2 text-[12px] text-[#b91c1c]">
                {createErr}
              </p>
            )}
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                Nombre completo *
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ej. Laura Martínez"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                Correo electrónico
              </label>
              <input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="laura@correo.com"
                className={INPUT_CLASS}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                  Teléfono móvil
                </label>
                <input
                  type="tel"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="+52 55..."
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#17171d]/80">
                  Cumpleaños
                </label>
                <input
                  type="date"
                  value={newBirth}
                  onChange={(e) => setNewBirth(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="cursor-pointer rounded-lg border border-[#18181f]/14 px-4 py-2 text-[12.5px]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creating || !newName.trim() || (!newEmail.trim() && !newPhone.trim())}
                className="cursor-pointer rounded-lg bg-[#d94f26] px-4 py-2 text-[12.5px] font-medium text-white hover:bg-[#c84b28] disabled:opacity-45"
              >
                {creating ? "Guardando..." : "Guardar cliente"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Customer Profile Drawer */}
      {selectedId && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex justify-end"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/35 backdrop-blur-[1px]"
            onClick={closeProfileDrawer}
          />
          <aside className="relative z-10 flex h-full w-full max-w-[520px] flex-col overflow-y-auto bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#18181f]/8 px-6 py-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#c84b28]">
                  Perfil de cliente
                </p>
                <h2 className="text-[18px] font-semibold text-[#17171d]">
                  {profile?.customer.full_name ?? "Cargando..."}
                </h2>
              </div>
              <button
                type="button"
                onClick={closeProfileDrawer}
                aria-label="Cerrar perfil"
                className="cursor-pointer rounded-lg border border-[#18181f]/10 p-1.5 text-[#17171d]/60 hover:text-[#17171d]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 p-6">
              {profileError && (
                <div className="rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#b91c1c]">
                  {profileError}
                </div>
              )}
              {profileMessage && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-50 px-3.5 py-2.5 text-[12.5px] text-emerald-800">
                  {profileMessage}
                </div>
              )}

              {profileLoading ? (
                <div className="space-y-3">
                  <div className="h-20 animate-pulse rounded-xl bg-[#fbf4f6]" />
                  <div className="h-28 animate-pulse rounded-xl bg-[#fbf4f6]" />
                </div>
              ) : profile ? (
                <>
                  {/* Contact & Status */}
                  <div className="rounded-2xl border border-[#18181f]/8 bg-[#fcf9fa] p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[13px]">
                        <p className="text-[#17171d]/80">
                          {profile.customer.email ?? "Sin correo registrado"}
                        </p>
                        <p className="font-mono text-[12px] text-[#17171d]/55">
                          {profile.customer.phone ?? "Sin teléfono"}
                        </p>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleToggleCustomerStatus()}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#18181f]/14 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/80 hover:border-[#d94f26]"
                        >
                          {profile.customer.status === "ACTIVE" ? (
                            <>
                              <ShieldAlert className="h-3.5 w-3.5 text-[#c84b28]" />
                              <span>Desactivar</span>
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                              <span>Reactivar</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Loyalty Accounts + Audited Adjust + Resend Link */}
                  <section className="space-y-3">
                    <h3 className="text-[13.5px] font-semibold text-[#17171d]">
                      Tarjetas y saldos ({profile.accounts.length})
                    </h3>
                    {profile.accounts.length === 0 ? (
                      <p className="text-[12.5px] text-[#17171d]/50">
                        Este cliente aún no está inscrito en ningún programa.
                      </p>
                    ) : (
                      profile.accounts.map((acc) => {
                        const pType = acc.loyalty_programs?.type ?? "VISITS";
                        const pName = acc.loyalty_programs?.name ?? "Programa";
                        const pSlug = acc.loyalty_programs?.enrollment_slug;
                        const isAdjusting = adjustAccountId === acc.id;

                        return (
                          <div
                            key={acc.id}
                            className="rounded-xl border border-[#18181f]/10 bg-white p-3.5 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <p className="text-[13.5px] font-semibold text-[#17171d]">
                                  {pName}
                                </p>
                                <p className="text-[11.5px] text-[#17171d]/50">
                                  Acumulado histórico:{" "}
                                  {formatAccountBalance(acc.lifetime_earned, pType)} ·
                                  Canjeado:{" "}
                                  {formatAccountBalance(acc.lifetime_redeemed, pType)}
                                </p>
                              </div>
                              <span className="rounded-full bg-[#fef2ed] px-3 py-1 font-mono text-[13px] font-bold text-[#c84b28]">
                                {formatAccountBalance(acc.balance, pType)}
                              </span>
                            </div>

                            {canManage && (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdjustAccountId(isAdjusting ? null : acc.id);
                                    setAdjustDelta("");
                                    setAdjustReason("");
                                  }}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 px-2.5 py-1 text-[11.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26]"
                                >
                                  <SlidersHorizontal className="h-3 w-3" />
                                  <span>Ajuste auditado</span>
                                </button>
                                {pSlug && (
                                  <button
                                    type="button"
                                    disabled={actionBusy || !profile.customer.email}
                                    onClick={() => void handleResendLink(pSlug, pName)}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#18181f]/12 px-2.5 py-1 text-[11.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26] disabled:opacity-45"
                                  >
                                    <Mail className="h-3 w-3" />
                                    <span>Reenviar enlace</span>
                                  </button>
                                )}
                              </div>
                            )}

                            {isAdjusting && (
                              <form
                                onSubmit={(e) =>
                                  void handleAdjustBalance(e, acc.id, pType)
                                }
                                className="space-y-2 rounded-lg bg-[#fcf9fa] p-3"
                              >
                                <p className="text-[11.5px] text-[#17171d]/60">
                                  {pType === "CASHBACK"
                                    ? "Delta en MXN (ej. 25 o -10):"
                                    : "Delta entero (ej. 1 o -2):"}
                                </p>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  <input
                                    type="number"
                                    step={pType === "CASHBACK" ? "0.01" : "1"}
                                    required
                                    value={adjustDelta}
                                    onChange={(e) => setAdjustDelta(e.target.value)}
                                    placeholder={pType === "CASHBACK" ? "+25.00" : "+1"}
                                    className={INPUT_CLASS}
                                  />
                                  <input
                                    type="text"
                                    required
                                    minLength={3}
                                    value={adjustReason}
                                    onChange={(e) => setAdjustReason(e.target.value)}
                                    placeholder="Motivo obligatorio"
                                    className={INPUT_CLASS}
                                  />
                                </div>
                                <div className="flex justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setAdjustAccountId(null)}
                                    className="cursor-pointer text-[12px] text-[#17171d]/60"
                                  >
                                    Cancelar
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={actionBusy || adjustReason.trim().length < 3}
                                    className="cursor-pointer rounded-md bg-[#17171d] px-3 py-1 text-[12px] font-medium text-white hover:bg-[#d94f26] disabled:opacity-45"
                                  >
                                    Registrar en ledger
                                  </button>
                                </div>
                              </form>
                            )}
                          </div>
                        );
                      })
                    )}
                  </section>

                  {/* Available Rewards */}
                  {profile.entitlements.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-[13.5px] font-semibold text-[#17171d]">
                        Recompensas disponibles ({profile.entitlements.length})
                      </h3>
                      <div className="space-y-1.5">
                        {profile.entitlements.map((ent) => (
                          <div
                            key={ent.id}
                            className="flex items-center justify-between rounded-lg bg-[#fef2ed] px-3 py-2 text-[12.5px]"
                          >
                            <span className="font-medium text-[#17171d]">
                              {ent.reward_snapshot?.name ?? "Premio disponible"}
                            </span>
                            <span className="font-mono text-[11px] text-[#c84b28]">
                              LISTO
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Consents */}
                  <section className="space-y-2">
                    <h3 className="text-[13.5px] font-semibold text-[#17171d]">
                      Preferencias de comunicación
                    </h3>
                    {profile.consents.length === 0 ? (
                      <p className="text-[12.5px] text-[#17171d]/50">
                        Sin consentimientos registrados.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {profile.consents.map((c, idx) => (
                          <span
                            key={`${c.channel}-${c.purpose}-${idx}`}
                            className={`rounded-full px-2.5 py-0.5 font-mono text-[10.5px] ${
                              c.consent_status === "GRANTED"
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-[#f4f1f3] text-[#17171d]/55"
                            }`}
                          >
                            {c.channel} · {c.purpose}: {c.consent_status}
                          </span>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Recent Operations */}
                  <section className="space-y-2">
                    <h3 className="text-[13.5px] font-semibold text-[#17171d]">
                      Historial reciente ({profile.operations.length})
                    </h3>
                    {profile.operations.length === 0 ? (
                      <p className="text-[12.5px] text-[#17171d]/50">
                        Aún no tiene visitas o compras registradas.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#18181f]/8 rounded-xl border border-[#18181f]/8">
                        {profile.operations.map((op) => (
                          <div
                            key={op.id}
                            className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-[12.5px]"
                          >
                            <div>
                              <p className="font-medium text-[#17171d]">
                                {op.operation_type} · {op.loyalty_programs?.name ?? "Programa"}
                              </p>
                              <p className="text-[11.5px] text-[#17171d]/55">
                                {op.branches?.name ?? "—"} · {op.employees?.full_name ?? "—"}
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="font-mono text-[12px] font-medium text-[#c84b28]">
                                {formatMinorCurrencyMxn(op.purchase_amount_minor)}
                              </p>
                              <p className="text-[11px] text-[#17171d]/45">
                                {new Date(op.occurred_at).toLocaleDateString("es-MX", {
                                  day: "2-digit",
                                  month: "short",
                                })}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              ) : null}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
