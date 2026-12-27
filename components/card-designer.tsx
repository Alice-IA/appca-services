"use client";

import Link from "next/link";
import { useRef, useState, type ChangeEvent } from "react";
import { getDashboardLoginHref } from "@/lib/config/public-urls";

export type ProgramType = "visitas" | "puntos" | "cashback";
type LogoStyle = "none" | "circle" | "square" | "seal";
type StripStyle = "pattern" | "solid" | "gradient" | "photo";
type DesignAccordion = "color" | "logo" | "stamp" | "strip" | null;

interface BusinessPreset {
  id: string;
  label: string;
  icon: string;
  defaultColor: string;
  defaultStamp: string;
  patternIcons: [string, string, string];
  defaultVisitsReward: string;
  defaultPointsReward: string;
  recommendedProgram: ProgramType;
}

const BUSINESS_PRESETS: BusinessPreset[] = [
  {
    id: "cafeteria",
    label: "Cafetería",
    icon: "☕",
    defaultColor: "#C84B28",
    defaultStamp: "☕",
    patternIcons: ["☕", "🥐", "🍪"],
    defaultVisitsReward: "Un café gratis",
    defaultPointsReward: "Un desayuno gratis",
    recommendedProgram: "visitas",
  },
  {
    id: "restaurante",
    label: "Restaurante / Taquería",
    icon: "🌮",
    defaultColor: "#B91C1C",
    defaultStamp: "🌮",
    patternIcons: ["🌮", "🍋", "🌶️"],
    defaultVisitsReward: "Un platillo o entrada gratis",
    defaultPointsReward: "Consumo de $150 MXN gratis",
    recommendedProgram: "puntos",
  },
  {
    id: "panaderia",
    label: "Panadería / Pastelería",
    icon: "🥐",
    defaultColor: "#7A4A2A",
    defaultStamp: "🥐",
    patternIcons: ["🥐", "🧁", "🥖"],
    defaultVisitsReward: "Un pan dulce gratis",
    defaultPointsReward: "Una caja de 6 piezas gratis",
    recommendedProgram: "visitas",
  },
  {
    id: "bar",
    label: "Bar / Cervecería",
    icon: "🍺",
    defaultColor: "#1C1C1E",
    defaultStamp: "🍺",
    patternIcons: ["🍺", "🍻", "🥨"],
    defaultVisitsReward: "Una cerveza artesanal gratis",
    defaultPointsReward: "Una ronda de botanas gratis",
    recommendedProgram: "puntos",
  },
  {
    id: "heladeria",
    label: "Heladería / Postres",
    icon: "🍦",
    defaultColor: "#C2410C",
    defaultStamp: "🍦",
    patternIcons: ["🍦", "🍧", "🍓"],
    defaultVisitsReward: "Un helado sencillo gratis",
    defaultPointsReward: "Un litro de helado gratis",
    recommendedProgram: "visitas",
  },
  {
    id: "barberia",
    label: "Barbería / Peluquería",
    icon: "💈",
    defaultColor: "#17171D",
    defaultStamp: "✂️",
    patternIcons: ["✂️", "💈", "🪒"],
    defaultVisitsReward: "Un corte gratis",
    defaultPointsReward: "Kit de cuidado para barba",
    recommendedProgram: "visitas",
  },
  {
    id: "estetica",
    label: "Estética / Uñas",
    icon: "💅",
    defaultColor: "#9D174D",
    defaultStamp: "💅",
    patternIcons: ["💅", "✨", "🌸"],
    defaultVisitsReward: "Manicure o retoque gratis",
    defaultPointsReward: "Servicio spa gratis",
    recommendedProgram: "cashback",
  },
  {
    id: "gimnasio",
    label: "Gimnasio / Estudio",
    icon: "💪",
    defaultColor: "#0F766E",
    defaultStamp: "💪",
    patternIcons: ["💪", "🧘", "⚡"],
    defaultVisitsReward: "Una clase o pase invitado",
    defaultPointsReward: "Un mes con 20 % de descuento",
    recommendedProgram: "visitas",
  },
  {
    id: "tienda",
    label: "Tienda / Boutique",
    icon: "🛍️",
    defaultColor: "#1E3A8A",
    defaultStamp: "🛍️",
    patternIcons: ["🛍️", "✨", "🏷️"],
    defaultVisitsReward: "$100 MXN en tu siguiente compra",
    defaultPointsReward: "$250 MXN en mercancía",
    recommendedProgram: "cashback",
  },
  {
    id: "autolavado",
    label: "Autolavado",
    icon: "🚗",
    defaultColor: "#0369A1",
    defaultStamp: "🧽",
    patternIcons: ["🚗", "🧽", "💧"],
    defaultVisitsReward: "Un lavado completo gratis",
    defaultPointsReward: "Encerado express gratis",
    recommendedProgram: "visitas",
  },
  {
    id: "otro",
    label: "Otro negocio",
    icon: "⭐",
    defaultColor: "#C84B28",
    defaultStamp: "⭐",
    patternIcons: ["⭐", "🎁", "✨"],
    defaultVisitsReward: "Un regalo sorpresa",
    defaultPointsReward: "Un beneficio especial",
    recommendedProgram: "visitas",
  },
];

const COLOR_SWATCHES = [
  "#C84B28",
  "#17171D",
  "#7A4A2A",
  "#B91C1C",
  "#B45309",
  "#0F766E",
  "#15803D",
  "#1E3A8A",
  "#0369A1",
  "#6D4AA8",
];

const STAMP_EMOJIS = [
  "☕",
  "🌮",
  "🍔",
  "🍕",
  "🥐",
  "🧁",
  "🍦",
  "🍺",
  "🍷",
  "🥗",
  "✂️",
  "💈",
  "💅",
  "💆",
  "💪",
  "🧘",
  "🛍️",
  "👟",
  "🚗",
  "🧽",
  "🐾",
  "🌸",
  "⭐",
  "🎁",
];

const GOALS = [
  { id: "frecuencia", label: "Que vuelvan más seguido" },
  { id: "ticket", label: "Que gasten más en cada visita" },
  { id: "resenas", label: "Conseguir más reseñas en Google" },
  { id: "recuperar", label: "Recuperar clientes que dejaron de venir" },
  { id: "referidos", label: "Que me recomienden con sus amigos" },
];

const STEP_LABELS = [
  { step: 1, label: "1. Negocio" },
  { step: 2, label: "2. Diseño" },
  { step: 3, label: "3. Programa" },
  { step: 4, label: "4. Premio" },
  { step: 5, label: "5. Listo" },
] as const;

function getInitials(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return "PC";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function isLightHex(hex: string): boolean {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return luma > 180;
}

function CardQrSvg() {
  // Deterministic crisp QR-style matrix for static marketing preview
  const pattern = [
    "11111110101001111111",
    "10000010010101000001",
    "10111010110001011101",
    "10111010001101011101",
    "10111010101001011101",
    "10000010110101000001",
    "11111110101011111111",
    "00000000110100000000",
    "10110111001011010110",
    "01001000110100101001",
    "11011011011011011010",
    "00100100100100100101",
    "10111011010110111010",
    "00000000101000100101",
    "11111110110110110110",
    "10000010010001001001",
    "10111010101110110110",
    "10111010010010101011",
    "10000010101100010100",
    "11111110110011011011",
  ];
  return (
    <svg
      viewBox="0 0 20 20"
      className="h-[68px] w-[68px] text-[#17171d]"
      aria-hidden="true"
    >
      {pattern.map((row, y) =>
        row
          .split("")
          .map((bit, x) =>
            bit === "1" ? (
              <rect
                key={`${x}-${y}`}
                x={x}
                y={y}
                width={1}
                height={1}
                fill="currentColor"
              />
            ) : null,
          ),
      )}
    </svg>
  );
}

export interface CardDesignerProps {
  selectedProgram?: ProgramType;
  onProgramChange?: (program: ProgramType) => void;
}

export function CardDesigner({
  selectedProgram,
  onProgramChange,
}: CardDesignerProps) {
  const [step, setStep] = useState<number>(1);
  const [presetId, setPresetId] = useState<string>("cafeteria");
  const [businessName, setBusinessName] = useState<string>("Café Central");
  const [cardColor, setCardColor] = useState<string>("#C84B28");
  const [logoStyle, setLogoStyle] = useState<LogoStyle>("circle");
  const [logoImage, setLogoImage] = useState<string | null>(null);
  const [stampIcon, setStampIcon] = useState<string>("☕");
  const [stripStyle, setStripStyle] = useState<StripStyle>("pattern");
  const [stripPhoto, setStripPhoto] = useState<string | null>(null);
  const [openAccordion, setOpenAccordion] = useState<DesignAccordion>("color");

  const [internalProgram, setInternalProgram] =
    useState<ProgramType>("visitas");
  const program = selectedProgram ?? internalProgram;

  const setProgram = (next: ProgramType) => {
    setInternalProgram(next);
    onProgramChange?.(next);
  };

  const [visitsTotal, setVisitsTotal] = useState<number>(8);
  const [filledStamps, setFilledStamps] = useState<number>(3);
  const [visitsReward, setVisitsReward] = useState<string>("Un café gratis");
  const [pointsReward, setPointsReward] = useState<string>(
    "Un desayuno gratis",
  );
  const [pointsGoal, setPointsGoal] = useState<number>(500);
  const [cashbackPercent, setCashbackPercent] = useState<number>(5);
  const [goalId, setGoalId] = useState<string>("frecuencia");

  const logoInputRef = useRef<HTMLInputElement>(null);
  const stripInputRef = useRef<HTMLInputElement>(null);

  const activePreset =
    BUSINESS_PRESETS.find((p) => p.id === presetId) ?? BUSINESS_PRESETS[0];

  const handleSelectPreset = (preset: BusinessPreset) => {
    setPresetId(preset.id);
    setCardColor(preset.defaultColor);
    setStampIcon(preset.defaultStamp);
    setVisitsReward(preset.defaultVisitsReward);
    setPointsReward(preset.defaultPointsReward);
    setProgram(preset.recommendedProgram);
    setStep(2);
  };

  const handleImageUpload = (
    e: ChangeEvent<HTMLInputElement>,
    setter: (val: string | null) => void,
    after?: () => void,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setter(reader.result);
        after?.();
      }
    };
    reader.readAsDataURL(file);
  };

  const handleReset = () => {
    setStep(1);
    setPresetId("cafeteria");
    setBusinessName("Café Central");
    setCardColor("#C84B28");
    setLogoStyle("circle");
    setLogoImage(null);
    setStampIcon("☕");
    setStripStyle("pattern");
    setStripPhoto(null);
    setProgram("visitas");
    setVisitsTotal(8);
    setFilledStamps(3);
    setVisitsReward("Un café gratis");
    setPointsReward("Un desayuno gratis");
    setPointsGoal(500);
    setCashbackPercent(5);
    setGoalId("frecuencia");
  };

  const displayName = businessName.trim() || "Tu negocio";
  const initials = getInitials(displayName);
  const lightCard = isLightHex(cardColor);
  const cardTextClass = lightCard ? "text-[#17171d]" : "text-white";
  const cardMutedTextClass = lightCard ? "text-[#17171d]/65" : "text-white/75";
  const safeFilled = Math.min(filledStamps, visitsTotal - 1);

  const currentPoints = Math.min(320, pointsGoal - 80);
  const remainingPoints = Math.max(0, pointsGoal - currentPoints);
  const pointsPct = Math.round((currentPoints / pointsGoal) * 100);

  const pushMessage =
    program === "visitas"
      ? `¡Nuevo sello! Ya tienes ${safeFilled} de ${visitsTotal} visitas.`
      : program === "puntos"
        ? `¡+40 puntos! Ya acumulas ${currentPoints} puntos.`
        : `Ganaste $30 MXN. Ya tienes $145 MXN de saldo.`;

  const gridColsClass =
    visitsTotal === 6
      ? "grid-cols-3"
      : visitsTotal === 8
        ? "grid-cols-4"
        : visitsTotal === 10
          ? "grid-cols-5"
          : "grid-cols-6";

  const activeGoalLabel =
    GOALS.find((g) => g.id === goalId)?.label ?? GOALS[0].label;

  return (
    <div
      id="disena-tu-tarjeta"
      className="scroll-mt-24 rounded-3xl border border-[#18181f]/10 bg-white/80 p-5 backdrop-blur-md shadow-[0_18px_50px_rgba(24,24,31,0.05)] sm:p-8 lg:p-10"
    >
      {/* Designer Header */}
      <div className="mb-8 flex flex-col justify-between gap-4 border-b border-[#18181f]/8 pb-6 lg:flex-row lg:items-end">
        <div className="max-w-md">
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
            {"// DISEÑA TU TARJETA"}
          </p>
          <h3 className="mt-2 text-[26px] font-medium leading-[1.15] tracking-[-0.025em] text-[#17171d] sm:text-[32px]">
            Personaliza tu tarjeta en minutos.
          </h3>
          <p className="mt-2 text-[14.5px] leading-relaxed text-[#17171d]/65">
            Elige el giro de tu negocio, colores, sellos y recompensa. Mira en
            tiempo real cómo la verán tus clientes en su Wallet.
          </p>
        </div>

        {/* Quick clickable step navigation */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:flex-nowrap">
          {STEP_LABELS.map((item) => {
            const active = step === item.step;
            const completed = step > item.step;
            return (
              <button
                key={item.step}
                type="button"
                onClick={() => setStep(item.step)}
                className={`cursor-pointer rounded-[6px] border px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-[0.06em] transition-all duration-150 ${
                  active
                    ? "border-[#d94f26] bg-[#d94f26] font-semibold text-white"
                    : completed
                      ? "border-[#d94f26]/30 bg-[#fef2ed] text-[#c84b28] hover:border-[#d94f26]"
                      : "border-[#18181f]/12 bg-white text-[#17171d]/55 hover:border-[#18181f]/30 hover:text-[#17171d]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2-Column Interactive Studio: Sticky Live Preview + Guided Wizard */}
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(310px,390px)_1fr] lg:gap-10">
        {/* LEFT COLUMN: Live Wallet Pass + Lock-Screen Push Notification */}
        <div className="lg:sticky lg:top-8">
          <div className="rounded-2xl border border-[#18181f]/8 bg-[#fbf4f6] p-5 sm:p-6">
            <div className="mb-3.5 flex items-center justify-between">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#17171d]/48">
                VISTA PREVIA · APPLE &amp; GOOGLE WALLET
              </span>
              {program === "visitas" && (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setFilledStamps((prev) => Math.max(0, prev - 1))
                    }
                    aria-label="Quitar sello de prueba"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-[#18181f]/14 bg-white text-xs font-semibold text-[#17171d] transition-colors hover:border-[#d94f26] hover:text-[#d94f26]"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setFilledStamps((prev) =>
                        Math.min(visitsTotal - 1, prev + 1),
                      )
                    }
                    aria-label="Sumar sello de prueba"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-[#18181f]/14 bg-white text-xs font-semibold text-[#17171d] transition-colors hover:border-[#d94f26] hover:text-[#d94f26]"
                  >
                    +
                  </button>
                </div>
              )}
            </div>

            {/* Simulated iOS/Android Push Notification */}
            <div className="mb-4 flex items-start gap-3 rounded-2xl border border-[#18181f]/8 bg-white/92 p-3 shadow-[0_6px_18px_rgba(24,24,31,0.06)] backdrop-blur-sm">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[17px] shadow-inner"
                style={{ backgroundColor: cardColor }}
              >
                <span aria-hidden="true">{activePreset.icon}</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-[12.5px] font-semibold text-[#17171d]">
                    {displayName}
                  </p>
                  <span className="shrink-0 text-[10.5px] text-[#17171d]/45">
                    ahora
                  </span>
                </div>
                <p className="mt-0.5 text-[12px] leading-snug text-[#17171d]/75">
                  {pushMessage}
                </p>
              </div>
            </div>

            {/* Live Wallet Digital Pass */}
            <div
              className={`relative overflow-hidden rounded-[22px] shadow-[0_20px_40px_-12px_rgba(23,23,29,0.28)] transition-colors duration-300 ${cardTextClass}`}
              style={{ backgroundColor: cardColor }}
            >
              {/* Subtle top sheen */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-white/14 to-transparent"
              />

              {/* Pass Header */}
              <div className="relative flex items-center justify-between gap-3 px-4 pt-4 pb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {logoImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={logoImage}
                      alt={displayName}
                      className="h-9 w-9 shrink-0 rounded-full border border-white/30 bg-white object-cover"
                    />
                  ) : logoStyle !== "none" ? (
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center font-mono text-[12px] font-bold tracking-tight ${
                        logoStyle === "circle"
                          ? "rounded-full border border-current/35 bg-white/14"
                          : logoStyle === "square"
                            ? "rounded-[8px] border border-current/35 bg-white/14"
                            : "rounded-full border-2 border-dashed border-current/55 bg-white/10"
                      }`}
                    >
                      {initials}
                    </span>
                  ) : null}
                  <p className="truncate text-[15px] font-semibold tracking-[-0.01em]">
                    {displayName}
                  </p>
                </div>

                <div className="shrink-0 text-right">
                  <p
                    className={`font-mono text-[9px] uppercase tracking-[0.12em] ${cardMutedTextClass}`}
                  >
                    {program === "visitas"
                      ? "VISITAS"
                      : program === "puntos"
                        ? "PUNTOS"
                        : "SALDO"}
                  </p>
                  <p className="text-[16px] font-semibold leading-tight">
                    {program === "visitas"
                      ? `${safeFilled}/${visitsTotal}`
                      : program === "puntos"
                        ? `${currentPoints}`
                        : "$145"}
                  </p>
                </div>
              </div>

              {/* Pass Middle Strip */}
              <div className="relative mx-3 overflow-hidden rounded-[14px] border border-white/15 bg-black/15 px-3.5 py-4">
                {/* Strip Background Layer */}
                {stripStyle === "photo" && stripPhoto ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={stripPhoto}
                      alt=""
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-black/30"
                    />
                  </>
                ) : stripStyle === "pattern" ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 grid grid-cols-6 gap-2 overflow-hidden p-1 opacity-[0.14] text-[15px] select-none"
                  >
                    {Array.from({ length: 18 }).map((_, idx) => (
                      <span
                        key={idx}
                        className="flex items-center justify-center -rotate-12"
                      >
                        {activePreset.patternIcons[idx % 3]}
                      </span>
                    ))}
                  </div>
                ) : stripStyle === "gradient" ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0"
                    style={{
                      backgroundImage:
                        "linear-gradient(135deg, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0) 52%, rgba(0,0,0,0.18) 100%), radial-gradient(rgba(255,255,255,0.16) 1px, transparent 1px)",
                      backgroundSize: "100% 100%, 14px 14px",
                    }}
                  />
                ) : null}

                {/* Strip Foreground Mechanics */}
                <div className="relative z-10">
                  {program === "visitas" ? (
                    <div className={`grid ${gridColsClass} gap-2`}>
                      {Array.from({ length: visitsTotal }).map((_, idx) => {
                        const isLast = idx === visitsTotal - 1;
                        const isFilled = idx < safeFilled;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              if (!isLast) {
                                setFilledStamps(idx + 1 === safeFilled ? idx : idx + 1);
                              }
                            }}
                            title={
                              isLast
                                ? visitsReward
                                : `Sello ${idx + 1}`
                            }
                            className={`flex aspect-square cursor-pointer items-center justify-center rounded-full border text-[15px] transition-all duration-150 ${
                              isFilled
                                ? "border-white/90 bg-white text-[#17171d] shadow-sm scale-100"
                                : isLast
                                  ? "border-dashed border-white/70 bg-white/14"
                                  : "border-white/30 bg-white/10 opacity-55 hover:opacity-85"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={isFilled ? "" : "opacity-80"}
                            >
                              {isLast ? "🎁" : stampIcon}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : program === "puntos" ? (
                    <div className="py-2">
                      <div className="flex items-center justify-between text-[18px]">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-[#17171d] shadow-sm">
                          {stampIcon}
                        </span>
                        <div className="mx-3 flex-1">
                          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/22">
                            <div
                              className="h-full rounded-full bg-white transition-all duration-300"
                              style={{ width: `${pointsPct}%` }}
                            />
                          </div>
                          <p className="mt-1.5 text-center font-mono text-[10px] tracking-[0.06em] text-white/90">
                            {currentPoints} / {pointsGoal} PTS
                          </p>
                        </div>
                        <span className="flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-white/75 bg-white/15">
                          🎁
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="py-2">
                      <div className="flex items-center justify-between text-[18px]">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-[#17171d] shadow-sm">
                          {stampIcon}
                        </span>
                        <div className="mx-3 flex-1">
                          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/22">
                            <div
                              className="h-full rounded-full bg-white transition-all duration-300"
                              style={{ width: "68%" }}
                            />
                          </div>
                          <p className="mt-1.5 text-center font-mono text-[10px] tracking-[0.06em] text-white/90">
                            {cashbackPercent}% DE CASHBACK ACTIVO
                          </p>
                        </div>
                        <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/50 bg-white/15">
                          💰
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Pass Bottom Fields */}
              <div className="relative grid grid-cols-[1fr_auto] gap-3 px-4 pt-3.5 pb-3">
                <div className="min-w-0">
                  <p
                    className={`font-mono text-[9px] uppercase tracking-[0.12em] ${cardMutedTextClass}`}
                  >
                    {program === "visitas"
                      ? "PREMIO"
                      : program === "puntos"
                        ? `TE FALTAN ${remainingPoints} PTS PARA`
                        : "YA PUEDES USARLO"}
                  </p>
                  <p className="mt-0.5 truncate text-[13px] font-medium">
                    {program === "visitas"
                      ? visitsReward || "Tu premio"
                      : program === "puntos"
                        ? pointsReward || "Tu primer premio"
                        : `${cashbackPercent} % de cada compra`}
                  </p>
                </div>
                <div className="text-right">
                  <p
                    className={`font-mono text-[9px] uppercase tracking-[0.12em] ${cardMutedTextClass}`}
                  >
                    CLIENTE
                  </p>
                  <p className="mt-0.5 text-[13px] font-medium">Maya</p>
                </div>
              </div>

              {/* QR Block */}
              <div className="relative flex flex-col items-center px-4 pt-1 pb-4">
                <div className="rounded-xl bg-white p-2.5 shadow-sm">
                  <CardQrSvg />
                </div>
                <p
                  className={`mt-2 font-mono text-[9px] uppercase tracking-[0.14em] ${cardMutedTextClass}`}
                >
                  ENSÉÑALA EN CAJA
                </p>
              </div>
            </div>

            <p className="mt-3 text-center text-[11.5px] text-[#17171d]/50">
              Ejemplo interactivo · La real lleva tu logo y QR único
            </p>
          </div>
        </div>

        {/* RIGHT COLUMN: 5-Step Guided Wizard */}
        <div className="flex flex-col justify-between">
          {/* Progress bar */}
          <div className="mb-6">
            <div className="flex items-center justify-between text-[12px] text-[#17171d]/55">
              <span className="font-mono uppercase tracking-[0.1em] text-[#c84b28]">
                Paso {step} de 5
              </span>
              <button
                type="button"
                onClick={handleReset}
                className="cursor-pointer font-medium text-[#17171d]/50 transition-colors hover:text-[#c84b28]"
              >
                Reiniciar diseño
              </button>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#18181f]/8">
              <div
                className="h-full rounded-full bg-[#d94f26] transition-all duration-300"
                style={{ width: `${(step / 5) * 100}%` }}
              />
            </div>
          </div>

          {/* STEP 1: Business Type */}
          {step === 1 && (
            <div>
              <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                ¿Qué tipo de negocio tienes?
              </h4>
              <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                Al elegir tu giro precargamos color, sellos y recompensa sugerida
                (luego puedes cambiarlo todo).
              </p>

              <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {BUSINESS_PRESETS.map((preset) => {
                  const isSelected = preset.id === presetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset)}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-3 text-left text-[13.5px] font-medium transition-all duration-150 ${
                        isSelected
                          ? "border-[#d94f26] bg-[#fef2ed] text-[#17171d] ring-1 ring-[#d94f26]"
                          : "border-[#18181f]/12 bg-white text-[#17171d]/85 hover:border-[#d94f26]/60 hover:bg-[#fffaf8]"
                      }`}
                    >
                      <span className="text-[18px]" aria-hidden="true">
                        {preset.icon}
                      </span>
                      <span className="leading-tight">{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 2: Name & Visual Customization (4 Accordions matching Tornaclub) */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                  ¿Cómo se llama tu negocio?
                </h4>
                <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                  Personaliza nombre, color, logo, sellos y fondo en vivo.
                </p>
              </div>

              <div>
                <label
                  htmlFor="designer-business-name"
                  className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80"
                >
                  Nombre del negocio
                </label>
                <input
                  id="designer-business-name"
                  type="text"
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  placeholder="Ej. Café Central"
                  maxLength={32}
                  className="w-full rounded-xl border border-[#18181f]/15 bg-white px-4 py-2.5 text-[14.5px] text-[#17171d] placeholder:text-[#17171d]/35 transition-all focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/18"
                />
              </div>

              {/* 4 Accordions */}
              <div className="divide-y divide-[#18181f]/8 overflow-hidden rounded-2xl border border-[#18181f]/10 bg-[#fcf9fa]">
                {/* Accordion 1: Color */}
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenAccordion(
                        openAccordion === "color" ? null : "color",
                      )
                    }
                    className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-left"
                  >
                    <span className="flex items-center gap-2.5 text-[14px] font-medium text-[#17171d]">
                      <span
                        className="h-4 w-4 rounded-full border border-black/15"
                        style={{ backgroundColor: cardColor }}
                      />
                      Color de la tarjeta
                    </span>
                    <span className="font-mono text-[11px] uppercase text-[#17171d]/45">
                      {openAccordion === "color" ? "−" : "+"}
                    </span>
                  </button>
                  {openAccordion === "color" && (
                    <div className="flex flex-wrap items-center gap-2.5 px-4 pb-4">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setCardColor(hex)}
                          aria-label={`Elegir color ${hex}`}
                          className={`h-8 w-8 cursor-pointer rounded-full border-2 transition-transform hover:scale-105 ${
                            cardColor.toLowerCase() === hex.toLowerCase()
                              ? "border-[#17171d] ring-2 ring-[#d94f26]/40 scale-105"
                              : "border-white shadow-sm"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#18181f]/15 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/80 hover:border-[#d94f26]">
                        <input
                          type="color"
                          value={cardColor}
                          onChange={(e) => setCardColor(e.target.value)}
                          className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                        />
                        Otro color
                      </label>
                    </div>
                  )}
                </div>

                {/* Accordion 2: Logo */}
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenAccordion(openAccordion === "logo" ? null : "logo")
                    }
                    className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-left"
                  >
                    <span className="text-[14px] font-medium text-[#17171d]">
                      Logo o iniciales
                    </span>
                    <span className="font-mono text-[11px] uppercase text-[#17171d]/45">
                      {openAccordion === "logo" ? "−" : "+"}
                    </span>
                  </button>
                  {openAccordion === "logo" && (
                    <div className="space-y-3 px-4 pb-4">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {(
                          [
                            { id: "none", label: "Ninguno" },
                            { id: "circle", label: "Círculo" },
                            { id: "square", label: "Cuadrado" },
                            { id: "seal", label: "Sello" },
                          ] as const
                        ).map((opt) => {
                          const active = !logoImage && logoStyle === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setLogoImage(null);
                                setLogoStyle(opt.id);
                              }}
                              className={`cursor-pointer rounded-lg border px-3 py-2 text-[12.5px] font-medium transition-colors ${
                                active
                                  ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                                  : "border-[#18181f]/12 bg-white text-[#17171d]/75 hover:border-[#18181f]/30"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          ref={logoInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          onChange={(e) => handleImageUpload(e, setLogoImage)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => logoInputRef.current?.click()}
                          className="cursor-pointer rounded-lg border border-dashed border-[#18181f]/25 bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#17171d]/80 transition-colors hover:border-[#d94f26] hover:text-[#c84b28]"
                        >
                          {logoImage ? "Cambiar imagen de logo" : "Subir tu logo (PNG/JPG)"}
                        </button>
                        {logoImage && (
                          <button
                            type="button"
                            onClick={() => setLogoImage(null)}
                            className="cursor-pointer text-[12px] text-[#17171d]/50 hover:text-[#c84b28]"
                          >
                            Quitar
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Accordion 3: Stamp Icon */}
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenAccordion(
                        openAccordion === "stamp" ? null : "stamp",
                      )
                    }
                    className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-left"
                  >
                    <span className="flex items-center gap-2 text-[14px] font-medium text-[#17171d]">
                      <span>Ícono de sellos</span>
                      <span className="text-[16px]" aria-hidden="true">
                        {stampIcon}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] uppercase text-[#17171d]/45">
                      {openAccordion === "stamp" ? "−" : "+"}
                    </span>
                  </button>
                  {openAccordion === "stamp" && (
                    <div className="grid grid-cols-6 gap-1.5 px-4 pb-4 sm:grid-cols-8">
                      {STAMP_EMOJIS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => setStampIcon(emoji)}
                          className={`flex h-9 cursor-pointer items-center justify-center rounded-lg border text-[18px] transition-all ${
                            stampIcon === emoji
                              ? "border-[#d94f26] bg-[#fef2ed] ring-1 ring-[#d94f26]"
                              : "border-[#18181f]/10 bg-white hover:border-[#d94f26]/50"
                          }`}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Accordion 4: Strip Background */}
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenAccordion(
                        openAccordion === "strip" ? null : "strip",
                      )
                    }
                    className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-left"
                  >
                    <span className="text-[14px] font-medium text-[#17171d]">
                      Fondo de la tarjeta
                    </span>
                    <span className="font-mono text-[11px] uppercase text-[#17171d]/45">
                      {openAccordion === "strip" ? "−" : "+"}
                    </span>
                  </button>
                  {openAccordion === "strip" && (
                    <div className="space-y-3 px-4 pb-4">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {(
                          [
                            { id: "pattern", label: "Patrón" },
                            { id: "solid", label: "Liso" },
                            { id: "gradient", label: "Degradado" },
                            { id: "photo", label: "Tu foto" },
                          ] as const
                        ).map((opt) => {
                          const active = stripStyle === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                if (opt.id === "photo" && !stripPhoto) {
                                  stripInputRef.current?.click();
                                } else {
                                  setStripStyle(opt.id);
                                }
                              }}
                              className={`cursor-pointer rounded-lg border px-3 py-2 text-[12.5px] font-medium transition-colors ${
                                active
                                  ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                                  : "border-[#18181f]/12 bg-white text-[#17171d]/75 hover:border-[#18181f]/30"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        ref={stripInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) =>
                          handleImageUpload(e, setStripPhoto, () =>
                            setStripStyle("photo"),
                          )
                        }
                        className="hidden"
                      />
                      {stripStyle === "photo" && (
                        <button
                          type="button"
                          onClick={() => stripInputRef.current?.click()}
                          className="cursor-pointer text-[12px] font-medium text-[#c84b28] hover:underline"
                        >
                          Cambiar foto de fondo
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Loyalty Program Selection */}
          {step === 3 && (
            <div>
              <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                ¿Qué programa prefieres?
              </h4>
              <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                La vista previa cambia al instante para mostrar cómo lo vería tu
                cliente.
              </p>

              <div className="mt-5 grid grid-cols-1 gap-3">
                {(
                  [
                    {
                      id: "visitas" as const,
                      title: "Tarjeta de visitas (Sellos)",
                      desc: "Cada visita suma un sello. Al completar la tarjeta, el cliente se lleva su recompensa.",
                      badge:
                        activePreset.recommendedProgram === "visitas"
                          ? "Recomendado"
                          : null,
                    },
                    {
                      id: "puntos" as const,
                      title: "Tarjeta de puntos",
                      desc: "Cada compra suma puntos según el monto y pueden canjearse por distintos premios.",
                      badge:
                        activePreset.recommendedProgram === "puntos"
                          ? "Recomendado"
                          : null,
                    },
                    {
                      id: "cashback" as const,
                      title: "Tarjeta de cashback",
                      desc: "Devuelves un porcentaje de cada cuenta como saldo directo para su próxima visita.",
                      badge:
                        activePreset.recommendedProgram === "cashback"
                          ? "Recomendado"
                          : null,
                    },
                  ] as const
                ).map((item) => {
                  const active = program === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setProgram(item.id);
                        setStep(4);
                      }}
                      className={`flex cursor-pointer items-start justify-between gap-4 rounded-xl border p-4 text-left transition-all duration-150 ${
                        active
                          ? "border-[#d94f26] bg-[#fef2ed] ring-1 ring-[#d94f26]"
                          : "border-[#18181f]/12 bg-white hover:border-[#d94f26]/60 hover:bg-[#fffaf8]"
                      }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15px] font-semibold text-[#17171d]">
                            {item.title}
                          </span>
                          {item.badge && (
                            <span className="rounded-full bg-[#d94f26]/12 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#c84b28]">
                              {item.badge}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[13.5px] leading-snug text-[#17171d]/65">
                          {item.desc}
                        </p>
                      </div>
                      <span
                        aria-hidden="true"
                        className="mt-1 text-[16px] text-[#c84b28]"
                      >
                        →
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 4: Program-Specific Reward Configuration */}
          {step === 4 && (
            <div className="space-y-5">
              {program === "visitas" ? (
                <>
                  <div>
                    <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                      ¿Qué regalas al completar la tarjeta?
                    </h4>
                    <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                      Algo claro y deseable hace que el cliente guarde la
                      tarjeta sin dudarlo.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="designer-visits-reward"
                      className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80"
                    >
                      Premio
                    </label>
                    <input
                      id="designer-visits-reward"
                      type="text"
                      value={visitsReward}
                      onChange={(e) => setVisitsReward(e.target.value)}
                      placeholder="Ej. Un café gratis"
                      maxLength={42}
                      className="w-full rounded-xl border border-[#18181f]/15 bg-white px-4 py-2.5 text-[14.5px] text-[#17171d] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/18"
                    />
                  </div>

                  <div>
                    <p className="mb-2 text-[12.5px] font-medium text-[#17171d]/80">
                      ¿Cuántas visitas hacen falta?
                    </p>
                    <div className="grid grid-cols-4 gap-2.5">
                      {[6, 8, 10, 12].map((count) => (
                        <button
                          key={count}
                          type="button"
                          onClick={() => {
                            setVisitsTotal(count);
                            setFilledStamps((prev) =>
                              Math.min(prev, count - 1),
                            );
                          }}
                          className={`cursor-pointer rounded-xl border py-3 font-mono text-[15px] font-semibold transition-all ${
                            visitsTotal === count
                              ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28] ring-1 ring-[#d94f26]"
                              : "border-[#18181f]/12 bg-white text-[#17171d] hover:border-[#d94f26]/50"
                          }`}
                        >
                          {count}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : program === "puntos" ? (
                <>
                  <div>
                    <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                      ¿Cuál será el primer premio por puntos?
                    </h4>
                    <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                      Define un premio alcanzable para que el cliente vea
                      progreso desde sus primeras compras.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="designer-points-reward"
                      className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80"
                    >
                      Primer premio
                    </label>
                    <input
                      id="designer-points-reward"
                      type="text"
                      value={pointsReward}
                      onChange={(e) => setPointsReward(e.target.value)}
                      placeholder="Ej. Un desayuno gratis"
                      maxLength={42}
                      className="w-full rounded-xl border border-[#18181f]/15 bg-white px-4 py-2.5 text-[14.5px] text-[#17171d] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/18"
                    />
                  </div>

                  <div>
                    <p className="mb-2 text-[12.5px] font-medium text-[#17171d]/80">
                      Puntos necesarios para canjearlo
                    </p>
                    <div className="grid grid-cols-3 gap-2.5">
                      {[200, 500, 1000].map((goal) => (
                        <button
                          key={goal}
                          type="button"
                          onClick={() => setPointsGoal(goal)}
                          className={`cursor-pointer rounded-xl border py-3 font-mono text-[14px] font-semibold transition-all ${
                            pointsGoal === goal
                              ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28] ring-1 ring-[#d94f26]"
                              : "border-[#18181f]/12 bg-white text-[#17171d] hover:border-[#d94f26]/50"
                          }`}
                        >
                          {goal} pts
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                      ¿Qué porcentaje de cashback devuelves?
                    </h4>
                    <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                      El porcentaje se acumula como saldo que el cliente solo
                      puede gastar en tu negocio.
                    </p>
                  </div>

                  <div className="grid grid-cols-5 gap-2.5">
                    {[2, 3, 5, 7, 10].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => {
                          setCashbackPercent(pct);
                          setStep(5);
                        }}
                        className={`cursor-pointer rounded-xl border py-3.5 font-mono text-[15px] font-semibold transition-all ${
                          cashbackPercent === pct
                            ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28] ring-1 ring-[#d94f26]"
                            : "border-[#18181f]/12 bg-white text-[#17171d] hover:border-[#d94f26]/50"
                        }`}
                      >
                        {pct} %
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* STEP 5: Objective + Ready Summary */}
          {step === 5 && (
            <div className="space-y-5">
              <div>
                <h4 className="text-[20px] font-medium tracking-[-0.02em] text-[#17171d]">
                  La tarjeta de {displayName} está lista.
                </h4>
                <p className="mt-1 text-[13.5px] text-[#17171d]/60">
                  Elige tu prioridad principal para afinar tus avisos
                  automáticos.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {GOALS.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGoalId(g.id)}
                    className={`cursor-pointer rounded-lg border px-3 py-2 text-[12.5px] font-medium transition-all ${
                      goalId === g.id
                        ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                        : "border-[#18181f]/12 bg-white text-[#17171d]/75 hover:border-[#18181f]/30"
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>

              {/* Clean static summary card */}
              <div className="rounded-2xl border border-[#18181f]/10 bg-[#fbf4f6] p-4 sm:p-5">
                <p className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-[#c84b28]">
                  RESUMEN DE TU TARJETA
                </p>
                <dl className="mt-3 grid grid-cols-1 gap-2.5 text-[13.5px] sm:grid-cols-2">
                  <div>
                    <dt className="text-[#17171d]/50">Negocio</dt>
                    <dd className="font-medium text-[#17171d]">
                      {displayName} ({activePreset.label})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#17171d]/50">Programa</dt>
                    <dd className="font-medium capitalize text-[#17171d]">
                      {program === "visitas"
                        ? `Visitas (${visitsTotal} sellos)`
                        : program === "puntos"
                          ? `Puntos (meta ${pointsGoal} pts)`
                          : `Cashback (${cashbackPercent} %)`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#17171d]/50">Recompensa</dt>
                    <dd className="font-medium text-[#17171d]">
                      {program === "visitas"
                        ? visitsReward
                        : program === "puntos"
                          ? pointsReward
                          : `${cashbackPercent} % en saldo directo`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#17171d]/50">Objetivo</dt>
                    <dd className="font-medium text-[#17171d]">
                      {activeGoalLabel}
                    </dd>
                  </div>
                </dl>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Link
                    href={getDashboardLoginHref()}
                    className="inline-flex items-center justify-center rounded-[8px] bg-[#d94f26] px-5 py-2.5 text-[13.5px] font-medium text-white shadow-[0_4px_14px_rgba(217,79,38,0.28)] transition-all duration-150 hover:-translate-y-[1px] hover:bg-[#c84b28]"
                  >
                    Crear esta tarjeta en Appca →
                  </Link>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2.5 text-[13.5px] font-medium text-[#17171d] transition-colors hover:border-[#d94f26] hover:text-[#c84b28]"
                  >
                    Seguir editando
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Wizard Footer Controls */}
          <div className="mt-8 flex items-center justify-between border-t border-[#18181f]/8 pt-5">
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              disabled={step === 1}
              className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2 text-[13.5px] font-medium text-[#17171d] transition-colors hover:border-[#18181f]/35 disabled:cursor-not-allowed disabled:opacity-35"
            >
              ← Atrás
            </button>

            {step < 5 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.min(5, s + 1))}
                className="cursor-pointer rounded-[8px] bg-[#17171d] px-5 py-2 text-[13.5px] font-medium text-white transition-colors hover:bg-[#d94f26]"
              >
                Siguiente →
              </button>
            ) : (
              <button
                type="button"
                onClick={handleReset}
                className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-4 py-2 text-[13.5px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26] hover:text-[#c84b28]"
              >
                Diseñar otra
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
