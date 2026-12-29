"use client";

import {
  Camera,
  CameraOff,
  CheckCircle2,
  Keyboard,
  KeyRound,
  LogOut,
  QrCode,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Ticket,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  apiRequest,
  formatAccountBalance,
  formatMinorCurrencyMxn,
  type DashboardOperationRow,
} from "@/lib/api/dashboard-client";
import type { BranchItem } from "@/components/dashboard-branches";
import type { ValidatedCouponSummary } from "@/lib/features/coupons/coupon-engine-service";
import {
  resolveScanCardRedeemables,
  type ScannedCardSummary,
} from "@/lib/features/loyalty/scan-rewards";
import { useOperationsRealtime } from "@/lib/hooks/use-operations-realtime";
import type { MembershipRole } from "@/lib/types/domain";

interface ActiveOperatorSession {
  sessionToken: string;
  sessionId: string;
  employeeName: string;
  branchId: string;
  expiresAt: string;
}

export interface DashboardScannerProps {
  businessId: string | null;
  activeRole: MembershipRole | null;
  branches: BranchItem[];
  enabledBranchIds?: string[];
  operations: DashboardOperationRow[];
  backendConfigured: boolean;
  onRefreshOperations: () => void;
}

const INPUT_CLASS =
  "w-full rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2 text-[13.5px] text-[#17171d] placeholder:text-[#17171d]/35 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16";

export function DashboardScanner({
  businessId,
  activeRole,
  branches,
  enabledBranchIds,
  operations,
  backendConfigured,
  onRefreshOperations,
}: DashboardScannerProps) {
  const [operatorSession, setOperatorSession] =
    useState<ActiveOperatorSession | null>(null);

  const isBranchEnabled = (id: string) =>
    enabledBranchIds ? enabledBranchIds.includes(id) : true;
  const firstEnabledBranchId =
    branches.find((b) =>
      enabledBranchIds ? enabledBranchIds.includes(b.id) : true
    )?.id ?? "";

  // PIN unlock state
  const [branchId, setBranchId] = useState(firstEnabledBranchId);
  const effectiveBranchId =
    branchId && isBranchEnabled(branchId) ? branchId : firstEnabledBranchId;
  const [identifier, setIdentifier] = useState("");
  const [pin, setPin] = useState("");
  const [deviceLabel, setDeviceLabel] = useState("Caja principal");

  // QR scan & earn/redeem state
  const [scanTarget, setScanTarget] = useState<"card" | "coupon">("card");
  const [scanMode, setScanMode] = useState<"manual" | "camera" | "usb">("manual");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraHint, setCameraHint] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const tokenInputRef = useRef<HTMLInputElement | null>(null);

  const [cardToken, setCardToken] = useState("");
  const [scanned, setScanned] = useState<ScannedCardSummary | null>(null);
  const [scannedCoupon, setScannedCoupon] = useState<ValidatedCouponSummary | null>(null);
  const [purchaseAmountMxn, setPurchaseAmountMxn] = useState("");
  const [receiptRef, setReceiptRef] = useState("");
  const [redeemCashbackMxn, setRedeemCashbackMxn] = useState("");

  // UI feedback
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Reversal state (OWNER/ADMIN only)
  const [reversingOpId, setReversingOpId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState("");

  useOperationsRealtime({
    businessId,
    enabled: backendConfigured && Boolean(businessId),
    onOperationEvent: onRefreshOperations,
  });

  const canReverse = activeRole === "OWNER" || activeRole === "ADMIN";

  const handlePinAuth = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!businessId) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusy(true);

    try {
      const res = await apiRequest<ActiveOperatorSession>(
        "/api/employees/pin-auth",
        {
          method: "POST",
          body: JSON.stringify({
            businessId,
            branchId: effectiveBranchId,
            identifier: identifier.trim(),
            pin: pin.trim(),
            deviceLabel: deviceLabel.trim() || "Caja principal",
          }),
        }
      );

      if (!res.ok) {
        setErrorMessage(res.error.message);
        return;
      }

      setOperatorSession(res.data);
      setPin("");
      setSuccessMessage(`Sesión iniciada para ${res.data.employeeName}.`);
    } catch {
      setErrorMessage("No fue posible validar el PIN del operador.");
    } finally {
      setBusy(false);
    }
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const executeScan = useCallback(
    async (rawToken: string) => {
      if (!operatorSession) return;
      const token = rawToken.trim();
      if (token.length < 16) return;
      setErrorMessage(null);
      setSuccessMessage(null);
      setBusy(true);

      try {
        if (scanTarget === "coupon") {
          const res = await apiRequest<ValidatedCouponSummary>(
            "/api/coupons/validate",
            {
              method: "POST",
              headers: {
                "X-Pulso-Operator-Token": operatorSession.sessionToken,
              },
              body: JSON.stringify({ couponToken: token }),
            }
          );
          if (!res.ok) {
            setScannedCoupon(null);
            setErrorMessage(res.error.message);
            return;
          }
          setCardToken(token);
          setScanned(null);
          setScannedCoupon(res.data);
          return;
        }

        const res = await apiRequest<ScannedCardSummary>("/api/loyalty/scan", {
          method: "POST",
          headers: {
            "X-Pulso-Operator-Token": operatorSession.sessionToken,
          },
          body: JSON.stringify({ cardToken: token }),
        });

        if (!res.ok) {
          setScanned(null);
          setErrorMessage(res.error.message);
          return;
        }
        setCardToken(token);
        setScannedCoupon(null);
        setScanned(res.data);
      } catch {
        setErrorMessage("No fue posible consultar el código QR.");
      } finally {
        setBusy(false);
      }
    },
    [operatorSession, scanTarget]
  );

  const handleRedeemScannedCoupon = async () => {
    if (!operatorSession || !scannedCoupon) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ remaining: number | null }>(
        "/api/coupons/redeem",
        {
          method: "POST",
          headers: {
            "X-Pulso-Operator-Token": operatorSession.sessionToken,
          },
          body: JSON.stringify({
            couponToken: cardToken.trim(),
            idempotencyKey: crypto.randomUUID(),
          }),
        }
      );
      if (!res.ok) {
        setErrorMessage(res.error.message);
        return;
      }
      setSuccessMessage(
        `Cupón «${scannedCoupon.promotionName}» canjeado correctamente.${
          res.data.remaining !== null
            ? ` Disponibles restantes: ${res.data.remaining}.`
            : ""
        }`
      );
      setScannedCoupon(null);
      setCardToken("");
      onRefreshOperations();
    } catch {
      setErrorMessage("No fue posible canjear el cupón promocional.");
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await executeScan(cardToken);
  };

  const startCameraScanner = async () => {
    setCameraHint(null);
    setErrorMessage(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraHint(
        "Este navegador no expone acceso a cámara. Usa un lector QR USB/Bluetooth o ingresa el código manualmente."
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

      const attachAndDetect = () => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play().catch(() => {});

        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => {
              detect: (
                source: HTMLVideoElement
              ) => Promise<Array<{ rawValue?: string }>>;
            };
          }
        ).BarcodeDetector;

        if (!DetectorCtor) {
          setCameraHint(
            "Tu navegador abrió la cámara pero no incluye BarcodeDetector nativo. Puedes usar un lector QR externo o escribir el código."
          );
          return;
        }

        const detector = new DetectorCtor({ formats: ["qr_code"] });
        const tick = async () => {
          if (!streamRef.current || !videoRef.current) return;
          if (videoRef.current.readyState >= 2) {
            try {
              const results = await detector.detect(videoRef.current);
              const firstValue = results[0]?.rawValue?.trim();
              if (firstValue && firstValue.length >= 16) {
                stopCamera();
                setScanMode("manual");
                await executeScan(firstValue);
                return;
              }
            } catch {
              // continue scanning frame
            }
          }
          if (streamRef.current) {
            window.setTimeout(() => void tick(), 350);
          }
        };
        window.setTimeout(() => void tick(), 400);
      };

      window.setTimeout(attachAndDetect, 60);
    } catch {
      setCameraHint(
        "No se otorgó permiso de cámara o no se encontró dispositivo de video."
      );
      stopCamera();
    }
  };

  const handleCloseShift = async () => {
    stopCamera();
    if (operatorSession && businessId) {
      await apiRequest("/api/employees/session-revoke", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          sessionId: operatorSession.sessionId,
        }),
      }).catch(() => {});
    }
    setOperatorSession(null);
    setScanned(null);
    setCardToken("");
    setSuccessMessage("Turno de caja cerrado y sesión revocada.");
  };

  const handleEarn = async () => {
    if (!operatorSession || !scanned) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusy(true);

    try {
      const parsedAmount = purchaseAmountMxn.trim()
        ? Math.round(Number(purchaseAmountMxn) * 100)
        : null;

      const res = await apiRequest<{
        earnedAmount?: number;
        account?: { balance: number };
      }>("/api/loyalty/earn", {
        method: "POST",
        headers: {
          "X-Pulso-Operator-Token": operatorSession.sessionToken,
        },
        body: JSON.stringify({
          cardToken: cardToken.trim(),
          operationType: scanned.programType === "VISITS" ? "VISIT" : "PURCHASE",
          purchaseAmountMinor: parsedAmount,
          receiptReference: receiptRef.trim() || null,
          idempotencyKey: crypto.randomUUID(),
        }),
      });

      if (!res.ok) {
        setErrorMessage(res.error.message);
        return;
      }

      setSuccessMessage("Operación registrada correctamente en el libro mayor.");
      setPurchaseAmountMxn("");
      setReceiptRef("");
      onRefreshOperations();

      // Re-scan to refresh authoritative server balance
      const refreshed = await apiRequest<ScannedCardSummary>("/api/loyalty/scan", {
        method: "POST",
        headers: { "X-Pulso-Operator-Token": operatorSession.sessionToken },
        body: JSON.stringify({ cardToken: cardToken.trim() }),
      });
      if (refreshed.ok) setScanned(refreshed.data);
    } catch {
      setErrorMessage("Error de conexión al registrar la operación.");
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async (payload: {
    entitlementId?: string;
    rewardId?: string;
    cashbackAmountMinor?: number;
  }) => {
    if (!operatorSession || !scanned) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusy(true);

    try {
      const res = await apiRequest("/api/loyalty/redeem", {
        method: "POST",
        headers: {
          "X-Pulso-Operator-Token": operatorSession.sessionToken,
        },
        body: JSON.stringify({
          cardToken: cardToken.trim(),
          ...payload,
          idempotencyKey: crypto.randomUUID(),
        }),
      });

      if (!res.ok) {
        setErrorMessage(res.error.message);
        return;
      }

      setSuccessMessage("Canje aplicado correctamente.");
      setRedeemCashbackMxn("");
      onRefreshOperations();

      const refreshed = await apiRequest<ScannedCardSummary>("/api/loyalty/scan", {
        method: "POST",
        headers: { "X-Pulso-Operator-Token": operatorSession.sessionToken },
        body: JSON.stringify({ cardToken: cardToken.trim() }),
      });
      if (refreshed.ok) setScanned(refreshed.data);
    } catch {
      setErrorMessage("No fue posible procesar el canje.");
    } finally {
      setBusy(false);
    }
  };

  const handleReverse = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!businessId || !reversingOpId || reverseReason.trim().length < 3) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusy(true);

    try {
      const res = await apiRequest("/api/loyalty/reverse", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          originalOperationId: reversingOpId,
          reason: reverseReason.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });

      if (!res.ok) {
        setErrorMessage(res.error.message);
        return;
      }

      setReversingOpId(null);
      setReverseReason("");
      setSuccessMessage("Operación revertida con movimiento compensatorio.");
      onRefreshOperations();
    } catch {
      setErrorMessage("No fue posible revertir la operación.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {!backendConfigured && (
        <div className="rounded-xl border border-[#d94f26]/20 bg-[#fef2ed] px-4 py-3 text-[13px] text-[#9a3412]">
          El escáner operativo no está disponible en este momento. Intenta de
          nuevo en unos minutos.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-[#dc2626]/20 bg-[#fef2f2] px-4 py-3 text-[13px] text-[#b91c1c]"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* Top Grid: PIN Operator Auth + QR Scan & Action */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Card 1: Operator PIN Session */}
        <section className="rounded-2xl border border-[#18181f]/10 bg-[#fcf9fa] p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[#d94f26]" />
              <h2 className="text-[15px] font-semibold text-[#17171d]">
                Sesión de caja (PIN)
              </h2>
            </div>
            {operatorSession && (
              <button
                type="button"
                onClick={() => void handleCloseShift()}
                className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-[#c84b28] hover:underline"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Cerrar turno</span>
              </button>
            )}
          </div>

          {operatorSession ? (
            <div className="mt-4 rounded-xl border border-emerald-600/20 bg-white p-4 space-y-1.5">
              <p className="text-[13.5px] font-semibold text-[#17171d]">
                Operador activo: {operatorSession.employeeName}
              </p>
              <p className="text-[12px] text-[#17171d]/60">
                Sesión autorizada y acotada a sucursal · Expira{" "}
                {new Date(operatorSession.expiresAt).toLocaleTimeString("es-MX", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            </div>
          ) : (
            <form onSubmit={handlePinAuth} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#17171d]/70">
                  Sucursal
                </label>
                <select
                  value={effectiveBranchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  className={INPUT_CLASS}
                  disabled={!backendConfigured}
                >
                  {branches.map((b) => {
                    const enabled = isBranchEnabled(b.id);
                    return (
                      <option key={b.id} value={b.id} disabled={!enabled}>
                        {b.name}
                        {!enabled ? " — No habilitada en Loyalty" : ""}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[#17171d]/70">
                    Usuario del operador
                  </label>
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="ej. anasofia"
                    className={INPUT_CLASS}
                    disabled={!backendConfigured}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[#17171d]/70">
                    PIN de 4 dígitos
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    minLength={4}
                    maxLength={6}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                    placeholder="••••"
                    className={INPUT_CLASS}
                    disabled={!backendConfigured}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#17171d]/70">
                  Dispositivo
                </label>
                <input
                  type="text"
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  className={INPUT_CLASS}
                  disabled={!backendConfigured}
                />
              </div>
              <button
                type="submit"
                disabled={!backendConfigured || busy}
                className="w-full cursor-pointer rounded-[8px] bg-[#17171d] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? "Validando PIN..." : "Iniciar turno en caja"}
              </button>
            </form>
          )}
        </section>

        {/* Card 2: Scan QR & Confirm Earn / Redeem */}
        <section className="rounded-2xl border border-[#18181f]/10 bg-[#fcf9fa] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {scanTarget === "coupon" ? (
                <Ticket className="h-4 w-4 text-[#d94f26]" />
              ) : (
                <QrCode className="h-4 w-4 text-[#d94f26]" />
              )}
              <div className="inline-flex rounded-lg border border-[#18181f]/10 bg-white p-0.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => {
                    setScanTarget("card");
                    setScannedCoupon(null);
                  }}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                    scanTarget === "card"
                      ? "bg-[#17171d] text-white"
                      : "text-[#17171d]/65"
                  }`}
                >
                  Tarjeta
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanTarget("coupon");
                    setScanned(null);
                  }}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                    scanTarget === "coupon"
                      ? "bg-[#d94f26] text-white"
                      : "text-[#17171d]/65"
                  }`}
                >
                  Cupón QR
                </button>
              </div>
            </div>

            {operatorSession && (
              <div className="inline-flex rounded-lg border border-[#18181f]/10 bg-white p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    setScanMode("manual");
                  }}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                    scanMode === "manual"
                      ? "bg-[#17171d] text-white"
                      : "text-[#17171d]/65 hover:text-[#17171d]"
                  }`}
                >
                  Manual
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    setScanMode("usb");
                    window.setTimeout(() => tokenInputRef.current?.focus(), 40);
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                    scanMode === "usb"
                      ? "bg-[#17171d] text-white"
                      : "text-[#17171d]/65 hover:text-[#17171d]"
                  }`}
                >
                  <Keyboard className="h-3 w-3" />
                  <span>Lector USB</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanMode("camera");
                    void startCameraScanner();
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                    scanMode === "camera"
                      ? "bg-[#d94f26] text-white"
                      : "text-[#17171d]/65 hover:text-[#17171d]"
                  }`}
                >
                  <Camera className="h-3 w-3" />
                  <span>Cámara</span>
                </button>
              </div>
            )}
          </div>

          {scanMode === "camera" && operatorSession && (
            <div className="mt-3 space-y-2 rounded-xl border border-[#18181f]/10 bg-white p-3">
              <div className="relative overflow-hidden rounded-lg bg-[#17171d] aspect-video">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className="h-full w-full object-cover"
                />
                {!cameraActive && (
                  <div className="absolute inset-0 flex items-center justify-center text-[12px] text-white/70">
                    Cámara inactiva
                  </div>
                )}
              </div>
              {cameraHint && (
                <p className="text-[12px] text-[#9a3412]">{cameraHint}</p>
              )}
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    setScanMode("manual");
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#18181f]/12 px-3 py-1.5 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26]"
                >
                  <CameraOff className="h-3.5 w-3.5" />
                  <span>Detener cámara</span>
                </button>
              </div>
            </div>
          )}

          <form onSubmit={handleScan} className="mt-4 flex gap-2">
            <input
              ref={tokenInputRef}
              type="text"
              value={cardToken}
              onChange={(e) => setCardToken(e.target.value)}
              placeholder={
                scanMode === "usb"
                  ? "Enfoca aquí y dispara tu lector QR externo (Enter automático)..."
                  : "Pega o escanea el token QR del cliente..."
              }
              disabled={!operatorSession || busy}
              className={INPUT_CLASS}
            />
            <button
              type="submit"
              disabled={!operatorSession || busy || cardToken.trim().length < 16}
              className="shrink-0 cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#c84b28] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Validar
            </button>
          </form>

          {scannedCoupon ? (
            <div className="mt-4 space-y-3 rounded-xl border border-[#d94f26]/30 bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[14.5px] font-semibold text-[#17171d]">
                    {scannedCoupon.promotionName}
                  </p>
                  <p className="text-[12.5px] text-[#c84b28]">
                    {scannedCoupon.benefitSummary}
                  </p>
                  <p className="mt-0.5 text-[12px] text-[#17171d]/60">
                    Cliente: {scannedCoupon.customerName} · Estado: {scannedCoupon.status}
                  </p>
                </div>
                {scannedCoupon.remainingGlobal !== null && (
                  <span className="rounded-full bg-[#fef2ed] px-2.5 py-1 font-mono text-[11px] font-semibold text-[#c84b28]">
                    Quedan {scannedCoupon.remainingGlobal}
                  </span>
                )}
              </div>

              <p className="rounded-lg bg-[#fcf9fa] px-3 py-2 text-[11.5px] text-[#17171d]/70">
                {scannedCoupon.conditions.manualPosCheckNote}
              </p>

              <button
                type="button"
                disabled={busy || scannedCoupon.status !== "CLAIMED"}
                onClick={() => void handleRedeemScannedCoupon()}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#c84b28] disabled:opacity-45"
              >
                <Ticket className="h-4 w-4" />
                <span>Confirmar canje de cupón</span>
              </button>
            </div>
          ) : scanned ? (
            <div className="mt-4 space-y-4 rounded-xl border border-[#18181f]/10 bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[14.5px] font-semibold text-[#17171d]">
                    {scanned.customerName}
                  </p>
                  <p className="text-[12px] text-[#17171d]/55">
                    {scanned.programName}
                  </p>
                </div>
                <span className="rounded-full bg-[#fef2ed] px-3 py-1 font-mono text-[12.5px] font-semibold text-[#c84b28]">
                  {formatAccountBalance(scanned.balance, scanned.programType)}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={purchaseAmountMxn}
                  onChange={(e) => setPurchaseAmountMxn(e.target.value)}
                  placeholder={
                    scanned.programType === "VISITS"
                      ? "Importe MXN (opcional)"
                      : "Importe del ticket MXN *"
                  }
                  className={INPUT_CLASS}
                />
                <input
                  type="text"
                  value={receiptRef}
                  onChange={(e) => setReceiptRef(e.target.value)}
                  placeholder="Folio / ticket (opcional)"
                  className={INPUT_CLASS}
                />
              </div>

              <button
                type="button"
                onClick={handleEarn}
                disabled={busy}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#c84b28] disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {scanned.programType === "VISITS"
                    ? "Confirmar y agregar sello"
                    : "Confirmar y acreditar"}
                </span>
              </button>

              {/* Available redemptions */}
              {(() => {
                const { availableEntitlements, eligibleRewards } =
                  resolveScanCardRedeemables(scanned);
                if (
                  availableEntitlements.length === 0 &&
                  eligibleRewards.length === 0
                ) {
                  return null;
                }
                return (
                  <div className="border-t border-[#18181f]/8 pt-3 space-y-2">
                    <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[#17171d]/55">
                      Premios listos para canje
                    </p>
                    {availableEntitlements.map((ent) => (
                      <div
                        key={ent.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#fbf4f6] px-3 py-2 text-[12.5px]"
                      >
                        <span className="font-medium text-[#17171d]">
                          {ent.rewardName}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRedeem({ entitlementId: ent.id })}
                          className="cursor-pointer rounded-md bg-[#17171d] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#d94f26]"
                        >
                          Canjear
                        </button>
                      </div>
                    ))}
                    {eligibleRewards.map((rew) => (
                      <div
                        key={rew.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#fbf4f6] px-3 py-2 text-[12.5px]"
                      >
                        <span className="font-medium text-[#17171d]">
                          {rew.name} ({rew.requiredBalance} pts)
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRedeem({ rewardId: rew.id })}
                          className="cursor-pointer rounded-md bg-[#17171d] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#d94f26]"
                        >
                          Canjear
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {scanned.programType === "CASHBACK" && scanned.balance > 0 && (
                <div className="flex gap-2 border-t border-[#18181f]/8 pt-3">
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={redeemCashbackMxn}
                    onChange={(e) => setRedeemCashbackMxn(e.target.value)}
                    placeholder="Cashback a usar (MXN)"
                    className={INPUT_CLASS}
                  />
                  <button
                    type="button"
                    disabled={busy || Number(redeemCashbackMxn) <= 0}
                    onClick={() =>
                      handleRedeem({
                        cashbackAmountMinor: Math.round(
                          Number(redeemCashbackMxn) * 100
                        ),
                      })
                    }
                    className="shrink-0 cursor-pointer rounded-[8px] bg-[#17171d] px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-[#d94f26] disabled:opacity-50"
                  >
                    Redimir
                  </button>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-4 text-[12.5px] text-[#17171d]/55">
              {operatorSession
                ? "Escanea una tarjeta para consultar su saldo antes de confirmar un sello, compra o canje."
                : "Primero inicia un turno de operador con PIN en la tarjeta de la izquierda."}
            </p>
          )}
        </section>
      </div>

      {/* Recent Operations History Table */}
      <section className="rounded-2xl border border-[#18181f]/10 bg-white p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15.5px] font-semibold text-[#17171d]">
              Historial reciente de transacciones
            </h2>
            <p className="text-[12px] text-[#17171d]/55">
              Movimientos registrados con trazabilidad por empleado y sucursal.
            </p>
          </div>
          {backendConfigured && (
            <button
              type="button"
              onClick={onRefreshOperations}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#18181f]/12 bg-white px-3 py-1.5 text-[12px] font-medium text-[#17171d]/75 hover:border-[#d94f26]/40"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Actualizar</span>
            </button>
          )}
        </div>

        {operations.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-[#17171d]/50">
            Aún no hay operaciones registradas en este negocio.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#18181f]/8 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#17171d]/50">
                  <th className="pb-2.5 pr-3">Fecha</th>
                  <th className="pb-2.5 pr-3">Tipo</th>
                  <th className="pb-2.5 pr-3">Cliente</th>
                  <th className="pb-2.5 pr-3">Sucursal / Operador</th>
                  <th className="pb-2.5 pr-3">Importe</th>
                  <th className="pb-2.5 pr-3">Estado</th>
                  {canReverse && <th className="pb-2.5 text-right">Acción</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18181f]/6">
                {operations.map((op) => (
                  <tr key={op.id}>
                    <td className="py-3 pr-3 font-mono text-[11.5px] text-[#17171d]/60">
                      {new Date(op.occurred_at).toLocaleString("es-MX", {
                        day: "2-digit",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="py-3 pr-3 font-medium text-[#17171d]">
                      {op.operation_type}
                    </td>
                    <td className="py-3 pr-3 text-[#17171d]/80">
                      {op.customers?.full_name ?? "—"}
                    </td>
                    <td className="py-3 pr-3 text-[12px] text-[#17171d]/65">
                      {op.branches?.name ?? "—"} · {op.employees?.full_name ?? "—"}
                    </td>
                    <td className="py-3 pr-3 font-mono text-[12px] text-[#17171d]">
                      {formatMinorCurrencyMxn(op.purchase_amount_minor)}
                    </td>
                    <td className="py-3 pr-3">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          op.status === "REVERSED"
                            ? "bg-amber-50 text-amber-800"
                            : "bg-emerald-50 text-emerald-800"
                        }`}
                      >
                        {op.status}
                      </span>
                    </td>
                    {canReverse && (
                      <td className="py-3 text-right">
                        {op.status === "COMPLETED" &&
                          op.operation_type !== "REVERSAL" && (
                            <button
                              type="button"
                              onClick={() => {
                                setReversingOpId(op.id);
                                setReverseReason("");
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#18181f]/12 px-2 py-1 text-[11.5px] font-medium text-[#17171d]/70 hover:border-[#d94f26] hover:text-[#c84b28]"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Revertir</span>
                            </button>
                          )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Reversal confirmation modal */}
      {reversingOpId && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#17171d]/40 backdrop-blur-[2px]"
            onClick={() => setReversingOpId(null)}
          />
          <form
            onSubmit={handleReverse}
            className="relative z-10 w-full max-w-[420px] rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-xl space-y-4"
          >
            <h3 className="text-[17px] font-semibold text-[#17171d]">
              Revertir operación
            </h3>
            <p className="text-[13px] text-[#17171d]/65">
              Se conservará el historial original y se registrará un movimiento
              compensatorio auditado en el ledger.
            </p>
            <input
              type="text"
              required
              minLength={3}
              maxLength={300}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Motivo de la reversión (ej. Ticket duplicado)"
              className={INPUT_CLASS}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReversingOpId(null)}
                className="cursor-pointer rounded-[8px] border border-[#18181f]/14 px-4 py-2 text-[13px]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy || reverseReason.trim().length < 3}
                className="cursor-pointer rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#c84b28] disabled:opacity-50"
              >
                Confirmar reversión
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
