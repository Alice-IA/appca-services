import type { Metadata } from "next";
import { BenefitsSection } from "@/components/benefits-section";
import { SiteHeader } from "@/components/site-header";

export const metadata: Metadata = {
  title: "Beneficios — Appca",
  description:
    "Descubre cómo Appca Loyalty logra más visitas y clientes recurrentes en Apple y Google Wallet sin complicar tu operación.",
};

export default function BeneficiosPage() {
  return (
    <div className="flex min-h-screen w-full flex-col bg-[#fbf4f6]">
      <SiteHeader variant="page" />
      <main className="flex-1 w-full">
        <BenefitsSection />
      </main>
    </div>
  );
}
