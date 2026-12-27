"use client";

import { Clock, Copy, Ticket } from "lucide-react";
import { useEffect, useState } from "react";
import { PulsoWordmark } from "@/components/pulso-wordmark";
import {
  apiRequest,
  formatMinorCurrencyMxn,
} from "@/lib/api/dashboard-client";

interface PublicCouponPayload {
  status: string;
  expiresAt: string;
  businessName: string;
  promotionName: string;
  benefitSummary: string;
  conditions: {
    applicableProducts: string | null;
    allowedHours: string | null;
    minPurchaseMinor: number | null;
  };
  remainingGlobal: number | null;
}

export function PublicCouponView({ token }: { token: string }) {
  const [coupon, setCoupon] = useState<PublicCouponPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      const res = await apiRequest<PublicCouponPayload>(
        `/api/coupons/public/${encodeURIComponent(token)}`,
        { method: "GET" }
      );
      if (!active) return;
      if (!res.ok) {
        setErrorMsg(res.error.message);
      } else {
        setCoupon(res.data);
      }
      setLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, [token]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(token).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#fbf4f6] px-4 py-10 text-[#17171d]">
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex justify-center">
          <PulsoWordmark className="h-[20px] w-auto text-[#17171d]/80" />
        </div>

        {loading ? (
          <div className="h-64 animate-pulse rounded-3xl bg-white" />
        ) : errorMsg || !coupon ? (
          <div className="rounded-3xl border border-[#18181f]/10 bg-white p-7 text-center shadow-sm">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2ed] text-[#d94f26]">
              <Ticket className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-[18px] font-semibold text-[#17171d]">
              Cupón no disponible
            </h1>
            <p className="mt-1.5 text-[13px] text-[#17171d]/65">
              {errorMsg ?? "El enlace del cupón es inválido o ya expiró."}
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-3xl border border-[#18181f]/10 bg-white shadow-[0_18px_48px_rgba(24,24,31,0.08)]">
            <div className="bg-[#17171d] px-6 py-6 text-white">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-[#f59f7f]">
                  {coupon.businessName}
                </span>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 font-mono text-[10px] uppercase">
                  {coupon.status}
                </span>
              </div>
              <h1 className="mt-2 text-[22px] font-semibold tracking-[-0.02em]">
                {coupon.promotionName}
              </h1>
              <p className="mt-1 text-[14px] text-white/85">
                {coupon.benefitSummary}
              </p>
            </div>

            <div className="space-y-4 p-6">
              <div className="rounded-2xl border border-[#18181f]/10 bg-[#fcf9fa] p-4 text-center">
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#17171d]/50">
                  Presenta este código al operador en caja
                </p>
                <p className="mt-2 break-all font-mono text-[12px] font-semibold text-[#17171d]">
                  {token}
                </p>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{copied ? "Código copiado" : "Copiar código"}</span>
                </button>
              </div>

              <div className="space-y-1.5 text-[12.5px] text-[#17171d]/70">
                <p className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-[#d94f26]" />
                  <span>
                    Vigente hasta:{" "}
                    {new Date(coupon.expiresAt).toLocaleString("es-MX")}
                  </span>
                </p>
                {coupon.conditions.minPurchaseMinor !== null && (
                  <p>
                    Compra mínima:{" "}
                    {formatMinorCurrencyMxn(coupon.conditions.minPurchaseMinor)}
                  </p>
                )}
                {coupon.conditions.applicableProducts && (
                  <p>Aplica en: {coupon.conditions.applicableProducts}</p>
                )}
                {coupon.remainingGlobal !== null && (
                  <p className="font-mono text-[11.5px] text-[#c84b28]">
                    Unidades disponibles en promoción: {coupon.remainingGlobal}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
