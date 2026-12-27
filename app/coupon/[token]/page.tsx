import type { Metadata } from "next";
import { Suspense } from "react";
import { PublicCouponView } from "@/components/public-coupon-view";

export const metadata: Metadata = {
  title: "Cupón promocional — Appca Loyalty",
  description: "Presenta este cupón digital en caja para canjear tu beneficio.",
};

async function CouponTokenResolver({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <PublicCouponView token={token} />;
}

export default function PublicCouponPage(props: {
  params: Promise<{ token: string }>;
}) {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#fbf4f6] text-[#17171d]/55">
          <span className="font-mono text-[12px] uppercase tracking-[0.12em]">
            Validando cupón...
          </span>
        </main>
      }
    >
      <CouponTokenResolver params={props.params} />
    </Suspense>
  );
}
