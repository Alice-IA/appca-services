"use client";

import Image from "next/image";
import { useLocale } from "@/components/locale-provider";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { SiteHeader } from "@/components/site-header";
import { HERO_COPY } from "@/lib/translations";

export function PulsoHero() {
  const { locale } = useLocale();
  const copy = HERO_COPY[locale];

  return (
    <section
      id="inicio"
      className="relative h-dvh w-full overflow-hidden bg-[#fbf4f6] text-[#17171d] selection:bg-[#c84b28]/15 selection:text-[#17171d]"
    >
      {/* Desktop & Tablet Fixed Full-Bleed Hero (no scroll) */}
      <div className="hero-viewport relative hidden h-full w-full overflow-hidden md:block">
        {/* Seamless warm studio backdrop continuation for ultra-wide / 16:9 screens */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 58% 68% at 18% 72%, rgba(254, 223, 212, 0.72) 0%, rgba(253, 236, 230, 0.38) 42%, rgba(251, 244, 246, 0) 76%), linear-gradient(180deg, #fcf7f8 0%, #fbf4f6 100%)",
          }}
        />

        <SiteHeader variant="hero" />

        {/* Proportional 4:3 Stage anchored right so the subject & hero copy stay in exact lockstep */}
        <div className="hero-stage absolute right-0 top-1/2 -translate-y-1/2">
          <Image
            src="/images/hero-wallet.jpg"
            alt={copy.heroImageAlt}
            fill
            priority
            sizes="(min-width: 768px) 100vw, 100vw"
            className="hero-photo-mask select-none object-cover object-right-bottom pointer-events-none"
          />

          {/* Hero Heading Block aligned to the exact open cream space of the reference */}
          <div className="absolute left-[47.8%] top-[18.2%] z-20 flex w-[34.2%] max-w-[460px] flex-col items-start">
            {/* Heading Eyebrow */}
            <p className="font-mono text-[clamp(10px,1.06cqw,14px)] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
              {copy.kicker}
            </p>

            {/* Dot-Matrix Appca Wordmark */}
            <h1 className="mt-[clamp(14px,2.15cqw,28px)]">
              <span className="sr-only">Appca</span>
              <AppcaWordmark
                animated
                className="h-auto w-[clamp(185px,21.8cqw,310px)] text-[#14151a]"
              />
            </h1>

            {/* Main Tagline */}
            <p className="mt-[clamp(16px,2.45cqw,32px)] text-[clamp(23px,2.78cqw,41px)] font-normal leading-[1.12] tracking-[-0.025em] text-[#17171d]">
              {copy.taglineLines[0]}
              <br />
              {copy.taglineLines[1]}
            </p>

            {/* Floating Feature Badges / Pills */}
            <ul
              aria-label={
                locale === "es" ? "Características principales" : "Key features"
              }
              className="mt-[clamp(14px,1.9cqw,24px)] flex flex-nowrap items-center gap-[clamp(6px,0.9cqw,12px)]"
            >
              {copy.badges.map((badge) => (
                <li
                  key={badge}
                  className="cursor-default whitespace-nowrap rounded-[6px] border border-[#18181f]/14 bg-white/72 px-[clamp(7px,1.02cqw,14px)] py-[clamp(4px,0.52cqw,7px)] font-mono text-[clamp(9px,1.01cqw,13px)] font-medium uppercase tracking-[0.06em] text-[#1a1a22] backdrop-blur-[6px] shadow-[0_1px_2px_rgba(24,24,31,0.03)] transition-all duration-200 hover:-translate-y-[1px] hover:border-[#d94f26] hover:bg-white/95"
                >
                  {badge}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Mobile Fixed-Screen Layout (< 768px) */}
      <div className="flex h-full flex-col justify-between overflow-hidden md:hidden">
        <SiteHeader variant="hero" />

        <div className="px-6 pt-3 pb-4">
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
            {copy.kicker}
          </p>

          <div className="mt-3">
            <AppcaWordmark
              animated
              className="h-auto w-[175px] text-[#14151a]"
            />
          </div>

          <p className="mt-4 text-[26px] font-normal leading-[1.12] tracking-[-0.025em] text-[#17171d]">
            {copy.taglineLines[0]}
            <br />
            {copy.taglineLines[1]}
          </p>

          <ul className="mt-4 flex flex-wrap items-center gap-2">
            {copy.badges.map((badge) => (
              <li
                key={badge}
                className="cursor-default rounded-[6px] border border-[#18181f]/14 bg-white/78 px-2.5 py-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.06em] text-[#1a1a22] backdrop-blur-[6px] transition-all duration-200 hover:border-[#d94f26] hover:bg-white/95"
              >
                {badge}
              </li>
            ))}
          </ul>
        </div>

        <div className="relative min-h-0 flex-1 w-full overflow-hidden">
          <Image
            src="/images/hero-wallet.jpg"
            alt={copy.heroImageAlt}
            fill
            priority
            sizes="100vw"
            className="object-cover object-center"
          />
        </div>
      </div>
    </section>
  );
}
