import { PulsoBackendError } from "@/lib/insforge/errors";

const RESEND_API_URL = "https://api.resend.com/emails";

export interface ResendConfig {
  apiKey: string;
  fromEmail: string;
}

type EnvMap = Record<string, string | undefined>;

export function isResendConfigured(env: EnvMap = process.env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim());
}

export function getResendConfig(env: EnvMap = process.env): ResendConfig {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new PulsoBackendError({
      code: "CONFIGURATION_ERROR",
      status: 503,
      message: "RESEND_API_KEY no está configurada en el entorno de servidor.",
    });
  }

  const fromEmail =
    env.RESEND_FROM_EMAIL?.trim() || "Appca <onboarding@resend.dev>";

  return { apiKey, fromEmail };
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildPulsoEmailHtml(params: {
  businessName: string;
  recipientName: string;
  title: string;
  message: string;
}): string {
  const safeBiz = escapeHtml(params.businessName);
  const safeRecipient = escapeHtml(params.recipientName);
  const safeTitle = escapeHtml(params.title);
  const safeMessage = escapeHtml(params.message).replace(/\n/g, "<br />");

  return [
    '<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#fbf4f6;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#17171d;">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid rgba(24,24,31,0.08);border-radius:16px;padding:28px;">',
    `<p style="margin:0 0 12px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#c84b28;font-weight:600;">${safeBiz}</p>`,
    `<h1 style="margin:0 0 14px;font-size:20px;line-height:1.25;color:#17171d;">${safeTitle}</h1>`,
    `<p style="margin:0 0 12px;font-size:14px;color:#17171d;">Hola ${safeRecipient},</p>`,
    `<p style="margin:0 0 20px;font-size:14.5px;line-height:1.6;color:#3f3f46;">${safeMessage}</p>`,
    '<hr style="border:none;border-top:1px solid rgba(24,24,31,0.08);margin:20px 0;" />',
    '<p style="margin:0;font-size:11.5px;color:#71717a;">Enviado a través de Appca en nombre del comercio donde registraste tu tarjeta digital.</p>',
    "</div></body></html>",
  ].join("");
}

export interface ResendSendResult {
  status: "ACCEPTED";
  providerReference: string;
}

/**
 * Dispatches an email through Resend's official REST API with idempotency support.
 * Returns `ACCEPTED` (never falsely claims end-user delivery or read status).
 */
export async function sendEmailViaResend(params: {
  config: ResendConfig;
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<ResendSendResult> {
  const fetchImpl = params.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.config.apiKey}`,
    "Content-Type": "application/json",
  };
  if (params.idempotencyKey) {
    headers["Idempotency-Key"] = params.idempotencyKey;
  }

  const response = await fetchImpl(RESEND_API_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: params.config.fromEmail,
      to: [params.to],
      subject: params.subject,
      text: params.text,
      html: params.html,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new PulsoBackendError({
      code: "EXTERNAL_PROVIDER_ERROR",
      status: 502,
      message: `Resend rechazó el envío (${response.status}).`,
      details: {
        providerStatus: response.status,
        providerBody: errorText.slice(0, 200),
      },
    });
  }

  const body = (await response.json().catch(() => ({}))) as { id?: string };
  return {
    status: "ACCEPTED",
    providerReference: body.id ?? "resend-accepted",
  };
}

/**
 * Reusable HTML + plain-text email template for promotional campaigns and limited coupons.
 */
export function buildCampaignPromotionEmail(params: {
  businessName: string;
  recipientName: string;
  title: string;
  message: string;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  expiryLabel?: string | null;
}): { html: string; text: string } {
  const safeBiz = escapeHtml(params.businessName);
  const safeName = escapeHtml(params.recipientName);
  const safeTitle = escapeHtml(params.title);
  const safeMsg = escapeHtml(params.message).replace(/\n/g, "<br />");
  const safeCtaUrl = params.ctaUrl ? escapeHtml(params.ctaUrl) : null;
  const safeCtaLabel = params.ctaLabel ? escapeHtml(params.ctaLabel) : "Ver beneficio";
  const safeExpiry = params.expiryLabel ? escapeHtml(params.expiryLabel) : null;

  const html = [
    '<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#fbf4f6;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#17171d;">',
    '<div style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid rgba(24,24,31,0.08);border-radius:18px;padding:28px;">',
    `<p style="margin:0 0 10px;font-size:11.5px;letter-spacing:0.1em;text-transform:uppercase;color:#c84b28;font-weight:700;">${safeBiz}</p>`,
    `<h1 style="margin:0 0 14px;font-size:21px;line-height:1.25;color:#17171d;">${safeTitle}</h1>`,
    `<p style="margin:0 0 12px;font-size:14px;color:#17171d;">Hola ${safeName},</p>`,
    `<p style="margin:0 0 20px;font-size:14.5px;line-height:1.6;color:#3f3f46;">${safeMsg}</p>`,
    safeCtaUrl
      ? `<p style="margin:0 0 18px;"><a href="${safeCtaUrl}" style="display:inline-block;background:#d94f26;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:10px;">${safeCtaLabel}</a></p>`
      : "",
    safeExpiry
      ? `<p style="margin:0 0 16px;font-size:12px;color:#71717a;">Vigencia: ${safeExpiry}</p>`
      : "",
    '<hr style="border:none;border-top:1px solid rgba(24,24,31,0.08);margin:20px 0;" />',
    '<p style="margin:0;font-size:11.5px;color:#71717a;">Recibes este mensaje porque otorgaste consentimiento promocional en tu tarjeta digital de Appca. Puedes retirar tu consentimiento en cualquier momento.</p>',
    "</div></body></html>",
  ].join("");

  const textParts = [
    `${params.businessName} — ${params.title}`,
    `Hola ${params.recipientName},`,
    params.message,
    params.ctaUrl ? `${params.ctaLabel ?? "Ver beneficio"}: ${params.ctaUrl}` : "",
    params.expiryLabel ? `Vigencia: ${params.expiryLabel}` : "",
  ].filter(Boolean);

  return { html, text: textParts.join("\n\n") };
}
