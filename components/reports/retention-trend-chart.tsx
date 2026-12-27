"use client";

import { useState } from "react";
import type { RetentionTrendPoint } from "@/lib/features/reports/types";

export interface RetentionTrendChartProps {
  points: RetentionTrendPoint[];
}

export function RetentionTrendChart({ points }: RetentionTrendChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const validPoints = points.filter((p) => p.returningSharePct !== null);
  if (points.length < 2 || validPoints.length === 0) {
    return (
      <div className="flex h-[200px] items-center justify-center rounded-xl border border-dashed border-[#18181f]/12 bg-[#fcf9fa] px-4 text-center text-[13px] text-[#17171d]/55">
        Todavía no hay suficiente historial semanal para graficar la tendencia de
        clientes recurrentes.
      </div>
    );
  }

  const width = 560;
  const height = 200;
  const padLeft = 36;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const coords = points.map((pt, idx) => {
    const x =
      points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (points.length - 1)) * plotW;
    const pct = pt.returningSharePct ?? 0;
    const y = padTop + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;
    return { x, y, pt };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");

  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(
    padTop + plotH
  ).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

  const active = hoveredIdx !== null ? coords[hoveredIdx] : null;

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[205px] w-full overflow-visible"
        role="img"
        aria-label="Tendencia semanal de proporción de clientes recurrentes"
      >
        <defs>
          <linearGradient id="pulso-retention-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#d94f26" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#d94f26" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines (0%, 25%, 50%, 75%, 100%) */}
        {[0, 25, 50, 75, 100].map((tick) => {
          const y = padTop + plotH - (tick / 100) * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="#18181f"
                strokeOpacity="0.07"
                strokeDasharray={tick === 0 ? undefined : "3 3"}
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="#17171d"
                fillOpacity="0.45"
              >
                {tick}%
              </text>
            </g>
          );
        })}

        {/* Area & Line */}
        <path d={areaPath} fill="url(#pulso-retention-fill)" />
        <path
          d={linePath}
          fill="none"
          stroke="#d94f26"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Points & X-axis labels */}
        {coords.map(({ x, y, pt }, idx) => {
          const isHovered = hoveredIdx === idx;
          return (
            <g key={pt.periodStart}>
              <text
                x={x}
                y={height - 8}
                textAnchor="middle"
                fontSize="10"
                fill="#17171d"
                fillOpacity="0.5"
              >
                {pt.label}
              </text>
              <circle
                cx={x}
                cy={y}
                r={isHovered ? 5.5 : 3.5}
                fill={isHovered ? "#d94f26" : "#ffffff"}
                stroke="#d94f26"
                strokeWidth="2.2"
                className="cursor-pointer transition-all"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
              {/* Larger invisible hit area */}
              <circle
                cx={x}
                cy={y}
                r="14"
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
            </g>
          );
        })}
      </svg>

      {active && (
        <div
          className="pointer-events-none absolute top-1 right-2 rounded-xl border border-[#18181f]/12 bg-white px-3 py-2 text-[12px] shadow-md"
        >
          <p className="font-semibold text-[#17171d]">Semana del {active.pt.label}</p>
          <p className="mt-0.5 font-mono text-[#c84b28]">
            {active.pt.returningSharePct !== null
              ? `${active.pt.returningSharePct}% recurrentes`
              : "Sin visitas"}
          </p>
          <p className="text-[11px] text-[#17171d]/55">
            {active.pt.returningCustomers} de {active.pt.activeCustomers} clientes
            únicos
          </p>
        </div>
      )}
    </div>
  );
}
