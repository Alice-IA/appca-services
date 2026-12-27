"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { LanguageSwitcher } from "@/components/language-switcher";
import { useLocale } from "@/components/locale-provider";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { getDashboardLoginHref } from "@/lib/config/public-urls";
import { HERO_COPY } from "@/lib/translations";

export interface SiteHeaderProps {
  /** "hero" overlays the fixed-screen homepage with face-safe symmetrical margins.
   *  "page" renders a clean sticky header aligned with inner page content. */
  variant?: "hero" | "page";
}

export function SiteHeader({ variant = "page" }: SiteHeaderProps) {
  const { locale, setLocale } = useLocale();
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const copy = HERO_COPY[locale];
  const isHero = variant === "hero";
  const loginHref = getDashboardLoginHref();

  return (
    <>
      {/* Desktop & Tablet Header */}
      <header
        className={
          isHero
            ? "pointer-events-none absolute inset-x-0 top-0 z-30 hidden py-5 md:block"
            : "sticky top-0 z-30 hidden border-b border-[#18181f]/8 bg-[#fbf4f6]/85 py-5 backdrop-blur-md md:block"
        }
      >
        <div className="mx-auto flex w-full max-w-[1140px] items-center justify-between px-6 sm:px-8">
          <Link
            href="/"
            aria-label={copy.homeLogoLabel}
            className="pointer-events-auto inline-flex items-center rounded-[4px] text-[#17171d]/55 transition-colors duration-150 hover:text-[#17171d]/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/40"
          >
            <AppcaWordmark className="h-[21px] w-auto lg:h-[23px]" />
          </Link>

          <nav
            aria-label="Navegación principal"
            className="pointer-events-auto flex items-center gap-5 lg:gap-8"
          >
            {copy.nav.map((item) => {
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`text-[13.5px] font-medium tracking-[-0.01em] transition-colors duration-150 lg:text-[14.5px] ${
                    isActive
                      ? "text-[#c84b28]"
                      : "text-[#17171d]/90 hover:text-[#c84b28]"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="pointer-events-auto flex items-center gap-4 lg:gap-5">
            <LanguageSwitcher
              locale={locale}
              onChange={setLocale}
              ariaLabel={copy.languageSwitcherLabel}
            />

            <Link
              href={loginHref}
              className="inline-flex items-center justify-center whitespace-nowrap rounded-[7px] bg-[#17171d] px-4 py-2 text-[13px] font-medium tracking-[-0.01em] text-white shadow-[0_2px_8px_rgba(23,23,29,0.12)] transition-all duration-150 hover:-translate-y-[1px] hover:bg-[#d94f26] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/50 lg:px-4.5 lg:text-[13.5px]"
            >
              {copy.getStarted}
            </Link>
          </div>
        </div>
      </header>

      {/* Mobile Header */}
      <div
        className={
          isHero
            ? "relative z-30 md:hidden"
            : "sticky top-0 z-30 border-b border-[#18181f]/8 bg-[#fbf4f6]/90 backdrop-blur-md md:hidden"
        }
      >
        <header className="flex items-center justify-between px-5 pt-4 pb-3">
          <Link
            href="/"
            aria-label={copy.homeLogoLabel}
            className="inline-flex items-center text-[#17171d]/55 transition-colors hover:text-[#17171d]/85"
          >
            <AppcaWordmark className="h-[22px] w-auto" />
          </Link>

          <div className="flex items-center gap-3">
            <LanguageSwitcher
              locale={locale}
              onChange={setLocale}
              ariaLabel={copy.languageSwitcherLabel}
            />
            <Link
              href={loginHref}
              className="inline-flex items-center justify-center rounded-[6px] bg-[#17171d] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#d94f26]"
            >
              {copy.getStarted}
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-label={copy.mobileMenuLabel}
              className="inline-flex h-8 w-8 items-center justify-center rounded-[6px] border border-[#18181f]/14 bg-white/75 text-[#17171d] backdrop-blur-[6px]"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                {mobileMenuOpen ? (
                  <path
                    d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                ) : (
                  <path
                    d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                )}
              </svg>
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <nav
            aria-label="Navegación móvil"
            className="mx-5 mb-3 flex flex-col gap-2 rounded-xl border border-[#18181f]/10 bg-white/92 px-4 py-3 backdrop-blur-md shadow-sm"
          >
            {copy.nav.map((item) => {
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`py-1 text-sm font-medium transition-colors ${
                    isActive
                      ? "text-[#c84b28]"
                      : "text-[#17171d] hover:text-[#c84b28]"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        )}
      </div>
    </>
  );
}
