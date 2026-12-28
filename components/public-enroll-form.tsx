"use client";

import {
  CheckCircle2,
  Copy,
  ExternalLink,
  QrCode,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { AppcaWordmark } from "@/components/appca-wordmark";
import {
  APPLE_WALLET_GENERATION_ERROR_MESSAGE,
  requestAppleWalletPassBlob,
} from "@/lib/api/apple-wallet-client";
import { apiRequest } from "@/lib/api/dashboard-client";

interface PublicProgramInfo {
  enrollmentSlug: string;
  programName: string;
  description: string | null;
  programType: "VISITS" | "POINTS" | "CASHBACK";
  businessName: string;
  businessLogoUrl: string | null;
  design: {
    backgroundColor: string;
    foregroundColor: string;
    labelColor: string;
    logoUrl: string | null;
    stripImageUrl: string | null;
    terms: string | null;
  } | null;
  rewards: Array<{ name: string; requiredBalance: number }>;
}

interface EnrollmentSuccessData {
  customerId: string;
  loyaltyAccount: {
    id: string;
    business_id?: string;
    balance: number;
  };
  qrCardToken: string;
  alreadyEnrolled: boolean;
}

const INPUT_CLASS =
  "w-full rounded-[10px] border border-[#18181f]/14 bg-white px-3.5 py-2.5 text-[14px] text-[#17171d] placeholder:text-[#17171d]/35 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/18";

export function PublicEnrollForm({ slug }: { slug: string }) {
  const [program, setProgram] = useState<PublicProgramInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [emailPromotional, setEmailPromotional] = useState(true);
  const [walletUpdates, setWalletUpdates] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [enrolled, setEnrolled] = useState<EnrollmentSuccessData | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [issuingPlatform, setIssuingPlatform] = useState<"GOOGLE" | "APPLE" | null>(
    null
  );
  const [walletStatus, setWalletStatus] = useState<string | null>(null);
  const [walletStatusTone, setWalletStatusTone] = useState<
    "info" | "success" | "error"
  >("info");
  const [walletSaveUrl, setWalletSaveUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setLoadError(null);
      const res = await apiRequest<PublicProgramInfo>(
        `/api/loyalty/enroll/${encodeURIComponent(slug)}`,
        { method: "GET" }
      );
      if (!active) return;
      if (!res.ok) {
        setLoadError(res.error.message);
      } else {
        setProgram(res.data);
      }
      setLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, [slug]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);

    try {
      const res = await apiRequest<EnrollmentSuccessData>("/api/loyalty/enroll", {
        method: "POST",
        body: JSON.stringify({
          enrollmentSlug: slug,
          fullName: fullName.trim(),
          email: email.trim() || undefined,
          phone: phone.trim() || undefined,
          birthDate: birthDate.trim() || null,
          consents: {
            emailPromotional,
            walletUpdates,
          },
        }),
      });

      if (!res.ok) {
        setSubmitError(res.error.message);
        return;
      }

      setEnrolled(res.data);
    } catch {
      setSubmitError("No fue posible completar tu registro. Intenta de nuevo.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyToken = () => {
    if (!enrolled) return;
    navigator.clipboard?.writeText(enrolled.qrCardToken).catch(() => {});
    setCopiedToken(true);
    window.setTimeout(() => setCopiedToken(false), 1800);
  };

  const handleRequestWallet = async (platform: "GOOGLE" | "APPLE") => {
    if (!enrolled || issuingPlatform) return;
    setIssuingPlatform(platform);
    setWalletSaveUrl(null);
    setWalletStatusTone("info");
    setWalletStatus(
      platform === "APPLE"
        ? "Generando tu tarjeta de Apple Wallet..."
        : "Solicitando pase digital..."
    );

    try {
      if (platform === "APPLE") {
        const result = await requestAppleWalletPassBlob({
          businessId: enrolled.loyaltyAccount.business_id,
          loyaltyAccountId: enrolled.loyaltyAccount.id,
          qrCardToken: enrolled.qrCardToken,
        });

        if (!result.ok) {
          setWalletStatusTone("error");
          setWalletStatus(result.message);
          return;
        }

        const objectUrl = URL.createObjectURL(result.blob);
        try {
          const anchor = document.createElement("a");
          anchor.href = objectUrl;
          anchor.download = result.filename;
          anchor.rel = "noopener noreferrer";
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } finally {
          window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
        }

        setWalletStatusTone("success");
        setWalletStatus(result.message);
        return;
      }

      const res = await apiRequest<{
        saveUrl?: string | null;
        addToGoogleWalletUrl?: string | null;
        message?: string;
      }>("/api/wallet/issue", {
        method: "POST",
        body: JSON.stringify({
          businessId: enrolled.loyaltyAccount.business_id,
          loyaltyAccountId: enrolled.loyaltyAccount.id,
          qrCardToken: enrolled.qrCardToken,
          platform: "GOOGLE",
        }),
      });

      if (!res.ok) {
        setWalletStatusTone("error");
        setWalletStatus(res.error.message);
        return;
      }

      const saveUrl = res.data.saveUrl ?? res.data.addToGoogleWalletUrl ?? null;
      if (saveUrl) {
        setWalletSaveUrl(saveUrl);
        setWalletStatusTone("success");
        const popup = window.open(saveUrl, "_blank", "noopener,noreferrer");
        setWalletStatus(
          popup
            ? "Enlace de Google Wallet abierto. Si no se abrió automáticamente, usa el botón de abajo."
            : "Tu enlace de Google Wallet está listo. Haz clic abajo para abrirlo y guardar tu tarjeta."
        );
      } else {
        setWalletStatusTone("info");
        setWalletStatus(
          res.data.message ??
            "Tu tarjeta digital quedó registrada. Presenta tu código en caja."
        );
      }
    } catch {
      setWalletStatusTone("error");
      setWalletStatus(
        platform === "APPLE"
          ? APPLE_WALLET_GENERATION_ERROR_MESSAGE
          : "No fue posible generar tu pase digital. Intenta de nuevo."
      );
    } finally {
      setIssuingPlatform(null);
    }
  };

  const bgColor = program?.design?.backgroundColor ?? "#C84B28";
  const fgColor = program?.design?.foregroundColor ?? "#FFFFFF";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#fbf4f6] px-4 py-10 text-[#17171d]">
      <div className="w-full max-w-[460px]">
        <div className="mb-6 flex justify-center">
          <AppcaWordmark className="h-[20px] w-auto text-[#17171d]/80" />
        </div>

        {loading ? (
          <div className="space-y-4 rounded-3xl border border-[#18181f]/10 bg-white p-6 shadow-sm">
            <div className="h-32 animate-pulse rounded-2xl bg-[#fbf4f6]" />
            <div className="h-10 animate-pulse rounded-xl bg-[#fbf4f6]" />
            <div className="h-10 animate-pulse rounded-xl bg-[#fbf4f6]" />
          </div>
        ) : loadError || !program ? (
          <div className="rounded-3xl border border-[#18181f]/10 bg-white p-7 text-center shadow-sm">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2ed] text-[#d94f26]">
              <QrCode className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-[19px] font-semibold text-[#17171d]">
              Tarjeta no disponible
            </h1>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#17171d]/65">
              {loadError ?? "Este enlace de inscripción no corresponde a un programa activo."}
            </p>
          </div>
        ) : enrolled ? (
          <div className="overflow-hidden rounded-3xl border border-[#18181f]/10 bg-white shadow-[0_18px_48px_rgba(24,24,31,0.08)]">
            <div
              className="px-6 py-6"
              style={{ backgroundColor: bgColor, color: fgColor }}
            >
              <div className="flex items-center gap-2 text-[12px] font-medium opacity-85">
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  {enrolled.alreadyEnrolled
                    ? "Tarjeta recuperada"
                    : "¡Inscripción completada!"}
                </span>
              </div>
              <h1 className="mt-2 text-[22px] font-semibold tracking-[-0.02em]">
                {program.programName}
              </h1>
              <p className="mt-0.5 text-[13px] opacity-85">
                {program.businessName}
              </p>
            </div>

            <div className="space-y-5 p-6">
              <div className="rounded-2xl border border-[#18181f]/10 bg-[#fcf9fa] p-4 text-center">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#17171d]/50">
                  Identificador seguro de tu tarjeta
                </p>
                <p className="mt-2 break-all font-mono text-[12px] font-semibold text-[#17171d]">
                  {enrolled.qrCardToken}
                </p>
                <button
                  type="button"
                  onClick={handleCopyToken}
                  className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{copiedToken ? "Código copiado" : "Copiar código"}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={issuingPlatform !== null}
                  onClick={() => void handleRequestWallet("GOOGLE")}
                  className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <Smartphone className="h-4 w-4" />
                  <span>
                    {issuingPlatform === "GOOGLE"
                      ? "Generando pase..."
                      : "Google Wallet"}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={issuingPlatform !== null}
                  onClick={() => void handleRequestWallet("APPLE")}
                  className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#18181f]/14 bg-white px-4 py-2.5 text-[13px] font-medium text-[#17171d] transition-colors hover:border-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <Smartphone className="h-4 w-4" />
                  <span>
                    {issuingPlatform === "APPLE"
                      ? "Generando pase..."
                      : "Apple Wallet"}
                  </span>
                </button>
              </div>

              {walletStatus && (
                <div
                  role={walletStatusTone === "error" ? "alert" : "status"}
                  className={
                    walletStatusTone === "error"
                      ? "rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#b91c1c]"
                      : walletStatusTone === "success"
                        ? "space-y-2.5 rounded-xl border border-[#15803d]/20 bg-[#f0fdf4] px-3.5 py-3 text-[12.5px] text-[#166534]"
                        : "rounded-xl bg-[#fbf4f6] px-3.5 py-2.5 text-[12.5px] text-[#17171d]/75"
                  }
                >
                  <p>{walletStatus}</p>
                  {walletSaveUrl && (
                    <a
                      href={walletSaveUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#17171d] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#d94f26]"
                    >
                      <span>Abrir en Google Wallet</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              )}

              <p className="text-center text-[12px] text-[#17171d]/50">
                Muestra tu tarjeta en caja en cada visita para acumular y canjear
                recompensas.
              </p>
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-3xl border border-[#18181f]/10 bg-white shadow-[0_18px_48px_rgba(24,24,31,0.08)]">
            <div
              className="px-6 py-6"
              style={{ backgroundColor: bgColor, color: fgColor }}
            >
              <p className="font-mono text-[10.5px] uppercase tracking-[0.14em] opacity-80">
                {program.businessName}
              </p>
              <h1 className="mt-1.5 text-[22px] font-semibold tracking-[-0.02em]">
                {program.programName}
              </h1>
              {program.rewards[0] && (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-black/15 px-3 py-1 text-[12px] font-medium">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{program.rewards[0].name}</span>
                </p>
              )}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 p-6">
              <div>
                <h2 className="text-[16px] font-semibold text-[#17171d]">
                  Guarda tu tarjeta en 30 segundos
                </h2>
                <p className="mt-0.5 text-[13px] text-[#17171d]/60">
                  Sin descargar apps ni crear contraseñas.
                </p>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#b91c1c]"
                >
                  {submitError}
                </div>
              )}

              <div>
                <label
                  htmlFor="enroll-name"
                  className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80"
                >
                  Nombre completo *
                </label>
                <input
                  id="enroll-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ej. Ana Sofía López"
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  htmlFor="enroll-email"
                  className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80"
                >
                  Correo electrónico
                </label>
                <input
                  id="enroll-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="tu@correo.com"
                  className={INPUT_CLASS}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="enroll-phone"
                    className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80"
                  >
                    Teléfono móvil
                  </label>
                  <input
                    id="enroll-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+52 55 1234 5678"
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label
                    htmlFor="enroll-birth"
                    className="mb-1 block text-[12.5px] font-medium text-[#17171d]/80"
                  >
                    Cumpleaños (opcional)
                  </label>
                  <input
                    id="enroll-birth"
                    type="date"
                    value={birthDate}
                    onChange={(e) => setBirthDate(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-xl bg-[#fcf9fa] p-3.5 text-[12.5px] text-[#17171d]/75">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={walletUpdates}
                    onChange={(e) => setWalletUpdates(e.target.checked)}
                    className="mt-0.5 accent-[#d94f26]"
                  />
                  <span>
                    Acepto recibir avisos operativos de mi saldo y recompensas en
                    Wallet.
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={emailPromotional}
                    onChange={(e) => setEmailPromotional(e.target.checked)}
                    className="mt-0.5 accent-[#d94f26]"
                  />
                  <span>
                    Quiero recibir promociones y cupones de {program.businessName}{" "}
                    por correo.
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={submitting || (!email.trim() && !phone.trim())}
                className="w-full cursor-pointer rounded-xl bg-[#d94f26] px-4 py-3 text-[14px] font-semibold text-white shadow-[0_6px_18px_rgba(217,79,38,0.28)] transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? "Creando tu tarjeta..." : "Obtener mi tarjeta digital"}
              </button>

              {program.design?.terms && (
                <p className="text-[11px] leading-relaxed text-[#17171d]/45">
                  {program.design.terms}
                </p>
              )}
            </form>
          </div>
        )}
      </div>
    </main>
  );
}
