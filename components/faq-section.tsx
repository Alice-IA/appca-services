"use client";

import Link from "next/link";
import { useState } from "react";
import { useLocale } from "@/components/locale-provider";
import type { Locale } from "@/lib/translations";

interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

const FAQ_COPY: Record<
  Locale,
  {
    kicker: string;
    title: string;
    subtitle: string;
    items: FaqItem[];
    ctaTitle: string;
    ctaSubtitle: string;
    ctaButton: string;
    contactPrompt: string;
  }
> = {
  es: {
    kicker: "// PREGUNTAS FRECUENTES",
    title: "Resolvemos tus dudas.",
    subtitle:
      "Todo lo que necesitas saber para empezar con Appca en tu negocio sin complicaciones.",
    items: [
      {
        id: "registro-cliente",
        question: "¿El cliente tiene que registrarse?",
        answer:
          "Solo la primera vez, en 30 segundos: escanea el QR, pone su nombre y correo (y su cumpleaños, si quiere) y la guarda en el Wallet. Sin apps ni contraseñas.",
      },
      {
        id: "como-poner-sello",
        question: "¿Cómo se pone un sello?",
        answer:
          "Con el celular o la tablet de la tienda: tu equipo abre el escáner, lee la tarjeta del cliente y toca «Sello». Con puntos o cashback, escribe el monto del ticket.",
      },
      {
        id: "instalar-en-local",
        question: "¿Tengo que instalar algo en el local?",
        answer:
          "No. El escáner es una web que se añade a la pantalla de inicio del celular. No hace falta ningún aparato ni cambiar la caja.",
      },
      {
        id: "iphone-y-android",
        question: "¿Funciona con iPhone y Android?",
        answer:
          "Sí: en iPhone va a Apple Wallet y en Android a Google Wallet. Los dos ya vienen en el celular.",
      },
      {
        id: "que-recibo-yo",
        question: "¿Qué recibo yo?",
        answer:
          "Cada lunes, un informe a tu correo: clientes nuevos, quién vuelve, quién hace tiempo que no viene y qué hizo cada persona de tu equipo. Con el plan Crecimiento, o con el Marketing del mes en el Esencial, cada día 25 recibes ideas para el mes que viene.",
      },
      {
        id: "evitar-trampas",
        question: "¿Puedo evitar que alguien haga trampas?",
        answer:
          "Sí. Cada sello queda registrado con el PIN de quien lo dio, y hay una espera mínima entre sellos para que nadie sume dos seguidos.",
      },
    ],
    ctaTitle: "Empieza hoy con Appca.",
    ctaSubtitle:
      "Diseña tu tarjeta gratis y fideliza a tus clientes desde el primer día.",
    ctaButton: "Diseñar mi tarjeta gratis →",
    contactPrompt: "¿Tienes dudas?",
  },
  en: {
    kicker: "// FREQUENTLY ASKED QUESTIONS",
    title: "Your questions, answered.",
    subtitle:
      "Everything you need to know to launch Appca in your business without friction.",
    items: [
      {
        id: "registro-cliente",
        question: "Does the customer need to sign up?",
        answer:
          "Only once, in 30 seconds: they scan the QR code, enter their name and email (and birthday if they want), and save it to Wallet. No apps or passwords.",
      },
      {
        id: "como-poner-sello",
        question: "How do you add a stamp?",
        answer:
          "With your store phone or tablet: your team opens the scanner, reads the customer's card, and taps «Stamp». For points or cashback, just enter the ticket amount.",
      },
      {
        id: "instalar-en-local",
        question: "Do I need to install anything in my store?",
        answer:
          "No. The scanner is a web app you can add to your phone's home screen. No extra hardware or POS changes required.",
      },
      {
        id: "iphone-y-android",
        question: "Does it work on iPhone and Android?",
        answer:
          "Yes: on iPhone it saves to Apple Wallet and on Android to Google Wallet. Both come built into the phone.",
      },
      {
        id: "que-recibo-yo",
        question: "What reports do I get?",
        answer:
          "Every Monday, an email summary: new customers, returning guests, who hasn't visited in a while, and activity by team member. On the Growth plan, you also get campaign ideas on the 25th of each month.",
      },
      {
        id: "evitar-trampas",
        question: "Can I prevent fraud or misuse?",
        answer:
          "Yes. Every stamp is logged with the staff member's PIN, and there is a minimum cooldown between stamps so nobody can scan twice in a row.",
      },
    ],
    ctaTitle: "Get started with Appca today.",
    ctaSubtitle:
      "Design your card for free and keep customers coming back from day one.",
    ctaButton: "Design my free card →",
    contactPrompt: "Questions?",
  },
};

export function FaqSection() {
  const { locale } = useLocale();
  const copy = FAQ_COPY[locale];
  const [openId, setOpenId] = useState<string | null>(copy.items[0].id);

  const toggleItem = (id: string) => {
    setOpenId((prev) => (prev === id ? null : id));
  };

  return (
    <section
      id="faq"
      className="relative w-full overflow-hidden bg-[#fbf4f6] pt-10 pb-20 text-[#17171d] sm:pt-14 sm:pb-24"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 54% 38% at 88% 10%, rgba(254, 223, 212, 0.46) 0%, rgba(251, 244, 246, 0) 70%), radial-gradient(ellipse 50% 38% at 10% 78%, rgba(254, 223, 212, 0.42) 0%, rgba(251, 244, 246, 0) 72%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1140px] space-y-16 px-5 sm:px-8">
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[320px_1fr] lg:gap-14">
          <div className="lg:sticky lg:top-28">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
              {copy.kicker}
            </p>
            <h1 className="mt-2.5 text-[30px] font-medium leading-[1.12] tracking-[-0.025em] text-[#17171d] sm:text-[40px]">
              {copy.title}
            </h1>
            <p className="mt-3 text-[15px] leading-relaxed text-[#17171d]/65">
              {copy.subtitle}
            </p>
          </div>

          <div className="space-y-3">
            {copy.items.map((item) => {
              const isOpen = openId === item.id;
              const panelId = `faq-panel-${item.id}`;
              const buttonId = `faq-button-${item.id}`;

              return (
                <div
                  key={item.id}
                  className={`overflow-hidden rounded-2xl border transition-all duration-200 ${
                    isOpen
                      ? "border-[#d94f26]/35 bg-white/95 shadow-[0_10px_28px_rgba(24,24,31,0.05)]"
                      : "border-[#18181f]/10 bg-white/84 shadow-[0_4px_14px_rgba(24,24,31,0.03)] hover:border-[#d94f26]/30"
                  }`}
                >
                  <h3>
                    <button
                      id={buttonId}
                      type="button"
                      onClick={() => toggleItem(item.id)}
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left sm:px-6 sm:py-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#d94f26]/40"
                    >
                      <span className="text-[15.5px] font-semibold leading-snug tracking-[-0.015em] text-[#17171d] sm:text-[16.5px]">
                        {item.question}
                      </span>
                      <span
                        aria-hidden="true"
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-mono text-[16px] leading-none transition-all duration-200 ${
                          isOpen
                            ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                            : "border-[#18181f]/14 bg-[#fbf4f6] text-[#17171d]/65"
                        }`}
                      >
                        {isOpen ? "−" : "+"}
                      </span>
                    </button>
                  </h3>

                  <div
                    id={panelId}
                    role="region"
                    aria-labelledby={buttonId}
                    hidden={!isOpen}
                    className="px-5 pb-5 sm:px-6 sm:pb-6"
                  >
                    <p className="border-t border-[#18181f]/8 pt-3.5 text-[14.5px] leading-relaxed text-[#17171d]/70">
                      {item.answer}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="relative overflow-hidden rounded-3xl bg-[#d94f26] px-6 py-8 text-white shadow-[0_20px_50px_rgba(217,79,38,0.25)] sm:px-10 sm:py-9">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(ellipse 55% 95% at 88% 30%, rgba(255, 195, 165, 0.28) 0%, rgba(217, 79, 38, 0) 70%)",
            }}
          />

          <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
            <div>
              <h2 className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-white sm:text-[28px]">
                {copy.ctaTitle}
              </h2>
              <p className="mt-1.5 text-[14.5px] text-white/85">
                {copy.ctaSubtitle}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-5">
              <Link
                href="/como-funciona#disena-tu-tarjeta"
                className="inline-flex items-center justify-center rounded-full bg-white px-5 py-3 text-[14px] font-semibold text-[#17171d] shadow-[0_6px_18px_rgba(23,23,29,0.14)] transition-all duration-150 hover:-translate-y-[1px] hover:bg-[#fef2ed] hover:text-[#c84b28]"
              >
                {copy.ctaButton}
              </Link>

              <div className="flex items-center gap-2.5 text-[13.5px] text-white/90">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2" y="4" width="20" height="16" rx="2" />
                  <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                </svg>
                <div className="leading-tight">
                  <div className="text-[11.5px] text-white/75">
                    {copy.contactPrompt}
                  </div>
                  <div className="font-medium text-white">
                    contacto@appca.app
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
