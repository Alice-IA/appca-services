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
          reason: "Falta configurar RESEND_API_KEY en el servidor.",
        };
  }

  if (channel === "GOOGLE_WALLET") {
    return isGoogleWalletConfigured(env)
      ? { channel, configured: true }
      : {
          channel,
          configured: false,
          reason: "Faltan credenciales de Google Wallet Service Account.",
        };
  }

  // APPLE_WALLET: strictly PassKit updates, never conventional push notifications
  return isAppleWalletSigningConfigured(env)
    ? { channel, configured: true }
    : {
        channel,
        configured: false,
        reason:
          "Certificados de firma de Apple Wallet (.p12 / WWDR) aún no configurados.",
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
