"use client";

import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { DashboardCardPreview } from "@/components/dashboard-card-preview";
import {
  buildAutoTerms,
  createDefaultCardDraft,
  type CardDraft,
  type CardKind,
  type ExpiryMode,
  type StampEarnMode,
} from "@/lib/card-builder-types";

type EditorStep = 1 | 2 | 3 | 4;

const CARD_TYPES: {
  id: CardKind;
  title: string;
  description: string;
  icon: ReactNode;
}[] = [
  {
    id: "visitas",
    title: "Tarjeta de visitas (Sellos)",
    description:
      "Ofrece un sistema de sellos digitales para que tus clientes acumulen visitas y reciban premios exclusivos por su lealtad.",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2Z" />
      </svg>
    ),
  },
  {
    id: "puntos",
    title: "Tarjeta de puntos",
    description:
      "Cada compra suma puntos según el monto para que tus clientes desbloqueen recompensas y beneficios por su consumo.",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v10" />
        <path d="M15 9.5a2.5 2.5 0 0 0-5 0c0 2 5 1.5 5 3.5a2.5 2.5 0 0 1-5 0" />
      </svg>
    ),
  },
  {
    id: "cashback",
    title: "Cashback",
    description:
      "Devuelve un porcentaje de cada compra a tus clientes como saldo directo. ¡Más compras, más beneficios!",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.5" />
        <path d="M6 12h.01M18 12h.01" />
      </svg>
    ),
  },
];

const EDITOR_STEPS: { id: EditorStep; label: string }[] = [
  { id: 1, label: "Información" },
  { id: 2, label: "Diseño" },
  { id: 3, label: "Detalles de la tarjeta" },
  { id: 4, label: "Notificaciones" },
];

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2 text-[13.5px] text-[#17171d] placeholder:text-[#17171d]/35 transition-all focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16";

const SECTION_LABEL_CLASS =
  "border-b border-[#18181f]/8 pb-2 text-[12px] font-medium text-[#17171d]/60";

function TrashIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

function RadioDot({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
        checked
          ? "border-[#d94f26] bg-[#d94f26]"
          : "border-[#18181f]/25 bg-white"
      }`}
    >
      {checked && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
    </span>
  );
}

function CheckSquare({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border text-[10px] font-bold transition-colors ${
        checked
          ? "border-[#d94f26] bg-[#d94f26] text-white"
          : "border-[#18181f]/25 bg-white text-transparent"
      }`}
    >
      ✓
    </span>
  );
}

export interface DashboardCardBuilderProps {
  initialCard?: CardDraft | null;
  businessId?: string | null;
  backendConfigured?: boolean;
  availableBranches?: Array<{ id: string; name: string; enabled?: boolean }>;
  saving?: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onSave: (card: CardDraft) => void;
}

export function DashboardCardBuilder({
  initialCard = null,
  businessId = null,
  backendConfigured = false,
  availableBranches = [],
  saving = false,
  errorMessage = null,
  onCancel,
  onSave,
}: DashboardCardBuilderProps) {
  const isEditingExisting = Boolean(initialCard);
  const [phase, setPhase] = useState<"select_type" | "editor">(
    isEditingExisting ? "editor" : "select_type",
  );
  const [step, setStep] = useState<EditorStep>(1);
  const [draft, setDraft] = useState<CardDraft>(() => {
    const base = initialCard ?? createDefaultCardDraft("cashback");
    const enabledIds = availableBranches
      .filter((b) => b.enabled !== false)
      .map((b) => b.id);
    const enabledSet = new Set(enabledIds);
    const initialIds =
      base.branchIds && base.branchIds.length > 0
        ? base.branchIds.filter((id) => enabledSet.has(id))
        : enabledIds;
    return {
      ...base,
      branchIds: initialIds,
    };
  });
  const [uploadingAsset, setUploadingAsset] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const logoHorizRef = useRef<HTMLInputElement>(null);
  const logoSquareRef = useRef<HTMLInputElement>(null);
  const mainImageRef = useRef<HTMLInputElement>(null);

  const updateDraft = <K extends keyof CardDraft>(
    key: K,
    value: CardDraft[K],
  ) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectKind = (kind: CardKind) => {
    setDraft((prev) => {
      const fresh = createDefaultCardDraft(kind, prev.id);
      return {
        ...fresh,
        businessName: prev.businessName,
        branchIds: prev.branchIds,
      };
    });
  };

  const handleFileRead = async (
    e: ChangeEvent<HTMLInputElement>,
    field: "logoHorizontal" | "logoSquare" | "mainImage",
    nameField: "logoHorizontalName" | "logoSquareName" | "mainImageName",
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);

    if (backendConfigured && businessId) {
      const kindMap = {
        logoHorizontal: "logo-horizontal",
        logoSquare: "logo-square",
        mainImage: "strip-image",
      } as const;
      setUploadingAsset(field);
      try {
        const form = new FormData();
        form.append("businessId", businessId);
        form.append("assetKind", kindMap[field]);
        form.append("file", file);

        const response = await fetch("/api/storage/brand-asset", {
          method: "POST",
          body: form,
        });
        const payload = (await response.json().catch(() => null)) as
          | { ok: true; data: { url: string } }
          | { ok: false; error?: { message?: string } }
          | null;

        if (!response.ok || !payload || !payload.ok) {
          setUploadError(
            payload && !payload.ok && payload.error?.message
              ? payload.error.message
              : "No se pudo cargar la imagen. Intenta de nuevo.",
          );
          return;
        }

        setDraft((prev) => ({
          ...prev,
          [field]: payload.data.url,
          [nameField]: file.name,
        }));
      } catch {
        setUploadError("Error de red al subir la imagen.");
      } finally {
        setUploadingAsset(null);
      }
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setDraft((prev) => ({
          ...prev,
          [field]: reader.result as string,
          [nameField]: file.name,
        }));
      }
    };
    reader.readAsDataURL(file);
  };

  const toggleBranchSelection = (branchId: string) => {
    setDraft((prev) => {
      const current =
        prev.branchIds ??
        availableBranches.filter((b) => b.enabled !== false).map((b) => b.id);
      const exists = current.includes(branchId);
      if (exists && current.length <= 1) return prev;
      return {
        ...prev,
        branchIds: exists
          ? current.filter((id) => id !== branchId)
          : [...current, branchId],
      };
    });
  };

  /* --------------------------------------------------------------------------
     PHASE 0: "Nueva tarjeta" — Select Type (Visitas / Puntos / Cashback)
     -------------------------------------------------------------------------- */
  if (phase === "select_type") {
    return (
      <div className="flex flex-1 flex-col">
        {/* Inner Header */}
        <div className="flex items-center justify-between border-b border-[#18181f]/8 px-5 py-4 sm:px-7">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onCancel}
              aria-label="Volver a Tarjetas"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#18181f]/12 bg-white text-[#17171d]/70 transition-colors hover:border-[#d94f26] hover:text-[#c84b28]"
            >
              ←
            </button>
            <h1 className="text-[19px] font-medium tracking-[-0.015em] text-[#17171d]">
              Nueva tarjeta
            </h1>
          </div>

          <button
            type="button"
            onClick={() => {
              setStep(1);
              setPhase("editor");
            }}
            className="cursor-pointer rounded-[7px] bg-[#d94f26] px-5 py-2 text-[13.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.25)] transition-colors hover:bg-[#c84b28]"
          >
            Continuar
          </button>
        </div>

        {/* Split Body: Type List + Live Phone Preview */}
        <div className="grid flex-1 grid-cols-1 divide-y divide-[#18181f]/8 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_350px] lg:divide-x lg:divide-y-0">
          <div className="space-y-3.5 p-5 sm:p-7">
            <p className="text-[13.5px] text-[#17171d]/60">
              Elige la mecánica de fidelización para esta tarjeta. Podrás
              personalizar reglas, diseño y avisos en el siguiente paso.
            </p>

            <div className="space-y-3 pt-1">
              {CARD_TYPES.map((type) => {
                const selected = draft.kind === type.id;
                return (
                  <button
                    key={type.id}
                    type="button"
                    onClick={() => handleSelectKind(type.id)}
                    className={`flex w-full cursor-pointer items-start gap-4 rounded-2xl border p-4 text-left transition-all duration-150 sm:p-5 ${
                      selected
                        ? "border-[#d94f26] bg-[#fef2ed]/85 ring-1 ring-[#d94f26]"
                        : "border-[#18181f]/10 bg-[#faf7f8] hover:border-[#d94f26]/45 hover:bg-white"
                    }`}
                  >
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                        selected
                          ? "border-[#d94f26]/25 bg-white text-[#d94f26]"
                          : "border-[#18181f]/10 bg-white text-[#c84b28]/80"
                      }`}
                    >
                      {type.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[15.5px] font-semibold text-[#17171d]">
                          {type.title}
                        </h2>
                        <RadioDot checked={selected} />
                      </div>
                      <p className="mt-1 text-[13.5px] leading-relaxed text-[#17171d]/62">
                        {type.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Live Preview */}
          <div className="flex items-center justify-center bg-[#fcf9fa] p-6 sm:p-8">
            <DashboardCardPreview draft={draft} viewMode="front" />
          </div>
        </div>
      </div>
    );
  }

  /* --------------------------------------------------------------------------
     PHASE 1: "Editar tarjeta" — 4-Step Professional Wizard
     -------------------------------------------------------------------------- */
  const kindBadgeLabel =
    draft.kind === "cashback"
      ? "Cashback"
      : draft.kind === "puntos"
        ? "Puntos"
        : "Visitas";

  return (
    <div className="flex flex-1 flex-col">
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-[#18181f]/8 px-5 py-4 sm:px-7">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              isEditingExisting ? onCancel() : setPhase("select_type")
            }
            aria-label="Volver"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#18181f]/12 bg-white text-[#17171d]/70 transition-colors hover:border-[#d94f26] hover:text-[#c84b28]"
          >
            ←
          </button>
          <h1 className="text-[19px] font-medium tracking-[-0.015em] text-[#17171d]">
            Editar tarjeta
          </h1>
          <span className="hidden rounded-full border border-[#d94f26]/20 bg-[#fef2ed] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#c84b28] sm:inline-block">
            {kindBadgeLabel}
          </span>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => onSave(draft)}
          className="cursor-pointer rounded-[7px] bg-[#d94f26] px-5 py-2 text-[13.5px] font-medium text-white shadow-[0_2px_10px_rgba(217,79,38,0.25)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? "Guardando..." : "Guardar"}
        </button>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mx-5 mt-4 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-2.5 text-[13px] text-[#b91c1c] sm:mx-7"
        >
          {errorMessage}
        </div>
      )}

      {/* Main Split: Left Form + Right Sticky iPhone Preview */}
      <div className="grid flex-1 grid-cols-1 divide-y divide-[#18181f]/8 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_350px] lg:divide-x lg:divide-y-0">
        {/* LEFT: Stepper + Active Step Form + Prev/Next Bar */}
        <div className="flex min-w-0 flex-col justify-between p-5 sm:p-7">
          <div>
            {/* 4-Step Progress Bar */}
            <nav
              aria-label="Pasos de edición de tarjeta"
              className="mb-7 grid grid-cols-2 gap-3 sm:grid-cols-4"
            >
              {EDITOR_STEPS.map((item) => {
                const isActive = step === item.id;
                const isCompleted = step > item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStep(item.id)}
                    className="group flex cursor-pointer flex-col text-left focus-visible:outline-none"
                  >
                    <span
                      className={`h-[3px] w-full rounded-full transition-colors ${
                        isActive
                          ? "bg-[#d94f26]"
                          : isCompleted
                            ? "bg-[#17171d]"
                            : "bg-[#18181f]/12 group-hover:bg-[#18181f]/25"
                      }`}
                    />
                    <span
                      className={`mt-2 text-[12.5px] transition-colors ${
                        isActive
                          ? "font-semibold text-[#17171d]"
                          : isCompleted
                            ? "font-medium text-[#17171d]/80"
                            : "font-normal text-[#17171d]/45 group-hover:text-[#17171d]/75"
                      }`}
                    >
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* ==============================================================
                STEP 1: INFORMACIÓN (Dynamic by Cashback / Visitas / Puntos)
                ============================================================== */}
            {step === 1 && (
              <div className="space-y-6">
                <div>
                  <p className={SECTION_LABEL_CLASS}>
                    Información del programa
                  </p>

                  {/* CASHBACK SPECIFIC */}
                  {draft.kind === "cashback" && (
                    <div className="mt-4 space-y-3">
                      <h2 className="text-[14.5px] font-semibold text-[#17171d]">
                        Niveles de reembolso
                      </h2>

                      <div className="hidden grid-cols-[1fr_140px_140px_36px] gap-3 text-[12px] text-[#17171d]/55 sm:grid">
                        <span>Nivel</span>
                        <span>Gasto para alcanzar $</span>
                        <span>Reembolso %</span>
                        <span />
                      </div>

                      <div className="space-y-2.5">
                        {draft.cashbackTiers.map((tier, idx) => (
                          <div
                            key={tier.id}
                            className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_140px_140px_36px] sm:items-center sm:gap-3"
                          >
                            <input
                              type="text"
                              value={tier.name}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateDraft(
                                  "cashbackTiers",
                                  draft.cashbackTiers.map((t) =>
                                    t.id === tier.id ? { ...t, name: val } : t,
                                  ),
                                );
                              }}
                              placeholder={
                                idx === 0
                                  ? "Ej. Bronce"
                                  : idx === 1
                                    ? "Ej. Plata"
                                    : "Ej. Oro"
                              }
                              className={INPUT_CLASS}
                            />
                            <input
                              type="number"
                              min={0}
                              value={tier.minSpend}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                updateDraft(
                                  "cashbackTiers",
                                  draft.cashbackTiers.map((t) =>
                                    t.id === tier.id
                                      ? { ...t, minSpend: val }
                                      : t,
                                  ),
                                );
                              }}
                              aria-label="Gasto para alcanzar"
                              className={INPUT_CLASS}
                            />
                            <input
                              type="number"
                              min={1}
                              max={50}
                              value={tier.percent}
                              onChange={(e) => {
                                const val = Math.max(
                                  1,
                                  Math.min(50, Number(e.target.value) || 1),
                                );
                                updateDraft(
                                  "cashbackTiers",
                                  draft.cashbackTiers.map((t) =>
                                    t.id === tier.id
                                      ? { ...t, percent: val }
                                      : t,
                                  ),
                                );
                              }}
                              aria-label="Porcentaje de reembolso"
                              className={INPUT_CLASS}
                            />
                            <div className="flex justify-end">
                              {idx > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateDraft(
                                      "cashbackTiers",
                                      draft.cashbackTiers.filter(
                                        (t) => t.id !== tier.id,
                                      ),
                                    )
                                  }
                                  aria-label={`Eliminar nivel ${tier.name}`}
                                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#c84b28]/80 transition-colors hover:bg-[#fef2ed] hover:text-[#c84b28]"
                                >
                                  <TrashIcon />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            const last =
                              draft.cashbackTiers[
                                draft.cashbackTiers.length - 1
                              ];
                            updateDraft("cashbackTiers", [
                              ...draft.cashbackTiers,
                              {
                                id: `tier-${Date.now()}`,
                                name: `Nivel ${draft.cashbackTiers.length + 1}`,
                                minSpend: (last?.minSpend ?? 0) + 2500,
                                percent: Math.min(50, (last?.percent ?? 1) + 2),
                              },
                            ]);
                          }}
                          className="w-full cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2.5 text-[13.5px] font-medium text-white shadow-[0_2px_8px_rgba(217,79,38,0.2)] transition-colors hover:bg-[#c84b28] sm:w-auto sm:min-w-[260px]"
                        >
                          + Agregar nivel
                        </button>
                      </div>
                    </div>
                  )}

                  {/* VISITAS / SELLOS SPECIFIC (Matches Image 7) */}
                  {draft.kind === "visitas" && (
                    <div className="mt-4 space-y-5">
                      <div>
                        <h2 className="text-[14.5px] font-semibold text-[#17171d]">
                          Tipo de tarjeta
                        </h2>
                        <p className="mt-0.5 text-[12.5px] text-[#17171d]/55">
                          ¿Cómo ganan sellos tus clientes?
                        </p>

                        <div className="mt-3 space-y-3">
                          {(
                            [
                              {
                                id: "spend" as StampEarnMode,
                                title: "Gasto",
                                desc: "Entrega sellos según el gasto del cliente.",
                              },
                              {
                                id: "visit" as StampEarnMode,
                                title: "Visita",
                                desc: "Entrega sellos en cada visita.",
                              },
                              {
                                id: "event" as StampEarnMode,
                                title: "Evento",
                                desc: "Entrega sellos cuando el cliente realice una compra o acción específica.",
                              },
                            ] as const
                          ).map((mode) => {
                            const selected = draft.stampEarnMode === mode.id;
                            return (
                              <div key={mode.id}>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateDraft("stampEarnMode", mode.id)
                                  }
                                  className="flex cursor-pointer items-start gap-2.5 text-left"
                                >
                                  <RadioDot checked={selected} />
                                  <div>
                                    <div className="text-[13.5px] font-medium text-[#17171d]">
                                      {mode.title}
                                    </div>
                                    <div className="text-[12px] text-[#17171d]/55">
                                      {mode.desc}
                                    </div>
                                  </div>
                                </button>

                                {mode.id === "visit" && selected && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateDraft(
                                        "limitOneVisitPerDay",
                                        !draft.limitOneVisitPerDay,
                                      )
                                    }
                                    className="mt-2 ml-6 flex cursor-pointer items-center gap-2 text-[12.5px] text-[#17171d]/75"
                                  >
                                    <CheckSquare
                                      checked={draft.limitOneVisitPerDay}
                                    />
                                    <span>Limitar a una visita por día.</span>
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="builder-stamp-count"
                            className="block text-[13.5px] font-semibold text-[#17171d]"
                          >
                            Cantidad de sellos
                          </label>
                          <p className="mb-1.5 text-[12px] text-[#17171d]/55">
                            Cantidad para recibir recompensa (Máximo 21)
                          </p>
                          <input
                            id="builder-stamp-count"
                            type="number"
                            min={2}
                            max={21}
                            value={draft.stampCount}
                            onChange={(e) => {
                              const next = Math.max(
                                2,
                                Math.min(21, Number(e.target.value) || 2),
                              );
                              setDraft((prev) => ({
                                ...prev,
                                stampCount: next,
                                stampsOnDownload: Math.min(
                                  prev.stampsOnDownload,
                                  next - 1,
                                ),
                              }));
                            }}
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="builder-stamps-download"
                            className="block text-[13.5px] font-semibold text-[#17171d]"
                          >
                            Sellos al descargar
                          </label>
                          <p className="mb-1.5 text-[12px] text-[#17171d]/55">
                            Sellos de bienvenida al guardar la tarjeta
                          </p>
                          <input
                            id="builder-stamps-download"
                            type="number"
                            min={0}
                            max={Math.max(0, draft.stampCount - 1)}
                            value={draft.stampsOnDownload}
                            onChange={(e) =>
                              updateDraft(
                                "stampsOnDownload",
                                Math.max(
                                  0,
                                  Math.min(
                                    draft.stampCount - 1,
                                    Number(e.target.value) || 0,
                                  ),
                                ),
                              )
                            }
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="builder-stamp-reward"
                          className="block text-[13.5px] font-semibold text-[#17171d]"
                        >
                          Recompensa
                        </label>
                        <p className="mb-1.5 text-[12px] text-[#17171d]/55">
                          Beneficio obtenido al completar todos los sellos
                        </p>
                        <input
                          id="builder-stamp-reward"
                          type="text"
                          value={draft.stampReward}
                          onChange={(e) =>
                            updateDraft("stampReward", e.target.value)
                          }
                          placeholder="Ej. Un café gratis"
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>
                  )}

                  {/* PUNTOS SPECIFIC */}
                  {draft.kind === "puntos" && (
                    <div className="mt-4 space-y-4">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                        <div>
                          <label
                            htmlFor="builder-spend-unit"
                            className="block text-[13px] font-semibold text-[#17171d]"
                          >
                            Por cada ($ MXN)
                          </label>
                          <p className="mb-1.5 text-[11.5px] text-[#17171d]/55">
                            Monto base de compra
                          </p>
                          <input
                            id="builder-spend-unit"
                            type="number"
                            min={1}
                            value={draft.spendPerPoint}
                            onChange={(e) =>
                              updateDraft(
                                "spendPerPoint",
                                Math.max(1, Number(e.target.value) || 1),
                              )
                            }
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="builder-pts-unit"
                            className="block text-[13px] font-semibold text-[#17171d]"
                          >
                            Puntos otorgados
                          </label>
                          <p className="mb-1.5 text-[11.5px] text-[#17171d]/55">
                            Puntos acumulados
                          </p>
                          <input
                            id="builder-pts-unit"
                            type="number"
                            min={1}
                            value={draft.pointsPerUnit}
                            onChange={(e) =>
                              updateDraft(
                                "pointsPerUnit",
                                Math.max(1, Number(e.target.value) || 1),
                              )
                            }
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="builder-pts-download"
                            className="block text-[13px] font-semibold text-[#17171d]"
                          >
                            Puntos al descargar
                          </label>
                          <p className="mb-1.5 text-[11.5px] text-[#17171d]/55">
                            Bono de bienvenida
                          </p>
                          <input
                            id="builder-pts-download"
                            type="number"
                            min={0}
                            value={draft.pointsOnDownload}
                            onChange={(e) =>
                              updateDraft(
                                "pointsOnDownload",
                                Math.max(0, Number(e.target.value) || 0),
                              )
                            }
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="builder-pts-goal"
                            className="block text-[13.5px] font-semibold text-[#17171d]"
                          >
                            Meta de puntos
                          </label>
                          <p className="mb-1.5 text-[12px] text-[#17171d]/55">
                            Puntos necesarios para el primer premio
                          </p>
                          <input
                            id="builder-pts-goal"
                            type="number"
                            min={10}
                            value={draft.pointsGoal}
                            onChange={(e) =>
                              updateDraft(
                                "pointsGoal",
                                Math.max(10, Number(e.target.value) || 100),
                              )
                            }
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="builder-pts-reward"
                            className="block text-[13.5px] font-semibold text-[#17171d]"
                          >
                            Recompensa
                          </label>
                          <p className="mb-1.5 text-[12px] text-[#17171d]/55">
                            Premio al alcanzar la meta
                          </p>
                          <input
                            id="builder-pts-reward"
                            type="text"
                            value={draft.pointsReward}
                            onChange={(e) =>
                              updateDraft("pointsReward", e.target.value)
                            }
                            placeholder="Ej. Un postre de regalo"
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* GENERAL INFORMATION (Shared across all 3 types) */}
                <div className="space-y-4">
                  <p className={SECTION_LABEL_CLASS}>Información general</p>

                  <div>
                    <h3 className="text-[14px] font-semibold text-[#17171d]">
                      Vigencia de la tarjeta
                    </h3>
                    <div className="mt-2.5 space-y-2.5">
                      {(
                        [
                          { id: "unlimited" as ExpiryMode, label: "Ilimitado" },
                          {
                            id: "fixed_date" as ExpiryMode,
                            label: "Término fijo",
                          },
                          {
                            id: "fixed_term" as ExpiryMode,
                            label:
                              "Plazo fijo después de la emisión de la tarjeta",
                          },
                        ] as const
                      ).map((opt) => (
                        <div key={opt.id}>
                          <button
                            type="button"
                            onClick={() => updateDraft("expiryMode", opt.id)}
                            className="flex cursor-pointer items-center gap-2.5 text-[13.5px] font-medium text-[#17171d]"
                          >
                            <RadioDot checked={draft.expiryMode === opt.id} />
                            <span>{opt.label}</span>
                          </button>

                          {opt.id === "fixed_date" &&
                            draft.expiryMode === "fixed_date" && (
                              <div className="mt-2 ml-6 max-w-[220px]">
                                <input
                                  type="date"
                                  value={draft.expiryDate}
                                  onChange={(e) =>
                                    updateDraft("expiryDate", e.target.value)
                                  }
                                  className={INPUT_CLASS}
                                />
                              </div>
                            )}

                          {opt.id === "fixed_term" &&
                            draft.expiryMode === "fixed_term" && (
                              <div className="mt-2 ml-6 flex max-w-[260px] gap-2">
                                <input
                                  type="number"
                                  min={1}
                                  value={draft.expiryTermAmount}
                                  onChange={(e) =>
                                    updateDraft(
                                      "expiryTermAmount",
                                      Math.max(1, Number(e.target.value) || 1),
                                    )
                                  }
                                  className={INPUT_CLASS}
                                />
                                <select
                                  value={draft.expiryTermUnit}
                                  onChange={(e) =>
                                    updateDraft(
                                      "expiryTermUnit",
                                      e.target.value as "days" | "months",
                                    )
                                  }
                                  className={INPUT_CLASS}
                                >
                                  <option value="days">Días</option>
                                  <option value="months">Meses</option>
                                </select>
                              </div>
                            )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-[14px] font-semibold text-[#17171d]">
                      Cantidad de tarjetas
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft("unlimitedCards", !draft.unlimitedCards)
                      }
                      className="mt-2 flex cursor-pointer items-center gap-2.5 text-[13.5px] text-[#17171d]/80"
                    >
                      <CheckSquare checked={draft.unlimitedCards} />
                      <span>Tarjetas ilimitadas</span>
                    </button>

                    {!draft.unlimitedCards && (
                      <div className="mt-2.5 max-w-[200px]">
                        <input
                          type="number"
                          min={1}
                          value={draft.maxCards}
                          onChange={(e) =>
                            updateDraft(
                              "maxCards",
                              Math.max(1, Number(e.target.value) || 1),
                            )
                          }
                          placeholder="Ej. 500"
                          className={INPUT_CLASS}
                        />
                      </div>
                    )}
                  </div>

                  {availableBranches.length > 0 && (
                    <div className="mt-5 border-t border-[#18181f]/8 pt-4">
                      <p className="text-[12.5px] font-medium text-[#17171d]/80">
                        Sucursales participantes
                      </p>
                      <p className="mt-0.5 text-[11.5px] text-[#17171d]/50">
                        Selecciona en qué sucursales se podrá escanear y canjear
                        esta tarjeta.
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {availableBranches.map((branch) => {
                          const isEnabled = branch.enabled !== false;
                          const selected =
                            isEnabled &&
                            (
                              draft.branchIds ??
                              availableBranches
                                .filter((b) => b.enabled !== false)
                                .map((b) => b.id)
                            ).includes(branch.id);
                          return (
                            <button
                              key={branch.id}
                              type="button"
                              disabled={!isEnabled}
                              title={
                                isEnabled
                                  ? `Incluir ${branch.name}`
                                  : "Sucursal no habilitada en Appca Loyalty. Actívala en Sucursales para asignarla."
                              }
                              onClick={() => {
                                if (!isEnabled) return;
                                toggleBranchSelection(branch.id);
                              }}
                              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                                !isEnabled
                                  ? "cursor-not-allowed border-[#18181f]/10 bg-[#f6f4f5] text-[#17171d]/40 opacity-50"
                                  : selected
                                    ? "cursor-pointer border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                                    : "cursor-pointer border-[#18181f]/12 bg-white text-[#17171d]/65 hover:border-[#d94f26]/40"
                              }`}
                            >
                              <CheckSquare checked={selected} />
                              <span>{branch.name}</span>
                              {!isEnabled && (
                                <span className="font-mono text-[10px] uppercase tracking-[0.06em]">
                                  No habilitada
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==============================================================
                STEP 2: DISEÑO (Images, Colors, Barcode Type)
                ============================================================== */}
            {step === 2 && (
              <div className="space-y-6">
                {/* Images */}
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className={SECTION_LABEL_CLASS}>Imágenes</p>
                    {uploadingAsset && (
                      <span className="font-mono text-[11px] text-[#c84b28]">
                        Subiendo imagen...
                      </span>
                    )}
                  </div>
                  {uploadError && (
                    <p
                      role="alert"
                      className="mt-2 rounded-lg border border-[#dc2626]/20 bg-[#fef2f2] px-3 py-2 text-[12px] text-[#b91c1c]"
                    >
                      {uploadError}
                    </p>
                  )}
                  <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                    {/* Logotipo horizontal */}
                    <div>
                      <input
                        ref={logoHorizRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        onChange={(e) =>
                          handleFileRead(
                            e,
                            "logoHorizontal",
                            "logoHorizontalName",
                          )
                        }
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => logoHorizRef.current?.click()}
                        className="flex w-full cursor-pointer items-stretch overflow-hidden rounded-xl border border-[#18181f]/12 bg-white text-left transition-colors hover:border-[#d94f26]"
                      >
                        <span className="flex w-12 shrink-0 items-center justify-center bg-[#d94f26] text-white">
                          <UploadIcon />
                        </span>
                        <span className="p-2.5">
                          <span className="block text-[12.5px] font-semibold text-[#17171d]">
                            Logotipo horizontal
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-snug text-[#17171d]/55">
                            Formato horizontal (PNG/SVG)
                          </span>
                        </span>
                      </button>
                      {draft.logoHorizontalName ? (
                        <div className="mt-1 flex items-center justify-between text-[11px]">
                          <span className="truncate text-[#c84b28]">
                            {draft.logoHorizontalName}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                logoHorizontal: null,
                                logoHorizontalName: null,
                              }))
                            }
                            className="ml-2 shrink-0 cursor-pointer text-[#17171d]/45 hover:text-[#c84b28]"
                          >
                            Quitar
                          </button>
                        </div>
                      ) : (
                        <p className="mt-1 text-[10.5px] text-[#17171d]/42">
                          Se recomienda PNG con fondo transparente.
                        </p>
                      )}
                    </div>

                    {/* Logotipo cuadrado */}
                    <div>
                      <input
                        ref={logoSquareRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        onChange={(e) =>
                          handleFileRead(e, "logoSquare", "logoSquareName")
                        }
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => logoSquareRef.current?.click()}
                        className="flex w-full cursor-pointer items-stretch overflow-hidden rounded-xl border border-[#18181f]/12 bg-white text-left transition-colors hover:border-[#d94f26]"
                      >
                        <span className="flex w-12 shrink-0 items-center justify-center bg-[#d94f26] text-white">
                          <UploadIcon />
                        </span>
                        <span className="p-2.5">
                          <span className="block text-[12.5px] font-semibold text-[#17171d]">
                            Logotipo cuadrado
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-snug text-[#17171d]/55">
                            Ícono en formato cuadrado
                          </span>
                        </span>
                      </button>
                      {draft.logoSquareName ? (
                        <div className="mt-1 flex items-center justify-between text-[11px]">
                          <span className="truncate text-[#c84b28]">
                            {draft.logoSquareName}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                logoSquare: null,
                                logoSquareName: null,
                              }))
                            }
                            className="ml-2 shrink-0 cursor-pointer text-[#17171d]/45 hover:text-[#c84b28]"
                          >
                            Quitar
                          </button>
                        </div>
                      ) : (
                        <p className="mt-1 text-[10.5px] text-[#17171d]/42">
                          Se usa en avisos y vista de detalles.
                        </p>
                      )}
                    </div>

                    {/* Imagen principal */}
                    <div>
                      <input
                        ref={mainImageRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) =>
                          handleFileRead(e, "mainImage", "mainImageName")
                        }
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => mainImageRef.current?.click()}
                        className="flex w-full cursor-pointer items-stretch overflow-hidden rounded-xl border border-[#18181f]/12 bg-white text-left transition-colors hover:border-[#d94f26]"
                      >
                        <span className="flex w-12 shrink-0 items-center justify-center bg-[#d94f26] text-white">
                          <UploadIcon />
                        </span>
                        <span className="p-2.5">
                          <span className="block text-[12.5px] font-semibold text-[#17171d]">
                            Imagen principal
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-snug text-[#17171d]/55">
                            Banner central de la tarjeta
                          </span>
                        </span>
                      </button>
                      {draft.mainImageName ? (
                        <div className="mt-1 flex items-center justify-between text-[11px]">
                          <span className="truncate text-[#c84b28]">
                            {draft.mainImageName}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                mainImage: null,
                                mainImageName: null,
                              }))
                            }
                            className="ml-2 shrink-0 cursor-pointer text-[#17171d]/45 hover:text-[#c84b28]"
                          >
                            Quitar
                          </button>
                        </div>
                      ) : (
                        <p className="mt-1 text-[10.5px] text-[#17171d]/42">
                          PNG o JPG horizontal recomendado.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Colors */}
                <div>
                  <p className={SECTION_LABEL_CLASS}>Colores</p>
                  <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                    {(
                      [
                        {
                          key: "primaryColor" as const,
                          label: "Color principal",
                        },
                        {
                          key: "secondaryColor" as const,
                          label: "Color secundario",
                        },
                        { key: "textColor" as const, label: "Color de texto" },
                      ] as const
                    ).map((item) => (
                      <label
                        key={item.key}
                        className="flex cursor-pointer items-center gap-3 overflow-hidden rounded-xl border border-[#18181f]/12 bg-white pr-3 transition-colors hover:border-[#d94f26]"
                      >
                        <div className="relative h-14 w-14 shrink-0 border-r border-[#18181f]/10">
                          <input
                            type="color"
                            value={draft[item.key]}
                            onChange={(e) =>
                              updateDraft(item.key, e.target.value)
                            }
                            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                          />
                          <div
                            className="h-full w-full"
                            style={{ backgroundColor: draft[item.key] }}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[#17171d]">
                            {item.label}
                          </div>
                          <div className="font-mono text-[11.5px] uppercase text-[#17171d]/55">
                            {draft[item.key]}
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Barcode Type */}
                <div>
                  <p className={SECTION_LABEL_CLASS}>Código de barras</p>
                  <div className="mt-3.5 space-y-2.5">
                    {(
                      [
                        { id: "qr" as const, label: "QR" },
                        { id: "barcode" as const, label: "Barras" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateDraft("barcodeType", opt.id)}
                        className="flex cursor-pointer items-center gap-2.5 text-[13.5px] font-medium text-[#17171d]"
                      >
                        <RadioDot checked={draft.barcodeType === opt.id} />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* ==============================================================
                STEP 3: DETALLES DE LA TARJETA (Matches Image 5)
                ============================================================== */}
            {step === 3 && (
              <div className="space-y-6">
                <div>
                  <p className={SECTION_LABEL_CLASS}>
                    Información en la tarjeta
                  </p>
                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="builder-card-name"
                        className="mb-1.5 block text-[13.5px] font-semibold text-[#17171d]"
                      >
                        Nombre de la tarjeta
                      </label>
                      <input
                        id="builder-card-name"
                        type="text"
                        value={draft.cardName}
                        onChange={(e) =>
                          updateDraft("cardName", e.target.value)
                        }
                        placeholder="Tarjeta de cashback"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="builder-business-name"
                        className="mb-1.5 block text-[13.5px] font-semibold text-[#17171d]"
                      >
                        Nombre del comercio
                      </label>
                      <input
                        id="builder-business-name"
                        type="text"
                        value={draft.businessName}
                        onChange={(e) =>
                          updateDraft("businessName", e.target.value)
                        }
                        placeholder="Ej. Café Central"
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                </div>

                {/* Enlaces */}
                <div>
                  <p className={SECTION_LABEL_CLASS}>Enlaces</p>
                  <p className="mt-2 text-[12.5px] text-[#17171d]/55">
                    Agrega enlaces útiles para tus clientes (menú, Instagram,
                    WhatsApp o reseñas).
                  </p>

                  {draft.links.length > 0 && (
                    <div className="mt-3 space-y-2.5">
                      {draft.links.map((link) => (
                        <div
                          key={link.id}
                          className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.3fr_36px] sm:items-center"
                        >
                          <input
                            type="text"
                            value={link.label}
                            onChange={(e) =>
                              updateDraft(
                                "links",
                                draft.links.map((l) =>
                                  l.id === link.id
                                    ? { ...l, label: e.target.value }
                                    : l,
                                ),
                              )
                            }
                            placeholder="Ej. Ver menú"
                            className={INPUT_CLASS}
                          />
                          <input
                            type="url"
                            value={link.url}
                            onChange={(e) =>
                              updateDraft(
                                "links",
                                draft.links.map((l) =>
                                  l.id === link.id
                                    ? { ...l, url: e.target.value }
                                    : l,
                                ),
                              )
                            }
                            placeholder="https://cafecentral.mx"
                            className={INPUT_CLASS}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft(
                                "links",
                                draft.links.filter((l) => l.id !== link.id),
                              )
                            }
                            aria-label="Eliminar enlace"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#c84b28]/80 hover:bg-[#fef2ed] hover:text-[#c84b28]"
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      updateDraft("links", [
                        ...draft.links,
                        { id: `link-${Date.now()}`, label: "", url: "" },
                      ])
                    }
                    className="mt-3 w-full cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2.5 text-[13.5px] font-medium text-white shadow-[0_2px_8px_rgba(217,79,38,0.2)] transition-colors hover:bg-[#c84b28] sm:w-auto sm:min-w-[260px]"
                  >
                    + Agregar enlace
                  </button>
                </div>

                {/* Secciones adicionales */}
                <div>
                  <p className={SECTION_LABEL_CLASS}>Secciones adicionales</p>
                  <p className="mt-2 text-[12.5px] text-[#17171d]/55">
                    Agrega información adicional como horarios, dirección o
                    beneficios extra.
                  </p>

                  {draft.extraSections.length > 0 && (
                    <div className="mt-3 space-y-2.5">
                      {draft.extraSections.map((sec) => (
                        <div
                          key={sec.id}
                          className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr_36px] sm:items-center"
                        >
                          <input
                            type="text"
                            value={sec.title}
                            onChange={(e) =>
                              updateDraft(
                                "extraSections",
                                draft.extraSections.map((s) =>
                                  s.id === sec.id
                                    ? { ...s, title: e.target.value }
                                    : s,
                                ),
                              )
                            }
                            placeholder="Ej. Horario"
                            className={INPUT_CLASS}
                          />
                          <input
                            type="text"
                            value={sec.content}
                            onChange={(e) =>
                              updateDraft(
                                "extraSections",
                                draft.extraSections.map((s) =>
                                  s.id === sec.id
                                    ? { ...s, content: e.target.value }
                                    : s,
                                ),
                              )
                            }
                            placeholder="Lun a Dom · 8:00 a 21:00"
                            className={INPUT_CLASS}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft(
                                "extraSections",
                                draft.extraSections.filter(
                                  (s) => s.id !== sec.id,
                                ),
                              )
                            }
                            aria-label="Eliminar sección"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#c84b28]/80 hover:bg-[#fef2ed] hover:text-[#c84b28]"
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      updateDraft("extraSections", [
                        ...draft.extraSections,
                        { id: `sec-${Date.now()}`, title: "", content: "" },
                      ])
                    }
                    className="mt-3 w-full cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2.5 text-[13.5px] font-medium text-white shadow-[0_2px_8px_rgba(217,79,38,0.2)] transition-colors hover:bg-[#c84b28] sm:w-auto sm:min-w-[260px]"
                  >
                    + Agregar sección
                  </button>
                </div>

                {/* Términos y condiciones */}
                <div>
                  <div className="flex items-center justify-between border-b border-[#18181f]/8 pb-2">
                    <label
                      htmlFor="builder-terms"
                      className="text-[12px] font-medium text-[#17171d]/60"
                    >
                      Términos y condiciones
                    </label>
                    <button
                      type="button"
                      onClick={() => updateDraft("terms", buildAutoTerms(draft))}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium text-[#c84b28] transition-colors hover:bg-[#fef2ed]"
                    >
                      <span aria-hidden="true">✦</span>
                      <span>Autogenerar</span>
                    </button>
                  </div>
                  <textarea
                    id="builder-terms"
                    rows={4}
                    value={draft.terms}
                    onChange={(e) => updateDraft("terms", e.target.value)}
                    placeholder="Escribe los términos de uso o pulsa Autogenerar..."
                    className={`${INPUT_CLASS} mt-3 resize-y`}
                  />
                </div>
              </div>
            )}

            {/* ==============================================================
                STEP 4: NOTIFICACIONES (Matches Image 6)
                ============================================================== */}
            {step === 4 && (
              <div className="space-y-6">
                <div>
                  <p className={SECTION_LABEL_CLASS}>
                    Notificaciones automáticas
                  </p>
                  <p className="mt-2 text-[12.5px] text-[#17171d]/55">
                    Envía notificaciones automáticamente a tus clientes directo
                    a su Wallet.
                  </p>

                  <div className="mt-4 space-y-5">
                    {/* Cumpleaños */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft("notifications", {
                            ...draft.notifications,
                            birthdayEnabled:
                              !draft.notifications.birthdayEnabled,
                          })
                        }
                        className="flex cursor-pointer items-center gap-2.5 text-[14px] font-semibold text-[#17171d]"
                      >
                        <CheckSquare
                          checked={draft.notifications.birthdayEnabled}
                        />
                        <span>Cumpleaños</span>
                      </button>
                      {draft.notifications.birthdayEnabled && (
                        <div className="ml-6 space-y-2.5">
                          <div className="max-w-[180px]">
                            <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                              Días antes del cumpleaños
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={30}
                              value={draft.notifications.birthdayDaysBefore}
                              onChange={(e) =>
                                updateDraft("notifications", {
                                  ...draft.notifications,
                                  birthdayDaysBefore:
                                    Number(e.target.value) || 0,
                                })
                              }
                              className={INPUT_CLASS}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                              Mensaje
                            </label>
                            <input
                              type="text"
                              value={draft.notifications.birthdayMessage}
                              onChange={(e) =>
                                updateDraft("notifications", {
                                  ...draft.notifications,
                                  birthdayMessage: e.target.value,
                                })
                              }
                              className={INPUT_CLASS}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Recordatorio de última visita */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft("notifications", {
                            ...draft.notifications,
                            inactivityEnabled:
                              !draft.notifications.inactivityEnabled,
                          })
                        }
                        className="flex cursor-pointer items-center gap-2.5 text-[14px] font-semibold text-[#17171d]"
                      >
                        <CheckSquare
                          checked={draft.notifications.inactivityEnabled}
                        />
                        <span>Recordatorio de última visita</span>
                      </button>
                      {draft.notifications.inactivityEnabled && (
                        <div className="ml-6 space-y-2.5">
                          <div className="max-w-[180px]">
                            <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                              Días desde la última visita
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={180}
                              value={draft.notifications.inactivityDays}
                              onChange={(e) =>
                                updateDraft("notifications", {
                                  ...draft.notifications,
                                  inactivityDays: Math.max(
                                    1,
                                    Number(e.target.value) || 1,
                                  ),
                                })
                              }
                              className={INPUT_CLASS}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                              Mensaje
                            </label>
                            <input
                              type="text"
                              value={draft.notifications.inactivityMessage}
                              onChange={(e) =>
                                updateDraft("notifications", {
                                  ...draft.notifications,
                                  inactivityMessage: e.target.value,
                                })
                              }
                              className={INPUT_CLASS}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Vencimiento de tarjeta */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft("notifications", {
                            ...draft.notifications,
                            expiryEnabled: !draft.notifications.expiryEnabled,
                          })
                        }
                        className="flex cursor-pointer items-center gap-2.5 text-[14px] font-semibold text-[#17171d]"
                      >
                        <CheckSquare
                          checked={draft.notifications.expiryEnabled}
                        />
                        <span>Vencimiento de tarjeta</span>
                      </button>
                      {draft.notifications.expiryEnabled && (
                        <div className="ml-6">
                          <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                            Mensaje
                          </label>
                          <input
                            type="text"
                            value={draft.notifications.expiryMessage}
                            onChange={(e) =>
                              updateDraft("notifications", {
                                ...draft.notifications,
                                expiryMessage: e.target.value,
                              })
                            }
                            className={INPUT_CLASS}
                          />
                        </div>
                      )}
                    </div>

                    {/* Al comprar */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft("notifications", {
                            ...draft.notifications,
                            purchaseEnabled:
                              !draft.notifications.purchaseEnabled,
                          })
                        }
                        className="flex cursor-pointer items-center gap-2.5 text-[14px] font-semibold text-[#17171d]"
                      >
                        <CheckSquare
                          checked={draft.notifications.purchaseEnabled}
                        />
                        <span>Al comprar</span>
                      </button>
                      {draft.notifications.purchaseEnabled && (
                        <div className="ml-6">
                          <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                            Mensaje
                          </label>
                          <input
                            type="text"
                            value={draft.notifications.purchaseMessage}
                            onChange={(e) =>
                              updateDraft("notifications", {
                                ...draft.notifications,
                                purchaseMessage: e.target.value,
                              })
                            }
                            className={INPUT_CLASS}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Notificaciones geolocalizadas */}
                <div>
                  <p className={SECTION_LABEL_CLASS}>
                    Notificaciones geolocalizadas
                  </p>
                  <p className="mt-2 text-[12.5px] text-[#17171d]/55">
                    Envía un aviso cuando el cliente pase cerca de tu negocio.
                  </p>

                  <button
                    type="button"
                    onClick={() =>
                      updateDraft("notifications", {
                        ...draft.notifications,
                        geoEnabled: !draft.notifications.geoEnabled,
                      })
                    }
                    className="mt-3 flex cursor-pointer items-center gap-2.5 text-[14px] font-semibold text-[#17171d]"
                  >
                    <CheckSquare checked={draft.notifications.geoEnabled} />
                    <span>Activar notificaciones geolocalizadas</span>
                  </button>

                  {draft.notifications.geoEnabled && (
                    <div className="mt-3 ml-6 grid grid-cols-1 gap-3 sm:grid-cols-[150px_1fr]">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                          Radio (metros)
                        </label>
                        <input
                          type="number"
                          min={50}
                          max={2000}
                          step={50}
                          value={draft.notifications.geoRadiusMeters}
                          onChange={(e) =>
                            updateDraft("notifications", {
                              ...draft.notifications,
                              geoRadiusMeters: Math.max(
                                50,
                                Number(e.target.value) || 300,
                              ),
                            })
                          }
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#17171d]/55">
                          Mensaje al acercarse
                        </label>
                        <input
                          type="text"
                          value={draft.notifications.geoMessage}
                          onChange={(e) =>
                            updateDraft("notifications", {
                              ...draft.notifications,
                              geoMessage: e.target.value,
                            })
                          }
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Wizard Navigation Bar */}
          <div className="mt-8 flex items-center justify-between border-t border-[#18181f]/8 pt-5">
            <button
              type="button"
              onClick={() => {
                if (step === 1) {
                  if (isEditingExisting) onCancel();
                  else setPhase("select_type");
                } else {
                  setStep((s) => (s - 1) as EditorStep);
                }
              }}
              className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2 text-[13.5px] font-medium text-[#17171d] transition-colors hover:border-[#18181f]/35"
            >
              Anterior
            </button>

            {step < 4 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s + 1) as EditorStep)}
                className="cursor-pointer rounded-[8px] bg-[#17171d] px-5 py-2 text-[13.5px] font-medium text-white transition-colors hover:bg-[#d94f26]"
              >
                Siguiente
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => onSave(draft)}
                className="cursor-pointer rounded-[8px] bg-[#d94f26] px-6 py-2 text-[13.5px] font-medium text-white shadow-[0_3px_12px_rgba(217,79,38,0.28)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? "Guardando..." : "Guardar"}
              </button>
            )}
          </div>
        </div>

        {/* RIGHT: Live iPhone Preview (auto switches to back details on Step 3) */}
        <div className="flex flex-col items-center justify-start bg-[#fcf9fa] p-6 sm:p-8">
          <div className="lg:sticky lg:top-24">
            <DashboardCardPreview
              draft={draft}
              viewMode={step === 3 ? "back" : "front"}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
