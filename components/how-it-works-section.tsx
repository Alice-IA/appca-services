"use client";

import Image from "next/image";
import { useState } from "react";
import { CardDesigner, type ProgramType } from "@/components/card-designer";
import { useLocale } from "@/components/locale-provider";
import type { Locale } from "@/lib/translations";

/* ============================================================================
   Data Definitions (Direct Mexican-Spanish copy, zero fluff)
   ============================================================================ */

interface StepItem {
  number: number;
  title: string;
  description: string;
  imageSrc: string;
  imageAlt: string;
  variant: "laptop" | "wallet" | "scan" | "terminal";
}

const STEPS: StepItem[] = [
  {
    number: 1,
    title: "Diseña tu tarjeta",
    description:
      "Desde tu panel defines el nombre de tu negocio, colores, sellos y el premio. Queda lista en 3 minutos.",
    imageSrc: "/images/step-1-design.png",
    imageAlt:
      "Laptop mostrando el panel de Pulso para diseñar la tarjeta digital",
    variant: "laptop",
  },
  {
    number: 2,
    title: "El cliente la guarda",
    description:
      "Escanea un QR en tu mostrador y la agrega a Apple Wallet o Google Wallet, sin bajar ninguna app.",
    imageSrc: "/images/step-2-wallet.png",
    imageAlt:
      "iPhone mostrando la tarjeta digital de fidelidad guardada en Apple Wallet",
    variant: "wallet",
  },
  {
    number: 3,
    title: "Sella o canjea",
    description:
      "En caja, tu equipo usa el celular del local: escanea el QR del cliente y suma visitas, puntos o saldo.",
    imageSrc: "/images/step-3-scan.png",
    imageAlt:
      "Celular de caja escaneando el código QR del cliente para sumar puntos, cashback o visitas",
    variant: "scan",
  },
  {
    number: 4,
    title: "Paga y regresa",
    description:
      "El cliente paga en tu terminal de siempre y tú recibes informes claros y avisos automáticos para activar ventas.",
    imageSrc: "/images/step-4-terminal.png",
    imageAlt:
      "Terminal de pago física con confirmación exitosa de compra y acumulación de puntos",
    variant: "terminal",
  },
];

const AUDIENCE_CARDS = [
  {
    id: "cliente",
    title: "Para el cliente",
    description:
      "Siempre a la mano en su Wallet. Acumula, canjea sin tarjetas de cartón perdidas y recibe avisos útiles cuando está cerca de su premio.",
    surface: "bg-[#fff0e8] border-[#ecd0c0]/70",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    ),
  },
  {
    id: "equipo",
    title: "Para tu equipo",
    description:
      "Cero capacitación ni aparatos nuevos. En 5 segundos abren el móvil de la caja, escanean la tarjeta y suman o descuentan el premio.",
    surface: "bg-[#f0f0f9] border-[#d6d7ec]/80",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 9l2-4h14l2 4" />
        <path d="M3 9v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9" />
        <path d="M9 21v-6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6" />
      </svg>
    ),
  },
  {
    id: "dueno",
    title: "Para ti, el dueño",
    description:
      "Más clientes que vuelven, control real de quién visita tu local, reportes simples y avisos automáticos para llenar tus días flojos.",
    surface: "bg-[#edf5f0] border-[#cde1d5]/85",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 3v18h18" />
        <path d="M7 16v-4" />
        <path d="M12 16V8" />
        <path d="M17 16v-7" />
      </svg>
    ),
  },
] as const;

interface MechanicCard {
  id: ProgramType;
  badge: string;
  title: string;
  headline: string;
  whatItRewards: string;
  bestFor: string;
  example: string;
  imageSrc: string;
  imageAlt: string;
  backBg: string;
  backTitle: string;
  backMetric: string;
  backDetail: string;
}

const MECHANICS: MechanicCard[] = [
  {
    id: "puntos",
    badge: "PUNTOS",
    title: "Tarjeta de puntos",
    headline: "Premia cada peso que gastan.",
    whatItRewards: "El monto de cada compra (ej. 1 punto por cada $10 MXN).",
    bestFor: "Restaurantes, taquerías, bares y tiendas con tickets variados.",
    example: "“Junta 300 puntos y canjea un platillo o bebida gratis.”",
    imageSrc: "/images/card-puntos.jpg",
    imageAlt:
      "Tarjeta digital de puntos de Hamburguesas la Central con 640 puntos acumulados",
    backBg: "#7f1016",
    backTitle: "Hamburguesas la Central",
    backMetric: "640 PUNTOS",
    backDetail: "Escanea en caja para sumar o canjear puntos",
  },
  {
    id: "cashback",
    badge: "CASHBACK",
    title: "Cashback",
    headline: "Devuelve saldo para su siguiente visita.",
    whatItRewards: "Un porcentaje directo de la cuenta (2 % a 10 %).",
    bestFor:
      "Tiendas, estéticas y negocios que buscan subir el ticket promedio.",
    example:
      "“Recibe 5 % de cashback en cada compra para gastar cuando vuelvas.”",
    imageSrc: "/images/card-cashback.jpg",
    imageAlt:
      "Tarjeta digital de cashback de Café Central con 5 % y $27.70 MXN de saldo disponible",
    backBg: "#184234",
    backTitle: "Café Central",
    backMetric: "5 % CASHBACK · $27.70 MXN",
    backDetail: "Escanea en caja para acumular o usar tu saldo",
  },
  {
    id: "visitas",
    badge: "VISITAS",
    title: "Tarjeta de visitas",
    headline: "Premia la constancia visita a visita.",
    whatItRewards: "Cada ida al negocio, sin importar el monto del ticket.",
    bestFor: "Cafeterías, panaderías, barberías, heladerías y autolavados.",
    example: "“Junta 5 visitas y llévate tu recompensa gratis.”",
    imageSrc: "/images/card-visitas.jpg",
    imageAlt:
      "Tarjeta digital de visitas de Barbería Central con 4 de 5 visitas para un corte gratis",
    backBg: "#0c2044",
    backTitle: "Barbería Central",
    backMetric: "4 DE 5 VISITAS",
    backDetail: "Te falta 1 visita para un corte gratis",
  },
];

function MiniBackQr() {
  const rows = [
    "1111101011111",
    "1000100110001",
    "1010101010101",
    "1000101110001",
    "1111101011111",
    "0000001100000",
    "1011010110101",
    "0100101001010",
    "1111101101101",
    "1000100010011",
    "1010101101010",
    "1000101010101",
    "1111101011011",
  ];
  return (
    <svg
      viewBox="0 0 13 13"
      className="h-[62px] w-[62px] text-[#17171d]"
      aria-hidden="true"
    >
      {rows.map((row, y) =>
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

const HIW_TEXT: Record<
  Locale,
  {
    kicker: string;
    titlePrefix: string;
    titleHighlight: string;
    subtitle: string;
    steps: Record<number, { title: string; description: string; imageAlt: string }>;
    chipPoints: string;
    chipCashback: string;
    chipVisit: string;
    audience: Record<string, { title: string; description: string }>;
    mechanicsKicker: string;
    mechanicsTitle: string;
    mechanicsSubtitle: string;
    whatItRewardsLabel: string;
    bestForLabel: string;
    exampleLabel: string;
    tryPrefix: string;
    mechanics: Record<
      ProgramType,
      {
        badge: string;
        title: string;
        headline: string;
        whatItRewards: string;
        bestFor: string;
        example: string;
        backMetric: string;
        backDetail: string;
      }
    >;
  }
> = {
  es: {
    kicker: "CÓMO FUNCIONA",
    titlePrefix: "Tu programa de lealtad",
    titleHighlight: "en 4 pasos",
    subtitle:
      "Crea tu tarjeta, compártela con tus clientes y fideliza con puntos, cashback o visitas desde el celular de tu caja.",
    steps: {
      1: {
        title: "Diseña tu tarjeta",
        description:
          "Desde tu panel defines el nombre de tu negocio, colores, sellos y el premio. Queda lista en 3 minutos.",
        imageAlt:
          "Laptop mostrando el panel de Appca para diseñar la tarjeta digital",
      },
      2: {
        title: "El cliente la guarda",
        description:
          "Escanea un QR en tu mostrador y la agrega a Apple Wallet o Google Wallet, sin bajar ninguna app.",
        imageAlt:
          "iPhone mostrando la tarjeta digital de fidelidad guardada en Apple Wallet",
      },
      3: {
        title: "Sella o canjea",
        description:
          "En caja, tu equipo usa el celular del local: escanea el QR del cliente y suma visitas, puntos o saldo.",
        imageAlt:
          "Celular de caja escaneando el código QR del cliente para sumar puntos, cashback o visitas",
      },
      4: {
        title: "Paga y regresa",
        description:
          "El cliente paga en tu terminal de siempre y tú recibes informes claros y avisos automáticos para activar ventas.",
        imageAlt:
          "Terminal de pago física con confirmación exitosa de compra y acumulación de puntos",
      },
    },
    chipPoints: "+ Puntos",
    chipCashback: "Cashback",
    chipVisit: "Visita",
    audience: {
      cliente: {
        title: "Para el cliente",
        description:
          "Siempre a la mano en su Wallet. Acumula, canjea sin tarjetas de cartón perdidas y recibe avisos útiles cuando está cerca de su premio.",
      },
      equipo: {
        title: "Para tu equipo",
        description:
          "Cero capacitación ni aparatos nuevos. En 5 segundos abren el móvil de la caja, escanean la tarjeta y suman o descuentan el premio.",
      },
      dueno: {
        title: "Para ti, el dueño",
        description:
          "Más clientes que vuelven, control real de quién visita tu local, reportes simples y avisos automáticos para llenar tus días flojos.",
      },
    },
    mechanicsKicker: "// ELIGE TU MECÁNICA",
    mechanicsTitle: "Tres formas de fidelizar, elige la tuya.",
    mechanicsSubtitle:
      "Cada negocio funciona distinto. Aquí ves la diferencia clara entre puntos, cashback y visitas para elegir la que mejor se adapta a tu mostrador.",
    whatItRewardsLabel: "Qué premia",
    bestForLabel: "Ideal para",
    exampleLabel: "Ejemplo real",
    tryPrefix: "Probar con",
    mechanics: {
      puntos: {
        badge: "puntos",
        title: "Tarjeta de puntos",
        headline: "Premia cada peso que gastan.",
        whatItRewards: "El monto de cada compra (ej. 1 punto por cada $10 MXN).",
        bestFor: "Restaurantes, taquerías, bares y tiendas con tickets variados.",
        example: "“Junta 300 puntos y canjea un platillo o bebida gratis.”",
        backMetric: "640 PUNTOS",
        backDetail: "Escanea en caja para sumar o canjear puntos",
      },
      cashback: {
        badge: "cashback",
        title: "Cashback",
        headline: "Devuelve saldo para su siguiente visita.",
        whatItRewards: "Un porcentaje directo de la cuenta (2 % a 10 %).",
        bestFor:
          "Tiendas, estéticas y negocios que buscan subir el ticket promedio.",
        example:
          "“Recibe 5 % de cashback en cada compra para gastar cuando vuelvas.”",
        backMetric: "5 % CASHBACK · $27.70 MXN",
        backDetail: "Escanea en caja para acumular o usar tu saldo",
      },
      visitas: {
        badge: "visitas",
        title: "Tarjeta de visitas",
        headline: "Premia la constancia visita a visita.",
        whatItRewards: "Cada ida al negocio, sin importar el monto del ticket.",
        bestFor: "Cafeterías, panaderías, barberías, heladerías y autolavados.",
        example: "“Junta 5 visitas y llévate tu recompensa gratis.”",
        backMetric: "4 DE 5 VISITAS",
        backDetail: "Te falta 1 visita para un corte gratis",
      },
    },
  },
  en: {
    kicker: "HOW IT WORKS",
    titlePrefix: "Your loyalty program",
    titleHighlight: "in 4 steps",
    subtitle:
      "Create your card, share it with your customers, and reward visits, points, or cashback right from your counter phone.",
    steps: {
      1: {
        title: "Design your card",
        description:
          "Set your business name, colors, stamps, and reward from your dashboard. Ready in 3 minutes.",
        imageAlt:
          "Laptop displaying the Appca dashboard to design your digital loyalty card",
      },
      2: {
        title: "Customer saves it",
        description:
          "They scan a QR code at your counter and add it to Apple Wallet or Google Wallet—no app download.",
        imageAlt:
          "iPhone displaying the digital loyalty card saved in Apple Wallet",
      },
      3: {
        title: "Stamp or redeem",
        description:
          "At checkout, your team uses the store phone: scan the customer's QR and add visits, points, or balance.",
        imageAlt:
          "Counter phone scanning a customer QR code to add points, cashback, or visits",
      },
      4: {
        title: "Pay and return",
        description:
          "Customers pay on your existing terminal while you get clear reports and automatic alerts to drive repeat sales.",
        imageAlt:
          "Physical payment terminal confirming purchase and loyalty points earned",
      },
    },
    chipPoints: "+ Points",
    chipCashback: "Cashback",
    chipVisit: "Visit",
    audience: {
      cliente: {
        title: "For the customer",
        description:
          "Always ready in their Wallet. Earn and redeem without lost paper cards, and get helpful alerts when close to a reward.",
      },
      equipo: {
        title: "For your team",
        description:
          "Zero training or extra hardware. In 5 seconds they open the counter phone, scan the card, and add or redeem rewards.",
      },
      dueno: {
        title: "For you, the owner",
        description:
          "More repeat customers, real visibility into who visits your store, simple reports, and automatic alerts for slow days.",
      },
    },
    mechanicsKicker: "// CHOOSE YOUR MECHANIC",
    mechanicsTitle: "Three ways to reward loyalty—pick yours.",
    mechanicsSubtitle:
      "Every business runs differently. Compare points, cashback, and visits to pick the model that fits your counter best.",
    whatItRewardsLabel: "Rewards",
    bestForLabel: "Best for",
    exampleLabel: "Example",
    tryPrefix: "Try with",
    mechanics: {
      puntos: {
        badge: "points",
        title: "Points card",
        headline: "Reward every dollar spent.",
        whatItRewards: "Every purchase amount (e.g. 1 point per $10 MXN).",
        bestFor: "Restaurants, bars, and retail stores with varied tickets.",
        example: "“Collect 300 points and redeem a free dish or drink.”",
        backMetric: "640 POINTS",
        backDetail: "Scan at checkout to earn or redeem points",
      },
      cashback: {
        badge: "cashback",
        title: "Cashback",
        headline: "Give credit back for their next visit.",
        whatItRewards: "A direct percentage of the bill (2% to 10%).",
        bestFor: "Retail, salons, and businesses looking to lift average ticket.",
        example: "“Get 5% cashback on every purchase to spend next time.”",
        backMetric: "5% CASHBACK · $27.70 MXN",
        backDetail: "Scan at checkout to earn or spend your balance",
      },
      visitas: {
        badge: "visits",
        title: "Visits card",
        headline: "Reward loyalty visit by visit.",
        whatItRewards: "Every visit to your store, regardless of ticket size.",
        bestFor: "Coffee shops, bakeries, barbershops, ice cream & car washes.",
        example: "“Collect 5 visits and get your reward free.”",
        backMetric: "4 OF 5 VISITS",
        backDetail: "1 visit left for a free haircut",
      },
    },
  },
};

export function HowItWorksSection() {
  const { locale } = useLocale();
  const copy = HIW_TEXT[locale];
  const [designerProgram, setDesignerProgram] =
    useState<ProgramType>("visitas");

  const handleTryProgram = (program: ProgramType) => {
    setDesignerProgram(program);
    const el = document.getElementById("disena-tu-tarjeta");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <section
      id="como-funciona"
      className="relative w-full overflow-hidden bg-[#fbf4f6] pt-10 pb-20 text-[#17171d] sm:pt-14 sm:pb-28"
    >
      {/* Subtle ambient blush-peach continuity matching the hero */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 55% 32% at 88% 8%, rgba(254, 223, 212, 0.45) 0%, rgba(251, 244, 246, 0) 70%), radial-gradient(ellipse 52% 35% at 10% 62%, rgba(254, 223, 212, 0.42) 0%, rgba(251, 244, 246, 0) 72%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1140px] space-y-20 px-5 sm:px-8 lg:space-y-24">
        {/* ================================================================
            BLOCK 1: 4 Pasos Numerados (Rediseñado con assets 3D)
            ================================================================ */}
        <div>
          <div className="mx-auto max-w-2xl text-center">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#d94f26]/16 bg-[#fef2ed] px-3.5 py-1 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28] shadow-[0_2px_10px_rgba(217,79,38,0.08)]">
              <span aria-hidden="true">✦</span>
              <span>{copy.kicker}</span>
            </div>
            <h1 className="mt-4 text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] text-[#17171d] sm:text-[42px]">
              {copy.titlePrefix}{" "}
              <span className="text-[#d94f26]">{copy.titleHighlight}</span>
            </h1>
            <p className="mx-auto mt-3 max-w-xl text-[15px] leading-relaxed text-[#17171d]/65 sm:text-[15.5px]">
              {copy.subtitle}
            </p>
          </div>

          <div className="relative mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
            {STEPS.map((step, index) => {
              const st = copy.steps[step.number] ?? step;
              return (
              <div key={step.number} className="relative flex flex-col">
                <article className="relative z-10 flex h-full flex-col rounded-[26px] border border-[#18181f]/8 bg-white/92 p-5 pb-6 backdrop-blur-md shadow-[0_14px_38px_rgba(24,24,31,0.05)] transition-all duration-200 hover:-translate-y-1 hover:border-[#d94f26]/30 hover:shadow-[0_18px_42px_rgba(217,79,38,0.09)]">
                  {/* Top-left numbered badge */}
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#d94f26]/14 bg-[#fef2ed] font-mono text-[13px] font-semibold text-[#c84b28] shadow-[0_2px_6px_rgba(217,79,38,0.08)]">
                    {step.number}
                  </span>

                  {/* 3D Asset Visual Stage */}
                  <div className="relative my-3 flex h-[176px] w-full items-center justify-center">
                    {/* Subtle warm spotlight glow behind asset */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-4 rounded-full opacity-60 blur-2xl"
                      style={{
                        background:
                          "radial-gradient(circle, rgba(254,215,198,0.65) 0%, rgba(255,255,255,0) 72%)",
                      }}
                    />

                    {step.variant === "scan" ? (
                      <>
                        <div
                          className="relative h-[168px] w-[142px] -translate-x-7"
                          style={{
                            maskImage:
                              "linear-gradient(to bottom, black 80%, transparent 100%)",
                            WebkitMaskImage:
                              "linear-gradient(to bottom, black 80%, transparent 100%)",
                          }}
                        >
                          <Image
                            src={step.imageSrc}
                            alt={st.imageAlt}
                            fill
                            sizes="180px"
                            className="object-contain"
                          />
                        </div>
                        {/* Floating action chips matching reference visual */}
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute right-0 top-4 z-20 flex flex-col gap-1.5"
                        >
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#18181f]/8 bg-white/96 px-2.5 py-1 text-[11px] font-medium text-[#17171d] shadow-[0_4px_12px_rgba(24,24,31,0.08)]">
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#fef2ed] text-[9px] text-[#d94f26]">
                              ★
                            </span>
                            {copy.chipPoints}
                          </span>
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#18181f]/8 bg-white/96 px-2.5 py-1 text-[11px] font-medium text-[#17171d] shadow-[0_4px_12px_rgba(24,24,31,0.08)]">
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#fef2ed] font-mono text-[9px] font-bold text-[#d94f26]">
                              %
                            </span>
                            {copy.chipCashback}
                          </span>
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#18181f]/8 bg-white/96 px-2.5 py-1 text-[11px] font-medium text-[#17171d] shadow-[0_4px_12px_rgba(24,24,31,0.08)]">
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#d94f26] text-[9px] font-bold text-white">
                              ✓
                            </span>
                            {copy.chipVisit}
                          </span>
                        </div>
                      </>
                    ) : step.variant === "wallet" ? (
                      <div
                        className="relative h-[170px] w-[168px]"
                        style={{
                          maskImage:
                            "linear-gradient(to bottom, black 82%, transparent 100%)",
                          WebkitMaskImage:
                            "linear-gradient(to bottom, black 82%, transparent 100%)",
                        }}
                      >
                        <Image
                          src={step.imageSrc}
                          alt={step.imageAlt}
                          fill
                          sizes="200px"
                          className="object-contain"
                        />
                      </div>
                    ) : step.variant === "laptop" ? (
                      <div className="relative h-[160px] w-[212px]">
                        <Image
                          src={step.imageSrc}
                          alt={step.imageAlt}
                          fill
                          sizes="240px"
                          className="object-contain"
                        />
                      </div>
                    ) : (
                      <div className="relative h-[156px] w-[156px]">
                        <Image
                          src={step.imageSrc}
                          alt={step.imageAlt}
                          fill
                          sizes="180px"
                          className="object-contain"
                        />
                      </div>
                    )}
                  </div>

                  {/* Step Title & Copy */}
                  <h2 className="mt-1 text-[17.5px] font-semibold leading-snug tracking-[-0.02em] text-[#17171d]">
                    {st.title}
                  </h2>
                  <p className="mt-2 text-[13.5px] leading-relaxed text-[#17171d]/65">
                    {st.description}
                  </p>
                </article>

                {/* Subtle curved coral connector arc between cards on desktop */}
                {index < STEPS.length - 1 && (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 40 24"
                    fill="none"
                    className="pointer-events-none absolute -right-7 top-[42%] z-0 hidden h-6 w-9 lg:block"
                  >
                    <path
                      d="M2 16C12 4 28 4 38 16"
                      stroke="#d94f26"
                      strokeOpacity="0.45"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  </svg>
                )}
              </div>
              );
            })}
          </div>

          {/* ==============================================================
              BLOCK 2: Para el cliente / Para tu equipo / Para ti, el dueño
              ============================================================== */}
          <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3 lg:gap-5">
            {AUDIENCE_CARDS.map((card) => {
              const ac = copy.audience[card.id] ?? card;
              return (
              <div
                key={card.id}
                className={`flex items-start gap-4 rounded-2xl border p-5 backdrop-blur-sm shadow-[0_6px_22px_rgba(24,24,31,0.03)] ${card.surface}`}
              >
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-[#d94f26] shadow-[0_2px_10px_rgba(24,24,31,0.06)]">
                  {card.icon}
                </div>
                <div>
                  <h3 className="text-[15.5px] font-semibold tracking-[-0.015em] text-[#17171d]">
                    {ac.title}
                  </h3>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#17171d]/65">
                    {ac.description}
                  </p>
                </div>
              </div>
              );
            })}
          </div>
        </div>

        {/* ================================================================
            BLOCK 3: Diferencias entre Puntos, Cashback y Visitas
            ================================================================ */}
        <div>
          <div className="max-w-2xl">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
              {copy.mechanicsKicker}
            </p>
            <h2 className="mt-2.5 text-[28px] font-medium leading-[1.15] tracking-[-0.025em] text-[#17171d] sm:text-[36px]">
              {copy.mechanicsTitle}
            </h2>
            <p className="mt-2.5 text-[15px] leading-relaxed text-[#17171d]/65">
              {copy.mechanicsSubtitle}
            </p>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-3">
            {MECHANICS.map((item) => {
              const mc = copy.mechanics[item.id] ?? item;
              return (
              <article
                key={item.id}
                className="flex flex-col justify-between rounded-2xl border border-[#18181f]/10 bg-white/85 p-5 backdrop-blur-sm shadow-[0_10px_30px_rgba(24,24,31,0.04)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#d94f26]/40"
              >
                <div>
                  <div
                    tabIndex={0}
                    aria-label={`${mc.title}`}
                    className="mechanic-card-scene aspect-[17/10] w-full cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/50"
                  >
                    <div className="mechanic-card-inner relative h-full w-full">
                      {/* Front Face */}
                      <div className="mechanic-card-face absolute inset-0 overflow-hidden rounded-xl shadow-[0_12px_26px_rgba(23,23,29,0.16)]">
                        <Image
                          src={item.imageSrc}
                          alt={item.imageAlt}
                          fill
                          sizes="(min-width: 768px) 340px, 100vw"
                          className="object-cover"
                        />
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-white/0 via-white/8 to-white/18 opacity-60"
                        />
                      </div>

                      {/* Back Face (Wallet Pass QR Back) */}
                      <div
                        className="mechanic-card-face mechanic-card-back absolute inset-0 flex items-center gap-4 overflow-hidden rounded-xl border border-white/15 p-4 text-white shadow-[0_14px_30px_rgba(23,23,29,0.22)]"
                        style={{ backgroundColor: item.backBg }}
                      >
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/12 via-transparent to-black/25"
                        />
                        <div className="relative z-10 shrink-0 rounded-lg bg-white p-2 shadow-sm">
                          <MiniBackQr />
                        </div>
                        <div className="relative z-10 min-w-0 flex-1">
                          <p className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-white/70">
                            {mc.backMetric}
                          </p>
                          <p className="mt-0.5 truncate text-[14px] font-semibold text-white">
                            {item.backTitle}
                          </p>
                          <p className="mt-1 text-[11px] leading-snug text-white/78">
                            {mc.backDetail}
                          </p>
                          <p className="mt-2 font-mono text-[8.5px] uppercase tracking-[0.12em] text-white/55">
                            APPLE &amp; GOOGLE WALLET
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  <h3 className="mt-5 text-[18px] font-semibold tracking-[-0.015em] text-[#17171d]">
                    {mc.title}
                  </h3>
                  <p className="mt-1 text-[14px] font-medium text-[#c84b28]">
                    {mc.headline}
                  </p>

                  <dl className="mt-4 space-y-2.5 border-t border-[#18181f]/8 pt-4 text-[13px] leading-snug">
                    <div>
                      <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#17171d]/45">
                        {copy.whatItRewardsLabel}
                      </dt>
                      <dd className="mt-0.5 text-[#17171d]/80">
                        {mc.whatItRewards}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#17171d]/45">
                        {copy.bestForLabel}
                      </dt>
                      <dd className="mt-0.5 text-[#17171d]/80">
                        {mc.bestFor}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#17171d]/45">
                        {copy.exampleLabel}
                      </dt>
                      <dd className="mt-0.5 text-[#17171d]/75 italic">
                        {mc.example}
                      </dd>
                    </div>
                  </dl>
                </div>

                <button
                  type="button"
                  onClick={() => handleTryProgram(item.id)}
                  className="mt-5 inline-flex w-full cursor-pointer items-center justify-center rounded-[8px] border border-[#18181f]/14 bg-[#fbf4f6] px-4 py-2 text-[13px] font-medium text-[#17171d] transition-all duration-150 hover:border-[#d94f26] hover:bg-[#fef2ed] hover:text-[#c84b28]"
                >
                  {copy.tryPrefix} {mc.badge.toLowerCase()} ↓
                </button>
              </article>
              );
            })}
          </div>
        </div>

        {/* ================================================================
            BLOCK 4: Diseña tu tarjeta (Interactive studio inspired by Tornaclub)
            ================================================================ */}
        <CardDesigner
          selectedProgram={designerProgram}
          onProgramChange={setDesignerProgram}
        />
      </div>
    </section>
  );
}
