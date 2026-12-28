"use client";

import { Building2, LogOut, Save, Shield, Upload, User } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { apiRequest } from "@/lib/api/dashboard-client";
import type { BusinessRecord, MembershipRole } from "@/lib/types/domain";

export interface DashboardSettingsProps {
  business: BusinessRecord | null;
  activeRole: MembershipRole | null;
  userEmail: string;
  userName: string;
  backendConfigured: boolean;
  onSaved: () => void;
  onLogout: () => void;
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2 text-[13.5px] text-[#17171d] placeholder:text-[#17171d]/35 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16";

export function DashboardSettings({
  business,
  activeRole,
  userEmail,
  userName,
  backendConfigured,
  onSaved,
  onLogout,
}: DashboardSettingsProps) {
  const canEditBusiness = activeRole === "OWNER" || activeRole === "ADMIN";
  const logoInputRef = useRef<HTMLInputElement>(null);

  // Business settings state
  const [bizName, setBizName] = useState(business?.name ?? "");
  const [legalName, setLegalName] = useState(business?.legal_name ?? "");
  const [industry, setIndustry] = useState(business?.industry ?? "");
  const [bizEmail, setBizEmail] = useState(business?.email ?? "");
  const [bizPhone, setBizPhone] = useState(business?.phone ?? "");
  const [logoUrl, setLogoUrl] = useState<string | null>(business?.logo_url ?? null);
  const [currency, setCurrency] = useState(business?.currency ?? "MXN");
  const [timezone, setTimezone] = useState(
    business?.timezone ?? "America/Mexico_City"
  );
  const [sessionTtlHours, setSessionTtlHours] = useState(
    business?.settings?.operator_session_ttl_hours ?? 12
  );
  const [inactivityDays, setInactivityDays] = useState(
    business?.settings?.inactivity_days ?? 21
  );
  const [pointsNearPct, setPointsNearPct] = useState(
    business?.settings?.points_near_reward_pct ?? 80
  );

  // Owner profile state
  const [profileName, setProfileName] = useState(userName);
  const [profilePhone, setProfilePhone] = useState("");

  const [savingBiz, setSavingBiz] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [feedbackOk, setFeedbackOk] = useState<string | null>(null);
  const [feedbackErr, setFeedbackErr] = useState<string | null>(null);

  useEffect(() => {
    if (!backendConfigured) return;
    const controller = new AbortController();
    const loadProfile = async () => {
      const res = await apiRequest<{
        profile: { full_name?: string; phone?: string | null };
      }>("/api/profile", { method: "GET", signal: controller.signal });
      if (controller.signal.aborted) return;
      if (res.ok && res.data.profile) {
        if (res.data.profile.full_name) setProfileName(res.data.profile.full_name);
        setProfilePhone(res.data.profile.phone ?? "");
      }
    };
    void loadProfile();
    return () => controller.abort();
  }, [backendConfigured]);

  const handleUploadLogo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !business || !backendConfigured) return;
    setUploadingLogo(true);
    setFeedbackErr(null);
    setFeedbackOk(null);
    try {
      const form = new FormData();
      form.append("businessId", business.id);
      form.append("assetKind", "business-logo");
      form.append("file", file);

      const response = await fetch("/api/storage/brand-asset", {
        method: "POST",
        body: form,
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok: true; data: { url: string } }
        | { ok: false; error?: { message?: string } }
        | null;
      if (!response.ok || !payload || !payload.ok) {
        setFeedbackErr(
          payload && !payload.ok && payload.error?.message
            ? payload.error.message
            : "No se pudo cargar el logotipo. Intenta de nuevo"
        );
        return;
      }
      setLogoUrl(payload.data.url);
      setFeedbackOk("Logotipo cargado. Guarda la configuración para aplicarlo.");
    } catch {
      setFeedbackErr("No se pudo cargar el logotipo. Intenta de nuevo");
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSaveBusiness = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!business || !backendConfigured || !canEditBusiness) return;
    setSavingBiz(true);
    setFeedbackErr(null);
    setFeedbackOk(null);

    try {
      const res = await apiRequest("/api/businesses/settings", {
        method: "PATCH",
        body: JSON.stringify({
          businessId: business.id,
          name: bizName.trim(),
          legalName: legalName.trim() || null,
          industry: industry.trim() || null,
          email: bizEmail.trim() || undefined,
          phone: bizPhone.trim() || null,
          logoUrl,
          currency,
          timezone,
          settings: {
            operator_session_ttl_hours: Number(sessionTtlHours),
            inactivity_days: Number(inactivityDays),
            points_near_reward_pct: Number(pointsNearPct),
          },
        }),
      });
      if (!res.ok) {
        setFeedbackErr(res.error.message);
        return;
      }
      setFeedbackOk("Configuración del negocio guardada");
      onSaved();
    } finally {
      setSavingBiz(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!backendConfigured) return;
    setSavingProfile(true);
    setFeedbackErr(null);
    setFeedbackOk(null);

    try {
      const res = await apiRequest("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({
          fullName: profileName.trim(),
          phone: profilePhone.trim() || null,
        }),
      });
      if (!res.ok) {
        setFeedbackErr(res.error.message);
        return;
      }
      setFeedbackOk("Perfil personal actualizado.");
      onSaved();
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      {feedbackErr && (
        <div
          role="alert"
          className="rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
        >
          {feedbackErr}
        </div>
      )}
      {feedbackOk && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/25 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800"
        >
          {feedbackOk}
        </div>
      )}

      {/* Business Settings */}
      <form
        onSubmit={handleSaveBusiness}
        className="space-y-4 rounded-2xl border border-[#18181f]/10 bg-white p-5 sm:p-6"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[#18181f]/8 pb-3">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-[#d94f26]" />
            <h2 className="text-[15.5px] font-semibold text-[#17171d]">
              Información del negocio
            </h2>
          </div>
          {!canEditBusiness && backendConfigured && (
            <span className="font-mono text-[11px] text-[#17171d]/50">
              Solo lectura (OWNER/ADMIN)
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Nombre comercial
            </label>
            <input
              type="text"
              required
              disabled={!backendConfigured || !canEditBusiness}
              value={bizName}
              onChange={(e) => setBizName(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Razón social (opcional)
            </label>
            <input
              type="text"
              disabled={!backendConfigured || !canEditBusiness}
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Giro / industria
            </label>
            <input
              type="text"
              disabled={!backendConfigured || !canEditBusiness}
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              placeholder="Cafetería, restaurante, boutique..."
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Correo de contacto
            </label>
            <input
              type="email"
              disabled={!backendConfigured || !canEditBusiness}
              value={bizEmail}
              onChange={(e) => setBizEmail(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Teléfono
            </label>
            <input
              type="tel"
              disabled={!backendConfigured || !canEditBusiness}
              value={bizPhone}
              onChange={(e) => setBizPhone(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
                Moneda
              </label>
              <select
                disabled={!backendConfigured || !canEditBusiness}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="MXN">MXN</option>
                <option value="USD">USD</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
                Zona horaria
              </label>
              <select
                disabled={!backendConfigured || !canEditBusiness}
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="America/Mexico_City">Mexico City</option>
                <option value="America/Monterrey">Monterrey</option>
                <option value="America/Cancun">Cancún</option>
                <option value="America/Tijuana">Tijuana</option>
              </select>
            </div>
          </div>
        </div>

        {/* Logo Upload */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#fcf9fa] p-3.5">
          <div>
            <p className="text-[12.5px] font-medium text-[#17171d]">
              Logotipo del negocio
            </p>
            <p className="text-[11.5px] text-[#17171d]/55">
              {logoUrl
                ? "Logotipo cargado"
                : "PNG, JPG o WEBP (máx. 2 MB)."}
            </p>
          </div>
          <div>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleUploadLogo(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={!backendConfigured || !canEditBusiness || uploadingLogo}
              onClick={() => logoInputRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#18181f]/14 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d] hover:border-[#d94f26] disabled:opacity-45"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{uploadingLogo ? "Subiendo..." : "Subir logotipo"}</span>
            </button>
          </div>
        </div>

        {/* Operational Security & Reports Preferences */}
        <div className="border-t border-[#18181f]/8 pt-4">
          <div className="mb-3 flex items-center gap-2">
            <Shield className="h-4 w-4 text-[#d94f26]" />
            <h3 className="text-[14px] font-semibold text-[#17171d]">
              Seguridad de caja y preferencias de informes
            </h3>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#17171d]/75">
                Duración turno PIN (horas)
              </label>
              <input
                type="number"
                min={1}
                max={24}
                disabled={!backendConfigured || !canEditBusiness}
                value={sessionTtlHours}
                onChange={(e) => setSessionTtlHours(Number(e.target.value) || 12)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#17171d]/75">
                Umbral clientes inactivos (días)
              </label>
              <input
                type="number"
                min={7}
                max={365}
                disabled={!backendConfigured || !canEditBusiness}
                value={inactivityDays}
                onChange={(e) => setInactivityDays(Number(e.target.value) || 21)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#17171d]/75">
                Cerca del premio en puntos (%)
              </label>
              <input
                type="number"
                min={50}
                max={99}
                disabled={!backendConfigured || !canEditBusiness}
                value={pointsNearPct}
                onChange={(e) => setPointsNearPct(Number(e.target.value) || 80)}
                className={INPUT_CLASS}
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={!backendConfigured || !canEditBusiness || savingBiz}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{savingBiz ? "Guardando..." : "Guardar negocio"}</span>
          </button>
        </div>
      </form>

      {/* Owner Profile */}
      <form
        onSubmit={handleSaveProfile}
        className="space-y-4 rounded-2xl border border-[#18181f]/10 bg-white p-5 sm:p-6"
      >
        <div className="flex items-center gap-2 border-b border-[#18181f]/8 pb-3">
          <User className="h-4 w-4 text-[#d94f26]" />
          <h2 className="text-[15.5px] font-semibold text-[#17171d]">
            Perfil de tu cuenta
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Nombre completo
            </label>
            <input
              type="text"
              required
              disabled={!backendConfigured}
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80">
              Teléfono personal
            </label>
            <input
              type="tel"
              disabled={!backendConfigured}
              value={profilePhone}
              onChange={(e) => setProfilePhone(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <p className="text-[12px] text-[#17171d]/55">
          Correo de acceso: <span className="font-mono">{userEmail}</span>
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#d94f26]/35 bg-[#fef2ed] px-4 py-2 text-[13px] font-medium text-[#c84b28] transition-colors hover:bg-[#d94f26] hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Cerrar sesión</span>
          </button>

          <button
            type="submit"
            disabled={!backendConfigured || savingProfile}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#17171d] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{savingProfile ? "Guardando..." : "Guardar perfil"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
