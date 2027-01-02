"use client";

import { Building2, MapPin, ArrowRight } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiRequest } from "@/lib/api/dashboard-client";
import { BUSINESS_INDUSTRY_OPTIONS } from "@/lib/config/business-industries";

export interface DashboardOnboardingProps {
  userEmail: string | null;
  onCompleted: (businessId: string) => void;
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2.5 text-[14px] text-[#17171d] placeholder:text-[#17171d]/35 transition-all focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16";

export function DashboardOnboarding({
  userEmail,
  onCompleted,
}: DashboardOnboardingProps) {
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState("");
  const [branchName, setBranchName] = useState("Sucursal Principal");
  const [branchAddress, setBranchAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      const result = await apiRequest<{
        business: { id: string };
      }>("/api/businesses/onboarding", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          industry: industry.trim() || undefined,
          phone: phone.trim() || undefined,
          currency: "MXN",
          timezone: "America/Mexico_City",
          defaultBranch: {
            name: branchName.trim(),
            address: branchAddress.trim(),
          },
        }),
      });

      if (!result.ok) {
        setErrorMessage(result.error.message);
        return;
      }

      onCompleted(result.data.business.id);
    } catch {
      setErrorMessage("Error de conexión al crear tu negocio. Intenta nuevamente.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-1 items-center justify-center bg-[#fbf4f6] px-4 py-10">
      <div className="w-full max-w-[540px] rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-[0_18px_42px_-26px_rgba(24,24,31,0.22)] sm:p-8">
        <div className="mb-6">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#fef2ed] px-3 py-1 text-[11.5px] font-medium text-[#c84b28]">
            <Building2 className="h-3.5 w-3.5" />
            Configuración inicial
          </span>
          <h1 className="mt-3 text-[22px] font-semibold tracking-[-0.02em] text-[#17171d]">
            Registra tu negocio en Appca
          </h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#17171d]/65">
            Crearemos tu espacio de trabajo{userEmail ? ` para ${userEmail}` : ""} y tu
            primera sucursal para empezar a emitir tarjetas de lealtad.
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
          >
            {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80">
              Nombre de tu negocio *
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Café Central"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="onboarding-industry"
                className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80"
              >
                Giro comercial
              </label>
              <select
                id="onboarding-industry"
                name="industry"
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                className={`${INPUT_CLASS} cursor-pointer ${
                  industry ? "text-[#17171d]" : "text-[#17171d]/55"
                }`}
              >
                <option value="">Selecciona un giro</option>
                {BUSINESS_INDUSTRY_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-[#17171d]/80">
                Teléfono del negocio
              </label>
              <input
                type="tel"
                maxLength={32}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="55 1234 5678"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="rounded-xl border border-[#18181f]/10 bg-[#fcf9fa] p-4 space-y-3.5">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#17171d]">
              <MapPin className="h-4 w-4 text-[#d94f26]" />
              <span>Primera sucursal</span>
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#17171d]/75">
                Nombre de la sucursal *
              </label>
              <input
                type="text"
                required
                maxLength={120}
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="Sucursal Centro"
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#17171d]/75">
                Dirección completa *
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={300}
                value={branchAddress}
                onChange={(e) => setBranchAddress(e.target.value)}
                placeholder="Av. Reforma 123, Col. Centro, CDMX"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-[9px] bg-[#d94f26] px-5 py-3 text-[14px] font-medium text-white shadow-[0_8px_20px_-8px_rgba(217,79,38,0.55)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span>{submitting ? "Creando negocio..." : "Crear negocio y continuar"}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
