"use client";

import {
  CheckCircle2,
  Copy,
  ExternalLink,
  QrCode,
  RefreshCw,
  Smartphone,
  Sparkles,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { apiRequest } from "@/lib/api/dashboard-client";
import {
  createWalletIssuanceController,
  detectBrowserWalletDevice,
  getAutoWalletPlatformForDevice,
  type WalletDeviceKind,
  type WalletIssuanceResult,
  type WalletPlatform,
} from "@/lib/wallet/device-wallet";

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

const subscribeNoop = () => () => {};
const getServerWalletDevice = (): WalletDeviceKind => "other";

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
  const device = useSyncExternalStore<WalletDeviceKind>(
    subscribeNoop,
    detectBrowserWalletDevice,
    getServerWalletDevice
  );
  const [issuingPlatform, setIssuingPlatform] = useState<WalletPlatform | null>(
    null
  );
  const [failedPlatform, setFailedPlatform] = useState<WalletPlatform | null>(null);
  const [walletStatus, setWalletStatus] = useState<string | null>(null);
  const [walletStatusTone, setWalletStatusTone] = useState<
    "info" | "success" | "error"
  >("info");
  const [googleSaveUrl, setGoogleSaveUrl] = useState<string | null>(null);
  const [applePassAsset, setApplePassAsset] = useState<{
    objectUrl: string;
    filename: string;
  } | null>(null);

  const walletControllerRef = useRef(createWalletIssuanceController());
  const appleObjectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (appleObjectUrlRef.current) {
        URL.revokeObjectURL(appleObjectUrlRef.current);
        appleObjectUrlRef.current = null;
      }
    };
  }, []);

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
          birthDate: birthDate.trim() || undefined,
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

  const openApplePassDirect = useCallback((objectUrl: string, filename: string) => {
    try {
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.rel = "noopener noreferrer";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch {
      // If programmatic trigger is blocked, the primary button remains clickable
    }
  }, []);

  const openGooglePassDirect = useCallback((saveUrl: string) => {
    try {
      window.location.assign(saveUrl);
    } catch {
      // If programmatic navigation is blocked, the primary anchor remains clickable
    }
  }, []);

  const applyIssuanceOutcome = useCallback(
    (outcome: WalletIssuanceResult, autoOpen: boolean) => {
      if (outcome.status === "skipped_duplicate") return;

      if (outcome.status === "error") {
        setFailedPlatform(outcome.platform);
        setWalletStatusTone("error");
        setWalletStatus(outcome.message);
        return;
      }

      setFailedPlatform(null);
      setWalletStatusTone("success");
      setWalletStatus(outcome.message);

      if (outcome.platform === "APPLE") {
        let nextObjectUrl = appleObjectUrlRef.current;
        if (!outcome.fromCache || !nextObjectUrl) {
          if (appleObjectUrlRef.current) {
            URL.revokeObjectURL(appleObjectUrlRef.current);
          }
          nextObjectUrl = URL.createObjectURL(outcome.blob);
          appleObjectUrlRef.current = nextObjectUrl;
          setApplePassAsset({
            objectUrl: nextObjectUrl,
            filename: outcome.filename,
          });
        }
        if (autoOpen && nextObjectUrl) {
          openApplePassDirect(nextObjectUrl, outcome.filename);
        }
        return;
      }

      setGoogleSaveUrl(outcome.saveUrl);
      if (autoOpen) {
        openGooglePassDirect(outcome.saveUrl);
      }
    },
    [openApplePassDirect, openGooglePassDirect]
  );

  const handleRequestWallet = useCallback(
    async (
      platform: WalletPlatform,
      options?: { forceRefresh?: boolean }
    ) => {
      if (!enrolled) return;

      // Reuse already-prepared Apple pass objectUrl directly on user tap without duplicate API call
      if (platform === "APPLE" && !options?.forceRefresh && applePassAsset) {
        openApplePassDirect(applePassAsset.objectUrl, applePassAsset.filename);
        return;
      }

      if (walletControllerRef.current.isInFlight()) return;

      setIssuingPlatform(platform);
      setFailedPlatform(null);
      setWalletStatusTone("info");
      setWalletStatus(
        platform === "APPLE"
          ? "Preparando tu tarjeta para Apple Wallet..."
          : "Preparando tu pase para Google Wallet..."
      );

      try {
        const outcome = await walletControllerRef.current.issue(
          platform,
          {
            businessId: enrolled.loyaltyAccount.business_id,
            loyaltyAccountId: enrolled.loyaltyAccount.id,
            qrCardToken: enrolled.qrCardToken,
          },
          options
        );
        applyIssuanceOutcome(outcome, true);
      } finally {
        setIssuingPlatform(null);
      }
    },
    [
      applePassAsset,
      applyIssuanceOutcome,
      enrolled,
      openApplePassDirect,
    ]
  );

  // Automatic, deduplicated device-aware Wallet preparation right after enrollment is confirmed
  useEffect(() => {
    if (!enrolled) return;
    const autoPlatform = getAutoWalletPlatformForDevice(device);
    if (!autoPlatform) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const run = async () => {
        if (cancelled) return;
        setIssuingPlatform(autoPlatform);
        setFailedPlatform(null);
        setWalletStatusTone("info");
        setWalletStatus(
          autoPlatform === "APPLE"
            ? "Preparando tu tarjeta para Apple Wallet..."
            : "Preparando tu pase para Google Wallet..."
        );

        const outcome = await walletControllerRef.current.autoIssueForDevice(
          device,
          {
            businessId: enrolled.loyaltyAccount.business_id,
            loyaltyAccountId: enrolled.loyaltyAccount.id,
            qrCardToken: enrolled.qrCardToken,
          }
        );

        if (cancelled || !outcome) {
          setIssuingPlatform(null);
          return;
        }

        applyIssuanceOutcome(outcome, true);
        setIssuingPlatform(null);
      };

      void run();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [applyIssuanceOutcome, device, enrolled]);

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

              {device === "ios" ? (
                <div className="space-y-2.5">
                  {applePassAsset ? (
                    <a
                      href={applePassAsset.objectUrl}
                      download={applePassAsset.filename}
                      rel="noopener noreferrer"
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-3 text-[14px] font-semibold text-white transition-colors hover:bg-[#d94f26]"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>Añadir a Apple Wallet</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={issuingPlatform !== null}
                      onClick={() => void handleRequestWallet("APPLE")}
                      className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-3 text-[14px] font-semibold text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>
                        {issuingPlatform === "APPLE"
                          ? "Preparando Apple Wallet..."
                          : "Añadir a Apple Wallet"}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={issuingPlatform !== null}
                    onClick={() => void handleRequestWallet("GOOGLE")}
                    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#18181f]/12 bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#17171d]/70 transition-colors hover:border-[#d94f26] hover:text-[#17171d] disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    <span>
                      {issuingPlatform === "GOOGLE"
                        ? "Preparando Google Wallet..."
                        : "¿Usas Android? Guardar en Google Wallet"}
                    </span>
                  </button>
                </div>
              ) : device === "android" ? (
                <div className="space-y-2.5">
                  {googleSaveUrl ? (
                    <a
                      href={googleSaveUrl}
                      rel="noopener noreferrer"
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-3 text-[14px] font-semibold text-white transition-colors hover:bg-[#d94f26]"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>Guardar en Google Wallet</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={issuingPlatform !== null}
                      onClick={() => void handleRequestWallet("GOOGLE")}
                      className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-3 text-[14px] font-semibold text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>
                        {issuingPlatform === "GOOGLE"
                          ? "Preparando Google Wallet..."
                          : "Guardar en Google Wallet"}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={issuingPlatform !== null}
                    onClick={() => void handleRequestWallet("APPLE")}
                    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#18181f]/12 bg-white px-3.5 py-2 text-[12.5px] font-medium text-[#17171d]/70 transition-colors hover:border-[#d94f26] hover:text-[#17171d] disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    <span>
                      {issuingPlatform === "APPLE"
                        ? "Preparando Apple Wallet..."
                        : "¿Usas iPhone? Añadir a Apple Wallet"}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {applePassAsset ? (
                    <a
                      href={applePassAsset.objectUrl}
                      download={applePassAsset.filename}
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#18181f]/14 bg-white px-4 py-2.5 text-[13px] font-medium text-[#17171d] transition-colors hover:border-[#d94f26]"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>Añadir a Apple Wallet</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={issuingPlatform !== null}
                      onClick={() => void handleRequestWallet("APPLE")}
                      className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#18181f]/14 bg-white px-4 py-2.5 text-[13px] font-medium text-[#17171d] transition-colors hover:border-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>
                        {issuingPlatform === "APPLE"
                          ? "Preparando pase..."
                          : "Añadir a Apple Wallet"}
                      </span>
                    </button>
                  )}

                  {googleSaveUrl ? (
                    <a
                      href={googleSaveUrl}
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#d94f26]"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>Guardar en Google Wallet</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={issuingPlatform !== null}
                      onClick={() => void handleRequestWallet("GOOGLE")}
                      className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#17171d] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>
                        {issuingPlatform === "GOOGLE"
                          ? "Preparando pase..."
                          : "Guardar en Google Wallet"}
                      </span>
                    </button>
                  )}
                </div>
              )}

              {walletStatus && (
                <div
                  role={walletStatusTone === "error" ? "alert" : "status"}
                  className={
                    walletStatusTone === "error"
                      ? "space-y-2.5 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#b91c1c]"
                      : walletStatusTone === "success"
                        ? "space-y-2.5 rounded-xl border border-[#15803d]/20 bg-[#f0fdf4] px-3.5 py-3 text-[12.5px] text-[#166534]"
                        : "rounded-xl bg-[#fbf4f6] px-3.5 py-2.5 text-[12.5px] text-[#17171d]/75"
                  }
                >
                  <p>{walletStatus}</p>
                  {walletStatusTone === "error" && failedPlatform && (
                    <button
                      type="button"
                      disabled={issuingPlatform !== null}
                      onClick={() =>
                        void handleRequestWallet(failedPlatform, {
                          forceRefresh: true,
                        })
                      }
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#17171d] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Reintentar</span>
                    </button>
                  )}
                  {walletStatusTone === "success" && googleSaveUrl && (
                    <a
                      href={googleSaveUrl}
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#17171d] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#d94f26]"
                    >
                      <span>Continuar en Google Wallet</span>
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
