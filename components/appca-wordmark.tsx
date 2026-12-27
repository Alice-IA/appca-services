import type { SVGProps } from "react";

const CELL = 7;
const GAP = 2;
const PITCH = CELL + GAP;
const GLYPH_WIDTH = 43;
const TOTAL_WIDTH = 263;
const TOTAL_HEIGHT = 79;

interface GlyphDef {
  id: "A" | "p1" | "p2" | "c" | "a";
  animClass: string;
  x: number;
  width: number;
  grid: string[];
}

const GLYPHS: GlyphDef[] = [
  {
    id: "A",
    animClass: "pulso-3d-letter-p",
    x: 0,
    width: GLYPH_WIDTH,
    grid: [
      "01110",
      "10001",
      "10001",
      "11111",
      "10001",
      "10001",
      "10001",
      "00000",
      "00000",
    ],
  },
  {
    id: "p1",
    animClass: "pulso-3d-letter-u",
    x: 55,
    width: GLYPH_WIDTH,
    grid: [
      "00000",
      "00000",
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
    id: "p2",
    animClass: "pulso-3d-letter-l",
    x: 110,
    width: GLYPH_WIDTH,
    grid: [
      "00000",
      "00000",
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
    id: "c",
    animClass: "pulso-3d-letter-s",
    x: 165,
    width: GLYPH_WIDTH,
    grid: [
      "00000",
      "00000",
      "01111",
      "10000",
      "10000",
      "10000",
      "01111",
      "00000",
      "00000",
    ],
  },
  {
    id: "a",
    animClass: "pulso-3d-letter-o",
    x: 220,
    width: GLYPH_WIDTH,
    grid: [
      "00000",
      "00000",
      "01110",
      "00001",
      "01111",
      "10001",
      "01111",
      "00000",
      "00000",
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

export interface AppcaWordmarkProps extends SVGProps<SVGSVGElement> {
  animated?: boolean;
}

export function AppcaWordmark({
  animated = false,
  className = "",
  ...props
}: AppcaWordmarkProps) {
  if (!animated) {
    return (
      <svg
        viewBox={`0 0 ${TOTAL_WIDTH} ${TOTAL_HEIGHT}`}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="Appca"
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
      aria-label="Appca"
      className={`pulso-3d-scene relative block aspect-[263/79] select-none ${className}`}
    >
      <span className="pulso-3d-stage relative block h-full w-full">
        {GLYPHS.map((glyph) => {
          const leftPct = `${(glyph.x / TOTAL_WIDTH) * 100}%`;
          const widthPct = `${(glyph.width / TOTAL_WIDTH) * 100}%`;
          const dots = GLYPH_DOTS[glyph.id];
          const isLast = glyph.id === "a";

          return (
            <span
              key={glyph.id}
              style={{ left: leftPct, width: widthPct }}
              className={`pulso-3d-letter ${glyph.animClass} absolute inset-y-0 block`}
            >
              {isLast && (
                <span
                  aria-hidden="true"
                  className="pulso-o-ring pointer-events-none absolute left-1/2 top-[55.5%] h-[53%] w-[96%] -translate-x-1/2 -translate-y-1/2 rounded-full"
                />
              )}

              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-shadow absolute inset-0 block ${
                  isLast ? "pulso-o-shadow" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>

              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-depth-3 absolute inset-0 block ${
                  isLast ? "pulso-o-depth" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>
              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-depth-2 absolute inset-0 block ${
                  isLast ? "pulso-o-depth" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>
              <span
                aria-hidden="true"
                className={`pulso-3d-layer pulso-3d-depth-1 absolute inset-0 block ${
                  isLast ? "pulso-o-depth" : ""
                }`}
              >
                <GlyphDotsSvg width={glyph.width} dots={dots} />
              </span>

              <span
                className={`pulso-3d-layer pulso-3d-face absolute inset-0 block ${
                  isLast ? "pulso-o-face" : ""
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
