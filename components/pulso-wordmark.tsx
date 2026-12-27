import type { SVGProps } from "react";

const CELL = 7;
const GAP = 2;
const PITCH = CELL + GAP;
const TOTAL_WIDTH = 226;
const TOTAL_HEIGHT = 61;

interface GlyphDef {
  id: "p" | "u" | "l" | "s" | "o";
  x: number;
  width: number;
  grid: string[];
}

const GLYPHS: GlyphDef[] = [
  {
    id: "p",
    x: 0,
    width: 43,
    grid: [
      "11110",
      "10001",
      "10001",
      "10001",
      "11110",
      "10000",
      "10000",
    ],
  },
  {
    id: "u",
    x: 55,
    width: 43,
    grid: [
      "00000",
      "00000",
      "10001",
      "10001",
      "10001",
      "10001",
      "01111",
    ],
  },
  {
    id: "l",
    x: 109,
    width: 7,
    grid: ["1", "1", "1", "1", "1", "1", "1"],
  },
  {
    id: "s",
    x: 128,
    width: 43,
    grid: [
      "00000",
      "00000",
      "01111",
      "10000",
      "01110",
      "00001",
      "11110",
    ],
  },
  {
    id: "o",
    x: 183,
    width: 43,
    grid: [
      "00000",
      "00000",
      "01110",
      "10001",
      "10001",
      "10001",
      "01110",
    ],
  },
];

interface Dot {
  key: string;
  x: number;
  y: number;
}

const GLYPH_DOTS: Record<GlyphDef["id"], Dot[]> = Object.fromEntries(
  GLYPHS.map((glyph) => [
    glyph.id,
    glyph.grid.flatMap((row, rowIdx) =>
      row
        .split("")
        .map((cell, colIdx) =>
          cell === "1"
            ? {
                key: `${glyph.id}-${rowIdx}-${colIdx}`,
                x: colIdx * PITCH,
                y: rowIdx * PITCH,
              }
            : null,
        )
        .filter((dot): dot is Dot => dot !== null),
    ),
  ]),
) as Record<GlyphDef["id"], Dot[]>;

const ALL_DOTS = GLYPHS.flatMap((glyph) =>
  GLYPH_DOTS[glyph.id].map((dot) => ({
    key: dot.key,
    x: glyph.x + dot.x,
    y: dot.y,
  })),
);

function GlyphDotsSvg({
  width,
  dots,
  className = "",
}: {
  width: number;
  dots: Dot[];
  className?: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${width} ${TOTAL_HEIGHT}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`h-full w-full overflow-visible ${className}`}
    >
      {dots.map((dot) => (
        <rect
          key={dot.key}
          x={dot.x}
          y={dot.y}
          width={CELL}
          height={CELL}
          rx={0.9}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}

export interface PulsoWordmarkProps extends SVGProps<SVGSVGElement> {
  animated?: boolean;
}

export function PulsoWordmark({
  animated = false,
  className = "",
  ...props
}: PulsoWordmarkProps) {
  if (!animated) {
    return (
      <svg
        viewBox={`0 0 ${TOTAL_WIDTH} ${TOTAL_HEIGHT}`}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="Pulso"
        className={className}
        {...props}
      >
        {ALL_DOTS.map((dot) => (
          <rect
            key={dot.key}
            x={dot.x}
            y={dot.y}
            width={CELL}
            height={CELL}
            rx={0.9}
            fill="currentColor"
          />
        ))}
      </svg>
    );
  }

  return (
    <span
      role="img"
      aria-label="Pulso"
      className={`pulso-3d-scene relative block aspect-[226/61] select-none ${className}`}
    >
      <span className="pulso-3d-stage relative block h-full w-full">
        {GLYPHS.map((glyph) => {
          const leftPct = `${(glyph.x / TOTAL_WIDTH) * 100}%`;
          const widthPct = `${(glyph.width / TOTAL_WIDTH) * 100}%`;
          const dots = GLYPH_DOTS[glyph.id];
          const isO = glyph.id === "o";

          return (
            <span
              key={glyph.id}
              style={{ left: leftPct, width: widthPct }}
              className={`pulso-3d-letter pulso-3d-letter-${glyph.id} absolute inset-y-0 block`}
            >
              {/* Soft radiating pulse ring behind the "o" */}
              {isO && (
                <span
                  aria-hidden="true"
                  className="pulso-o-ring pointer-events-none absolute left-1/2 top-[71.3%] h-[68%] w-[96%] -translate-x-1/2 -translate-y-1/2 rounded-full"
                />
              )}

              {/* Cast 3D drop shadow plane */}
              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-shadow absolute inset-0 block ${
                  isO ? "pulso-o-shadow" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>

              {/* Extruded 3D thickness layers */}
              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-depth-3 absolute inset-0 block ${
                  isO ? "pulso-o-depth" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>
              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-depth-2 absolute inset-0 block ${
                  isO ? "pulso-o-depth" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>
              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-depth-1 absolute inset-0 block ${
                  isO ? "pulso-o-depth" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>

              {/* Crisp front dot-matrix face */}
              <span
                className={`pulso-3d-layer pulso-3d-face absolute inset-0 block ${
                  isO ? "pulso-o-face" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
