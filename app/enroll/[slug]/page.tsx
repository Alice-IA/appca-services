import type { Metadata } from "next";
import { Suspense } from "react";
import { PublicEnrollForm } from "@/components/public-enroll-form";

export const metadata: Metadata = {
  title: "Tarjeta de lealtad — Appca Loyalty",
  description:
    "Regístrate y guarda tu tarjeta digital en Apple Wallet o Google Wallet.",
};

async function EnrollSlugResolver({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <PublicEnrollForm slug={slug} />;
}

export default function PublicEnrollPage(props: {
  params: Promise<{ slug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#fbf4f6] text-[#17171d]/55">
          <span className="font-mono text-[12px] uppercase tracking-[0.12em]">
            Cargando tarjeta...
          </span>
        </main>
      }
    >
      <EnrollSlugResolver params={props.params} />
    </Suspense>
  );
}
