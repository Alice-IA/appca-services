import { getAppleApnsReadiness } from "@/lib/features/wallet/apple-apns";
import { isAppleWalletSigningConfigured } from "@/lib/features/wallet/apple-wallet";
import { isGoogleWalletConfigured } from "@/lib/features/wallet/google-wallet";
import type {
  CommunicationChannel,
  ConsentPurpose,
  ConsentStatus,
} from "@/lib/types/domain";
import { isResendConfigured } from "./resend-provider";

export type PulsoNotificationType =
  | "REWARD_EARNED"
  | "REWARD_UNLOCKED"
  | "CASHBACK_CREDITED"
  | "REDEMPTION_COMPLETED"
  | "BIRTHDAY_GREETING"
  | "INACTIVE_REMINDER"
  | "NEAR_REWARD_REMINDER"
  | "MANUAL_PROMOTION";

export const PROMOTIONAL_FREQUENCY_WINDOW_DAYS = 7;
export const PROMOTIONAL_MAX_PER_WINDOW = 2;

const OPERATIONAL_TYPES = new Set<PulsoNotificationType>([
  "REWARD_EARNED",
  "REWARD_UNLOCKED",
  "CASHBACK_CREDITED",
  "REDEMPTION_COMPLETED",
]);

export function resolveConsentPurpose(
  notificationType: PulsoNotificationType
): ConsentPurpose {
  return OPERATIONAL_TYPES.has(notificationType) ? "OPERATIONAL" : "PROMOTIONAL";
}

export interface ChannelReadiness {
  channel: CommunicationChannel;
  configured: boolean;
  reason?: string;
}

type EnvMap = Record<string, string | undefined>;

export function getChannelProviderReadiness(
  channel: CommunicationChannel,
  env: EnvMap = process.env
): ChannelReadiness {
  if (channel === "EMAIL") {
    return isResendConfigured(env)
      ? { channel, configured: true }
      : {
          channel,
          configured: false,
          reason: "El envío de correo aún no está habilitado.",
        };
  }

  if (channel === "GOOGLE_WALLET") {
    return isGoogleWalletConfigured(env)
      ? { channel, configured: true }
      : {
          channel,
          configured: false,
          reason: "Google Wallet aún no está habilitado.",
        };
  }

  // APPLE_WALLET: requires PassKit signing certificates AND active APNs push configuration
  if (!isAppleWalletSigningConfigured(env)) {
    return {
      channel,
      configured: false,
      reason: "Apple Wallet aún no está habilitado (faltan certificados PassKit).",
    };
  }

  const apnsReadiness = getAppleApnsReadiness(env);
  if (apnsReadiness.ready) {
    return { channel, configured: true };
  }

  return {
    channel,
    configured: false,
    reason:
      apnsReadiness.reason ??
      "Apple Wallet APNs no está habilitado o su configuración es inválida.",
  };
}

export type EligibilityOutcome =
  | { eligible: true }
  | {
      eligible: false;
      skipStatus: "SKIPPED_NO_CONSENT" | "SKIPPED_RATE_LIMIT";
      reason: string;
    };

export function evaluateNotificationEligibility(params: {
  channel: CommunicationChannel;
  purpose: ConsentPurpose;
  consentStatus: ConsentStatus | null;
  hasValidDestination: boolean;
  recentPromotionalCount: number;
  maxPerWindow?: number;
}): EligibilityOutcome {
  if (!params.hasValidDestination) {
    return {
      eligible: false,
      skipStatus: "SKIPPED_NO_CONSENT",
      reason: "El cliente no tiene destino válido para el canal seleccionado.",
    };
  }

  if (params.consentStatus !== "GRANTED") {
    return {
      eligible: false,
      skipStatus: "SKIPPED_NO_CONSENT",
      reason: `El cliente no ha otorgado consentimiento ${params.purpose} en ${params.channel}.`,
    };
  }

  if (params.purpose === "PROMOTIONAL") {
    const cap = params.maxPerWindow ?? PROMOTIONAL_MAX_PER_WINDOW;
    if (params.recentPromotionalCount >= cap) {
      return {
        eligible: false,
        skipStatus: "SKIPPED_RATE_LIMIT",
        reason: `Límite de frecuencia alcanzado (${cap} avisos promocionales en ${PROMOTIONAL_FREQUENCY_WINDOW_DAYS} días).`,
      };
    }
  }

  return { eligible: true };
}

export function buildNotificationDeduplicationKey(params: {
  scope: string;
  customerId: string;
  channel: CommunicationChannel;
}): string {
  return `${params.scope}:${params.customerId}:${params.channel}`;
}
