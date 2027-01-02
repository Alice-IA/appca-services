import { describe, expect, it } from "vitest";
import { BUSINESS_INDUSTRY_OPTIONS } from "@/lib/config/business-industries";
import { COUNTRY_CODES, getCountryOptions } from "@/lib/config/countries";
import { AUTH_COPY } from "@/lib/translations";
import { authSignupSchema } from "@/lib/validation/identity-schemas";
import { businessOnboardingSchema } from "@/lib/validation/pulso-schemas";

describe("country selector catalog", () => {
  it("returns localized country names for Spanish and English with unique ISO codes", () => {
    const esOptions = getCountryOptions("es");
    const enOptions = getCountryOptions("en");

    expect(esOptions).toHaveLength(COUNTRY_CODES.length);
    expect(enOptions).toHaveLength(COUNTRY_CODES.length);
    expect(new Set(esOptions.map((o) => o.code)).size).toBe(COUNTRY_CODES.length);

    const mxEs = esOptions.find((o) => o.code === "MX");
    const mxEn = enOptions.find((o) => o.code === "MX");
    const usEs = esOptions.find((o) => o.code === "US");
    const usEn = enOptions.find((o) => o.code === "US");

    expect(mxEs?.name).toBe("México");
    expect(mxEn?.name).toBe("Mexico");
    expect(usEs?.name).toBe("Estados Unidos");
    expect(usEn?.name).toBe("United States");
  });

  it("sorts country options alphabetically in the active locale", () => {
    const esOptions = getCountryOptions("es");
    const esSorted = [...esOptions].sort((a, b) => a.name.localeCompare(b.name, "es"));
    expect(esOptions).toEqual(esSorted);

    const enOptions = getCountryOptions("en");
    const enSorted = [...enOptions].sort((a, b) => a.name.localeCompare(b.name, "en"));
    expect(enOptions).toEqual(enSorted);
  });

  it("uses localized initial placeholders in AUTH_COPY", () => {
    expect(AUTH_COPY.es.countryPlaceholder).toBe("Selecciona un país");
    expect(AUTH_COPY.en.countryPlaceholder).toBe("Select a country");
  });

  it("preserves the existing signup payload contract without adding country", () => {
    const parsed = authSignupSchema.parse({
      email: "owner@example.com",
      password: "Password123!",
      fullName: "Maya López",
      phone: "+52 55 1234 5678",
    });

    expect(parsed).toEqual({
      email: "owner@example.com",
      password: "Password123!",
      fullName: "Maya López",
      phone: "+52 55 1234 5678",
    });
  });
});

describe("business industry selector catalog", () => {
  it("contains the expected centralized business industries within backend max length", () => {
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Cafetería / Restaurante");
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Heladería / Nevería");
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Panadería / Pastelería");
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Barbería / Salón");
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Comercio minorista");
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Servicios");
    expect(BUSINESS_INDUSTRY_OPTIONS).toContain("Otro");

    for (const option of BUSINESS_INDUSTRY_OPTIONS) {
      expect(option.trim().length).toBeGreaterThan(0);
      expect(option.length).toBeLessThanOrEqual(80);
    }
  });

  it("is accepted by businessOnboardingSchema both when selected and when omitted", () => {
    const basePayload = {
      name: "Café Central",
      currency: "MXN",
      timezone: "America/Mexico_City",
      defaultBranch: {
        name: "Sucursal Principal",
        address: "Av. Reforma 123, CDMX",
      },
    };

    const withIndustry = businessOnboardingSchema.parse({
      ...basePayload,
      industry: BUSINESS_INDUSTRY_OPTIONS[0],
    });
    expect(withIndustry.industry).toBe("Cafetería / Restaurante");

    const withoutIndustry = businessOnboardingSchema.parse({
      ...basePayload,
      industry: undefined,
    });
    expect(withoutIndustry.industry).toBeUndefined();
  });
});
