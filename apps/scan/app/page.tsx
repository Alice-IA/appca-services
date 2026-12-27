"use client";

import { ArrowRight, QrCode } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AppcaWordmark } from "@/components/appca-wordmark";

export default function ScanHomePage() {
  const router = useRouter();
  const [slugInput, setSlugInput] = useState("");

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = slugInput
      .trim()
      .replace(/^https?:\/\/[^/]+\/(?:branch\/)?/i, "")
      .replace(/^\/+|\/+$/g, "");
    if (!cleaned) return;
    router.push(`/branch/${encodeURIComponent(cleaned)}`);
  };

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-[#f5f1f3] px-4 py-10 text-[#17171d]">
      <div className="w-full max-w-[420px] rounded-3xl border border-[#18181f]/10 bg-white p-6 shadow-sm space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="flex items-center gap-2">
            <AppcaWordmark className="h-[24px] w-auto text-[#17171d]" />
            <span className="rounded-md border border-[#d94f26]/25 bg-[#fef2ed] px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#c84b28]">
              Scan
            </span>
          </div>
          <div className="mt-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#fef2ed] text-[#d94f26]">
            <QrCode className="h-7 w-7" />
          </div>
          <h1 className="mt-4 text-[20px] font-semibold tracking-[-0.02em]">
            Portal móvil de caja
          </h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#17171d]/65">
            Abre el enlace de tu sucursal (por ejemplo{" "}
            <span className="font-mono text-[12px]">/branch/fondue-centro</span>)
            e inicia turno con tu PIN de operador.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="branch-slug-input"
              className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
            >
              Enlace o identificador de sucursal
            </label>
            <input
              id="branch-slug-input"
              type="text"
              required
              value={slugInput}
              onChange={(e) => setSlugInput(e.target.value)}
              placeholder="ej. fondue-sucursal-principal"
              className="w-full rounded-xl border border-[#18181f]/14 bg-[#fcf9fa] px-4 py-3 text-[15px] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/20"
            />
          </div>
          <button
            type="submit"
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#d94f26] py-3.5 text-[15px] font-semibold text-white shadow-[0_6px_18px_rgba(217,79,38,0.28)] hover:bg-[#c84b28]"
          >
            <span>Abrir sucursal</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>
      </div>
    </main>
  );
}
