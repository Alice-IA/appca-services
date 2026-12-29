import jsQR from "jsqr";

export type QrDecoderEngine = "barcode_detector" | "jsqr";

export interface BarcodeDetectorLike {
  detect: (
    source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap
  ) => Promise<Array<{ rawValue?: string }>>;
}

export interface BarcodeDetectorConstructorLike {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface VideoElementLike {
  srcObject: MediaProvider | null;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  playsInline: boolean;
  muted: boolean;
  autoplay?: boolean;
  setAttribute?: (name: string, value: string) => void;
  play: () => Promise<void>;
  pause?: () => void;
}

export interface Canvas2DContextLike {
  drawImage: (
    image: CanvasImageSource,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number
  ) => void;
  getImageData: (
    sx: number,
    sy: number,
    sw: number,
    sh: number
  ) => { data: Uint8ClampedArray; width: number; height: number };
}

export interface CanvasElementLike {
  width: number;
  height: number;
  getContext: (
    contextId: "2d",
    options?: { willReadFrequently?: boolean }
  ) => Canvas2DContextLike | null;
}

export interface MediaDevicesLike {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
}

export type JsQrDecodeFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth" | "invertFirst" }
) => { data: string } | null;

export interface QrFrameDecoder {
  getEngine: () => QrDecoderEngine;
  detect: (video: VideoElementLike) => Promise<string | null>;
  dispose: () => void;
}

export interface QrCameraScannerOptions {
  onDetected: (token: string) => void | Promise<void>;
  onError?: (message: string) => void;
  onStatusChange?: (status: {
    active: boolean;
    starting: boolean;
    engine: QrDecoderEngine | null;
  }) => void;
  minTokenLength?: number;
  scanIntervalMs?: number;
  firstFrameTimeoutMs?: number;
  maxCanvasDimension?: number;
  duplicateCooldownMs?: number;
  mediaDevices?: MediaDevicesLike | null;
  barcodeDetectorCtor?: BarcodeDetectorConstructorLike | null;
  createCanvas?: () => CanvasElementLike | null;
  jsQrDecode?: JsQrDecodeFn;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export const CAMERA_UNSUPPORTED_MESSAGE =
  "Este navegador no permite abrir la cámara. Ingresa o pega el código manualmente.";

export const CAMERA_PERMISSION_DENIED_MESSAGE =
  "No se obtuvo permiso para usar la cámara. Habilita el acceso en tu navegador o ingresa el código manualmente.";

export const CAMERA_NOT_FOUND_MESSAGE =
  "No se encontró una cámara disponible en este dispositivo. Ingresa o pega el código manualmente.";

export const CAMERA_IN_USE_MESSAGE =
  "La cámara está ocupada por otra aplicación. Ciérrala e intenta de nuevo o ingresa el código manualmente.";

export const CAMERA_PLAYBACK_ERROR_MESSAGE =
  "No se pudo iniciar el video de la cámara. Reintenta o ingresa el código manualmente.";

export const CAMERA_NO_FRAME_TIMEOUT_MESSAGE =
  "La cámara no entregó imagen a tiempo. Reintenta o ingresa el código manualmente.";

export const CAMERA_GENERIC_ERROR_MESSAGE =
  "No fue posible iniciar la cámara. Revisa los permisos o ingresa el código manualmente.";

const DEFAULT_MIN_TOKEN_LENGTH = 16;
const DEFAULT_SCAN_INTERVAL_MS = 200;
const DEFAULT_FIRST_FRAME_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_CANVAS_DIMENSION = 720;
const DEFAULT_DUPLICATE_COOLDOWN_MS = 2_000;

function getErrorName(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const name = (err as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

/**
 * Maps browser `getUserMedia` errors into clear, actionable Spanish messages
 * without exposing raw DOM exception details.
 */
export function mapCameraErrorToMessage(err: unknown): string {
  const name = getErrorName(err);
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError"
  ) {
    return CAMERA_PERMISSION_DENIED_MESSAGE;
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return CAMERA_NOT_FOUND_MESSAGE;
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return CAMERA_IN_USE_MESSAGE;
  }
  return CAMERA_GENERIC_ERROR_MESSAGE;
}

function isConstraintFallbackError(err: unknown): boolean {
  const name = getErrorName(err);
  return (
    name === "OverconstrainedError" ||
    name === "ConstraintNotSatisfiedError" ||
    name === "NotFoundError"
  );
}

/**
 * Requests the rear camera (`facingMode: "environment"`) when available,
 * gracefully degrading constraints on devices without a rear camera while
 * immediately failing on permission denial.
 */
export async function requestRearCameraStream(
  mediaDevices: MediaDevicesLike
): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    },
    {
      video: { facingMode: "environment" },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];

  let lastError: unknown;
  for (let i = 0; i < attempts.length; i += 1) {
    try {
      return await mediaDevices.getUserMedia(attempts[i]);
    } catch (err) {
      lastError = err;
      // Never retry if the user explicitly denied permission or context is insecure
      if (!isConstraintFallbackError(err) || i === attempts.length - 1) {
        throw err;
      }
    }
  }

  throw lastError;
}

/**
 * Computes scaled frame dimensions preserving aspect ratio so local canvas
 * decoding stays fast and memory-safe on iPhone Safari.
 */
export function computeScaledFrameSize(
  videoWidth: number,
  videoHeight: number,
  maxDimension = DEFAULT_MAX_CANVAS_DIMENSION
): { width: number; height: number } | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }

  const longest = Math.max(videoWidth, videoHeight);
  if (longest <= maxDimension) {
    return {
      width: Math.round(videoWidth),
      height: Math.round(videoHeight),
    };
  }

  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  };
}

function defaultCreateCanvas(): CanvasElementLike | null {
  if (typeof document === "undefined") return null;
  return document.createElement("canvas");
}

function resolveDefaultBarcodeDetectorCtor(): BarcodeDetectorConstructorLike | null {
  if (typeof globalThis === "undefined") return null;
  const candidate = (
    globalThis as unknown as { BarcodeDetector?: BarcodeDetectorConstructorLike }
  ).BarcodeDetector;
  return typeof candidate === "function" ? candidate : null;
}

/**
 * Creates a local QR decoder that prefers native `BarcodeDetector` when available
 * and confirmed to support `qr_code`, and automatically falls back to `jsQR` on
 * browsers without `BarcodeDetector` (such as Safari on iPhone) or when native
 * initialization/detection fails.
 *
 * All frame processing happens strictly in local browser memory: no frames are
 * uploaded and QR payloads are never logged.
 */
export async function createQrFrameDecoder(options?: {
  barcodeDetectorCtor?: BarcodeDetectorConstructorLike | null;
  createCanvas?: () => CanvasElementLike | null;
  jsQrDecode?: JsQrDecodeFn;
  maxCanvasDimension?: number;
}): Promise<QrFrameDecoder> {
  const createCanvas = options?.createCanvas ?? defaultCreateCanvas;
  const jsQrDecode: JsQrDecodeFn = options?.jsQrDecode ?? jsQR;
  const maxCanvasDimension =
    options?.maxCanvasDimension ?? DEFAULT_MAX_CANVAS_DIMENSION;

  const ctor =
    options && "barcodeDetectorCtor" in options
      ? options.barcodeDetectorCtor
      : resolveDefaultBarcodeDetectorCtor();

  let nativeDetector: BarcodeDetectorLike | null = null;
  if (ctor) {
    try {
      let supportsQr = true;
      if (typeof ctor.getSupportedFormats === "function") {
        const formats = await ctor.getSupportedFormats();
        supportsQr = Array.isArray(formats) && formats.includes("qr_code");
      }
      if (supportsQr) {
        nativeDetector = new ctor({ formats: ["qr_code"] });
      }
    } catch {
      nativeDetector = null;
    }
  }

  let activeEngine: QrDecoderEngine = nativeDetector ? "barcode_detector" : "jsqr";
  let canvas: CanvasElementLike | null = null;
  let canvasCtx: Canvas2DContextLike | null = null;

  const decodeWithJsQr = (video: VideoElementLike): string | null => {
    const dims = computeScaledFrameSize(
      video.videoWidth,
      video.videoHeight,
      maxCanvasDimension
    );
    if (!dims) return null;

    if (!canvas) {
      canvas = createCanvas();
      if (!canvas) return null;
      canvasCtx = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (!canvasCtx) return null;

    if (canvas.width !== dims.width) canvas.width = dims.width;
    if (canvas.height !== dims.height) canvas.height = dims.height;

    canvasCtx.drawImage(
      video as unknown as CanvasImageSource,
      0,
      0,
      dims.width,
      dims.height
    );
    const frame = canvasCtx.getImageData(0, 0, dims.width, dims.height);
    const decoded = jsQrDecode(frame.data, frame.width, frame.height, {
      inversionAttempts: "attemptBoth",
    });
    const value = decoded?.data?.trim();
    return value || null;
  };

  return {
    getEngine: () => activeEngine,
    detect: async (video: VideoElementLike): Promise<string | null> => {
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return null;
      }

      if (nativeDetector && activeEngine === "barcode_detector") {
        try {
          const results = await nativeDetector.detect(video as unknown as HTMLVideoElement);
          const value = results?.[0]?.rawValue?.trim();
          return value || null;
        } catch {
          // Runtime failure in native BarcodeDetector -> fall back seamlessly to jsQR
          nativeDetector = null;
          activeEngine = "jsqr";
          return decodeWithJsQr(video);
        }
      }

      return decodeWithJsQr(video);
    },
    dispose: () => {
      nativeDetector = null;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      canvas = null;
      canvasCtx = null;
    },
  };
}

const stoppedTracks = new WeakSet<MediaStreamTrack>();

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    if (stoppedTracks.has(track)) continue;
    stoppedTracks.add(track);
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks
    }
  }
}

/**
 * Reusable single-shot QR camera scanner controller designed for iPhone Safari
 * and desktop/Android browsers.
 *
 * Guarantees:
 * - Rear camera (`facingMode: "environment"`) with `playsInline` + `muted`.
 * - Native `BarcodeDetector` when supported for `qr_code`, automatic `jsQR` fallback.
 * - Stops scanning and releases all camera tracks immediately on first valid detection.
 * - Prevents duplicate validation calls for the same QR token (in-flight + cooldown guard).
 * - Cleans up late-arriving streams if stopped during permission prompt or page exit.
 */
export class QrCameraScannerController {
  private readonly options: QrCameraScannerOptions;
  private stream: MediaStream | null = null;
  private video: VideoElementLike | null = null;
  private decoder: QrFrameDecoder | null = null;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private firstFrameTimerId: ReturnType<typeof setTimeout> | null = null;
  private cancelPendingStart: (() => void) | null = null;
  private active = false;
  private starting = false;
  private hasReceivedFrame = false;
  private runId = 0;
  private detectionInFlight = false;
  private lastAcceptedToken: string | null = null;
  private lastAcceptedAt = 0;

  constructor(options: QrCameraScannerOptions) {
    this.options = options;
  }

  isActive(): boolean {
    return this.active;
  }

  isStarting(): boolean {
    return this.starting;
  }

  getEngine(): QrDecoderEngine | null {
    return this.decoder?.getEngine() ?? null;
  }

  /**
   * Resets the duplicate-token cooldown (for example, after the operator finishes
   * or cancels an interaction and deliberately wants to scan the same card again).
   */
  resetDuplicateGuard(): void {
    this.lastAcceptedToken = null;
    this.lastAcceptedAt = 0;
  }

  async start(video: VideoElementLike): Promise<boolean> {
    this.stop();

    const mediaDevices =
      "mediaDevices" in this.options
        ? this.options.mediaDevices
        : typeof navigator !== "undefined"
          ? navigator.mediaDevices
          : null;

    if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
      this.options.onError?.(CAMERA_UNSUPPORTED_MESSAGE);
      return false;
    }

    const currentRunId = this.runId;
    this.starting = true;
    this.options.onStatusChange?.({
      active: false,
      starting: true,
      engine: null,
    });

    // Helper that releases ONLY this attempt's local resources without ever touching
    // a newer session started after this attempt was cancelled.
    const cleanupStaleAttempt = (
      localStream: MediaStream | null,
      localDecoder: QrFrameDecoder | null
    ) => {
      if (localDecoder) {
        localDecoder.dispose();
      }
      if (localStream) {
        stopMediaStream(localStream);
      }
      if (localStream && video.srcObject === localStream) {
        try {
          video.pause?.();
        } catch {
          // ignore
        }
        video.srcObject = null;
      }
    };

    let localStream: MediaStream | null = null;
    try {
      localStream = await requestRearCameraStream(mediaDevices);
    } catch (err) {
      if (currentRunId !== this.runId) {
        return false;
      }
      this.stop();
      this.options.onError?.(mapCameraErrorToMessage(err));
      return false;
    }

    // Superseded while awaiting camera permission -> release ONLY this stream
    if (currentRunId !== this.runId) {
      cleanupStaleAttempt(localStream, null);
      return false;
    }

    this.stream = localStream;
    this.video = video;

    // Configure inline playback attributes required by iOS Safari while video is visible
    video.playsInline = true;
    video.muted = true;
    if ("autoplay" in video) {
      video.autoplay = true;
    }
    video.setAttribute?.("playsinline", "true");
    video.setAttribute?.("webkit-playsinline", "true");
    video.srcObject = localStream;

    // Arm startup/first-frame timeout BEFORE awaiting video.play() so a hanging
    // Safari video.play() releases ONLY this attempt's camera and reports an error.
    this.hasReceivedFrame = false;
    this.armFirstFrameTimeout(currentRunId);

    let resolveCancelled!: () => void;
    const cancelledPromise = new Promise<"cancelled">((resolve) => {
      resolveCancelled = () => resolve("cancelled");
    });
    this.cancelPendingStart = resolveCancelled;

    let rawPlayPromise: Promise<void>;
    try {
      rawPlayPromise = Promise.resolve(video.play());
    } catch (syncErr) {
      rawPlayPromise = Promise.reject(syncErr);
    }

    // Ensure any late settlement of a superseded play() cleans up ONLY this attempt
    // and never touches a newer session or emits an unhandled rejection.
    rawPlayPromise.then(
      () => {
        if (currentRunId !== this.runId) {
          cleanupStaleAttempt(localStream, null);
        }
      },
      () => {
        if (currentRunId !== this.runId) {
          cleanupStaleAttempt(localStream, null);
        }
      }
    );

    const playOutcome = await Promise.race([
      rawPlayPromise.then(
        () => "played" as const,
        () => "rejected" as const
      ),
      cancelledPromise,
    ]);

    if (this.cancelPendingStart === resolveCancelled) {
      this.cancelPendingStart = null;
    }

    if (playOutcome === "cancelled" || currentRunId !== this.runId) {
      cleanupStaleAttempt(localStream, null);
      return false;
    }

    if (playOutcome === "rejected") {
      this.stop();
      this.options.onError?.(CAMERA_PLAYBACK_ERROR_MESSAGE);
      return false;
    }

    let localDecoder: QrFrameDecoder | null = null;
    try {
      localDecoder = await createQrFrameDecoder({
        ...("barcodeDetectorCtor" in this.options
          ? { barcodeDetectorCtor: this.options.barcodeDetectorCtor }
          : {}),
        createCanvas: this.options.createCanvas,
        jsQrDecode: this.options.jsQrDecode,
        maxCanvasDimension: this.options.maxCanvasDimension,
      });
    } catch {
      if (currentRunId !== this.runId) {
        cleanupStaleAttempt(localStream, null);
        return false;
      }
      this.stop();
      this.options.onError?.(CAMERA_GENERIC_ERROR_MESSAGE);
      return false;
    }

    // Superseded while initializing decoder -> dispose ONLY this attempt's decoder & stream
    if (currentRunId !== this.runId) {
      cleanupStaleAttempt(localStream, localDecoder);
      return false;
    }

    this.decoder = localDecoder;
    this.starting = false;
    this.active = true;
    this.options.onStatusChange?.({
      active: true,
      starting: false,
      engine: localDecoder.getEngine(),
    });

    this.scheduleNextTick(currentRunId);
    return true;
  }

  stop(): void {
    this.runId += 1;

    const cancelStart = this.cancelPendingStart;
    this.cancelPendingStart = null;
    cancelStart?.();

    const clearTimer = this.options.clearTimer ?? clearTimeout;
    if (this.timerId !== null) {
      clearTimer(this.timerId);
      this.timerId = null;
    }
    if (this.firstFrameTimerId !== null) {
      clearTimer(this.firstFrameTimerId);
      this.firstFrameTimerId = null;
    }

    if (this.decoder) {
      this.decoder.dispose();
      this.decoder = null;
    }

    if (this.stream) {
      stopMediaStream(this.stream);
      this.stream = null;
    }

    if (this.video) {
      try {
        this.video.pause?.();
      } catch {
        // ignore
      }
      this.video.srcObject = null;
      this.video = null;
    }

    const wasVisible = this.active || this.starting;
    this.active = false;
    this.starting = false;
    this.hasReceivedFrame = false;
    if (wasVisible) {
      this.options.onStatusChange?.({
        active: false,
        starting: false,
        engine: null,
      });
    }
  }

  private armFirstFrameTimeout(expectedRunId: number): void {
    const timeoutMs =
      this.options.firstFrameTimeoutMs ?? DEFAULT_FIRST_FRAME_TIMEOUT_MS;
    if (timeoutMs <= 0) return;

    const setTimer = this.options.setTimer ?? setTimeout;
    this.firstFrameTimerId = setTimer(() => {
      this.firstFrameTimerId = null;
      if (
        expectedRunId !== this.runId ||
        (!this.active && !this.starting) ||
        this.hasReceivedFrame
      ) {
        return;
      }
      this.stop();
      this.options.onError?.(CAMERA_NO_FRAME_TIMEOUT_MESSAGE);
    }, timeoutMs);
  }

  private clearFirstFrameTimeout(): void {
    if (this.firstFrameTimerId !== null) {
      const clearTimer = this.options.clearTimer ?? clearTimeout;
      clearTimer(this.firstFrameTimerId);
      this.firstFrameTimerId = null;
    }
  }

  private scheduleNextTick(expectedRunId: number): void {
    if (expectedRunId !== this.runId || !this.active) return;
    const setTimer = this.options.setTimer ?? setTimeout;
    const intervalMs = this.options.scanIntervalMs ?? DEFAULT_SCAN_INTERVAL_MS;
    this.timerId = setTimer(() => {
      this.timerId = null;
      void this.tick(expectedRunId);
    }, intervalMs);
  }

  private async tick(expectedRunId: number): Promise<void> {
    if (
      expectedRunId !== this.runId ||
      !this.active ||
      !this.video ||
      !this.decoder
    ) {
      return;
    }

    if (
      !this.hasReceivedFrame &&
      this.video.readyState >= 2 &&
      this.video.videoWidth > 0 &&
      this.video.videoHeight > 0
    ) {
      this.hasReceivedFrame = true;
      this.clearFirstFrameTimeout();
    }

    const minLen = this.options.minTokenLength ?? DEFAULT_MIN_TOKEN_LENGTH;
    const cooldownMs =
      this.options.duplicateCooldownMs ?? DEFAULT_DUPLICATE_COOLDOWN_MS;
    const now = this.options.now ?? Date.now;

    let decoded: string | null = null;
    try {
      decoded = await this.decoder.detect(this.video);
    } catch {
      decoded = null;
    }

    if (expectedRunId !== this.runId || !this.active) {
      return;
    }

    if (decoded && decoded.length >= minLen) {
      const timestamp = now();
      const isDuplicateWithinCooldown =
        this.lastAcceptedToken === decoded &&
        timestamp - this.lastAcceptedAt < cooldownMs;

      // Always stop camera immediately on valid QR detection so scanning does not keep firing
      this.stop();

      if (this.detectionInFlight || isDuplicateWithinCooldown) {
        return;
      }

      this.detectionInFlight = true;
      this.lastAcceptedToken = decoded;
      this.lastAcceptedAt = timestamp;

      try {
        await this.options.onDetected(decoded);
      } finally {
        this.detectionInFlight = false;
      }
      return;
    }

    this.scheduleNextTick(expectedRunId);
  }
}
