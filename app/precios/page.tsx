import type { Metadata } from "next";
import { PricingSection } from "@/components/pricing-section";
import { SiteHeader } from "@/components/site-header";

export const metadata: Metadata = {
  title: "Precios — Appca",
  description:
    "Planes claros en pesos mexicanos para negocios locales: Esencial ($279 MXN), Crecimiento ($549 MXN) y Enterprise ($799 MXN). Sin permanencia.",
};

export default function PreciosPage() {
  return (
    <div className="flex min-h-screen w-full flex-col bg-[#fbf4f6]">
      <SiteHeader variant="page" />
      <main className="flex-1 w-full">
        <PricingSection />
      </main>
    </div>
  );
}
