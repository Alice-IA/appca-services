// Safe shared/browser barrel for Pulso InsForge utilities.
// NOTE: `admin-client.ts` and `server-client.ts` are intentionally NOT re-exported here
// so client bundles can never accidentally pull privileged server credentials or helpers.

export {
  getInsForgePublicEnv,
  getPulsoAppEnv,
  isInsForgePublicConfigured,
  type InsForgePublicEnv,
  type PulsoAppEnv,
} from "./env";

export {
  PulsoBackendError,
  createCorrelationId,
  defaultStatusForErrorCode,
  normalizeInsForgeError,
  okResult,
  unwrapSdkResponse,
  type PulsoErrorCode,
  type PulsoResult,
  type PulsoSerializedError,
} from "./errors";

export {
  createInsForgePublicClient,
  getInsForgeBrowserClient,
} from "./browser-client";
