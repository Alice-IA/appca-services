"use client";

import { AlertCircle, Mail, Send, Smartphone, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiRequest } from "@/lib/api/dashboard-client";
import type { CommunicationChannel } from "@/lib/types/domain";

export interface RecoveryRecipient {
  customerId: string;
  loyaltyAccountId: string;
  fullName: string;
  email: string | null;
  contextLabel: string;
}

export interface RecoveryActionModalProps {
  open: boolean;
  businessId: string | null;
  audienceType: "INACTIVE" | "NEAR_REWARD" | "MANUAL";
  recipients: RecoveryRecipient[];
  onClose: () => void;
}

const TEMPLATES: Record<"INACTIVE" | "NEAR_REWARD" | "MANUAL", Array<{ label: string; text: string }>> = {
  INACTIVE: [
    {
      label: "Recordatorio cálido",
      text: "¡Te echamos de menos! Visítanos nuevamente y sigue acumulando recompensas.",
    },
    {
      label: "Invitación directa",
      text: "Tu tarjeta de fidelidad sigue activa en tu Wallet. Pasa esta semana y aprovecha tu saldo acumulado.",
    },
  ],
  NEAR_REWARD: [
    {
      label: "Muy cerca del premio",
      text: "¡Estás a un paso de tu recompensa! Visítanos esta semana y desbloquea tu premio.",
    },
    {
      label: "Saldo listo para usar",
      text: "Tienes beneficios acumulados esperándote en tu tarjeta digital. Úsalos en tu próxima visita.",
    },
  ],
  MANUAL: [
    {
      label: "Mensaje general",
      text: "Gracias por ser parte de nuestro programa de fidelidad. ¡Te esperamos pronto!",
    },
  ],
};

export function RecoveryActionModal({
  open,
  businessId,
  audienceType,
  recipients,
  onClose,
}: RecoveryActionModalProps) {
  const templates = TEMPLATES[audienceType];
  const [channel, setChannel] = useState<CommunicationChannel>("EMAIL");
  const [title, setTitle] = useState(
    audienceType === "INACTIVE"
      ? "¡Te echamos de menos!"
      : "¡Estás cerca de tu recompensa!"
  );
  const [message, setMessage] = useState(templates[0].text);
  const [step, setStep] = useState<"compose" | "preview">("compose");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "error" | "info";
    text: string;
  } | null>(null);

  if (!open) return null;

  const handleConfirmSend = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!businessId) {
      setFeedback({
        tone: "info",
        text: "El envío no está disponible en este momento. Verifica que el canal seleccionado (correo, Apple Wallet o Google Wallet) esté habilitado e intenta de nuevo.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        queuedCount: number;
        skippedCount: number;
        providerConfigured: boolean;
      }>("/api/campaigns/dispatch", {
        method: "POST",
        body: JSON.stringify({
          businessId,
          audienceType,
          channel,
          title: title.trim(),
          message: message.trim(),
          recipients: recipients.map((r) => ({
            customerId: r.customerId,
            loyaltyAccountId: r.loyaltyAccountId,
          })),
        }),
      });

      if (!res.ok) {
        setFeedback({ tone: "error", text: res.error.message });
        return;
      }

      if (!res.data.providerConfigured) {
        setFeedback({
          tone: "info",
          text: "La campaña quedó registrada como pendiente/borrador: falta configurar las credenciales del proveedor del canal elegido antes de despachar.",
        });
        return;
      }

      setFeedback({
        tone: "info",
        text: `Solicitud encolada en Outbox para ${res.data.queuedCount} destinatarios (${res.data.skippedCount} omitidos por consentimiento o límite de frecuencia).`,
      });
    } catch {
      setFeedback({
        tone: "error",
        text: "El servicio de envío de campañas aún no está habilitado en este entorno (se conecta en Fase 7). No se simuló ningún envío.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="recovery-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-[#17171d]/45 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div className="relative z-10 w-full max-w-[540px] rounded-2xl border border-[#18181f]/10 bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="recovery-modal-title"
              className="text-[18px] font-semibold tracking-[-0.015em] text-[#17171d]"
            >
              Invitar a regresar ({recipients.length})
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[#17171d]/60">
              Revisa destinatarios, canal y contenido antes de confirmar. Se
              respetan consentimientos y límites de frecuencia.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal"
            className="cursor-pointer rounded-lg p-1.5 text-[#17171d]/50 hover:bg-[#fbf4f6] hover:text-[#17171d]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Recipients chip summary */}
        <div className="mt-4 max-h-24 overflow-y-auto rounded-xl border border-[#18181f]/8 bg-[#fcf9fa] p-3">
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[#17171d]/50">
            Destinatarios seleccionados
          </p>
          <div className="flex flex-wrap gap-1.5">
            {recipients.map((r) => (
              <span
                key={`${r.customerId}-${r.loyaltyAccountId}`}
                className="inline-flex items-center gap-1 rounded-full border border-[#18181f]/10 bg-white px-2.5 py-0.5 text-[11.5px] text-[#17171d]"
              >
                <span className="font-medium">{r.fullName}</span>
                <span className="text-[#17171d]/45">· {r.contextLabel}</span>
              </span>
            ))}
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={`mt-4 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px] ${
              feedback.tone === "error"
                ? "border-[#dc2626]/20 bg-[#fef2f2] text-[#b91c1c]"
                : "border-[#d94f26]/25 bg-[#fef2ed] text-[#9a3412]"
            }`}
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{feedback.text}</span>
          </div>
        )}

        <form onSubmit={handleConfirmSend} className="mt-4 space-y-4">
          {step === "compose" ? (
            <>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#17171d]/75">
                  Canal disponible
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "APPLE_WALLET", label: "Apple Wallet", icon: Smartphone },
                      { id: "GOOGLE_WALLET", label: "Google Wallet", icon: Smartphone },
                      { id: "EMAIL", label: "Correo", icon: Mail },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = channel === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setChannel(opt.id)}
                        className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-[12px] font-medium transition-colors ${
                          active
                            ? "border-[#d94f26] bg-[#fef2ed] text-[#c84b28]"
                            : "border-[#18181f]/12 bg-white text-[#17171d]/70 hover:border-[#18181f]/25"
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[12px] font-medium text-[#17171d]/75">
                    Plantillas sugeridas
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {templates.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      onClick={() => setMessage(tpl.text)}
                      className="cursor-pointer rounded-full border border-[#18181f]/12 bg-[#fbf4f6] px-3 py-1 text-[11.5px] font-medium text-[#17171d]/75 hover:border-[#d94f26]/45 hover:text-[#c84b28]"
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#17171d]/75">
                  Título / Asunto
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-[8px] border border-[#18181f]/14 px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#17171d]/75">
                  Mensaje personalizado
                </label>
                <textarea
                  rows={3}
                  required
                  maxLength={500}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  className="w-full rounded-[8px] border border-[#18181f]/14 px-3 py-2 text-[13px] text-[#17171d] focus:border-[#d94f26] focus:outline-none"
                />
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-[#18181f]/10 bg-[#fbf4f6]/60 p-4 space-y-2">
              <p className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#c84b28]">
                Vista previa · {channel.replace("_", " ")}
              </p>
              <p className="text-[14.5px] font-semibold text-[#17171d]">{title}</p>
              <p className="text-[13px] leading-relaxed text-[#17171d]/75">
                {message}
              </p>
              <p className="pt-2 text-[11.5px] text-[#17171d]/50">
                Solo recibirán este aviso los clientes con consentimiento vigente
                en el canal seleccionado y dentro de los límites de frecuencia.
              </p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {step === "preview" ? (
              <>
                <button
                  type="button"
                  onClick={() => setStep("compose")}
                  className="cursor-pointer rounded-[8px] border border-[#18181f]/14 px-4 py-2 text-[13px] font-medium text-[#17171d]/75"
                >
                  Editar
                </button>
                <button
                  type="submit"
                  disabled={submitting || recipients.length === 0}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#d94f26] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#c84b28] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{submitting ? "Enviando..." : "Confirmar envío"}</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="cursor-pointer rounded-[8px] border border-[#18181f]/14 px-4 py-2 text-[13px] font-medium text-[#17171d]/75"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => setStep("preview")}
                  disabled={!message.trim() || !title.trim()}
                  className="cursor-pointer rounded-[8px] bg-[#17171d] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#d94f26] disabled:opacity-50"
                >
                  Revisar antes de enviar →
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
