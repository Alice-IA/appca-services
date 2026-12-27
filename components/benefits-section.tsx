"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useLocale } from "@/components/locale-provider";
import type { Locale } from "@/lib/translations";

interface BenefitItem {
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  icon: ReactNode;
}

const BENEFITS: BenefitItem[] = [
  {
    id: "que-vuelvan",
    eyebrow: "01 · PRESENCIA DIARIA",
    title: "Sin apps.",
    description:
      "La tarjeta vive en el Wallet del cliente, no en una app que se olvida. Cada vez que abre el teléfono ve tu negocio.",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="5" width="20" height="14" rx="3" />
        <path d="M2 10h20" />
        <path d="M16 14h2" />
      </svg>
    ),
  },
  {
    id: "tus-reglas",
    eyebrow: "02 · CONTROL TOTAL",
    title: "Tú defines las reglas.",
    description:
      "Tú pones cuántos puntos se ganan por compra y cuánto se puede canjear. El sistema nunca toca el dinero; el cliente paga en tu terminal física y tú decides cuándo se descuentan puntos.",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <line x1="4" y1="21" x2="4" y2="14" />
        <line x1="4" y1="10" x2="4" y2="3" />
        <line x1="12" y1="21" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12" y2="3" />
        <line x1="20" y1="21" x2="20" y2="16" />
        <line x1="20" y1="12" x2="20" y2="3" />
        <line x1="1" y1="14" x2="7" y2="14" />
        <line x1="9" y1="8" x2="15" y2="8" />
        <line x1="17" y1="16" x2="23" y2="16" />
      </svg>
    ),
  },
  {
    id: "sin-configuracion",
    eyebrow: "03 · LISTO EN MINUTOS",
    title: "Sin configuración.",
    description:
      "Creas la tarjeta, compartes el QR y listo. El empleado solo necesita capturar el monto y escanear el QR del cliente para acreditar o redimir.",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 7V5a2 2 0 0 1 2-2h2" />
        <path d="M17 3h2a2 2 0 0 1 2 2v2" />
        <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
        <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
        <rect x="7" y="7" width="4" height="4" rx="0.6" />
        <rect x="13" y="7" width="4" height="4" rx="0.6" />
        <rect x="7" y="13" width="4" height="4" rx="0.6" />
        <path d="M13 13h4v4h-4z" />
      </svg>
    ),
  },
  {
    id: "sabes-que-pasa",
    eyebrow: "04 · VISIBILIDAD REAL",
    title: "Sabes qué pasa.",
    description:
      "Ves cuántos clientes tienen tu tarjeta, cuántos vuelven y cuánto gastan, sin necesitar un sistema de punto de venta nuevo.",
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 3v18h18" />
        <path d="M7 15l4-4 3 3 5-6" />
        <path d="M16 8h3v3" />
      </svg>
    ),
  },
];

interface SmartAlertItem {
  id: string;
  title: string;
  description: string;
  icon: ReactNode;
}

const SMART_ALERTS: SmartAlertItem[] = [
  {
    id: "premio-listo",
    title: "¡Premio listo!",
    description: "Ya puedes canjear tu recompensa.",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="8" width="18" height="4" rx="1" />
        <path d="M12 8v13" />
        <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
        <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
      </svg>
    ),
  },
  {
    id: "cumpleanos",
    title: "¡Feliz cumpleaños!",
    description: "Tienes un regalo especial hoy.",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8" />
        <path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1" />
        <path d="M2 21h20" />
        <path d="M7 8v3" />
        <path d="M12 8v3" />
        <path d="M17 8v3" />
        <path d="M7 4h.01" />
        <path d="M12 4h.01" />
        <path d="M17 4h.01" />
      </svg>
    ),
  },
  {
    id: "te-echamos-de-menos",
    title: "Te echamos de menos",
    description: "Hace tiempo que no te vemos. ¡Vuelve pronto!",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      </svg>
    ),
  },
  {
    id: "estas-cerca",
    title: "Estás cerca",
    description: "Pásate por un café, estás a solo 300 m.",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
        <circle cx="12" cy="10" r="3" />
      </svg>
    ),
  },
  {
    id: "opinion",
    title: "Cuéntanos tu opinión",
    description: "Déjanos una reseña y ayúdanos a mejorar.",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    ),
  },
  {
    id: "invita-amigo",
    title: "Invita a un amigo",
    description: "Ambos reciben puntos extra.",
    icon: (
      <svg
        width="18"
        height="18"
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
        <line x1="19" y1="8" x2="19" y2="14" />
        <line x1="22" y1="11" x2="16" y2="11" />
      </svg>
    ),
  },
  {
    id: "nuevo-nivel",
    title: "Nuevo nivel",
    description: "¡Felicidades! Ahora tienes mejores beneficios.",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
        <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
        <path d="M4 22h16" />
        <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
        <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
        <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
      </svg>
    ),
  },
  {
    id: "promo-mes",
    title: "Promo del mes",
    description: "Disfruta hoy de un 2x1 en bebidas.",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
    ),
  },
];

const BENEFITS_TEXT: Record<
  Locale,
  {
    kicker: string;
    title: string;
    subtitle: string;
    benefits: Record<string, { eyebrow: string; title: string; description: string }>;
    alertsKicker: string;
    alertsTitle: string;
    alertsSubtitle: string;
    alerts: Record<string, { title: string; description: string }>;
    resultKicker: string;
    resultTitle: string;
    ctaDesign: string;
    ctaPricing: string;
  }
> = {
  es: {
    kicker: "// BENEFICIOS",
    title: "Pensado para que vuelvan, sin complicarte el día.",
    subtitle:
      "Un programa de lealtad que funciona en tu mostrador desde el primer día, sin apps extra ni hardware costoso.",
    benefits: {
      "que-vuelvan": {
        eyebrow: "01 · PRESENCIA DIARIA",
        title: "Sin apps.",
        description:
          "La tarjeta vive en el Wallet del cliente, no en una app que se olvida. Cada vez que abre el teléfono ve tu negocio.",
      },
      "tus-reglas": {
        eyebrow: "02 · CONTROL TOTAL",
        title: "Tú defines las reglas.",
        description:
          "Tú pones cuántos puntos se ganan por compra y cuánto se puede canjear. El sistema nunca toca el dinero; el cliente paga en tu terminal física y tú decides cuándo se descuentan puntos.",
      },
      "sin-configuracion": {
        eyebrow: "03 · LISTO EN MINUTOS",
        title: "Sin configuración.",
        description:
          "Creas la tarjeta, compartes el QR y listo. El empleado solo necesita capturar el monto y escanear el QR del cliente para acreditar o redimir.",
      },
      "sabes-que-pasa": {
        eyebrow: "04 · VISIBILIDAD REAL",
        title: "Sabes qué pasa.",
        description:
          "Ves cuántos clientes tienen tu tarjeta, cuántos vuelven y cuánto gastan, sin necesitar un sistema de punto de venta nuevo.",
      },
    },
    alertsKicker: "// AVISOS INTELIGENTES",
    alertsTitle: "Mantén el interés de tus clientes.",
    alertsSubtitle:
      "Envía avisos automáticos y relevantes que los invitan a volver.",
    alerts: {
      "premio-listo": {
        title: "¡Premio listo!",
        description: "Ya puedes canjear tu recompensa.",
      },
      cumpleanos: {
        title: "¡Feliz cumpleaños!",
        description: "Tienes un regalo especial hoy.",
      },
      "te-echamos-de-menos": {
        title: "Te echamos de menos",
        description: "Hace tiempo que no te vemos. ¡Vuelve pronto!",
      },
      "estas-cerca": {
        title: "Estás cerca",
        description: "Pásate por un café, estás a solo 300 m.",
      },
      opinion: {
        title: "Cuéntanos tu opinión",
        description: "Déjanos una reseña y ayúdanos a mejorar.",
      },
      "invita-amigo": {
        title: "Invita a un amigo",
        description: "Ambos reciben puntos extra.",
      },
      "nuevo-nivel": {
        title: "Nuevo nivel",
        description: "¡Felicidades! Ahora tienes mejores beneficios.",
      },
      "promo-mes": {
        title: "Promo del mes",
        description: "Disfruta hoy de un 2x1 en bebidas.",
      },
    },
    resultKicker: "// RESULTADO ESPERADO",
    resultTitle:
      "Resultado esperado: más visitas, más clientes recurrentes, sin complicar tu operación.",
    ctaDesign: "Diseñar mi tarjeta gratis →",
    ctaPricing: "Ver precios",
  },
  en: {
    kicker: "// BENEFITS",
    title: "Built to bring them back, without slowing down your day.",
    subtitle:
      "A loyalty program that works at your counter from day one, with no extra apps or expensive hardware.",
    benefits: {
      "que-vuelvan": {
        eyebrow: "01 · DAILY PRESENCE",
        title: "No apps.",
        description:
          "The card lives inside your customer's Wallet, not a forgotten app. Every time they open their phone they see your brand.",
      },
      "tus-reglas": {
        eyebrow: "02 · FULL CONTROL",
        title: "You set the rules.",
        description:
          "You choose how many points are earned per purchase and how rewards redeem. Customers pay on your existing terminal and you control every reward.",
      },
      "sin-configuracion": {
        eyebrow: "03 · READY IN MINUTES",
        title: "Zero setup.",
        description:
          "Create your card, share the QR code, and you're live. Staff just enter the amount and scan the customer's QR to earn or redeem.",
      },
      "sabes-que-pasa": {
        eyebrow: "04 · REAL VISIBILITY",
        title: "Know what works.",
        description:
          "Track how many customers carry your card, how often they return, and how much they spend—no new POS required.",
      },
    },
    alertsKicker: "// SMART ALERTS",
    alertsTitle: "Keep your customers engaged.",
    alertsSubtitle:
      "Send automatic, timely alerts that invite them back.",
    alerts: {
      "premio-listo": {
        title: "Reward ready!",
        description: "Your reward is ready to redeem.",
      },
      cumpleanos: {
        title: "Happy birthday!",
        description: "You have a special gift waiting today.",
      },
      "te-echamos-de-menos": {
        title: "We miss you",
        description: "It's been a while since your last visit. Come back soon!",
      },
      "estas-cerca": {
        title: "You're nearby",
        description: "Drop by for a coffee—you're only 300 m away.",
      },
      opinion: {
        title: "Share your feedback",
        description: "Leave us a review and help us improve.",
      },
      "invita-amigo": {
        title: "Invite a friend",
        description: "You both earn bonus points.",
      },
      "nuevo-nivel": {
        title: "New tier unlocked",
        description: "Congrats! You now enjoy better perks.",
      },
      "promo-mes": {
        title: "Monthly promo",
        description: "Enjoy 2-for-1 drinks today.",
      },
    },
    resultKicker: "// EXPECTED OUTCOME",
    resultTitle:
      "Expected outcome: more visits and more returning customers, without complicating your operations.",
    ctaDesign: "Design my free card →",
    ctaPricing: "View pricing",
  },
};

export function BenefitsSection() {
  const { locale } = useLocale();
  const copy = BENEFITS_TEXT[locale];

  return (
    <section
      id="beneficios"
      className="relative w-full overflow-hidden bg-[#fbf4f6] pt-10 pb-20 text-[#17171d] sm:pt-14 sm:pb-28"
    >
      {/* Ambient blush-peach gradients matching the rest of Appca */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 56% 36% at 88% 10%, rgba(254, 223, 212, 0.48) 0%, rgba(251, 244, 246, 0) 70%), radial-gradient(ellipse 52% 38% at 12% 72%, rgba(254, 223, 212, 0.42) 0%, rgba(251, 244, 246, 0) 72%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1140px] space-y-16 px-5 sm:px-8 lg:space-y-20">
        {/* ================================================================
            BLOCK 1: 4 Beneficios principales
            ================================================================ */}
        <div>
          <div className="max-w-2xl">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
              {copy.kicker}
            </p>
            <h1 className="mt-2.5 text-[30px] font-medium leading-[1.12] tracking-[-0.025em] text-[#17171d] sm:text-[42px]">
              {copy.title}
            </h1>
            <p className="mt-3 text-[15.5px] leading-relaxed text-[#17171d]/65">
              {copy.subtitle}
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:gap-6">
            {BENEFITS.map((item) => {
              const t = copy.benefits[item.id] ?? item;
              return (
                <article
                  key={item.id}
                  className="flex flex-col rounded-2xl border border-[#18181f]/10 bg-white/85 p-6 backdrop-blur-sm shadow-[0_8px_28px_rgba(24,24,31,0.04)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#d94f26]/40 sm:p-7"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#d94f26]/18 bg-[#fef2ed] text-[#d94f26]">
                      {item.icon}
                    </div>
                    <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-[#17171d]/40">
                      {t.eyebrow}
                    </span>
                  </div>

                  <h2 className="mt-5 text-[20px] font-semibold tracking-[-0.02em] text-[#17171d]">
                    {t.title}
                  </h2>
                  <p className="mt-2 text-[14.5px] leading-relaxed text-[#17171d]/68">
                    {t.description}
                  </p>
                </article>
              );
            })}
          </div>
        </div>

        {/* ================================================================
            BLOCK 2: Avisos Inteligentes (Reference Layout)
            ================================================================ */}
        <div className="rounded-3xl border border-[#18181f]/8 bg-white/65 p-6 backdrop-blur-sm shadow-[0_12px_38px_rgba(24,24,31,0.04)] sm:p-8 lg:p-10">
          <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-[260px_1fr] lg:gap-10">
            <div>
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
                {copy.alertsKicker}
              </p>
              <h2 className="mt-2.5 text-[26px] font-medium leading-[1.15] tracking-[-0.025em] text-[#17171d] sm:text-[30px]">
                {copy.alertsTitle}
              </h2>
              <p className="mt-3 text-[14.5px] leading-relaxed text-[#17171d]/65">
                {copy.alertsSubtitle}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {SMART_ALERTS.map((alert) => {
                const t = copy.alerts[alert.id] ?? alert;
                return (
                  <div
                    key={alert.id}
                    className="flex items-start gap-3 rounded-2xl border border-[#18181f]/8 bg-white/92 p-4 shadow-[0_4px_14px_rgba(24,24,31,0.03)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#d94f26]/35"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#fef2ed] text-[#d94f26]">
                      {alert.icon}
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-[13.5px] font-semibold leading-snug text-[#17171d]">
                        {t.title}
                      </h3>
                      <p className="mt-0.5 text-[12px] leading-snug text-[#17171d]/62">
                        {t.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* ================================================================
            BLOCK 3: Línea de cierre + CTA final
            ================================================================ */}
        <div className="relative overflow-hidden rounded-3xl bg-[#17171d] px-6 py-8 text-white shadow-[0_20px_50px_rgba(23,23,29,0.16)] sm:px-10 sm:py-10">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(ellipse 52% 90% at 92% 50%, rgba(217, 79, 38, 0.34) 0%, rgba(23, 23, 29, 0) 70%)",
            }}
          />

          <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
            <div className="max-w-2xl">
              <p className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-[#f48b6c]">
                {copy.resultKicker}
              </p>
              <p className="mt-2 text-[20px] font-medium leading-snug tracking-[-0.02em] text-white sm:text-[24px]">
                {copy.resultTitle}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/como-funciona#disena-tu-tarjeta"
                className="inline-flex items-center justify-center rounded-[8px] bg-[#d94f26] px-5 py-3 text-[14px] font-medium text-white shadow-[0_6px_18px_rgba(217,79,38,0.35)] transition-all duration-150 hover:-translate-y-[1px] hover:bg-[#c84b28]"
              >
                {copy.ctaDesign}
              </Link>
              <Link
                href="/precios"
                className="inline-flex items-center justify-center rounded-[8px] border border-white/18 bg-white/8 px-4 py-3 text-[14px] font-medium text-white/90 transition-colors hover:border-white/35 hover:bg-white/14"
              >
                {copy.ctaPricing}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
