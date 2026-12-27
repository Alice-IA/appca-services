"use client";

import { KeyRound, Shield, ShieldOff } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { BranchItem } from "@/components/dashboard-branches";
import {
  apiRequest,
  formatMinorCurrencyMxn,
  type DashboardEmployeeRow,
} from "@/lib/api/dashboard-client";
import type { MembershipRole } from "@/lib/types/domain";

interface StaffUser {
  id: string;
  branchId: string;
  name: string;
  username: string;
  active: boolean;
  createdAt: string;
}

interface EmployeeMovementRow {
  id: string;
  operationType: string;
  status: string;
  purchaseAmountMinor: number | null;
  occurredAt: string;
  programName: string;
  customerName: string;
  branchName: string;
}

interface ActiveSessionRow {
  id: string;
  deviceLabel: string;
  branchId: string;
  expiresAt: string;
  createdAt: string;
}

interface BusinessMemberRow {
  id: string;
  userId: string;
  fullName: string;
  phone: string | null;
  role: MembershipRole;
  status: string;
  joinedAt: string;
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2.5 text-[13.5px] text-[#17171d] placeholder:text-[#17171d]/35 transition-all focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16";

export interface DashboardUsersProps {
  branches: BranchItem[];
  enabledBranchIds?: string[];
  businessId?: string | null;
  activeRole?: MembershipRole | null;
  backendConfigured?: boolean;
  remoteEmployees?: DashboardEmployeeRow[];
  onMutated?: () => void;
}

export function DashboardUsers({
  branches,
  enabledBranchIds,
  businessId = null,
  activeRole = null,
  backendConfigured = false,
  remoteEmployees,
  onMutated,
}: DashboardUsersProps) {
  const isBranchEnabled = useMemo(() => {
    const enabledSet = enabledBranchIds ? new Set(enabledBranchIds) : null;
    return (id: string) => (enabledSet ? enabledSet.has(id) : true);
  }, [enabledBranchIds]);
  const firstEnabledBranchId = useMemo(
    () => branches.find((b) => isBranchEnabled(b.id))?.id ?? "",
    [branches, isBranchEnabled]
  );
  const [subTab, setSubTab] = useState<"operators" | "members">("operators");
  const [creating, setCreating] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackOk, setFeedbackOk] = useState<string | null>(null);

  const users = useMemo<StaffUser[]>(() => {
    if (!backendConfigured || !remoteEmployees) return [];
    return remoteEmployees.map((emp) => ({
      id: emp.id,
      branchId: emp.employee_branches?.[0]?.branch_id ?? branches[0]?.id ?? "",
      name: emp.full_name,
      username: emp.username ?? emp.email ?? emp.id.slice(0, 8),
      active: emp.status === "ACTIVE",
      createdAt: new Date(emp.created_at).toLocaleDateString("es-MX", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }),
    }));
  }, [backendConfigured, remoteEmployees, branches]);

  const [branchFilter, setBranchFilter] = useState<string>("all");
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [copiedPin, setCopiedPin] = useState(false);

  // Real employee activity & active sessions
  const [activityOwnerId, setActivityOwnerId] = useState<string | null>(null);
  const [rawMovements, setRawMovements] = useState<EmployeeMovementRow[]>([]);
  const [rawActiveSessions, setRawActiveSessions] = useState<ActiveSessionRow[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  // Business members (OWNER/ADMIN/EMPLOYEE)
  const [members, setMembers] = useState<BusinessMemberRow[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);

  // Add User or Reset PIN Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [modalStep, setModalStep] = useState<"form" | "pin">("form");
  const [formBranchId, setFormBranchId] = useState<string>(
    firstEnabledBranchId
  );
  const [formName, setFormName] = useState("");
  const [formUsername, setFormUsername] = useState("");
  const [generatedPinInfo, setGeneratedPinInfo] = useState<{
    name: string;
    username: string;
    branchName: string;
    pin: string;
    title: string;
  } | null>(null);

  const getBranchById = (id: string) =>
    branches.find((b) => b.id === id) ?? null;

  const filteredUsers =
    branchFilter === "all"
      ? users
      : users.filter((u) => u.branchId === branchFilter);

  const selectedUser =
    filteredUsers.find((u) => u.id === selectedUserId) ??
    filteredUsers[0] ??
    null;

  const selectedEmployeeId = selectedUser?.id ?? null;

  useEffect(() => {
    if (!backendConfigured || !businessId || !selectedEmployeeId) return;

    const controller = new AbortController();
    const loadActivity = async () => {
      setLoadingActivity(true);
      const res = await apiRequest<{
        movements: EmployeeMovementRow[];
        activeSessions: ActiveSessionRow[];
      }>(
        `/api/employees/${encodeURIComponent(selectedEmployeeId)}?businessId=${encodeURIComponent(businessId)}`,
        { method: "GET", signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (res.ok) {
        setActivityOwnerId(selectedEmployeeId);
        setRawMovements(res.data.movements);
        setRawActiveSessions(res.data.activeSessions);
      }
      setLoadingActivity(false);
    };
    const timer = window.setTimeout(() => {
      void loadActivity();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [backendConfigured, businessId, selectedEmployeeId]);

  const movements =
    selectedEmployeeId && activityOwnerId === selectedEmployeeId
      ? rawMovements
      : [];
  const activeSessions =
    selectedEmployeeId && activityOwnerId === selectedEmployeeId
      ? rawActiveSessions
      : [];

  useEffect(() => {
    if (subTab !== "members" || !backendConfigured || !businessId) return;
    const controller = new AbortController();
    const loadMembers = async () => {
      setLoadingMembers(true);
      const res = await apiRequest<{ members: BusinessMemberRow[] }>(
        `/api/businesses/members?businessId=${encodeURIComponent(businessId)}`,
        { method: "GET", signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (res.ok) setMembers(res.data.members);
      setLoadingMembers(false);
    };
    void loadMembers();
    return () => controller.abort();
  }, [subTab, backendConfigured, businessId]);

  const openAddModal = () => {
    setFormBranchId(
      branchFilter !== "all" ? branchFilter : (branches[0]?.id ?? "")
    );
    setFormName("");
    setFormUsername("");
    setGeneratedPinInfo(null);
    setModalStep("form");
    setCopiedPin(false);
    setModalOpen(true);
  };

  const handleCreateUser = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFeedbackError(null);
    setFeedbackOk(null);
    const cleanName = formName.trim().slice(0, 50);
    const cleanUsername = formUsername.trim().replace(/\s+/g, "").slice(0, 10);
    const targetBranch = formBranchId || branches[0]?.id || "";
    if (!cleanName || !cleanUsername || !targetBranch || !businessId) return;

    setCreating(true);
    try {
      const res = await apiRequest<{
        employee: { id: string; full_name: string; username: string | null };
        oneTimePin: string | null;
      }>("/api/employees", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          fullName: cleanName,
          username: cleanUsername,
          branchIds: [targetBranch],
          generatePin: true,
        }),
      });

      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }

      setSelectedUserId(res.data.employee.id);
      setGeneratedPinInfo({
        name: res.data.employee.full_name,
        username: res.data.employee.username ?? cleanUsername,
        branchName: getBranchById(targetBranch)?.name ?? "",
        pin: res.data.oneTimePin ?? "••••",
        title: "PIN GENERADO AUTOMÁTICAMENTE",
      });
      setModalStep("pin");
      onMutated?.();
    } catch {
      setFeedbackError("No fue posible crear el usuario en InsForge.");
    } finally {
      setCreating(false);
    }
  };

  const handleResetPin = async (user: StaffUser) => {
    if (!businessId || !backendConfigured) return;
    setActionBusy(true);
    setFeedbackError(null);
    setFeedbackOk(null);
    try {
      const res = await apiRequest<{ oneTimePin: string }>(
        "/api/employees/pin-reset",
        {
          method: "POST",
          body: JSON.stringify({ businessId, employeeId: user.id }),
        }
      );
      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }
      setGeneratedPinInfo({
        name: user.name,
        username: user.username,
        branchName: getBranchById(user.branchId)?.name ?? "",
        pin: res.data.oneTimePin,
        title: "NUEVO PIN DE UN SOLO USO",
      });
      setModalStep("pin");
      setCopiedPin(false);
      setModalOpen(true);
      setRawActiveSessions([]);
    } finally {
      setActionBusy(false);
    }
  };

  const handleToggleBlock = async (user: StaffUser) => {
    if (!businessId || !backendConfigured) return;
    setActionBusy(true);
    setFeedbackError(null);
    setFeedbackOk(null);
    try {
      const res = await apiRequest(
        `/api/employees/${encodeURIComponent(user.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            businessId,
            status: user.active ? "INACTIVE" : "ACTIVE",
          }),
        }
      );
      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }
      setFeedbackOk(
        user.active
          ? "Operador bloqueado y sesiones activas revocadas."
          : "Operador reactivado."
      );
      onMutated?.();
    } finally {
      setActionBusy(false);
    }
  };

  const handleTransferBranch = async (userId: string, nextBranchId: string) => {
    if (!businessId || !backendConfigured) return;
    setActionBusy(true);
    setFeedbackError(null);
    try {
      const res = await apiRequest(
        `/api/employees/${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            businessId,
            branchIds: [nextBranchId],
          }),
        }
      );
      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }
      setTransferring(false);
      setFeedbackOk("Sucursal asignada actualizada.");
      onMutated?.();
    } finally {
      setActionBusy(false);
    }
  };

  const handleArchiveUser = async (userId: string) => {
    if (!businessId || !backendConfigured) return;
    setActionBusy(true);
    setFeedbackError(null);
    try {
      const res = await apiRequest(
        `/api/employees/${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            businessId,
            status: "ARCHIVED",
          }),
        }
      );
      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }
      setSelectedUserId(null);
      setFeedbackOk(
        "Operador archivado (se conserva su historial de auditoría)."
      );
      onMutated?.();
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    if (!businessId || !backendConfigured) return;
    setActionBusy(true);
    setFeedbackError(null);
    try {
      const res = await apiRequest("/api/employees/session-revoke", {
        method: "POST",
        body: JSON.stringify({ businessId, sessionId }),
      });
      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }
      setRawActiveSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setFeedbackOk("Sesión de caja revocada.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdateMemberRole = async (
    userId: string,
    role: MembershipRole
  ) => {
    if (!businessId || !backendConfigured) return;
    setActionBusy(true);
    setFeedbackError(null);
    setFeedbackOk(null);
    try {
      const res = await apiRequest("/api/businesses/members", {
        method: "PATCH",
        body: JSON.stringify({
          businessId,
          userId,
          role,
          status: "ACTIVE",
        }),
      });
      if (!res.ok) {
        setFeedbackError(res.error.message);
        return;
      }
      setMembers((prev) =>
        prev.map((m) => (m.userId === userId ? { ...m, role } : m))
      );
      setFeedbackOk("Rol administrativo actualizado.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleCopyPin = (pin: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(pin).catch(() => {});
    }
    setCopiedPin(true);
    window.setTimeout(() => setCopiedPin(false), 1800);
  };

  return (
    <div className="flex flex-1 flex-col">
      {feedbackError && (
        <div
          role="alert"
          className="mx-5 mt-4 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-2.5 text-[12.5px] text-[#b91c1c] sm:mx-7"
        >
          {feedbackError}
        </div>
      )}
      {feedbackOk && (
        <div
          role="status"
          className="mx-5 mt-4 rounded-xl border border-emerald-500/25 bg-emerald-50 px-4 py-2.5 text-[12.5px] text-emerald-800 sm:mx-7"
        >
          {feedbackOk}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#18181f]/8 px-5 py-4 sm:px-7">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[19px] font-medium tracking-[-0.015em] text-[#17171d]">
            Usuarios y equipo
          </h1>

          <div className="inline-flex rounded-lg border border-[#18181f]/12 bg-[#fbf4f6] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setSubTab("operators")}
              className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors ${
                subTab === "operators"
                  ? "bg-white text-[#17171d] shadow-2xs"
                  : "text-[#17171d]/60 hover:text-[#17171d]"
              }`}
            >
              Operadores PIN ({users.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab("members")}
              className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors ${
                subTab === "members"
                  ? "bg-white text-[#17171d] shadow-2xs"
                  : "text-[#17171d]/60 hover:text-[#17171d]"
              }`}
            >
              Administradores y roles
            </button>
          </div>
        </div>

        {subTab === "operators" && (
          <button
            type="button"
            onClick={openAddModal}
            disabled={creating || !backendConfigured}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.24)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span aria-hidden="true">+</span>
            <span>Añadir operador</span>
          </button>
        )}
      </div>

      {subTab === "members" ? (
        <div className="flex-1 p-5 sm:p-7">
          <div className="mb-4 flex items-center gap-2 text-[13px] text-[#17171d]/65">
            <Shield className="h-4 w-4 text-[#d94f26]" />
            <span>
              Los roles OWNER, ADMIN y EMPLOYEE se validan mediante RLS en
              PostgreSQL. Solo el OWNER puede modificar permisos.
            </span>
          </div>

          {loadingMembers ? (
            <div className="space-y-2">
              {[1, 2].map((i) => (
                <div
                  key={i}
                  className="h-14 animate-pulse rounded-xl bg-[#fbf4f6]"
                />
              ))}
            </div>
          ) : members.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#18181f]/12 bg-[#fcf9fa] px-6 py-12 text-center text-[13px] text-[#17171d]/55">
              {backendConfigured
                ? "No se encontraron miembros administrativos."
                : "Conecta InsForge para gestionar roles administrativos."}
            </div>
          ) : (
            <div className="divide-y divide-[#18181f]/8 overflow-hidden rounded-2xl border border-[#18181f]/10 bg-white">
              {members.map((member) => (
                <div
                  key={member.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                >
                  <div>
                    <p className="text-[14px] font-semibold text-[#17171d]">
                      {member.fullName}
                    </p>
                    <p className="font-mono text-[11.5px] text-[#17171d]/50">
                      ID: {member.userId.slice(0, 8)}… · Estado: {member.status}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Rol de ${member.fullName}`}
                      value={member.role}
                      disabled={activeRole !== "OWNER" || actionBusy}
                      onChange={(e) =>
                        void handleUpdateMemberRole(
                          member.userId,
                          e.target.value as MembershipRole
                        )
                      }
                      className="rounded-lg border border-[#18181f]/14 bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#17171d] disabled:opacity-55"
                    >
                      <option value="OWNER">OWNER (Propietario)</option>
                      <option value="ADMIN">ADMIN (Administrador)</option>
                      <option value="EMPLOYEE">EMPLOYEE (Operador)</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Branch Filter Pills */}
          <div className="flex items-center gap-2 overflow-x-auto border-b border-[#18181f]/8 bg-[#fcf9fa] px-5 py-3 sm:px-7">
            <button
              type="button"
              onClick={() => setBranchFilter("all")}
              className={`shrink-0 cursor-pointer rounded-full border px-3 py-1 text-[12px] font-medium transition-colors ${
                branchFilter === "all"
                  ? "border-[#17171d] bg-[#17171d] text-white"
                  : "border-[#18181f]/12 bg-white text-[#17171d]/65 hover:border-[#d94f26]/45"
              }`}
            >
              Todas las sucursales ({users.length})
            </button>

            {branches.map((branch) => {
              const count = users.filter((u) => u.branchId === branch.id).length;
              const active = branchFilter === branch.id;
              return (
                <button
                  key={branch.id}
                  type="button"
                  onClick={() => setBranchFilter(branch.id)}
                  className={`shrink-0 cursor-pointer rounded-full border px-3 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                      : "border-[#18181f]/12 bg-white text-[#17171d]/65 hover:border-[#d94f26]/45"
                  }`}
                >
                  {branch.name} ({count})
                </button>
              );
            })}
          </div>

          {filteredUsers.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
              <p className="text-[15.5px] font-semibold text-[#17171d]">
                No hay operadores en esta sucursal
              </p>
              <p className="mt-1 text-[13px] text-[#17171d]/55">
                {backendConfigured
                  ? "Añade un miembro de tu equipo para generar su PIN de caja de 4 dígitos (almacenado con hash seguro)."
                  : "Conecta tu instancia de InsForge para administrar operadores de caja."}
              </p>
              <button
                type="button"
                disabled={!backendConfigured}
                onClick={openAddModal}
                className="mt-4 cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
              >
                + Añadir operador
              </button>
            </div>
          ) : (
            <div className="grid flex-1 grid-cols-1 divide-y divide-[#18181f]/8 lg:grid-cols-[330px_1fr] lg:divide-x lg:divide-y-0">
              <div className="space-y-2 p-4 sm:p-5">
                {filteredUsers.map((user) => {
                  const isSelected = selectedUser?.id === user.id;
                  const branch = getBranchById(user.branchId);
                  const initial = (
                    user.name[0] ||
                    user.username[0] ||
                    "U"
                  ).toUpperCase();

                  return (
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => {
                        setSelectedUserId(user.id);
                        setTransferring(false);
                      }}
                      className={`flex w-full cursor-pointer items-center gap-3.5 rounded-2xl border p-3.5 text-left transition-all duration-150 ${
                        isSelected
                          ? "border-[#d94f26]/40 bg-[#fef2ed]/80 shadow-2xs"
                          : "border-[#18181f]/8 bg-white hover:border-[#d94f26]/25 hover:bg-[#fbf4f6]/60"
                      }`}
                    >
                      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#17171d] text-[14px] font-semibold text-white">
                        {initial}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${
                            user.active ? "bg-emerald-500" : "bg-[#d94f26]"
                          }`}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-semibold text-[#17171d]">
                          {user.name}
                        </p>
                        <p className="truncate font-mono text-[11.5px] text-[#17171d]/55">
                          @{user.username}
                        </p>
                        <div className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full border border-[#d94f26]/15 bg-white/90 px-2 py-0.5 text-[11px] font-medium text-[#c84b28]">
                          <span aria-hidden="true" className="text-[10px]">
                            ●
                          </span>
                          <span className="truncate">
                            {branch?.name ?? "Sin sucursal"}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedUser && (
                <div className="space-y-6 p-5 sm:p-7">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#18181f]/8 pb-5">
                    <div className="flex items-center gap-3.5">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#17171d] text-[18px] font-semibold text-white">
                        {(selectedUser.name[0] || "U").toUpperCase()}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-[#17171d]">
                            {selectedUser.name}
                          </h2>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                              selectedUser.active
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-[#fef2ed] text-[#c84b28]"
                            }`}
                          >
                            {selectedUser.active ? "Activo" : "Bloqueado"}
                          </span>
                        </div>
                        <p className="mt-0.5 font-mono text-[12px] text-[#17171d]/55">
                          @{selectedUser.username} · Alta: {selectedUser.createdAt}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {branches.length > 1 && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => setTransferring((prev) => !prev)}
                          className="cursor-pointer rounded-[7px] border border-[#18181f]/14 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26]/45 hover:text-[#c84b28]"
                        >
                          Transferir
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleToggleBlock(selectedUser)}
                        className="cursor-pointer rounded-[7px] border border-[#18181f]/14 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26]/45 hover:text-[#c84b28]"
                      >
                        {selectedUser.active ? "Bloquear" : "Reactivar"}
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleArchiveUser(selectedUser.id)}
                        className="cursor-pointer rounded-[7px] border border-[#d94f26]/30 bg-[#fef2ed]/70 px-3 py-1.5 text-[12px] font-medium text-[#c84b28] hover:bg-[#d94f26] hover:text-white"
                      >
                        Archivar
                      </button>
                    </div>
                  </div>

                  {transferring && branches.length > 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d94f26]/25 bg-[#fef2ed]/70 px-4 py-3">
                      <span className="text-[13px] font-medium text-[#17171d]">
                        Mover a otra sucursal:
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {branches.map((b) => {
                          const enabled = isBranchEnabled(b.id);
                          return (
                            <button
                              key={b.id}
                              type="button"
                              disabled={actionBusy || !enabled}
                              title={
                                enabled
                                  ? `Mover a ${b.name}`
                                  : "Sucursal no habilitada en Appca Loyalty. Actívala en Sucursales para asignar usuarios."
                              }
                              onClick={() => {
                                if (!enabled) return;
                                void handleTransferBranch(selectedUser.id, b.id);
                              }}
                              className={`rounded-lg border px-3 py-1 text-[12px] font-medium transition-colors ${
                                !enabled
                                  ? "cursor-not-allowed border-[#18181f]/10 bg-[#f6f4f5] text-[#17171d]/40 opacity-50"
                                  : selectedUser.branchId === b.id
                                    ? "cursor-pointer border-[#d94f26] bg-[#d94f26] text-white"
                                    : "cursor-pointer border-[#18181f]/14 bg-white text-[#17171d] hover:border-[#d94f26]"
                              }`}
                            >
                              {b.name}
                              {!enabled ? " (No habilitada)" : ""}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Personal Info, Branch & Hashed PIN Card */}
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                    <div className="rounded-2xl border border-[#18181f]/8 bg-[#fbf4f6]/65 p-4">
                      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#17171d]/45">
                        Sucursal asignada
                      </p>
                      <p className="mt-1.5 text-[14.5px] font-semibold text-[#17171d]">
                        {getBranchById(selectedUser.branchId)?.name ??
                          "Sin sucursal"}
                      </p>
                      <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[#17171d]/55">
                        {getBranchById(selectedUser.branchId)?.address ??
                          "Asigna una sucursal disponible"}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#18181f]/8 bg-[#fbf4f6]/65 p-4">
                      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#17171d]/45">
                        Usuario de acceso
                      </p>
                      <p className="mt-1.5 font-mono text-[15px] font-semibold text-[#17171d]">
                        @{selectedUser.username}
                      </p>
                      <p className="mt-0.5 text-[11.5px] text-[#17171d]/55">
                        {selectedUser.name}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#18181f]/8 bg-[#fbf4f6]/65 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#17171d]/45">
                          PIN de caja
                        </p>
                        <button
                          type="button"
                          disabled={actionBusy || !selectedUser.active}
                          onClick={() => void handleResetPin(selectedUser)}
                          className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[#c84b28] hover:underline disabled:opacity-45"
                        >
                          <KeyRound className="h-3 w-3" />
                          <span>Restablecer</span>
                        </button>
                      </div>
                      <p className="mt-1.5 font-mono text-[20px] font-bold tracking-[0.22em] text-[#17171d]">
                        ••••
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#17171d]/55">
                        Protegido con hash (no recuperable)
                      </p>
                    </div>
                  </div>

                  {/* Active Operator Sessions */}
                  {activeSessions.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-[14px] font-semibold text-[#17171d]">
                        Sesiones de caja activas ({activeSessions.length})
                      </h3>
                      <div className="divide-y divide-[#18181f]/8 rounded-xl border border-[#18181f]/8 bg-white">
                        {activeSessions.map((sess) => (
                          <div
                            key={sess.id}
                            className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12.5px]"
                          >
                            <div>
                              <p className="font-medium text-[#17171d]">
                                {sess.deviceLabel}
                              </p>
                              <p className="text-[11.5px] text-[#17171d]/50">
                                Expira:{" "}
                                {new Date(sess.expiresAt).toLocaleString("es-MX")}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void handleRevokeSession(sess.id)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#d94f26]/30 px-2.5 py-1 text-[11.5px] font-medium text-[#c84b28] hover:bg-[#fef2ed]"
                            >
                              <ShieldOff className="h-3 w-3" />
                              <span>Revocar</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Real Movements Performed by Employee */}
                  <div>
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14.5px] font-semibold text-[#17171d]">
                        Movimientos realizados
                      </h3>
                      <span className="font-mono text-[11px] text-[#17171d]/45">
                        {movements.length} recientes
                      </span>
                    </div>

                    {loadingActivity ? (
                      <div className="mt-3 space-y-2">
                        {[1, 2].map((i) => (
                          <div
                            key={i}
                            className="h-12 animate-pulse rounded-xl bg-[#fbf4f6]"
                          />
                        ))}
                      </div>
                    ) : movements.length === 0 ? (
                      <div className="mt-3 rounded-2xl border border-dashed border-[#18181f]/12 bg-[#fcf9fa] px-5 py-10 text-center text-[13px] text-[#17171d]/50">
                        Este operador aún no ha registrado movimientos en caja.
                      </div>
                    ) : (
                      <div className="mt-3 divide-y divide-[#18181f]/8 overflow-hidden rounded-2xl border border-[#18181f]/8 bg-white">
                        {movements.map((mov) => (
                          <div
                            key={mov.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[13px]"
                          >
                            <div className="min-w-0">
                              <p className="font-medium text-[#17171d]">
                                {mov.operationType} · {mov.programName}
                              </p>
                              <p className="text-[12px] text-[#17171d]/55">
                                {mov.branchName} · Cliente: {mov.customerName}
                              </p>
                            </div>
                            <div className="text-right">
                              {mov.purchaseAmountMinor !== null && (
                                <p className="font-mono text-[12px] font-medium text-[#c84b28]">
                                  {formatMinorCurrencyMxn(
                                    mov.purchaseAmountMinor
                                  )}
                                </p>
                              )}
                              <span className="font-mono text-[11px] text-[#17171d]/45">
                                {new Date(mov.occurredAt).toLocaleString(
                                  "es-MX",
                                  {
                                    day: "2-digit",
                                    month: "short",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  }
                                )}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Add User / One-Time PIN Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-user-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={() => setModalOpen(false)}
          />

          <div className="relative z-10 w-full max-w-[430px] rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-[0_24px_60px_rgba(23,23,29,0.22)]">
            {modalStep === "form" ? (
              <form onSubmit={handleCreateUser} className="space-y-4">
                <div>
                  <p className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
                    {"// NUEVO OPERADOR"}
                  </p>
                  <h2
                    id="add-user-modal-title"
                    className="mt-1.5 text-[19px] font-semibold tracking-[-0.02em] text-[#17171d]"
                  >
                    Añadir miembro del equipo
                  </h2>
                  <p className="mt-1 text-[13px] text-[#17171d]/60">
                    Al continuar se generará su PIN de 4 dígitos de un solo uso
                    para operar en caja.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="user-branch-select"
                    className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80"
                  >
                    Sucursal
                  </label>
                  {branches.length === 0 ? (
                    <p className="rounded-lg border border-[#d94f26]/25 bg-[#fef2ed] px-3 py-2 text-[12.5px] text-[#c84b28]">
                      Primero crea al menos una sucursal en el apartado
                      Sucursales.
                    </p>
                  ) : (
                    <select
                      id="user-branch-select"
                      required
                      value={isBranchEnabled(formBranchId) ? formBranchId : firstEnabledBranchId}
                      onChange={(e) => setFormBranchId(e.target.value)}
                      className={INPUT_CLASS}
                    >
                      {branches.map((b) => {
                        const enabled = isBranchEnabled(b.id);
                        return (
                          <option key={b.id} value={b.id} disabled={!enabled}>
                            {b.name}
                            {!enabled ? " — No habilitada en Loyalty" : ""}
                          </option>
                        );
                      })}
                    </select>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="user-fullname-input"
                      className="text-[12.5px] font-medium text-[#17171d]/80"
                    >
                      Nombre
                    </label>
                    <span className="font-mono text-[10.5px] text-[#17171d]/40">
                      {formName.length}/50
                    </span>
                  </div>
                  <input
                    id="user-fullname-input"
                    type="text"
                    required
                    maxLength={50}
                    value={formName}
                    onChange={(e) => setFormName(e.target.value.slice(0, 50))}
                    placeholder="Ej. Valeria Morales"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="user-handle-input"
                      className="text-[12.5px] font-medium text-[#17171d]/80"
                    >
                      Usuario
                    </label>
                    <span className="font-mono text-[10.5px] text-[#17171d]/40">
                      {formUsername.length}/10
                    </span>
                  </div>
                  <input
                    id="user-handle-input"
                    type="text"
                    required
                    maxLength={10}
                    value={formUsername}
                    onChange={(e) =>
                      setFormUsername(
                        e.target.value.replace(/\s+/g, "").slice(0, 10)
                      )
                    }
                    placeholder="Ej. valeriam"
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2 text-[13px] font-medium text-[#17171d]/75"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={
                      creating ||
                      branches.length === 0 ||
                      !isBranchEnabled(formBranchId || firstEnabledBranchId) ||
                      !formName.trim() ||
                      !formUsername.trim()
                    }
                    className="cursor-pointer rounded-[8px] bg-[#d94f26] px-5 py-2 text-[13px] font-medium text-white shadow-[0_3px_12px_rgba(217,79,38,0.28)] hover:bg-[#c84b28] disabled:opacity-45"
                  >
                    {creating ? "Creando..." : "Continuar →"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="text-center">
                <p className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
                  {generatedPinInfo?.title ?? "PIN GENERADO"}
                </p>
                <h2
                  id="add-user-modal-title"
                  className="mt-1 text-[19px] font-semibold tracking-[-0.02em] text-[#17171d]"
                >
                  {generatedPinInfo?.name}
                </h2>
                <p className="mt-1 text-[13px] text-[#17171d]/60">
                  @{generatedPinInfo?.username} · {generatedPinInfo?.branchName}
                </p>

                <div
                  aria-label={`PIN generado: ${generatedPinInfo?.pin ?? ""}`}
                  className="mt-6 flex items-center justify-center gap-3"
                >
                  {(generatedPinInfo?.pin ?? "0000").split("").map((digit, idx) => (
                    <span
                      key={idx}
                      className="flex h-16 w-14 items-center justify-center rounded-2xl border-2 border-[#d94f26]/30 bg-[#fef2ed] font-mono text-[34px] font-bold text-[#17171d] shadow-2xs"
                    >
                      {digit}
                    </span>
                  ))}
                </div>

                <p className="mt-4 text-[12.5px] leading-relaxed text-[#17171d]/55">
                  Guarda o comparte este PIN ahora: por seguridad solo se
                  almacena su hash criptográfico y no podrá consultarse de nuevo.
                </p>

                <div className="mt-6 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      generatedPinInfo && handleCopyPin(generatedPinInfo.pin)
                    }
                    className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2 text-[13px] font-medium text-[#17171d] hover:border-[#d94f26] hover:text-[#c84b28]"
                  >
                    {copiedPin ? "¡PIN copiado!" : "Copiar PIN"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="cursor-pointer rounded-[8px] bg-[#17171d] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#d94f26]"
                  >
                    Listo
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
