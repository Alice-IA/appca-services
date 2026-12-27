"use client";

import Link from "next/link";
import { useState } from "react";
import { useLocale } from "@/components/locale-provider";
import { getDashboardLoginHref } from "@/lib/config/public-urls";
import type { Locale } from "@/lib/translations";

type BillingCycle = "monthly" | "annual";

interface PricingPlan {
  id: string;
  name: string;
  badge?: string;
  featured?: boolean;
  monthlyMxn: string;
  annualMxn: string;
  description: string;
  features: string[];
}

const PRICING_COPY: Record<
  Locale,
  {
    kicker: string;
    title: string;
    guarantee1: string;
    guarantee2: string;
    billingAria: string;
    monthly: string;
    annual: string;
    perMonth: string;
    perYear: string;
    orWord: string;
    annualSuffix: string;
    discountMonthlyLabel: string;
    cta: string;
    plans: PricingPlan[];
  }
> = {
  es: {
    kicker: "// PRECIOS",
    title: "Elige tu plan ideal",
    guarantee1: "Sin permanencia: cancelas cuando quieres",
    guarantee2: "Sin cargos adicionales",
    billingAria: "Frecuencia de pago",
    monthly: "Mensual",
    annual: "Anual",
    perMonth: "al mes",
    perYear: "al año",
    orWord: "o",
    annualSuffix: "al año (−10 %)",
    discountMonthlyLabel: "10 % de descuento · mensual:",
    cta: "Comienza hoy",
    plans: [
      {
        id: "esencial",
        name: "Esencial",
        monthlyMxn: "$279",
        annualMxn: "$3,013",
        description:
          "Para un local que quiere que los clientes vuelvan más a menudo.",
        features: [
          "Tarjeta de sellos o de puntos con tu diseño",
          "Avisos automáticos: premio listo, cumpleaños, «te echamos de menos» y reseña en Google",
          "Aviso cuando pasan cerca del local",
          "Todo tu equipo, cada uno con su PIN",
          "Informe semanal de actividad",
          "1 sucursal incluida",
        ],
      },
      {
        id: "crecimiento",
        name: "Crecimiento",
        badge: "RECOMENDADO",
        featured: true,
        monthlyMxn: "$549",
        annualMxn: "$5,929",
        description:
          "Para negocios con más movimiento, tiques altos o hasta 3 locales.",
        features: [
          "Todo lo del Esencial",
          "Sellos, puntos o cashback, con niveles Plata y Oro",
          "Todos los avisos, con tus textos y regalos",
          "Invita a un amigo y cupones con QR",
          "Propuestas cada día 25 y 3 avisos al mes, escritos por ti o por nosotros",
          "Hasta 3 locales",
        ],
      },
      {
        id: "enterprise",
        name: "Enterprise",
        monthlyMxn: "$799",
        annualMxn: "$8,629",
        description:
          "De 4 a más locales, con una tarjeta para todos o una por local.",
        features: [
          "Todo lo del plan Crecimiento, en cada local",
          "Una tarjeta común o una por local",
          "Ponemos en marcha cada local y formamos a cada equipo",
          "Más de 10 locales: precio a medida",
        ],
      },
    ],
  },
  en: {
    kicker: "// PRICING",
    title: "Choose your ideal plan",
    guarantee1: "No lock-in: cancel anytime",
    guarantee2: "No hidden fees",
    billingAria: "Billing cycle",
    monthly: "Monthly",
    annual: "Annual",
    perMonth: "per month",
    perYear: "per year",
    orWord: "or",
    annualSuffix: "per year (−10%)",
    discountMonthlyLabel: "10% off · monthly:",
    cta: "Get started today",
    plans: [
      {
        id: "esencial",
        name: "Essential",
        monthlyMxn: "$279",
        annualMxn: "$3,013",
        description:
          "For a single location that wants customers coming back more often.",
        features: [
          "Stamp or points card with your custom design",
          "Automatic alerts: reward ready, birthday, win-back, and Google review",
          "Nearby location notification",
          "Your whole team, each with their own PIN",
          "Weekly activity report",
          "1 location included",
        ],
      },
      {
        id: "crecimiento",
        name: "Growth",
        badge: "RECOMMENDED",
        featured: true,
        monthlyMxn: "$549",
        annualMxn: "$5,929",
        description:
          "For busier businesses, higher tickets, or up to 3 locations.",
        features: [
          "Everything in Essential",
          "Stamps, points, or cashback, with Silver and Gold tiers",
          "All alerts with your own copy and gifts",
          "Refer-a-friend and QR coupons",
          "Monthly campaign ideas and 3 manual campaigns per month",
          "Up to 3 locations",
        ],
      },
      {
        id: "enterprise",
        name: "Enterprise",
        monthlyMxn: "$799",
        annualMxn: "$8,629",
        description:
          "4 or more locations, with one shared card or one per location.",
        features: [
          "Everything in Growth, at every location",
          "One shared card or one per location",
          "Onboarding and staff training for every location",
          "10+ locations: custom pricing",
        ],
      },
    ],
  },
};

export function PricingSection() {
  const { locale } = useLocale();
  const copy = PRICING_COPY[locale];
  const [billing, setBilling] = useState<BillingCycle>("monthly");

  return (
    <section
      id="precios"
      className="relative w-full overflow-hidden bg-[#fbf4f6] pt-7 pb-14 text-[#17171d] sm:pt-9 sm:pb-16"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 56% 36% at 50% 0%, rgba(254, 223, 212, 0.5) 0%, rgba(251, 244, 246, 0) 70%), radial-gradient(ellipse 46% 36% at 88% 78%, rgba(254, 223, 212, 0.4) 0%, rgba(251, 244, 246, 0) 72%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[980px] px-5 sm:px-6">
        <div className="mx-auto max-w-xl text-center">
          <p className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
            {copy.kicker}
          </p>
          <h1 className="mt-1.5 text-[26px] font-medium leading-[1.14] tracking-[-0.025em] text-[#17171d] sm:text-[34px]">
            {copy.title}
          </h1>

          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[12.5px] text-[#17171d]/65">
            <span className="inline-flex items-center gap-1.5">
              <span className="font-semibold text-[#d94f26]">✓</span>
              {copy.guarantee1}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="font-semibold text-[#d94f26]">✓</span>
              {copy.guarantee2}
            </span>
          </div>

          <div className="mt-4 flex justify-center">
            <div
              role="group"
              aria-label={copy.billingAria}
              className="inline-flex items-center rounded-lg border border-[#18181f]/12 bg-white/95 p-0.5 shadow-[0_2px_8px_rgba(24,24,31,0.04)]"
            >
              <button
                type="button"
                onClick={() => setBilling("monthly")}
                aria-pressed={billing === "monthly"}
                className={`cursor-pointer rounded-[6px] px-4 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] transition-all duration-150 ${
                  billing === "monthly"
                    ? "bg-[#d94f26] text-white shadow-xs"
                    : "text-[#17171d]/60 hover:text-[#17171d]"
                }`}
              >
                {copy.monthly}
              </button>
              <button
                type="button"
                onClick={() => setBilling("annual")}
                aria-pressed={billing === "annual"}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[6px] px-4 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] transition-all duration-150 ${
                  billing === "annual"
                    ? "bg-[#d94f26] text-white shadow-xs"
                    : "text-[#17171d]/60 hover:text-[#17171d]"
                }`}
              >
                <span>{copy.annual}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[9px] ${
                    billing === "annual"
                      ? "bg-white/20 text-white"
                      : "bg-[#fef2ed] text-[#c84b28]"
                  }`}
                >
                  −10 %
                </span>
              </button>
            </div>
          </div>
        </div>

        <div className="mt-7 grid grid-cols-1 items-stretch gap-5 lg:grid-cols-3">
          {copy.plans.map((plan) => {
            const isFeatured = Boolean(plan.featured);
            return (
              <article
                key={plan.id}
                className={`relative flex flex-col justify-between rounded-2xl border p-5 transition-all duration-200 sm:p-6 ${
                  isFeatured
                    ? "border-[#17171d] bg-[#14151a] text-white shadow-[0_20px_48px_rgba(20,21,26,0.2)] lg:-translate-y-1.5"
                    : "border-[#18181f]/10 bg-white/94 text-[#17171d] shadow-[0_10px_28px_rgba(24,24,31,0.05)] hover:border-[#d94f26]/35"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2
                      className={`font-mono text-[11px] font-semibold uppercase tracking-[0.14em] ${
                        isFeatured ? "text-white/75" : "text-[#c84b28]"
                      }`}
                    >
                      {plan.name}
                    </h2>
                    {plan.badge && (
                      <span className="rounded-full bg-[#d94f26] px-2.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-white">
                        {plan.badge}
                      </span>
                    )}
                  </div>

                  <div className="mt-3">
                    {billing === "monthly" ? (
                      <>
                        <div className="flex items-center gap-2">
                          <span className="text-[32px] font-semibold leading-none tracking-[-0.03em]">
                            {plan.monthlyMxn}
                          </span>
                          <div
                            className={`text-[11px] leading-tight ${
                              isFeatured ? "text-white/65" : "text-[#17171d]/55"
                            }`}
                          >
                            <div className="font-mono font-medium">MXN</div>
                            <div>{copy.perMonth}</div>
                          </div>
                        </div>
                        <p
                          className={`mt-1.5 text-[11.5px] ${
                            isFeatured ? "text-white/55" : "text-[#17171d]/55"
                          }`}
                        >
                          {copy.orWord}{" "}
                          <strong
                            className={
                              isFeatured
                                ? "font-semibold text-white/90"
                                : "font-semibold text-[#17171d]"
                            }
                          >
                            {plan.annualMxn} MXN
                          </strong>{" "}
                          {copy.annualSuffix}
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-2">
                          <span className="text-[32px] font-semibold leading-none tracking-[-0.03em]">
                            {plan.annualMxn}
                          </span>
                          <div
                            className={`text-[11px] leading-tight ${
                              isFeatured ? "text-white/65" : "text-[#17171d]/55"
                            }`}
                          >
                            <div className="font-mono font-medium">MXN</div>
                            <div>{copy.perYear}</div>
                          </div>
                        </div>
                        <p
                          className={`mt-1.5 text-[11.5px] ${
                            isFeatured ? "text-white/55" : "text-[#17171d]/55"
                          }`}
                        >
                          {copy.discountMonthlyLabel}{" "}
                          <strong
                            className={
                              isFeatured
                                ? "font-semibold text-white/90"
                                : "font-semibold text-[#17171d]"
                            }
                          >
                            {plan.monthlyMxn} MXN
                          </strong>
                        </p>
                      </>
                    )}
                  </div>

                  <p
                    className={`mt-3 border-b pb-3.5 text-[12.5px] leading-snug ${
                      isFeatured
                        ? "border-white/10 text-white/70"
                        : "border-[#18181f]/8 text-[#17171d]/65"
                    }`}
                  >
                    {plan.description}
                  </p>

                  <ul className="mt-4 space-y-2 text-[12.5px] leading-snug">
                    {plan.features.map((label) => (
                      <li key={label} className="flex items-start gap-2">
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 font-semibold text-[#d94f26]"
                        >
                          ✓
                        </span>
                        <span
                          className={
                            isFeatured ? "text-white/88" : "text-[#17171d]/82"
                          }
                        >
                          {label}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-5 pt-2">
                  <Link
                    href={getDashboardLoginHref()}
                    className={`flex w-full items-center justify-center rounded-[8px] px-4 py-2.5 text-[13px] font-medium transition-all duration-150 hover:-translate-y-[1px] ${
                      isFeatured
                        ? "bg-[#d94f26] text-white shadow-[0_6px_18px_rgba(217,79,38,0.38)] hover:bg-[#c84b28]"
                        : "border border-[#d94f26] bg-white text-[#c84b28] hover:bg-[#d94f26] hover:text-white"
                    }`}
                  >
                    {copy.cta}
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
