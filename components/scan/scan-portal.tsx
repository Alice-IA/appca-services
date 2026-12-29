"use client";

import {
  AlertTriangle,
  Building2,
  Camera,
  CameraOff,
  CheckCircle2,
  Gift,
  KeyRound,
  LogOut,
  MapPin,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AppcaWordmark } from "@/components/appca-wordmark";
import { getScanApiBaseUrl } from "@/lib/config/public-urls";
import {
  resolveScanCardRedeemables,
  type ScanEntitlementItem,
  type ScanRewardItem,
} from "@/lib/features/loyalty/scan-rewards";
import { createInsForgePublicClient } from "@/lib/insforge/browser-client";
import type { PulsoResult } from "@/lib/insforge/errors";
import type { LoyaltyProgramType } from "@/lib/types/domain";

interface PublicBranchContext {
  businessId: string;
  businessName: string;
  branchId: string;
  branchName: string;
  branchAddress: string;
  branchSlug: string;
  enabledInLoyalty: boolean;
}

interface ActiveShiftSession {
  sessionToken: string;
  sessionId: string;
  employeeName: string;
  branchId: string;
  businessId: string;
  expiresAt: string;
}

interface ScanCardResult {
  loyaltyAccountId?: string;
  accountId?: string;
  customerId: string;
  customerName: string;
  programId: string;
  programName: string;
  programType: LoyaltyProgramType;
  balance: number;
  balanceVersion: number;
  status?: string;
  availableEntitlements?: ScanEntitlementItem[];
  activeRewards?: ScanRewardItem[];
  eligibleRewards?: ScanRewardItem[];
}

interface ScanCouponResult {
  couponId: string;
  promotionId: string;
  promotionName: string;
  benefitLabel: string;
  customerName: string;
  expiresAt: string;
  remainingRedemptions: number | null;
}

const DEVICE_AUTH_STORAGE_KEY = "appca_scan_device_token";
const SHIFT_STORAGE_PREFIX = "appca_scan_shift:";

function formatMxn(minor: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
  }).format(minor / 100);
}

function formatCardBalance(type: LoyaltyProgramType, balance: number): string {
  if (type === "CASHBACK") return formatMxn(balance);
  if (type === "POINTS") return `${balance.toLocaleString("es-MX")} pts`;
  return `${balance} ${balance === 1 ? "sello" : "sellos"}`;
}

async function scanApiRequest<T>(
  path: string,
  options?: RequestInit
): Promise<PulsoResult<T>> {
  const baseUrl = getScanApiBaseUrl();
  const url = `${baseUrl}${path}`;
  try {
    const resp = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
    });
    const json = (await resp.json().catch(() => null)) as PulsoResult<T> | null;
    if (!json) {
      return {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: `Respuesta inesperada del servidor (${resp.status}).`,
        },
        correlationId: resp.headers.get("x-correlation-id") ?? "unknown",
      };
    }
    return json;
  } catch {
    return {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message:
          "Sin conexión con el servidor de Appca. Verifica tu internet e intenta de nuevo.",
      },
      correlationId: "network-error",
    };
  }
}

export function ScanPortal({ branchSlug }: { branchSlug: string }) {
  const [branch, setBranch] = useState<PublicBranchContext | null>(null);
  const [loadingBranch, setLoadingBranch] = useState(true);
  const [branchError, setBranchError] = useState<string | null>(null);

  // Step 1: Device authorization (OWNER/ADMIN InsForge JWT held in sessionStorage only)
  const [deviceAccessToken, setDeviceAccessToken] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authorizingDevice, setAuthorizingDevice] = useState(false);

  // Step 2: Employee PIN shift authentication
  const [shift, setShift] = useState<ActiveShiftSession | null>(null);
  const [operatorIdentifier, setOperatorIdentifier] = useState("");
  const [operatorPin, setOperatorPin] = useState("");
  const [deviceLabel, setDeviceLabel] = useState("Caja móvil");
  const [startingShift, setStartingShift] = useState(false);

  // Step 3: Scanner & Loyalty / Coupon Operations
  const [mode, setMode] = useState<"card" | "coupon">("card");
  const [qrInput, setQrInput] = useState("");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraMessage, setCameraMessage] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [scannedCard, setScannedCard] = useState<ScanCardResult | null>(null);
  const [scannedCoupon, setScannedCoupon] = useState<ScanCouponResult | null>(null);
  const [purchaseAmountMxn, setPurchaseAmountMxn] = useState("");
  const [receiptRef, setReceiptRef] = useState("");
  const [redeemCashbackMxn, setRedeemCashbackMxn] = useState("");

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadBranchContext = useCallback(async () => {
    setLoadingBranch(true);
    setBranchError(null);
    const res = await scanApiRequest<PublicBranchContext>(
      `/api/scan/branch/${encodeURIComponent(branchSlug)}`,
      { method: "GET" }
    );
    if (!res.ok) {
      setBranchError(res.error.message);
      setBranch(null);
    } else {
      setBranch(res.data);
    }
    setLoadingBranch(false);
  }, [branchSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadBranchContext();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadBranchContext]);

  // Restore sessionStorage tokens cleanly on client mount
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const storedDeviceToken = window.sessionStorage.getItem(
          DEVICE_AUTH_STORAGE_KEY
        );
        if (storedDeviceToken) setDeviceAccessToken(storedDeviceToken);

        const rawShift = window.sessionStorage.getItem(
          `${SHIFT_STORAGE_PREFIX}${branchSlug}`
        );
        if (rawShift) {
          const parsed = JSON.parse(rawShift) as ActiveShiftSession;
          if (
            parsed?.sessionToken &&
            parsed?.expiresAt &&
            new Date(parsed.expiresAt).getTime() > Date.now()
          ) {
            setShift(parsed);
          } else {
            window.sessionStorage.removeItem(`${SHIFT_STORAGE_PREFIX}${branchSlug}`);
          }
        }
      } catch {
        // Ignore storage errors
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [branchSlug]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const handleAuthorizeDevice = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setAuthorizingDevice(true);
    try {
      const publicClient = createInsForgePublicClient();
      const { data, error } = await publicClient.auth.signInWithPassword({
        email: authEmail.trim(),
        password: authPassword,
      });

      if (error || !data?.accessToken) {
        setErrorMsg(
          "Credenciales de administrador incorrectas o el servicio no está disponible."
        );
        return;
      }

      setDeviceAccessToken(data.accessToken);
      try {
        window.sessionStorage.setItem(DEVICE_AUTH_STORAGE_KEY, data.accessToken);
      } catch {
        // Ignore storage errors
      }
      setAuthPassword("");
      setSuccessMsg("Dispositivo autorizado. Ahora inicia tu turno con PIN.");
    } catch {
      setErrorMsg(
        "No fue posible autorizar el dispositivo. Revisa tu conexión e intenta de nuevo."
      );
    } finally {
      setAuthorizingDevice(false);
    }
  };

  const handleStartShift = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!branch || !deviceAccessToken) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setStartingShift(true);

    try {
      const res = await scanApiRequest<ActiveShiftSession>(
        "/api/employees/pin-auth",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${deviceAccessToken}`,
          },
          body: JSON.stringify({
            businessId: branch.businessId,
            branchId: branch.branchId,
            identifier: operatorIdentifier.trim(),
            pin: operatorPin.trim(),
            deviceLabel: deviceLabel.trim() || "Caja móvil",
          }),
        }
      );

      if (!res.ok) {
        if (res.error.code === "UNAUTHORIZED" && /iniciar sesión/i.test(res.error.message)) {
          setDeviceAccessToken(null);
          try {
            window.sessionStorage.removeItem(DEVICE_AUTH_STORAGE_KEY);
          } catch {
            // ignore
          }
        }
        setErrorMsg(res.error.message);
        return;
      }

      const nextShift: ActiveShiftSession = {
        ...res.data,
        businessId: branch.businessId,
        branchId: branch.branchId,
      };
      setShift(nextShift);
      try {
        window.sessionStorage.setItem(
          `${SHIFT_STORAGE_PREFIX}${branchSlug}`,
          JSON.stringify(nextShift)
        );
      } catch {
        // Ignore storage errors
      }
      setOperatorPin("");
      setSuccessMsg(`Turno iniciado para ${nextShift.employeeName}.`);
    } finally {
      setStartingShift(false);
    }
  };

  const handleCloseShift = async () => {
    stopCamera();
    setBusy(true);
    setErrorMsg(null);
    try {
      if (shift) {
        await scanApiRequest("/api/employees/session-revoke", {
          method: "POST",
          headers: {
            "X-Pulso-Operator-Token": shift.sessionToken,
          },
          body: JSON.stringify({
            businessId: shift.businessId,
            sessionId: shift.sessionId,
          }),
        });
      }
    } finally {
      setShift(null);
      setScannedCard(null);
      setScannedCoupon(null);
      setQrInput("");
      try {
        window.sessionStorage.removeItem(`${SHIFT_STORAGE_PREFIX}${branchSlug}`);
      } catch {
        // ignore
      }
      setBusy(false);
      setSuccessMsg("Turno cerrado y sesión revocada.");
    }
  };

  const executeScan = useCallback(
    async (rawToken: string) => {
      if (!shift) return;
      const cleanToken = rawToken.trim();
      if (cleanToken.length < 16) {
        setErrorMsg("El código QR debe tener al menos 16 caracteres.");
        return;
      }

      setBusy(true);
      setErrorMsg(null);
      setSuccessMsg(null);

      try {
        if (mode === "coupon") {
          const res = await scanApiRequest<ScanCouponResult>(
            "/api/coupons/validate",
            {
              method: "POST",
              headers: { "X-Pulso-Operator-Token": shift.sessionToken },
              body: JSON.stringify({ couponToken: cleanToken }),
            }
          );
          if (!res.ok) {
            setScannedCoupon(null);
            setErrorMsg(res.error.message);
            return;
          }
          setQrInput(cleanToken);
          setScannedCard(null);
          setScannedCoupon(res.data);
          return;
        }

        const res = await scanApiRequest<ScanCardResult>("/api/loyalty/scan", {
          method: "POST",
          headers: { "X-Pulso-Operator-Token": shift.sessionToken },
          body: JSON.stringify({ cardToken: cleanToken }),
        });

        if (!res.ok) {
          setScannedCard(null);
          setErrorMsg(res.error.message);
          return;
        }
        setQrInput(cleanToken);
        setScannedCoupon(null);
        setScannedCard(res.data);
      } finally {
        setBusy(false);
      }
    },
    [mode, shift]
  );

  const startCamera = async () => {
    setCameraMessage(null);
    setErrorMsg(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setCameraMessage(
        "Este navegador no permite abrir la cámara. Ingresa o pega el código manualmente."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      window.setTimeout(() => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play().catch(() => {});

        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => {
              detect: (
                src: HTMLVideoElement
              ) => Promise<Array<{ rawValue?: string }>>;
            };
          }
        ).BarcodeDetector;

        if (!DetectorCtor) {
          setCameraMessage(
            "Cámara activa, pero este navegador no soporta lectura QR nativa. Usa Chrome/Android o pega el código."
          );
          return;
        }

        const detector = new DetectorCtor({ formats: ["qr_code"] });
        const tick = async () => {
          if (!streamRef.current || !videoRef.current) return;
          if (videoRef.current.readyState >= 2) {
            try {
              const found = await detector.detect(videoRef.current);
              const val = found[0]?.rawValue?.trim();
              if (val && val.length >= 16) {
                stopCamera();
                await executeScan(val);
                return;
              }
            } catch {
              // continue scanning
            }
          }
          if (streamRef.current) {
            window.setTimeout(() => void tick(), 320);
          }
        };
        window.setTimeout(() => void tick(), 380);
      }, 60);
    } catch {
      setCameraMessage("No se obtuvo permiso para usar la cámara.");
      stopCamera();
    }
  };

  const handleEarn = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!shift || !scannedCard) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const amountMinor = purchaseAmountMxn.trim()
        ? Math.round(Number(purchaseAmountMxn) * 100)
        : null;

      const res = await scanApiRequest("/api/loyalty/earn", {
        method: "POST",
        headers: { "X-Pulso-Operator-Token": shift.sessionToken },
        body: JSON.stringify({
          cardToken: qrInput.trim(),
          operationType: scannedCard.programType === "VISITS" ? "VISIT" : "PURCHASE",
          purchaseAmountMinor: amountMinor,
          receiptReference: receiptRef.trim() || null,
          idempotencyKey: crypto.randomUUID(),
        }),
      });

      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }

      setPurchaseAmountMxn("");
      setReceiptRef("");
      setSuccessMsg("¡Acreditación registrada correctamente!");

      const refreshed = await scanApiRequest<ScanCardResult>("/api/loyalty/scan", {
        method: "POST",
        headers: { "X-Pulso-Operator-Token": shift.sessionToken },
        body: JSON.stringify({ cardToken: qrInput.trim() }),
      });
      if (refreshed.ok) setScannedCard(refreshed.data);
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async (payload: {
    entitlementId?: string;
    rewardId?: string;
    cashbackAmountMinor?: number;
  }) => {
    if (!shift || !scannedCard) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await scanApiRequest("/api/loyalty/redeem", {
        method: "POST",
        headers: { "X-Pulso-Operator-Token": shift.sessionToken },
        body: JSON.stringify({
          cardToken: qrInput.trim(),
          ...payload,
          idempotencyKey: crypto.randomUUID(),
        }),
      });

      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }

      setRedeemCashbackMxn("");
      setSuccessMsg("¡Canje aplicado correctamente!");

      const refreshed = await scanApiRequest<ScanCardResult>("/api/loyalty/scan", {
        method: "POST",
        headers: { "X-Pulso-Operator-Token": shift.sessionToken },
        body: JSON.stringify({ cardToken: qrInput.trim() }),
      });
      if (refreshed.ok) setScannedCard(refreshed.data);
    } finally {
      setBusy(false);
    }
  };

  const handleRedeemCoupon = async () => {
    if (!shift || !scannedCoupon) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await scanApiRequest<{ remaining: number | null }>(
        "/api/coupons/redeem",
        {
          method: "POST",
          headers: { "X-Pulso-Operator-Token": shift.sessionToken },
          body: JSON.stringify({
            couponToken: qrInput.trim(),
            idempotencyKey: crypto.randomUUID(),
          }),
        }
      );

      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }

      setSuccessMsg(`Cupón «${scannedCoupon.promotionName}» canjeado.`);
      setScannedCoupon(null);
      setQrInput("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[#f5f1f3] text-[#17171d] flex flex-col">
      {/* Compact Mobile Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[#18181f]/10 bg-white/95 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <AppcaWordmark className="h-[20px] w-auto text-[#17171d]" />
          <span className="rounded-md border border-[#d94f26]/25 bg-[#fef2ed] px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#c84b28]">
            Scan
          </span>
        </div>

        {shift && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCloseShift()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#18181f]/14 bg-white px-3 py-2 text-[12.5px] font-semibold text-[#17171d] hover:border-[#d94f26] hover:text-[#c84b28]"
          >
            <LogOut className="h-4 w-4" />
            <span>Cerrar turno</span>
          </button>
        )}
      </header>

      <main className="mx-auto w-full max-w-[480px] flex-1 space-y-4 px-4 py-5 pb-10">
        {/* Branch Context Banner */}
        {loadingBranch ? (
          <div className="rounded-2xl border border-[#18181f]/10 bg-white p-5 space-y-2.5">
            <div className="h-4 w-32 animate-pulse rounded bg-[#f5f1f3]" />
            <div className="h-6 w-52 animate-pulse rounded bg-[#f5f1f3]" />
          </div>
        ) : branchError || !branch ? (
          <div className="rounded-2xl border border-[#dc2626]/25 bg-white p-6 text-center space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2f2] text-[#dc2626]">
              <WifiOff className="h-6 w-6" />
            </div>
            <h1 className="text-[18px] font-semibold">Sucursal no disponible</h1>
            <p className="text-[13.5px] text-[#17171d]/65">
              {branchError ?? "No encontramos una sucursal activa con este enlace."}
            </p>
            <button
              type="button"
              onClick={() => void loadBranchContext()}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#17171d] px-4 py-2.5 text-[13.5px] font-semibold text-white"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Reintentar</span>
            </button>
          </div>
        ) : (
          <>
            <section className="rounded-2xl border border-[#18181f]/10 bg-white p-4 shadow-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] text-[#c84b28]">
                    <Building2 className="h-3.5 w-3.5" />
                    <span>{branch.businessName}</span>
                  </p>
                  <h1 className="mt-0.5 text-[20px] font-semibold tracking-[-0.02em]">
                    {branch.branchName}
                  </h1>
                  <p className="mt-0.5 flex items-center gap-1 text-[12.5px] text-[#17171d]/55">
                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{branch.branchAddress}</span>
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    branch.enabledInLoyalty
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {branch.enabledInLoyalty ? "Activa" : "No habilitada"}
                </span>
              </div>

              {shift && (
                <div className="mt-3 flex items-center justify-between rounded-xl bg-[#fcf9fa] px-3 py-2 text-[12px] text-[#17171d]/75 border border-[#18181f]/8">
                  <span>
                    Operador: <strong>{shift.employeeName}</strong>
                  </span>
                  <span className="font-mono text-[11px] text-[#17171d]/55">
                    Expira{" "}
                    {new Date(shift.expiresAt).toLocaleTimeString("es-MX", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              )}
            </section>

            {/* Alerts */}
            {!branch.enabledInLoyalty && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-2xl border border-amber-500/35 bg-amber-50 p-4 text-[13px] text-amber-900"
              >
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <p>
                  Esta sucursal no está habilitada actualmente en Appca Loyalty.
                  Pide al dueño que la active desde el panel en{" "}
                  <strong>Sucursales</strong>.
                </p>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-2xl border border-[#dc2626]/25 bg-[#fef2f2] px-4 py-3 text-[13.5px] font-medium text-[#b91c1c]"
              >
                {errorMsg}
              </div>
            )}

            {successMsg && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-50 px-4 py-3 text-[13.5px] font-medium text-emerald-800"
              >
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}

            {/* Step 1: Device Authorization (OWNER / ADMIN) */}
            {branch.enabledInLoyalty && !shift && !deviceAccessToken && (
              <form
                onSubmit={handleAuthorizeDevice}
                className="rounded-2xl border border-[#18181f]/10 bg-white p-5 space-y-4 shadow-xs"
              >
                <div className="flex items-center gap-2.5">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fef2ed] text-[#d94f26]">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-[16px] font-semibold">
                      Autorizar dispositivo de caja
                    </h2>
                    <p className="text-[12.5px] text-[#17171d]/60">
                      Un propietario o administrador autoriza este equipo antes del
                      acceso por PIN.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="scan-admin-email"
                      className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                    >
                      Correo de administrador
                    </label>
                    <input
                      id="scan-admin-email"
                      type="email"
                      required
                      value={authEmail}
                      onChange={(e) => setAuthEmail(e.target.value)}
                      placeholder="dueno@negocio.com"
                      className="w-full rounded-xl border border-[#18181f]/14 bg-white px-4 py-3 text-[15px] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/20"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="scan-admin-password"
                      className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                    >
                      Contraseña
                    </label>
                    <input
                      id="scan-admin-password"
                      type="password"
                      required
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full rounded-xl border border-[#18181f]/14 bg-white px-4 py-3 text-[15px] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/20"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={authorizingDevice}
                  className="w-full cursor-pointer rounded-xl bg-[#17171d] px-4 py-3.5 text-[15px] font-semibold text-white transition-colors hover:bg-[#d94f26] disabled:opacity-50"
                >
                  {authorizingDevice ? "Autorizando..." : "Autorizar este dispositivo"}
                </button>
              </form>
            )}

            {/* Step 2: Employee PIN Login */}
            {branch.enabledInLoyalty && !shift && deviceAccessToken && (
              <form
                onSubmit={handleStartShift}
                className="rounded-2xl border border-[#18181f]/10 bg-white p-5 space-y-4 shadow-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fef2ed] text-[#d94f26]">
                      <KeyRound className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-[16px] font-semibold">
                        Iniciar turno con PIN
                      </h2>
                      <p className="text-[12.5px] text-[#17171d]/60">
                        Solo empleados asignados a {branch.branchName}.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="scan-op-user"
                      className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                    >
                      Usuario del operador
                    </label>
                    <input
                      id="scan-op-user"
                      type="text"
                      required
                      autoCapitalize="none"
                      value={operatorIdentifier}
                      onChange={(e) => setOperatorIdentifier(e.target.value)}
                      placeholder="ej. anasofia"
                      className="w-full rounded-xl border border-[#18181f]/14 bg-white px-4 py-3 text-[16px] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/20"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="scan-op-pin"
                      className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                    >
                      PIN de caja (4 a 6 dígitos)
                    </label>
                    <input
                      id="scan-op-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{4,6}"
                      maxLength={6}
                      required
                      value={operatorPin}
                      onChange={(e) => setOperatorPin(e.target.value)}
                      placeholder="••••"
                      className="w-full rounded-xl border border-[#18181f]/14 bg-white px-4 py-3 font-mono text-[20px] tracking-[0.25em] focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/20"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="scan-device-label"
                      className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                    >
                      Nombre de la caja / equipo
                    </label>
                    <input
                      id="scan-device-label"
                      type="text"
                      value={deviceLabel}
                      onChange={(e) => setDeviceLabel(e.target.value)}
                      className="w-full rounded-xl border border-[#18181f]/14 bg-white px-4 py-2.5 text-[14px] focus:border-[#d94f26] focus:outline-none"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={startingShift}
                  className="w-full cursor-pointer rounded-xl bg-[#d94f26] px-4 py-3.5 text-[15px] font-semibold text-white shadow-[0_6px_18px_rgba(217,79,38,0.28)] hover:bg-[#c84b28] disabled:opacity-50"
                >
                  {startingShift ? "Verificando PIN..." : "Entrar a caja"}
                </button>
              </form>
            )}

            {/* Step 3: Active Mobile Scanner */}
            {shift && (
              <section className="space-y-4">
                {/* Mode Toggle */}
                <div className="grid grid-cols-2 gap-2 rounded-2xl border border-[#18181f]/10 bg-white p-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMode("card");
                      setScannedCoupon(null);
                    }}
                    className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-[13.5px] font-semibold transition-colors ${
                      mode === "card"
                        ? "bg-[#17171d] text-white"
                        : "text-[#17171d]/65"
                    }`}
                  >
                    <QrCode className="h-4 w-4" />
                    <span>Tarjeta</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("coupon");
                      setScannedCard(null);
                    }}
                    className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-[13.5px] font-semibold transition-colors ${
                      mode === "coupon"
                        ? "bg-[#17171d] text-white"
                        : "text-[#17171d]/65"
                    }`}
                  >
                    <Ticket className="h-4 w-4" />
                    <span>Cupón</span>
                  </button>
                </div>

                {/* Camera + Manual QR Input */}
                <div className="rounded-2xl border border-[#18181f]/10 bg-white p-4 space-y-3 shadow-xs">
                  {cameraActive ? (
                    <div className="space-y-2.5">
                      <div className="relative overflow-hidden rounded-xl bg-black aspect-[4/3]">
                        <video
                          ref={videoRef}
                          playsInline
                          muted
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={stopCamera}
                        className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#18181f]/14 bg-white py-3 text-[14px] font-semibold text-[#17171d]"
                      >
                        <CameraOff className="h-4 w-4" />
                        <span>Detener cámara</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startCamera()}
                      className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#d94f26] py-4 text-[16px] font-semibold text-white shadow-[0_6px_18px_rgba(217,79,38,0.28)] hover:bg-[#c84b28]"
                    >
                      <Camera className="h-5 w-5" />
                      <span>
                        {mode === "card"
                          ? "Escanear QR de tarjeta"
                          : "Escanear QR de cupón"}
                      </span>
                    </button>
                  )}

                  {cameraMessage && (
                    <p className="rounded-xl bg-[#fbf4f6] px-3 py-2 text-[12.5px] text-[#17171d]/75">
                      {cameraMessage}
                    </p>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void executeScan(qrInput);
                    }}
                    className="flex gap-2"
                  >
                    <input
                      type="text"
                      value={qrInput}
                      onChange={(e) => setQrInput(e.target.value)}
                      placeholder="O pega el código de tarjeta / cupón..."
                      className="min-w-0 flex-1 rounded-xl border border-[#18181f]/14 bg-[#fcf9fa] px-3.5 py-3 font-mono text-[13px] focus:border-[#d94f26] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || qrInput.trim().length < 16}
                      className="shrink-0 cursor-pointer rounded-xl bg-[#17171d] px-4 py-3 text-[13.5px] font-semibold text-white disabled:opacity-45"
                    >
                      Validar
                    </button>
                  </form>
                </div>

                {/* Scanned Loyalty Card Actions */}
                {scannedCard && (
                  <div className="rounded-2xl border border-[#d94f26]/25 bg-white p-5 space-y-4 shadow-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#c84b28]">
                          {scannedCard.programName}
                        </p>
                        <h3 className="text-[19px] font-semibold">
                          {scannedCard.customerName}
                        </h3>
                      </div>
                      <div className="rounded-xl bg-[#fef2ed] px-3.5 py-2 text-right">
                        <p className="font-mono text-[10px] uppercase text-[#c84b28]">
                          Saldo
                        </p>
                        <p className="text-[18px] font-bold text-[#17171d]">
                          {formatCardBalance(
                            scannedCard.programType,
                            scannedCard.balance
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Earn Form */}
                    <form onSubmit={handleEarn} className="space-y-3 border-t border-[#18181f]/8 pt-4">
                      {scannedCard.programType !== "VISITS" && (
                        <div>
                          <label
                            htmlFor="scan-purchase-amount"
                            className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                          >
                            Importe del ticket (MXN)
                          </label>
                          <input
                            id="scan-purchase-amount"
                            type="number"
                            step="0.01"
                            min="1"
                            required
                            inputMode="decimal"
                            value={purchaseAmountMxn}
                            onChange={(e) => setPurchaseAmountMxn(e.target.value)}
                            placeholder="Ej. 240.00"
                            className="w-full rounded-xl border border-[#18181f]/14 bg-white px-4 py-3 text-[18px] font-semibold focus:border-[#d94f26] focus:outline-none"
                          />
                        </div>
                      )}

                      <div>
                        <label
                          htmlFor="scan-receipt-ref"
                          className="mb-1 block text-[12.5px] font-medium text-[#17171d]/75"
                        >
                          Folio / nota (opcional)
                        </label>
                        <input
                          id="scan-receipt-ref"
                          type="text"
                          value={receiptRef}
                          onChange={(e) => setReceiptRef(e.target.value)}
                          placeholder="Ticket #1042"
                          className="w-full rounded-xl border border-[#18181f]/14 bg-white px-3.5 py-2.5 text-[14px] focus:border-[#d94f26] focus:outline-none"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#d94f26] py-3.5 text-[15.5px] font-semibold text-white shadow-[0_6px_18px_rgba(217,79,38,0.28)] hover:bg-[#c84b28] disabled:opacity-50"
                      >
                        <Sparkles className="h-4 w-4" />
                        <span>
                          {busy
                            ? "Registrando..."
                            : scannedCard.programType === "VISITS"
                              ? "Sumar visita / sello"
                              : scannedCard.programType === "POINTS"
                                ? "Acreditar puntos"
                                : "Acreditar cashback"}
                        </span>
                      </button>
                    </form>

                    {/* Redeem Available Rewards / Cashback */}
                    {(() => {
                      const { availableEntitlements, eligibleRewards } =
                        resolveScanCardRedeemables(scannedCard);
                      const showCashbackRedeem =
                        scannedCard.programType === "CASHBACK" &&
                        scannedCard.balance > 0;
                      if (
                        availableEntitlements.length === 0 &&
                        eligibleRewards.length === 0 &&
                        !showCashbackRedeem
                      ) {
                        return null;
                      }
                      return (
                        <div className="space-y-2.5 border-t border-[#18181f]/8 pt-4">
                          <p className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[#17171d]/60">
                            <Gift className="h-3.5 w-3.5 text-[#d94f26]" />
                            <span>Canjear recompensa</span>
                          </p>

                          {availableEntitlements.map((ent) => (
                            <button
                              key={ent.id}
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRedeem({ entitlementId: ent.id })}
                              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-emerald-500/35 bg-emerald-50 px-4 py-3 text-left text-[14px] font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              <span>{ent.rewardName}</span>
                              <span className="rounded-lg bg-emerald-700 px-2.5 py-1 text-[12px] text-white">
                                Canjear
                              </span>
                            </button>
                          ))}

                          {eligibleRewards.map((rew) => (
                            <button
                              key={rew.id}
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRedeem({ rewardId: rew.id })}
                              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-[#18181f]/12 bg-[#fcf9fa] px-4 py-3 text-left text-[14px] font-semibold text-[#17171d] hover:border-[#d94f26] disabled:opacity-50"
                            >
                              <span>
                                {rew.name} ({rew.requiredBalance})
                              </span>
                              <span className="rounded-lg bg-[#17171d] px-2.5 py-1 text-[12px] text-white">
                                Canjear
                              </span>
                            </button>
                          ))}

                          {showCashbackRedeem && (
                            <div className="flex gap-2">
                              <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                max={(scannedCard.balance / 100).toFixed(2)}
                                inputMode="decimal"
                                value={redeemCashbackMxn}
                                onChange={(e) => setRedeemCashbackMxn(e.target.value)}
                                placeholder={`Hasta ${(scannedCard.balance / 100).toFixed(2)} MXN`}
                                className="min-w-0 flex-1 rounded-xl border border-[#18181f]/14 bg-white px-3.5 py-2.5 text-[14px]"
                              />
                              <button
                                type="button"
                                disabled={busy || !Number(redeemCashbackMxn)}
                                onClick={() =>
                                  void handleRedeem({
                                    cashbackAmountMinor: Math.round(
                                      Number(redeemCashbackMxn) * 100
                                    ),
                                  })
                                }
                                className="shrink-0 cursor-pointer rounded-xl bg-[#17171d] px-4 py-2.5 text-[13.5px] font-semibold text-white disabled:opacity-45"
                              >
                                Usar saldo
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Scanned Coupon Actions */}
                {scannedCoupon && (
                  <div className="rounded-2xl border border-[#d94f26]/25 bg-white p-5 space-y-4 shadow-sm">
                    <div>
                      <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#c84b28]">
                        CUPÓN VÁLIDO
                      </p>
                      <h3 className="text-[18px] font-semibold">
                        {scannedCoupon.promotionName}
                      </h3>
                      <p className="mt-1 text-[13.5px] text-[#17171d]/70">
                        {scannedCoupon.benefitLabel} · {scannedCoupon.customerName}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRedeemCoupon()}
                      className="w-full cursor-pointer rounded-xl bg-[#17171d] py-3.5 text-[15px] font-semibold text-white hover:bg-[#d94f26] disabled:opacity-50"
                    >
                      {busy ? "Canjeando..." : "Confirmar canje de cupón"}
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
