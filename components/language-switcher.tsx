"use client";

import type { Locale } from "@/lib/translations";

export function LanguageSwitcher({
  locale,
  onChange,
  ariaLabel,
  className = "",
}: {
  locale: Locale;
  onChange: (next: Locale) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`inline-flex items-center gap-2 text-[13.5px] tracking-[0.02em] lg:text-[14.5px] ${className}`}
    >
      <button
        type="button"
        onClick={() => onChange("en")}
        aria-pressed={locale === "en"}
        className={`cursor-pointer rounded-[3px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c84b28]/40 ${
          locale === "en"
            ? "font-semibold text-[#17171d]"
            : "font-normal text-[#17171d]/40 hover:text-[#17171d]/75"
        }`}
      >
        EN
      </button>
      <span
        aria-hidden="true"
        className="h-3.5 w-[1.5px] select-none bg-[#17171d]/30"
      />
      <button
        type="button"
        onClick={() => onChange("es")}
        aria-pressed={locale === "es"}
        className={`cursor-pointer rounded-[3px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c84b28]/40 ${
          locale === "es"
            ? "font-semibold text-[#17171d]"
            : "font-normal text-[#17171d]/40 hover:text-[#17171d]/75"
        }`}
      >
        ES
      </button>
    </div>
  );
}
