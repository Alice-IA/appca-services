/**
 * Centralized business industry catalog used during onboarding.
 * Values preserve the plain-text format (max 80 chars) expected by the backend.
 */
export const BUSINESS_INDUSTRY_OPTIONS = [
  "Cafetería / Restaurante",
  "Heladería / Nevería",
  "Panadería / Pastelería",
  "Barbería / Salón",
  "Comercio minorista",
  "Servicios",
  "Otro",
] as const;

export type BusinessIndustry = (typeof BUSINESS_INDUSTRY_OPTIONS)[number];
