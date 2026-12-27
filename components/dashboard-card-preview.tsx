"use client";

import { useState } from "react";
import { getExpiryLabel, type CardDraft } from "@/lib/card-builder-types";

export function PassQrSvg({ size = 76 }: { size?: number }) {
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
      width={size}
      height={size}
      className="text-[#17171d]"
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

export function PassBarcodeSvg() {
  const bars = [
    2, 1, 1, 2, 3, 1, 2, 1, 1, 1, 3, 2, 1, 2, 1, 1, 2, 1, 3, 1, 1, 2, 2, 1, 1,
    3, 1, 2, 1, 1, 2, 1, 2, 3, 1, 1, 2,
  ];
  let cursor = 4;
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 130 34" className="h-[34px] w-[132px] text-[#17171d]" aria-hidden="true">
        {bars.map((w, idx) => {
          const x = cursor;
          cursor += w + (idx % 2 === 0 ? 1.5 : 1);
          return idx % 2 === 0 ? (
            <rect
              key={idx}
              x={x}
              y={2}
              width={w}
              height={30}
              fill="currentColor"
            />
          ) : null;
        })}
      </svg>
      <span className="mt-0.5 font-mono text-[9px] tracking-[0.14em] text-[#17171d]/75">
        8754 2930 1184
      </span>
    </div>
  );
}

export function WalletCardFace({
  draft,
  compact = false,
}: {
  draft: CardDraft;
  compact?: boolean;
}) {
  const firstTier = draft.cashbackTiers[0];
  const stampTotal = Math.max(1, Math.min(21, draft.stampCount || 10));
  const stampFilled = Math.max(0, Math.min(stampTotal, draft.stampsOnDownload || 0));
  const stampGridCols =
    stampTotal <= 6
      ? "grid-cols-3"
      : stampTotal <= 8
        ? "grid-cols-4"
        : stampTotal <= 15
          ? "grid-cols-5"
          : "grid-cols-7";

  const ptsRemaining = Math.max(0, (draft.pointsGoal || 300) - (draft.pointsOnDownload || 0));

  return (
    <div
      className="w-full overflow-hidden rounded-[18px] shadow-[0_14px_30px_rgba(23,23,29,0.18)] transition-colors duration-200"
      style={{
        backgroundColor: draft.primaryColor,
        color: draft.textColor,
      }}
    >
      {/* Pass Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3.5 pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {draft.logoHorizontal ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={draft.logoHorizontal}
              alt={draft.businessName}
              className="h-7 max-w-[106px] rounded object-contain bg-white/10"
            />
          ) : draft.logoSquare ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={draft.logoSquare}
                alt={draft.businessName}
                className="h-7 w-7 shrink-0 rounded-md object-cover bg-white/15"
              />
              <span className="truncate text-[12px] font-semibold">
                {draft.cardName || "Mi tarjeta"}
              </span>
            </>
          ) : (
            <span className="truncate text-[12.5px] font-semibold">
              {draft.cardName || "Mi tarjeta"}
            </span>
          )}
        </div>

        <div className="shrink-0 text-right leading-tight">
          {draft.kind === "cashback" ? (
            <>
              <div className="text-[8.5px] opacity-70">Saldo</div>
              <div className="font-mono text-[12px] font-semibold">$0.00</div>
            </>
          ) : draft.kind === "puntos" ? (
            <>
              <div className="text-[8.5px] opacity-70">Puntos</div>
              <div className="font-mono text-[12px] font-semibold">
                {draft.pointsOnDownload || 0}
              </div>
            </>
          ) : (
            <>
              <div className="text-[8.5px] opacity-70">Vencimiento</div>
              <div className="font-mono text-[9.5px] font-medium">
                {getExpiryLabel(draft)}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Main Visual Strip */}
      {draft.kind === "visitas" ? (
        <div className="relative overflow-hidden bg-black/12 px-3 py-3">
          {draft.mainImage && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={draft.mainImage}
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-35"
              />
            </>
          )}
          <div className={`relative z-10 grid ${stampGridCols} gap-1.5`}>
            {Array.from({ length: stampTotal }).map((_, idx) => {
              const filled = idx < stampFilled;
              return (
                <div
                  key={idx}
                  className="flex aspect-square items-center justify-center rounded-full border border-white/25 text-[11px] transition-all"
                  style={{
                    backgroundColor: filled
                      ? draft.secondaryColor
                      : "rgba(255,255,255,0.16)",
                    color: filled ? "#FFFFFF" : "rgba(255,255,255,0.65)",
                  }}
                >
                  ★
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="relative flex h-[78px] w-full items-center justify-center overflow-hidden bg-black/14">
          {draft.mainImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={draft.mainImage}
              alt="Imagen principal"
              className="h-full w-full object-cover"
            />
          ) : draft.kind === "puntos" ? (
            <div className="w-full px-4">
              <div className="flex items-center justify-between font-mono text-[9.5px] opacity-80">
                <span>PROGRESO</span>
                <span>
                  {draft.pointsOnDownload || 0} / {draft.pointsGoal || 300} pts
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    backgroundColor: draft.secondaryColor,
                    width: `${Math.min(
                      100,
                      Math.max(
                        12,
                        Math.round(
                          ((draft.pointsOnDownload || 0) /
                            Math.max(1, draft.pointsGoal || 300)) *
                            100,
                        ),
                      ),
                    )}%`,
                  }}
                />
              </div>
            </div>
          ) : (
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] opacity-60">
              Imagen principal
            </span>
          )}
        </div>
      )}

      {/* Fields Row */}
      <div className="grid grid-cols-[1fr_auto] gap-2 px-3.5 pt-3 pb-2.5">
        <div className="min-w-0">
          {draft.kind === "cashback" ? (
            <>
              <div className="text-[8.5px] opacity-70">Reembolso</div>
              <div className="truncate text-[13px] font-semibold">
                {firstTier?.percent ?? 1}%
              </div>
            </>
          ) : draft.kind === "puntos" ? (
            <>
              <div className="text-[8.5px] opacity-70">
                Te faltan {ptsRemaining} pts para
              </div>
              <div className="truncate text-[12px] font-semibold">
                {draft.pointsReward || "Tu premio"}
              </div>
            </>
          ) : (
            <>
              <div className="text-[8.5px] opacity-70">Recompensa</div>
              <div className="truncate text-[12px] font-semibold">
                {draft.stampReward || "Un café gratis"}
              </div>
            </>
          )}
        </div>

        <div className="text-right">
          {draft.kind === "cashback" ? (
            <>
              <div className="text-[8.5px] opacity-70">Nivel</div>
              <div className="text-[12px] font-semibold">
                {firstTier?.name || "Bronce"}
              </div>
            </>
          ) : (
            <>
              <div className="text-[8.5px] opacity-70">Cliente</div>
              <div className="text-[12px] font-semibold">Juan Pérez</div>
            </>
          )}
        </div>
      </div>

      {/* QR / Barcode Tile */}
      <div className={`flex justify-center px-3.5 ${compact ? "pb-3.5 pt-1" : "pb-4 pt-1.5"}`}>
        <div className="rounded-xl bg-white px-2.5 py-2 shadow-xs">
          {draft.barcodeType === "barcode" ? (
            <PassBarcodeSvg />
          ) : (
            <PassQrSvg size={compact ? 64 : 74} />
          )}
        </div>
      </div>
    </div>
  );
}

export function DashboardCardPreview({
  draft,
  viewMode = "front",
}: {
  draft: CardDraft;
  viewMode?: "front" | "back";
}) {
  const [platform, setPlatform] = useState<"ios" | "android">("ios");
  const firstTier = draft.cashbackTiers[0];
  const secondTier = draft.cashbackTiers[1];

  return (
    <div className="flex flex-col items-center">
      {/* iPhone / Android Device Frame */}
      <div className="relative w-[262px] rounded-[40px] border-[7px] border-[#17171d] bg-[#f7f4f5] p-3 pt-4 shadow-[0_22px_50px_rgba(23,23,29,0.16)]">
        {/* Top Notch / Dynamic Island */}
        <div className="mx-auto mb-3 flex items-center justify-center">
          {platform === "ios" ? (
            <div className="h-[18px] w-[78px] rounded-full bg-[#17171d]" />
          ) : (
            <div className="h-[10px] w-[10px] rounded-full bg-[#17171d]" />
          )}
        </div>

        {/* Device Screen Content */}
        <div className="min-h-[378px] overflow-y-auto px-0.5 pb-2">
          {viewMode === "front" ? (
            <div className="pt-4">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#17171d]/45">
                  {platform === "ios" ? "Apple Wallet" : "Google Wallet"}
                </span>
                <span className="font-mono text-[9px] text-[#17171d]/40">
                  9:41
                </span>
              </div>
              <WalletCardFace draft={draft} />
            </div>
          ) : (
            /* Back / Card Details View matching Image 5 */
            <div className="space-y-3 pt-1 text-[#17171d]">
              <div className="flex flex-col items-center text-center">
                <div
                  className="flex h-8 w-12 items-center justify-center overflow-hidden rounded-md border border-black/10 shadow-2xs"
                  style={{ backgroundColor: draft.primaryColor }}
                >
                  {draft.logoSquare ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={draft.logoSquare}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span
                      className="font-mono text-[8px] font-bold"
                      style={{ color: draft.textColor }}
                    >
                      PULSO
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-[13px] font-semibold text-[#17171d]">
                  {draft.cardName || "Mi tarjeta"}
                </p>
              </div>

              <div className="divide-y divide-[#18181f]/8 rounded-xl border border-[#18181f]/8 bg-white px-3 text-[11px] shadow-2xs">
                <div className="flex items-center justify-between py-2">
                  <span className="font-medium text-[#17171d]">Nombre</span>
                  <span className="text-[#17171d]/60">Juan Pérez</span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="font-medium text-[#17171d]">
                    Número de tarjeta
                  </span>
                  <span className="font-mono text-[10.5px] text-[#17171d]/60">
                    00123456
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="font-medium text-[#17171d]">Comercio</span>
                  <span className="truncate pl-2 text-[#17171d]/60">
                    {draft.businessName || "Café Central"}
                  </span>
                </div>

                {draft.kind === "cashback" ? (
                  <>
                    <div className="flex items-center justify-between py-2">
                      <span className="font-medium text-[#17171d]">
                        Nivel actual
                      </span>
                      <span className="text-[#17171d]/60">
                        {firstTier?.name || "Bronce"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <span className="font-medium text-[#17171d]">
                        Reembolso
                      </span>
                      <span className="text-[#17171d]/60">
                        {firstTier?.percent ?? 1}%
                      </span>
                    </div>
                    {secondTier && (
                      <div className="py-2">
                        <div className="font-medium text-[#17171d]">
                          Gasta para el siguiente nivel
                        </div>
                        <div className="text-[#17171d]/60">
                          ${secondTier.minSpend} MXN ({secondTier.name})
                        </div>
                      </div>
                    )}
                  </>
                ) : draft.kind === "puntos" ? (
                  <>
                    <div className="flex items-center justify-between py-2">
                      <span className="font-medium text-[#17171d]">Regla</span>
                      <span className="text-[#17171d]/60">
                        {draft.pointsPerUnit} pt / ${draft.spendPerPoint}
                      </span>
                    </div>
                    <div className="py-2">
                      <div className="font-medium text-[#17171d]">
                        Meta de premio
                      </div>
                      <div className="text-[#17171d]/60">
                        {draft.pointsGoal} pts · {draft.pointsReward}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between py-2">
                      <span className="font-medium text-[#17171d]">
                        Sellos requeridos
                      </span>
                      <span className="text-[#17171d]/60">
                        {draft.stampCount} sellos
                      </span>
                    </div>
                    <div className="py-2">
                      <div className="font-medium text-[#17171d]">
                        Recompensa
                      </div>
                      <div className="text-[#17171d]/60">
                        {draft.stampReward || "Un café gratis"}
                      </div>
                    </div>
                  </>
                )}

                {draft.links.map((link) => (
                  <div
                    key={link.id}
                    className="flex items-center justify-between py-2"
                  >
                    <span className="truncate font-medium text-[#c84b28]">
                      {link.label || "Enlace"}
                    </span>
                    <span className="text-[10px] text-[#17171d]/40">↗</span>
                  </div>
                ))}

                {draft.extraSections.map((sec) => (
                  <div key={sec.id} className="py-2">
                    <div className="font-medium text-[#17171d]">
                      {sec.title || "Información"}
                    </div>
                    <div className="text-[#17171d]/60">
                      {sec.content || "Detalle adicional"}
                    </div>
                  </div>
                ))}

                {draft.terms.trim() && (
                  <div className="py-2">
                    <div className="font-medium text-[#17171d]">
                      Términos y condiciones
                    </div>
                    <p className="mt-0.5 line-clamp-3 text-[10px] leading-relaxed text-[#17171d]/55">
                      {draft.terms}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Home Indicator */}
        <div className="mx-auto mt-2 h-1 w-24 rounded-full bg-[#17171d]/20" />
      </div>

      {/* Apple / Android Platform Toggle below Phone */}
      <div
        role="group"
        aria-label="Plataforma de vista previa"
        className="mt-3.5 inline-flex items-center rounded-lg border border-[#18181f]/12 bg-[#f5f1f3] p-0.5"
      >
        <button
          type="button"
          onClick={() => setPlatform("ios")}
          aria-pressed={platform === "ios"}
          title="Vista Apple Wallet (iOS)"
          className={`flex h-7 w-9 cursor-pointer items-center justify-center rounded-[6px] transition-colors ${
            platform === "ios"
              ? "bg-white text-[#17171d] shadow-2xs"
              : "text-[#17171d]/45 hover:text-[#17171d]"
          }`}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.96 6.32c.67-.82 1.13-1.95 1-3.09-.97.04-2.14.65-2.83 1.46-.61.71-1.15 1.87-1 2.98 1.08.08 2.16-.54 2.83-1.35Z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => setPlatform("android")}
          aria-pressed={platform === "android"}
          title="Vista Google Wallet (Android)"
          className={`flex h-7 w-9 cursor-pointer items-center justify-center rounded-[6px] transition-colors ${
            platform === "android"
              ? "bg-white text-[#17171d] shadow-2xs"
              : "text-[#17171d]/45 hover:text-[#17171d]"
          }`}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24a11.46 11.46 0 0 0-8.94 0L5.65 5.67c-.19-.28-.54-.37-.83-.22-.3.16-.42.54-.26.85l1.84 3.18C3.89 10.95 2.2 13.48 2 16.5h20c-.2-3.02-1.89-5.55-4.4-7.02ZM8.5 14a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm7 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
