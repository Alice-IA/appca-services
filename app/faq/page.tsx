import type { Metadata } from "next";
import { FaqSection } from "@/components/faq-section";
import { SiteHeader } from "@/components/site-header";

export const metadata: Metadata = {
  title: "Preguntas frecuentes — Appca",
  description:
    "Resolvemos tus dudas sobre Appca Loyalty: registro de clientes, cómo sellar en caja, compatibilidad con iPhone y Android, reportes semanales y control antifraude.",
};

export default function FaqPage() {
  return (
    <div className="flex min-h-screen w-full flex-col bg-[#fbf4f6]">
      <SiteHeader variant="page" />
      <main className="flex-1 w-full">
        <FaqSection />
      </main>
    </div>
  );
}
