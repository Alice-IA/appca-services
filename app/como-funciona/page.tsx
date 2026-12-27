import type { Metadata } from "next";
import { HowItWorksSection } from "@/components/how-it-works-section";
import { SiteHeader } from "@/components/site-header";

export const metadata: Metadata = {
  title: "Cómo funciona — Appca",
  description:
    "Conoce cómo funciona Appca Loyalty en 4 pasos, compara visitas, puntos y cashback, y diseña tu tarjeta digital para Apple y Google Wallet.",
};

export default function ComoFuncionaPage() {
  return (
    <div className="flex min-h-screen w-full flex-col bg-[#fbf4f6]">
      <SiteHeader variant="page" />
      <main className="flex-1 w-full">
        <HowItWorksSection />
      </main>
    </div>
  );
}
