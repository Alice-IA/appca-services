import { isResendConfigured } from "@/lib/features/notifications/resend-provider";
import { getAppleWalletSigningReadiness } from "@/lib/features/wallet/apple-wallet";
import { isGoogleWalletConfigured } from "@/lib/features/wallet/google-wallet";
import {
  isInsForgeAdminConfigured,
  isInsForgePublicConfigured,
} from "./env";

export type SystemConnectionState =
  | "INSFORGE_UNCONFIGURED"
  | "INSFORGE_UNREACHABLE"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "CONNECTED";

export interface IntegrationStatusDetail {
  configured: boolean;
  missingVars?: string[];
}

export interface SystemConfigStatus {
  environment: "development" | "production" | "test";
  state: SystemConnectionState;
  insforge: {
    publicConfigured: boolean;
    adminConfigured: boolean;
    reachable: boolean | null;
    missingVars?: string[];
  };
  integrations: {
    stripe: IntegrationStatusDetail & {
      checkoutReady: boolean;
      webhookReady: boolean;
      pricesReady: boolean;
    };
    resend: IntegrationStatusDetail;
    googleWallet: IntegrationStatusDetail;
    appleWallet: IntegrationStatusDetail;
  };
  userMessage: string;
}

type EnvMap = Record<string, string | undefined>;

const STRIPE_PRICE_KEYS = [
  "STRIPE_PRICE_ESSENTIAL_MONTHLY",
  "STRIPE_PRICE_ESSENTIAL_YEARLY",
  "STRIPE_PRICE_GROWTH_MONTHLY",
  "STRIPE_PRICE_GROWTH_YEARLY",
  "STRIPE_PRICE_ENTERPRISE_MONTHLY",
  "STRIPE_PRICE_ENTERPRISE_YEARLY",
] as const;

export function getStripeConfigReadiness(env: EnvMap = process.env): {
  configured: boolean;
  checkoutReady: boolean;
  webhookReady: boolean;
  pricesReady: boolean;
  missingVars: string[];
} {
  const missingVars: string[] = [];
  const hasSecret = Boolean(env.STRIPE_SECRET_KEY?.trim());
  const hasWebhook = Boolean(env.STRIPE_WEBHOOK_SECRET?.trim());
  const missingPrices = STRIPE_PRICE_KEYS.filter((k) => !env[k]?.trim());

  if (!hasSecret) missingVars.push("STRIPE_SECRET_KEY");
  if (!hasWebhook) missingVars.push("STRIPE_WEBHOOK_SECRET");
  missingVars.push(...missingPrices);

  const pricesReady = missingPrices.length === 0;
  return {
    configured: hasSecret && hasWebhook && pricesReady,
    checkoutReady: hasSecret && pricesReady,
    webhookReady: hasSecret && hasWebhook,
    pricesReady,
    missingVars,
  };
}

/**
 * Evaluates backend & external integrations readiness without leaking private variable
 * names in production to unauthenticated or non-admin callers.
 */
export function evaluateSystemConfigStatus(params?: {
  env?: EnvMap;
  reachable?: boolean | null;
  authenticated?: boolean;
  hasPermission?: boolean;
  includeTechnicalDetails?: boolean;
}): SystemConfigStatus {
  const env = params?.env ?? process.env;
  const nodeEnv =
    env.NODE_ENV === "production"
      ? "production"
      : env.NODE_ENV === "test"
        ? "test"
        : "development";

  const showDetails =
    params?.includeTechnicalDetails ?? nodeEnv !== "production";

  const publicConfigured = isInsForgePublicConfigured(env);
  const adminConfigured = isInsForgeAdminConfigured(env);
  const insforgeMissing: string[] = [];
  if (!env.NEXT_PUBLIC_INSFORGE_URL?.trim())
    insforgeMissing.push("NEXT_PUBLIC_INSFORGE_URL");
  if (!env.NEXT_PUBLIC_INSFORGE_ANON_KEY?.trim())
    insforgeMissing.push("NEXT_PUBLIC_INSFORGE_ANON_KEY");
  if (!env.INSFORGE_API_KEY?.trim()) insforgeMissing.push("INSFORGE_API_KEY");

  const stripe = getStripeConfigReadiness(env);
  const resendConfigured = isResendConfigured(env);
  const googleConfigured = isGoogleWalletConfigured(env);
  const apple = getAppleWalletSigningReadiness(env);

  let state: SystemConnectionState;
  let userMessage: string;

  if (!publicConfigured || !adminConfigured) {
    state = "INSFORGE_UNCONFIGURED";
    userMessage =
      nodeEnv === "production"
        ? "El servicio está temporalmente no disponible. Intenta nuevamente en unos minutos."
        : "Backend InsForge pendiente de configuración en `.env.local`. Las operaciones de escritura permanecen deshabilitadas.";
  } else if (params?.reachable === false) {
    state = "INSFORGE_UNREACHABLE";
    userMessage =
      "No fue posible conectar con el servidor de datos de Appca. Verifica la conectividad e intenta nuevamente.";
  } else if (params?.authenticated === false) {
    state = "UNAUTHENTICATED";
    userMessage = "Inicia sesión para acceder al panel de tu negocio.";
  } else if (params?.hasPermission === false) {
    state = "FORBIDDEN";
    userMessage = "Tu cuenta no tiene permisos para acceder a este recurso.";
  } else {
    state = "CONNECTED";
    userMessage = "Conectado a InsForge.";
  }

  return {
    environment: nodeEnv,
    state,
    insforge: {
      publicConfigured,
      adminConfigured,
      reachable: params?.reachable ?? null,
      ...(showDetails && insforgeMissing.length > 0
        ? { missingVars: insforgeMissing }
        : {}),
    },
    integrations: {
      stripe: {
        configured: stripe.configured,
        checkoutReady: stripe.checkoutReady,
        webhookReady: stripe.webhookReady,
        pricesReady: stripe.pricesReady,
        ...(showDetails && stripe.missingVars.length > 0
          ? { missingVars: stripe.missingVars }
          : {}),
      },
      resend: {
        configured: resendConfigured,
        ...(showDetails && !resendConfigured
          ? { missingVars: ["RESEND_API_KEY"] }
          : {}),
      },
      googleWallet: {
        configured: googleConfigured,
        ...(showDetails && !googleConfigured
          ? {
              missingVars: [
                "GOOGLE_WALLET_ISSUER_ID",
                "GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL",
                "GOOGLE_WALLET_PRIVATE_KEY",
              ],
            }
          : {}),
      },
      appleWallet: {
        configured: apple.ready,
        ...(showDetails && apple.missing.length > 0
          ? { missingVars: apple.missing }
          : {}),
      },
    },
    userMessage,
  };
}
