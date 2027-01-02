"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { LanguageSwitcher } from "@/components/language-switcher";
import { useLocale } from "@/components/locale-provider";
import { apiRequest } from "@/lib/api/dashboard-client";
import { getCountryOptions } from "@/lib/config/countries";
import { getLandingUrl } from "@/lib/config/public-urls";
import { isInsForgePublicConfigured } from "@/lib/insforge";
import { AUTH_COPY, HERO_COPY } from "@/lib/translations";

type AuthMode = "login" | "signup";

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.29a7.21 7.21 0 0 1 0-4.58V6.62H1.29a12 12 0 0 0 0 10.76l3.99-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.69 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white/90 px-3.5 py-2.5 text-[14px] text-[#17171d] placeholder:text-[#17171d]/35 transition-all duration-150 focus:border-[#d94f26] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#d94f26]/18";

const LABEL_CLASS =
  "mb-1.5 flex items-center justify-between text-[12.5px] font-medium tracking-[-0.01em] text-[#17171d]/85";

function mapOAuthErrorMessage(oauthErr: string | null | undefined): string | null {
  if (!oauthErr) return null;
  if (oauthErr === "access_denied") {
    return "Se canceló el inicio de sesión con Google.";
  }
  if (oauthErr === "not_configured") {
    return "El inicio de sesión con Google no está disponible en este momento. Intenta con tu correo o vuelve más tarde.";
  }
  if (oauthErr === "missing_code_or_verifier") {
    return "La sesión temporal de Google expiró. Intenta continuar con Google nuevamente.";
  }
  return "No fue posible completar el inicio de sesión con Google. Intenta nuevamente.";
}

export function AuthCard({
  initialOAuthError = null,
}: {
  initialOAuthError?: string | null;
} = {}) {
  const router = useRouter();
  const { locale, setLocale } = useLocale();
  const [mode, setMode] = useState<AuthMode>("login");
  const [showPassword, setShowPassword] = useState(false);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [country, setCountry] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(() =>
    mapOAuthErrorMessage(initialOAuthError)
  );
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const backendConfigured = isInsForgePublicConfigured();
  const copy = AUTH_COPY[locale];
  const heroCopy = HERO_COPY[locale];
  const countryOptions = useMemo(() => getCountryOptions(locale), [locale]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("oauth_error")) return;
    params.delete("oauth_error");
    const cleanSearch = params.toString();
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}`
    );
  }, []);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    const fullName =
      mode === "signup"
        ? [firstName.trim(), lastName.trim()].filter(Boolean).join(" ")
        : "";

    if (!backendConfigured) {
      setErrorMessage(
        "El inicio de sesión no está disponible en este momento. Intenta de nuevo en unos minutos."
      );
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "login") {
        const res = await apiRequest<{ user: { id: string; email?: string } }>(
          "/api/auth/login",
          {
            method: "POST",
            body: JSON.stringify({ email, password }),
          }
        );
        if (!res.ok) {
          setErrorMessage(res.error.message);
          return;
        }
        router.push("/dashboard");
        router.refresh();
      } else {
        const res = await apiRequest<{
          user: { id: string } | null;
          requireEmailVerification?: boolean;
        }>("/api/auth/signup", {
          method: "POST",
          body: JSON.stringify({
            email,
            password,
            fullName: fullName || email.split("@")[0] || "Propietario",
            phone: phone.trim() || undefined,
          }),
        });
        if (!res.ok) {
          setErrorMessage(res.error.message);
          return;
        }
        if (res.data.requireEmailVerification) {
          setInfoMessage(
            "Cuenta creada. Revisa tu correo electrónico para verificar tu dirección antes de iniciar sesión."
          );
          setMode("login");
          return;
        }
        router.push("/dashboard");
        router.refresh();
      }
    } catch {
      setErrorMessage("No fue posible conectar con el servidor de autenticación.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleDisabledClick = () => {
    setErrorMessage(
      "El inicio de sesión con Google no está disponible en este momento. Intenta con tu correo o vuelve más tarde."
    );
    setInfoMessage(null);
  };

  const switchMode = (next: AuthMode) => {
    setErrorMessage(null);
    setInfoMessage(null);
    setMode(next);
  };

  return (
    <div className="relative flex min-h-screen w-full flex-col overflow-hidden bg-[#fbf4f6] text-[#17171d] selection:bg-[#c84b28]/15 selection:text-[#17171d]">
      {/* Warm studio ambient arches matching the hero background */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 62% 58% at 15% 82%, rgba(254, 223, 212, 0.72) 0%, rgba(253, 236, 230, 0.36) 44%, rgba(251, 244, 246, 0) 76%), radial-gradient(ellipse 46% 44% at 88% 16%, rgba(254, 226, 216, 0.55) 0%, rgba(251, 244, 246, 0) 72%), linear-gradient(180deg, #fcf7f8 0%, #fbf4f6 100%)",
        }}
      />

      {/* Minimal Header with clickable gray Appca logo + EN | ES */}
      <header className="relative z-20 flex w-full items-center justify-between px-6 pt-5 sm:px-10 sm:pt-6">
        <a
          href={getLandingUrl()}
          aria-label={heroCopy.homeLogoLabel}
          className="inline-flex items-center text-[#17171d]/55 transition-colors duration-150 hover:text-[#17171d]/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/40 rounded-[4px]"
        >
          <AppcaWordmark className="h-[18px] w-auto sm:h-[19px]" />
        </a>

        <div className="flex items-center gap-6">
          <a
            href={getLandingUrl()}
            className="hidden text-[13.5px] font-medium text-[#17171d]/65 transition-colors hover:text-[#c84b28] sm:inline-block"
          >
            {copy.backToHome}
          </a>
          <LanguageSwitcher
            locale={locale}
            onChange={setLocale}
            ariaLabel={heroCopy.languageSwitcherLabel}
          />
        </div>
      </header>

      {/* Centered Auth Card */}
      <main className="relative z-10 flex flex-1 items-center justify-center px-5 py-10 sm:px-6 sm:py-12">
        <div
          className={`w-full rounded-2xl border border-[#18181f]/10 bg-white/82 p-6 backdrop-blur-md shadow-[0_18px_50px_rgba(24,24,31,0.06)] transition-all duration-200 sm:p-8 ${
            mode === "signup" ? "max-w-[500px]" : "max-w-[430px]"
          }`}
        >
          {/* Eyebrow & Appca branding */}
          <div className="mb-6">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#c84b28]">
              {copy.kicker}
            </p>
            <div className="mt-3">
              <AppcaWordmark className="h-[26px] w-auto text-[#14151a]" />
            </div>
            <h1 className="mt-4 text-[24px] font-medium leading-[1.15] tracking-[-0.025em] text-[#17171d]">
              {mode === "login" ? copy.loginTitle : copy.signupTitle}
            </h1>
            <p className="mt-1.5 text-[14px] leading-relaxed text-[#17171d]/60">
              {mode === "login" ? copy.loginSubtitle : copy.signupSubtitle}
            </p>
          </div>

          {/* Backend mode & feedback banners */}
          {!backendConfigured && (
            <div className="mb-4 space-y-2 rounded-xl border border-[#d94f26]/20 bg-[#fef2ed] px-3.5 py-2.5 text-[12px] text-[#9a3412]">
              <p>
                El inicio de sesión no está disponible en este momento. Intenta
                de nuevo en unos minutos.
              </p>
              {process.env.NODE_ENV !== "production" && (
                <Link
                  href="/dashboard"
                  className="inline-block font-semibold text-[#c84b28] underline"
                >
                  Ver estructura del panel (solo lectura) →
                </Link>
              )}
            </div>
          )}
          {errorMessage && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#b91c1c]"
            >
              {errorMessage}
            </div>
          )}
          {infoMessage && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-[#16a34a]/25 bg-[#f0fdf4] px-3.5 py-2.5 text-[12.5px] text-[#15803d]"
            >
              {infoMessage}
            </div>
          )}

          {/* Google OAuth Button */}
          {backendConfigured ? (
            <a
              href="/api/auth/oauth/google?next=%2Fdashboard"
              onClick={() => {
                setErrorMessage(null);
                setInfoMessage(null);
                setGoogleLoading(true);
              }}
              aria-disabled={submitting || googleLoading}
              className={`flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-[8px] border border-[#18181f]/14 bg-white/95 px-4 py-2.5 text-[14px] font-medium text-[#17171d] shadow-[0_1px_2px_rgba(24,24,31,0.04)] transition-all duration-150 hover:border-[#d94f26] hover:bg-white hover:ring-1 hover:ring-[#d94f26]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/40 ${
                submitting || googleLoading ? "pointer-events-none opacity-60" : ""
              }`}
            >
              <GoogleIcon />
              <span>{googleLoading ? "Conectando con Google..." : copy.googleButton}</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={handleGoogleDisabledClick}
              className="flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-[8px] border border-[#18181f]/14 bg-white/95 px-4 py-2.5 text-[14px] font-medium text-[#17171d] shadow-[0_1px_2px_rgba(24,24,31,0.04)] transition-all duration-150 hover:border-[#d94f26] hover:bg-white hover:ring-1 hover:ring-[#d94f26]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/40"
            >
              <GoogleIcon />
              <span>{copy.googleButton}</span>
            </button>
          )}

              {/* Divider */}
              <div className="my-5 flex items-center gap-3">
                <span className="h-px flex-1 bg-[#18181f]/10" />
                <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#17171d]/45">
                  {copy.divider}
                </span>
                <span className="h-px flex-1 bg-[#18181f]/10" />
              </div>

              {/* Login / Sign Up Form */}
              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === "signup" && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="firstName" className={LABEL_CLASS}>
                        {copy.firstNameLabel}
                      </label>
                      <input
                        id="firstName"
                        name="firstName"
                        type="text"
                        required
                        autoComplete="given-name"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        placeholder={copy.firstNamePlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label htmlFor="lastName" className={LABEL_CLASS}>
                        {copy.lastNameLabel}
                      </label>
                      <input
                        id="lastName"
                        name="lastName"
                        type="text"
                        required
                        autoComplete="family-name"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        placeholder={copy.lastNamePlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="email" className={LABEL_CLASS}>
                    {copy.emailLabel}
                  </label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={copy.emailPlaceholder}
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label htmlFor="password" className={LABEL_CLASS}>
                    {copy.passwordLabel}
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      required
                      minLength={6}
                      autoComplete={
                        mode === "login" ? "current-password" : "new-password"
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={copy.passwordPlaceholder}
                      className={`${INPUT_CLASS} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword ? copy.hidePassword : copy.showPassword
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-[#17171d]/45 transition-colors hover:text-[#17171d]/80"
                    >
                      {showPassword ? (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                          <line x1="1" y1="1" x2="23" y2="23" />
                        </svg>
                      ) : (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>

                {mode === "signup" && (
                  <>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="country" className={LABEL_CLASS}>
                          {copy.countryLabel}
                        </label>
                        <select
                          id="country"
                          name="country"
                          required
                          autoComplete="country"
                          value={country}
                          onChange={(e) => setCountry(e.target.value)}
                          className={`${INPUT_CLASS} cursor-pointer ${
                            country ? "text-[#17171d]" : "text-[#17171d]/55"
                          }`}
                        >
                          <option value="">{copy.countryPlaceholder}</option>
                          {countryOptions.map((option) => (
                            <option key={option.code} value={option.code}>
                              {option.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="phone" className={LABEL_CLASS}>
                          {copy.phoneLabel}
                        </label>
                        <input
                          id="phone"
                          name="phone"
                          type="tel"
                          required
                          autoComplete="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder={copy.phonePlaceholder}
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="city" className={LABEL_CLASS}>
                          <span>{copy.cityLabel}</span>
                          <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#17171d]/40">
                            {copy.optionalTag}
                          </span>
                        </label>
                        <input
                          id="city"
                          name="city"
                          type="text"
                          autoComplete="address-level2"
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          placeholder={copy.cityPlaceholder}
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <label htmlFor="address" className={LABEL_CLASS}>
                          <span>{copy.addressLabel}</span>
                          <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#17171d]/40">
                            {copy.optionalTag}
                          </span>
                        </label>
                        <input
                          id="address"
                          name="address"
                          type="text"
                          autoComplete="street-address"
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder={copy.addressPlaceholder}
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>
                  </>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-2 flex w-full cursor-pointer items-center justify-center rounded-[8px] bg-[#17171d] px-4 py-2.5 text-[14px] font-medium text-white shadow-[0_2px_10px_rgba(23,23,29,0.14)] transition-all duration-150 hover:bg-[#d94f26] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d94f26]/50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting
                    ? "Procesando..."
                    : mode === "login"
                      ? copy.loginSubmit
                      : copy.signupSubmit}
                </button>
              </form>

              {/* Toggle between Login & Sign Up */}
              <p className="mt-6 text-center text-[13.5px] text-[#17171d]/65">
                {mode === "login"
                  ? copy.noAccountPrompt
                  : copy.hasAccountPrompt}{" "}
                <button
                  type="button"
                  onClick={() =>
                    switchMode(mode === "login" ? "signup" : "login")
                  }
                  className="cursor-pointer font-semibold text-[#c84b28] transition-colors hover:text-[#a73a1d] hover:underline"
                >
                  {mode === "login"
                    ? copy.noAccountAction
                    : copy.hasAccountAction}
                </button>
              </p>
        </div>
      </main>
    </div>
  );
}
