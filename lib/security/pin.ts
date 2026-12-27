import {
  createHash,
  pbkdf2Sync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { PulsoBackendError } from "@/lib/insforge/errors";
import { pinCodeSchema } from "@/lib/validation/pulso-schemas";

export const PIN_ALGORITHM = "PBKDF2-SHA256" as const;
export const PIN_PBKDF2_ITERATIONS = 120_000;
export const PIN_HASH_KEYLEN_BYTES = 32;
export const PIN_SALT_BYTES = 16;
export const PIN_MAX_FAILED_ATTEMPTS = 5;
export const PIN_LOCKOUT_MINUTES = 15;
export const DEFAULT_OPERATOR_SESSION_TTL_HOURS = 12;

const WEAK_PINS = new Set([
  "0000",
  "1111",
  "2222",
  "3333",
  "4444",
  "5555",
  "6666",
  "7777",
  "8888",
  "9999",
  "1234",
  "4321",
  "0123",
  "9876",
  "000000",
  "123456",
  "654321",
]);

export interface HashedPinRecord {
  pinHash: string;
  pinSalt: string;
  pinAlgorithm: typeof PIN_ALGORITHM;
  pinIterations: number;
}

/**
 * Generates a cryptographically secure numeric PIN (4–6 digits) avoiding trivial sequences.
 */
export function generateSecurePin(length: 4 | 5 | 6 = 4): string {
  const max = 10 ** length;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = randomInt(0, max).toString().padStart(length, "0");
    if (!WEAK_PINS.has(candidate) && !/^(\d)\1+$/.test(candidate)) {
      return candidate;
    }
  }
  throw new PulsoBackendError({
    code: "INTERNAL_ERROR",
    message: "No fue posible generar un PIN seguro.",
  });
}

/**
 * Hashes a numeric PIN with PBKDF2-SHA256 and a random 16-byte salt.
 * Compatible with WebCrypto PBKDF2-SHA256 in Deno Edge Functions.
 */
export function hashPin(
  rawPin: string,
  options?: { saltHex?: string; iterations?: number }
): HashedPinRecord {
  const parsed = pinCodeSchema.safeParse(rawPin);
  if (!parsed.success) {
    throw new PulsoBackendError({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "PIN inválido.",
    });
  }

  const saltHex = options?.saltHex ?? randomBytes(PIN_SALT_BYTES).toString("hex");
  const iterations = options?.iterations ?? PIN_PBKDF2_ITERATIONS;
  const derived = pbkdf2Sync(
    parsed.data,
    Buffer.from(saltHex, "hex"),
    iterations,
    PIN_HASH_KEYLEN_BYTES,
    "sha256"
  );

  return {
    pinHash: derived.toString("hex"),
    pinSalt: saltHex,
    pinAlgorithm: PIN_ALGORITHM,
    pinIterations: iterations,
  };
}

/**
 * Constant-time PIN verification against a stored PBKDF2-SHA256 record.
 */
export function verifyPin(
  rawPin: string,
  stored: {
    pinHash: string;
    pinSalt: string;
    pinIterations?: number;
  }
): boolean {
  const parsed = pinCodeSchema.safeParse(rawPin);
  if (!parsed.success) return false;
  if (!stored.pinHash || !stored.pinSalt) return false;

  try {
    const expectedBuf = Buffer.from(stored.pinHash, "hex");
    const iterations = stored.pinIterations ?? PIN_PBKDF2_ITERATIONS;
    const actualBuf = pbkdf2Sync(
      parsed.data,
      Buffer.from(stored.pinSalt, "hex"),
      iterations,
      expectedBuf.length,
      "sha256"
    );

    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Generates an opaque 256-bit token (for operator sessions or QR identifiers) and its SHA-256 hash.
 */
export function generateOpaqueToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString("base64url");
  return {
    rawToken,
    tokenHash: sha256Hex(rawToken),
  };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hashIpAddress(ip: string | null | undefined, salt = "pulso-ip-v1"): string | null {
  const trimmed = ip?.trim();
  if (!trimmed) return null;
  return sha256Hex(`${salt}:${trimmed}`);
}

export interface LockoutEvaluation {
  isLocked: boolean;
  remainingSeconds: number;
  effectiveFailedAttempts: number;
}

export function evaluatePinLockout(params: {
  failedAttempts: number;
  lockedUntil: string | Date | null;
  now?: Date;
}): LockoutEvaluation {
  const now = params.now ?? new Date();
  if (params.lockedUntil) {
    const lockDate =
      params.lockedUntil instanceof Date
        ? params.lockedUntil
        : new Date(params.lockedUntil);
    const diffMs = lockDate.getTime() - now.getTime();
    if (Number.isFinite(diffMs) && diffMs > 0) {
      return {
        isLocked: true,
        remainingSeconds: Math.ceil(diffMs / 1000),
        effectiveFailedAttempts: params.failedAttempts,
      };
    }
    // Lock window expired; reset attempt counter for next evaluation
    return {
      isLocked: false,
      remainingSeconds: 0,
      effectiveFailedAttempts: 0,
    };
  }

  return {
    isLocked: false,
    remainingSeconds: 0,
    effectiveFailedAttempts: Math.max(0, params.failedAttempts),
  };
}

export function computeNextFailureState(params: {
  failedAttempts: number;
  lockedUntil: string | Date | null;
  now?: Date;
}): {
  failedAttempts: number;
  lockedUntil: string | null;
  triggeredLockout: boolean;
} {
  const now = params.now ?? new Date();
  const current = evaluatePinLockout(params);
  const nextAttempts = current.effectiveFailedAttempts + 1;

  if (nextAttempts >= PIN_MAX_FAILED_ATTEMPTS) {
    const lockExpiry = new Date(now.getTime() + PIN_LOCKOUT_MINUTES * 60_000);
    return {
      failedAttempts: nextAttempts,
      lockedUntil: lockExpiry.toISOString(),
      triggeredLockout: true,
    };
  }

  return {
    failedAttempts: nextAttempts,
    lockedUntil: null,
    triggeredLockout: false,
  };
}

export function computeSessionExpiryIso(
  ttlHours = DEFAULT_OPERATOR_SESSION_TTL_HOURS,
  now = new Date()
): string {
  const clampedHours = Math.max(1, Math.min(24, ttlHours));
  return new Date(now.getTime() + clampedHours * 3_600_000).toISOString();
}
