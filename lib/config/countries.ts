import type { Locale } from "@/lib/translations";

export interface CountryOption {
  code: string;
  name: string;
}

/**
 * ISO 3166-1 alpha-2 country codes for the account signup selector.
 * Labels are localized at runtime with Intl.DisplayNames to match the active form locale.
 */
export const COUNTRY_CODES = [
  "AR", "AU", "AT", "BE", "BO", "BR", "CA", "CH", "CL", "CN",
  "CO", "CR", "CU", "DE", "DK", "DO", "EC", "ES", "FI", "FR",
  "GB", "GT", "HN", "IE", "IN", "IT", "JP", "KR", "MX", "NI",
  "NL", "NO", "NZ", "PA", "PE", "PL", "PR", "PT", "PY", "SE",
  "SV", "US", "UY", "VE", "ZA",
] as const;

export type CountryCode = (typeof COUNTRY_CODES)[number];

const FALLBACK_COUNTRY_NAMES: Record<Locale, Record<CountryCode, string>> = {
  es: {
    AR: "Argentina",
    AU: "Australia",
    AT: "Austria",
    BE: "Bélgica",
    BO: "Bolivia",
    BR: "Brasil",
    CA: "Canadá",
    CH: "Suiza",
    CL: "Chile",
    CN: "China",
    CO: "Colombia",
    CR: "Costa Rica",
    CU: "Cuba",
    DE: "Alemania",
    DK: "Dinamarca",
    DO: "República Dominicana",
    EC: "Ecuador",
    ES: "España",
    FI: "Finlandia",
    FR: "Francia",
    GB: "Reino Unido",
    GT: "Guatemala",
    HN: "Honduras",
    IE: "Irlanda",
    IN: "India",
    IT: "Italia",
    JP: "Japón",
    KR: "Corea del Sur",
    MX: "México",
    NI: "Nicaragua",
    NL: "Países Bajos",
    NO: "Noruega",
    NZ: "Nueva Zelanda",
    PA: "Panamá",
    PE: "Perú",
    PL: "Polonia",
    PR: "Puerto Rico",
    PT: "Portugal",
    PY: "Paraguay",
    SE: "Suecia",
    SV: "El Salvador",
    US: "Estados Unidos",
    UY: "Uruguay",
    VE: "Venezuela",
    ZA: "Sudáfrica",
  },
  en: {
    AR: "Argentina",
    AU: "Australia",
    AT: "Austria",
    BE: "Belgium",
    BO: "Bolivia",
    BR: "Brazil",
    CA: "Canada",
    CH: "Switzerland",
    CL: "Chile",
    CN: "China",
    CO: "Colombia",
    CR: "Costa Rica",
    CU: "Cuba",
    DE: "Germany",
    DK: "Denmark",
    DO: "Dominican Republic",
    EC: "Ecuador",
    ES: "Spain",
    FI: "Finland",
    FR: "France",
    GB: "United Kingdom",
    GT: "Guatemala",
    HN: "Honduras",
    IE: "Ireland",
    IN: "India",
    IT: "Italy",
    JP: "Japan",
    KR: "South Korea",
    MX: "Mexico",
    NI: "Nicaragua",
    NL: "Netherlands",
    NO: "Norway",
    NZ: "New Zealand",
    PA: "Panama",
    PE: "Peru",
    PL: "Poland",
    PR: "Puerto Rico",
    PT: "Portugal",
    PY: "Paraguay",
    SE: "Sweden",
    SV: "El Salvador",
    US: "United States",
    UY: "Uruguay",
    VE: "Venezuela",
    ZA: "South Africa",
  },
};

export function getCountryOptions(locale: Locale): CountryOption[] {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function") {
      displayNames = new Intl.DisplayNames([locale], { type: "region" });
    }
  } catch {
    displayNames = null;
  }

  return COUNTRY_CODES.map((code) => ({
    code,
    name: displayNames?.of(code) ?? FALLBACK_COUNTRY_NAMES[locale][code],
  })).sort((a, b) => a.name.localeCompare(b.name, locale));
}
