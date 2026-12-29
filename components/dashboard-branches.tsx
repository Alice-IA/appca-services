"use client";

import { Check, Copy, Link2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BranchLocationMap } from "@/components/branch-location-map";
import { apiRequest } from "@/lib/api/dashboard-client";
import { copyTextToClipboard } from "@/lib/clipboard";
import { buildBranchScanUrl } from "@/lib/config/public-urls";

export interface BranchItem {
  id: string;
  name: string;
  address: string;
  phone?: string | null;
  timezone?: string | null;
  status?: "ACTIVE" | "INACTIVE" | "ARCHIVED";
  latitude?: number | null;
  longitude?: number | null;
  /** Pin position in percentage on the interactive map preview (legacy fallback) */
  pinX: number;
  pinY: number;
}

export function isOperationalBranch(
  branch: Pick<BranchItem, "id" | "status"> | null | undefined
): boolean {
  if (!branch) return false;
  return Boolean(branch.id?.trim()) && (branch.status ?? "ACTIVE") === "ACTIVE";
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2.5 text-[13.5px] text-[#17171d] placeholder:text-[#17171d]/35 transition-all focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16";

export interface DashboardBranchesProps {
  businessId?: string | null;
  branches: BranchItem[];
  backendConfigured?: boolean;
  assignedCounts?: Record<string, { employees: number; programs: number }>;
  onAddBranch: (branch: BranchItem) => void;
  onSaveBranch: (branch: BranchItem) => Promise<void> | void;
  onDeleteBranch: (id: string) => void;
  onAssignmentsChanged?: () => void;
}

export function DashboardBranches({
  businessId = null,
  branches,
  backendConfigured = false,
  assignedCounts = {},
  onAddBranch,
  onSaveBranch,
  onDeleteBranch,
  onAssignmentsChanged,
}: DashboardBranchesProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    branches[0]?.id ?? null
  );
  const [isAdding, setIsAdding] = useState(false);

  // New branch state
  const [newName, setNewName] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newTimezone, setNewTimezone] = useState("America/Mexico_City");
  const [newLatitude, setNewLatitude] = useState<number | null>(null);
  const [newLongitude, setNewLongitude] = useState<number | null>(null);

  // Edit draft overrides keyed by branchId
  const [editDrafts, setEditDrafts] = useState<Record<string, BranchItem>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [loyaltyBranchIds, setLoyaltyBranchIds] = useState<Set<string>>(new Set());
  const [loyaltyMaxBranches, setLoyaltyMaxBranches] = useState<number>(1);
  const [togglingLoyalty, setTogglingLoyalty] = useState(false);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [copiedScan, setCopiedScan] = useState<{
    branchId: string;
    branchName: string;
    scope: "list" | "detail";
  } | null>(null);
  const [manualCopyScan, setManualCopyScan] = useState<{
    branchId: string;
    branchName: string;
    url: string;
    scope: "list" | "detail";
  } | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const focusManualCopyInput = useCallback((node: HTMLInputElement | null) => {
    if (!node) return;
    node.focus();
    node.select();
  }, []);

  const handleCopyScanLink = async (
    branch: BranchItem,
    scope: "list" | "detail"
  ) => {
    if (!isOperationalBranch(branch)) return;
    const scanUrl = buildBranchScanUrl(branch.id);
    const result = await copyTextToClipboard(scanUrl);

    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }

    if (result.copied) {
      setManualCopyScan(null);
      setCopiedScan({ branchId: branch.id, branchName: branch.name, scope });
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopiedScan((prev) =>
          prev && prev.branchId === branch.id && prev.scope === scope
            ? null
            : prev
        );
        copyResetTimerRef.current = null;
      }, 2400);
      return;
    }

    setCopiedScan(null);
    setManualCopyScan({
      branchId: branch.id,
      branchName: branch.name,
      url: scanUrl,
      scope,
    });
  };

  const loadLoyaltyAssignments = useCallback(
    async (signal?: AbortSignal) => {
      if (!backendConfigured || !businessId) return;
      const res = await apiRequest<{
        maxBranches: number;
        assignments: Array<{ branch_id: string; status: string }>;
      }>(
        `/api/branches/assignments?businessId=${encodeURIComponent(businessId)}&productCode=loyalty`,
        { method: "GET", signal }
      );
      if (signal?.aborted) return;
      if (res.ok) {
        setLoyaltyMaxBranches(res.data.maxBranches);
        setLoyaltyBranchIds(
          new Set(
            res.data.assignments
              .filter((a) => a.status === "ACTIVE")
              .map((a) => a.branch_id)
          )
        );
      }
    },
    [backendConfigured, businessId]
  );

  useEffect(() => {
    if (!backendConfigured || !businessId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadLoyaltyAssignments(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [backendConfigured, businessId, loadLoyaltyAssignments, branches.length]);

  const handleToggleLoyaltyBranch = async (branchId: string, nextEnabled: boolean) => {
    if (!backendConfigured || !businessId) return;
    setTogglingLoyalty(true);
    setAssignmentError(null);
    try {
      const res = await apiRequest("/api/branches/assignments", {
        method: "POST",
        body: JSON.stringify({
          organizationId: businessId,
          productCode: "loyalty",
          branchId,
          enabled: nextEnabled,
        }),
      });
      if (!res.ok) {
        setAssignmentError(res.error.message);
        return;
      }
      await loadLoyaltyAssignments();
      onAssignmentsChanged?.();
      setSavedNotice(
        nextEnabled
          ? "Sucursal habilitada para Appca Loyalty."
          : "Sucursal deshabilitada en Appca Loyalty (conservada en la organización)."
      );
    } finally {
      setTogglingLoyalty(false);
    }
  };

  const selectedSource =
    branches.find((b) => b.id === selectedId) ?? branches[0] ?? null;
  const selectedBranch = selectedSource
    ? (editDrafts[selectedSource.id] ?? selectedSource)
    : null;

  const updateSelectedDraft = (patch: Partial<BranchItem>) => {
    if (!selectedBranch) return;
    const branchId = selectedBranch.id;
    setSavedNotice(null);
    setEditDrafts((prev) => ({
      ...prev,
      [branchId]: { ...(prev[branchId] ?? selectedBranch), ...patch },
    }));
  };

  const handleStartAdd = () => {
    setNewName("");
    setNewAddress("");
    setNewPhone("");
    setNewTimezone("America/Mexico_City");
    setNewLatitude(null);
    setNewLongitude(null);
    setIsAdding(true);
  };

  const handleSaveNew = () => {
    const cleanName = newName.trim();
    const cleanAddress = newAddress.trim();
    if (!cleanName || !cleanAddress) return;
    const created: BranchItem = {
      id: `branch-${Date.now()}`,
      name: cleanName,
      address: cleanAddress,
      phone: newPhone.trim() || null,
      timezone: newTimezone.trim() || "America/Mexico_City",
      status: "ACTIVE",
      latitude: newLatitude,
      longitude: newLongitude,
      pinX: 52,
      pinY: 50,
    };
    onAddBranch(created);
    setIsAdding(false);
  };

  const handlePersistEdit = async () => {
    if (!selectedBranch || !backendConfigured) return;
    setSavingId(selectedBranch.id);
    setSavedNotice(null);
    try {
      await onSaveBranch(selectedBranch);
      setEditDrafts((prev) => {
        const next = { ...prev };
        delete next[selectedBranch.id];
        return next;
      });
      setSavedNotice("Cambios guardados.");
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteSelected = () => {
    if (!selectedBranch) return;
    const remaining = branches.filter((b) => b.id !== selectedBranch.id);
    onDeleteBranch(selectedBranch.id);
    setSelectedId(remaining[0]?.id ?? null);
  };

  const isDirty = Boolean(
    selectedSource && editDrafts[selectedSource.id] !== undefined
  );

  return (
    <div className="flex flex-1 flex-col">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#18181f]/8 px-5 py-4 sm:px-7">
        <div className="flex items-center gap-3">
          <h1 className="text-[19px] font-medium tracking-[-0.015em] text-[#17171d]">
            Sucursales
          </h1>

          {!isAdding && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!backendConfigured}
                onClick={handleStartAdd}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] bg-[#d94f26] px-3.5 py-1.5 text-[12.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.22)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span aria-hidden="true">+</span>
                <span>Agregar</span>
              </button>

              <button
                type="button"
                onClick={handleDeleteSelected}
                disabled={!selectedBranch || !backendConfigured}
                title="Archiva la sucursal preservando su historial de operaciones"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] border border-[#d94f26]/35 bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#c84b28] transition-colors hover:bg-[#fef2ed] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span>Archivar</span>
              </button>
            </div>
          )}
        </div>

        {isAdding && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsAdding(false)}
              className="cursor-pointer rounded-[7px] border border-[#d94f26]/35 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-[#c84b28] transition-colors hover:bg-[#fef2ed]"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSaveNew}
              disabled={!newName.trim() || !newAddress.trim() || !backendConfigured}
              className="cursor-pointer rounded-[7px] bg-[#d94f26] px-4 py-1.5 text-[12.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.22)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Guardar
            </button>
          </div>
        )}
      </div>

      {/* Body */}
      {isAdding ? (
        <div className="flex-1 space-y-5 p-5 sm:p-7">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="new-branch-name"
                className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
              >
                Nombre de sucursal *
              </label>
              <input
                id="new-branch-name"
                type="text"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ej. Sucursal Centro"
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label
                htmlFor="new-branch-phone"
                className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
              >
                Teléfono
              </label>
              <input
                id="new-branch-phone"
                type="tel"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="+52 442 123 4567"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_240px]">
            <div>
              <label
                htmlFor="new-branch-address"
                className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
              >
                Dirección *
              </label>
              <input
                id="new-branch-address"
                type="text"
                value={newAddress}
                onChange={(e) => setNewAddress(e.target.value)}
                placeholder="Ej. Av. Reforma 123, Col. Centro, Querétaro"
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label
                htmlFor="new-branch-tz"
                className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
              >
                Zona horaria
              </label>
              <select
                id="new-branch-tz"
                value={newTimezone}
                onChange={(e) => setNewTimezone(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="America/Mexico_City">America/Mexico_City</option>
                <option value="America/Monterrey">America/Monterrey</option>
                <option value="America/Cancun">America/Cancun</option>
                <option value="America/Tijuana">America/Tijuana</option>
              </select>
            </div>
          </div>

          <BranchLocationMap
            address={newAddress}
            latitude={newLatitude}
            longitude={newLongitude}
            interactive
            onLocationChange={({ latitude, longitude, address }) => {
              setNewLatitude(latitude);
              setNewLongitude(longitude);
              if (address) {
                setNewAddress(address);
              }
            }}
          />
        </div>
      ) : branches.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
          <p className="text-[16px] font-semibold text-[#17171d]">
            No hay sucursales registradas.
          </p>
          <p className="mt-1 text-[13.5px] text-[#17171d]/55">
            {backendConfigured
              ? "Agrega tu primera sucursal con el botón «+ Agregar» de arriba."
              : "Las sucursales no están disponibles por ahora. Intenta de nuevo en unos minutos."}
          </p>
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-1 divide-y divide-[#18181f]/8 lg:grid-cols-[290px_1fr] lg:divide-x lg:divide-y-0">
          {/* Left Branches List */}
          <div className="p-4">
            <p className="mb-3 border-b border-[#18181f]/8 pb-2 text-center font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-[#17171d]/50">
              Sucursales ({branches.length})
            </p>
            <div className="space-y-2">
              {branches.map((branch) => {
                const isSelected = selectedBranch?.id === branch.id;
                const counts = assignedCounts[branch.id] ?? {
                  employees: 0,
                  programs: 0,
                };
                const operational = isOperationalBranch(branch);
                const isCopiedInList =
                  copiedScan?.branchId === branch.id &&
                  copiedScan.scope === "list";
                const isManualInList =
                  manualCopyScan?.branchId === branch.id &&
                  manualCopyScan.scope === "list";

                return (
                  <div
                    key={branch.id}
                    className={`rounded-xl border transition-all duration-150 ${
                      isSelected
                        ? "border-[#d94f26]/35 bg-[#fef2ed]/85 shadow-2xs"
                        : "border-transparent bg-transparent hover:bg-[#fbf4f6]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(branch.id);
                        setSavedNotice(null);
                      }}
                      className="w-full cursor-pointer p-3.5 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-[13.5px] font-semibold text-[#17171d]">
                          {branch.name}
                        </p>
                        <span
                          title={operational ? "Activa" : "Inactiva"}
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            branch.status === "INACTIVE"
                              ? "bg-[#d94f26]"
                              : "bg-emerald-500"
                          }`}
                        />
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-[#17171d]/60">
                        {branch.address}
                      </p>
                      <p className="mt-2 font-mono text-[10.5px] text-[#17171d]/45">
                        {counts.programs} tarjetas · {counts.employees} operadores
                      </p>
                    </button>

                    {operational && (
                      <div className="border-t border-[#18181f]/6 px-3.5 pb-3 pt-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyScanLink(branch, "list")}
                          aria-label={`Copiar enlace de Scan de ${branch.name}`}
                          className={`inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                            isCopiedInList
                              ? "border-emerald-600/30 bg-emerald-50 text-emerald-800"
                              : "border-[#18181f]/12 bg-white text-[#17171d]/80 hover:border-[#d94f26]/45 hover:text-[#c84b28]"
                          }`}
                        >
                          {isCopiedInList ? (
                            <>
                              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>Enlace copiado</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>Copiar enlace de Scan</span>
                            </>
                          )}
                        </button>

                        {isCopiedInList && (
                          <p
                            role="status"
                            aria-live="polite"
                            className="mt-1.5 text-center text-[11px] font-medium text-emerald-800"
                          >
                            Enlace de Scan copiado al portapapeles.
                          </p>
                        )}

                        {isManualInList && (
                          <div
                            role="alert"
                            className="mt-2 rounded-lg border border-amber-500/35 bg-amber-50 p-2.5 text-[11.5px] text-amber-950"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-medium leading-snug">
                                No se pudo copiar automáticamente. Copia el enlace manualmente:
                              </p>
                              <button
                                type="button"
                                onClick={() => setManualCopyScan(null)}
                                aria-label="Cerrar copia manual"
                                className="cursor-pointer rounded p-0.5 text-amber-900/70 hover:text-amber-950"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                            <input
                              ref={focusManualCopyInput}
                              type="text"
                              readOnly
                              value={manualCopyScan.url}
                              aria-label={`Enlace manual de Scan para ${branch.name}`}
                              onFocus={(e) => e.currentTarget.select()}
                              onClick={(e) => e.currentTarget.select()}
                              className="mt-1.5 w-full rounded-md border border-amber-600/30 bg-white px-2 py-1 font-mono text-[11px] text-[#17171d] select-all focus:border-[#d94f26] focus:outline-none"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Branch Detail & Map */}
          {selectedBranch && (
            <div className="space-y-5 p-5 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[16px] font-semibold text-[#17171d]">
                    Configuración operativa
                  </h2>
                  <p className="text-[12px] text-[#17171d]/55">
                    Las sucursales con historial nunca se borran físicamente; se
                    desactivan o archivan para conservar auditoría.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={!isDirty || !backendConfigured || savingId === selectedBranch.id}
                  onClick={() => void handlePersistEdit()}
                  className="cursor-pointer rounded-[8px] bg-[#17171d] px-4 py-2 text-[12.5px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {savingId === selectedBranch.id
                    ? "Guardando..."
                    : "Guardar cambios"}
                </button>
              </div>

              {savedNotice && (
                <p className="rounded-xl border border-emerald-500/25 bg-emerald-50 px-3.5 py-2 text-[12.5px] text-emerald-800">
                  {savedNotice}
                </p>
              )}

              {assignmentError && (
                <p className="rounded-xl border border-red-500/25 bg-red-50 px-3.5 py-2 text-[12.5px] text-red-700">
                  {assignmentError}
                </p>
              )}

              {backendConfigured && businessId && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] px-4 py-3">
                  <div>
                    <p className="text-[13px] font-semibold text-[#17171d]">
                      Appca Loyalty en esta sucursal
                    </p>
                    <p className="text-[11.5px] text-[#17171d]/55">
                      Sucursales habilitadas en Loyalty: {loyaltyBranchIds.size} /{" "}
                      {loyaltyMaxBranches} (las sucursales de la organización son
                      compartidas e independientes del plan).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={togglingLoyalty}
                    onClick={() =>
                      void handleToggleLoyaltyBranch(
                        selectedBranch.id,
                        !loyaltyBranchIds.has(selectedBranch.id)
                      )
                    }
                    className={`cursor-pointer rounded-lg px-3.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-45 ${
                      loyaltyBranchIds.has(selectedBranch.id)
                        ? "border border-emerald-600/30 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                        : "bg-[#17171d] text-white hover:bg-[#d94f26]"
                    }`}
                  >
                    {togglingLoyalty
                      ? "Actualizando..."
                      : loyaltyBranchIds.has(selectedBranch.id)
                        ? "Habilitada en Loyalty"
                        : "Habilitar en Loyalty"}
                  </button>
                </div>
              )}

              {selectedSource && (
                isOperationalBranch(selectedSource) ? (
                  <div className="space-y-3 rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] px-4 py-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#17171d]">
                          <Link2 className="h-3.5 w-3.5 text-[#d94f26]" aria-hidden="true" />
                          <span>Enlace de Appca Scan</span>
                        </p>
                        <p className="mt-0.5 text-[11.5px] leading-relaxed text-[#17171d]/55">
                          Abre este enlace en el dispositivo de caja de esta sucursal. Solo
                          identifica la sucursal y no cambia si la renombras; la autorización
                          del dispositivo y el PIN del operador siguen siendo obligatorios.
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleCopyScanLink(selectedSource, "detail")}
                        className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12px] font-medium transition-colors ${
                          copiedScan?.branchId === selectedSource.id &&
                          copiedScan.scope === "detail"
                            ? "border border-emerald-600/30 bg-emerald-50 text-emerald-800"
                            : "bg-[#17171d] text-white hover:bg-[#d94f26]"
                        }`}
                      >
                        {copiedScan?.branchId === selectedSource.id &&
                        copiedScan.scope === "detail" ? (
                          <>
                            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>¡Enlace copiado!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>Copiar enlace de Scan</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={buildBranchScanUrl(selectedSource.id)}
                        aria-label={`Enlace de Scan de ${selectedSource.name}`}
                        onFocus={(e) => e.currentTarget.select()}
                        onClick={(e) => e.currentTarget.select()}
                        className="w-full rounded-lg border border-[#18181f]/12 bg-white px-3 py-2 font-mono text-[11.5px] text-[#17171d]/80 select-all focus:border-[#d94f26] focus:outline-none"
                      />
                    </div>

                    {copiedScan?.branchId === selectedSource.id &&
                      copiedScan.scope === "detail" && (
                        <p
                          role="status"
                          aria-live="polite"
                          className="rounded-lg border border-emerald-500/25 bg-emerald-50 px-3 py-1.5 text-[12px] font-medium text-emerald-800"
                        >
                          Enlace de Scan copiado al portapapeles para «{selectedSource.name}».
                        </p>
                      )}

                    {manualCopyScan?.branchId === selectedSource.id &&
                      manualCopyScan.scope === "detail" && (
                        <div
                          role="alert"
                          className="rounded-lg border border-amber-500/35 bg-amber-50 px-3 py-2.5 text-[12px] text-amber-950"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="font-medium">
                              No pudimos acceder al portapapeles. Copia este enlace manualmente:
                            </p>
                            <button
                              type="button"
                              onClick={() => setManualCopyScan(null)}
                              aria-label="Cerrar aviso de copia manual"
                              className="cursor-pointer rounded p-0.5 text-amber-900/70 hover:text-amber-950"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                          <input
                            ref={focusManualCopyInput}
                            type="text"
                            readOnly
                            value={manualCopyScan.url}
                            aria-label={`Enlace manual de Scan para ${selectedSource.name}`}
                            onFocus={(e) => e.currentTarget.select()}
                            onClick={(e) => e.currentTarget.select()}
                            className="mt-2 w-full rounded-md border border-amber-600/30 bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-[#17171d] select-all focus:border-[#d94f26] focus:outline-none"
                          />
                        </div>
                      )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] px-4 py-3 text-[12px] text-[#17171d]/60">
                    Esta sucursal está inactiva. Actívala y guarda los cambios para habilitar
                    su enlace de Appca Scan.
                  </div>
                )
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-branch-name"
                    className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
                  >
                    Nombre de sucursal
                  </label>
                  <input
                    id="edit-branch-name"
                    type="text"
                    value={selectedBranch.name}
                    onChange={(e) =>
                      updateSelectedDraft({ name: e.target.value })
                    }
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label
                    htmlFor="edit-branch-phone"
                    className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
                  >
                    Teléfono
                  </label>
                  <input
                    id="edit-branch-phone"
                    type="tel"
                    value={selectedBranch.phone ?? ""}
                    onChange={(e) =>
                      updateSelectedDraft({ phone: e.target.value || null })
                    }
                    placeholder="+52 ..."
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="edit-branch-address"
                  className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
                >
                  Dirección
                </label>
                <input
                  id="edit-branch-address"
                  type="text"
                  value={selectedBranch.address}
                  onChange={(e) =>
                    updateSelectedDraft({ address: e.target.value })
                  }
                  className={INPUT_CLASS}
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-branch-tz"
                    className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
                  >
                    Zona horaria
                  </label>
                  <select
                    id="edit-branch-tz"
                    value={selectedBranch.timezone ?? "America/Mexico_City"}
                    onChange={(e) =>
                      updateSelectedDraft({ timezone: e.target.value })
                    }
                    className={INPUT_CLASS}
                  >
                    <option value="America/Mexico_City">America/Mexico_City</option>
                    <option value="America/Monterrey">America/Monterrey</option>
                    <option value="America/Cancun">America/Cancun</option>
                    <option value="America/Tijuana">America/Tijuana</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="edit-branch-status"
                    className="mb-1.5 block text-[13px] font-medium text-[#17171d]/80"
                  >
                    Estado operativo
                  </label>
                  <select
                    id="edit-branch-status"
                    value={selectedBranch.status ?? "ACTIVE"}
                    onChange={(e) =>
                      updateSelectedDraft({
                        status: e.target.value as "ACTIVE" | "INACTIVE",
                      })
                    }
                    className={INPUT_CLASS}
                  >
                    <option value="ACTIVE">Activa</option>
                    <option value="INACTIVE">Inactiva (pausada)</option>
                  </select>
                </div>
              </div>

              <BranchLocationMap
                key={selectedBranch.id}
                address={selectedBranch.address}
                latitude={selectedBranch.latitude ?? null}
                longitude={selectedBranch.longitude ?? null}
                interactive
                onLocationChange={({ latitude, longitude, address }) =>
                  updateSelectedDraft({
                    latitude,
                    longitude,
                    ...(address ? { address } : {}),
                  })
                }
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
