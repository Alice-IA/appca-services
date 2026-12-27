import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { ReportsView } from "@/components/reports/reports-view";

export const metadata: Metadata = {
  title: "Informes — Appca Loyalty",
  description:
    "Conoce el rendimiento de tu programa de fidelización, clientes recurrentes y actividad de tu negocio.",
};

export default function DashboardReportsPage() {
  return (
    <div className="flex min-h-screen w-full flex-col bg-[#f5f1f3] text-[#17171d]">
      <header className="sticky top-0 z-30 flex h-[60px] items-center justify-between border-b border-[#18181f]/8 bg-[#f5f1f3]/95 px-4 backdrop-blur-md sm:px-6">
        <div className="flex items-center gap-4">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26]/45 hover:text-[#c84b28]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Panel</span>
          </Link>
          <div className="flex items-center gap-2.5">
            <Link href="/dashboard" aria-label="Appca — Panel">
              <AppcaWordmark className="h-[22px] w-auto text-[#17171d]" />
            </Link>
            <span className="hidden items-center rounded-md border border-[#18181f]/10 bg-white/80 px-2 py-0.5 text-[11px] font-medium tracking-[0.02em] text-[#17171d]/65 sm:inline-flex">
              Loyalty
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <div className="rounded-2xl border border-[#18181f]/8 bg-white p-5 shadow-[0_6px_28px_rgba(24,24,31,0.03)] sm:p-7">
          <ReportsView />
        </div>
      </main>
    </div>
  );
}
