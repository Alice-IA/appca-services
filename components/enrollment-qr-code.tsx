"use client";

import { useMemo } from "react";
import {
  ENROLLMENT_QR_DARK_COLOR,
  ENROLLMENT_QR_LIGHT_COLOR,
  buildEnrollmentQrSvgData,
} from "@/lib/qr/enrollment-qr";

export interface EnrollmentQrCodeProps {
  url: string;
  size?: number;
  label?: string;
}

/**
 * Renders a real, scannable SVG QR code encoding the public enrollment URL.
 * Pure vector output with crisp module edges, white background, and 4-module quiet zone.
 */
export function EnrollmentQrCode({
  url,
  size = 152,
  label = "Código QR de inscripción al programa de lealtad",
}: EnrollmentQrCodeProps) {
  const qrData = useMemo(() => buildEnrollmentQrSvgData(url), [url]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${qrData.viewBoxSize} ${qrData.viewBoxSize}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="block rounded-lg"
    >
      <rect
        x={0}
        y={0}
        width={qrData.viewBoxSize}
        height={qrData.viewBoxSize}
        fill={ENROLLMENT_QR_LIGHT_COLOR}
      />
      <path d={qrData.pathData} fill={ENROLLMENT_QR_DARK_COLOR} />
    </svg>
  );
}
