import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { describe, expect, it, vi } from "vitest";
import {
  CAMERA_NO_FRAME_TIMEOUT_MESSAGE,
  CAMERA_PERMISSION_DENIED_MESSAGE,
  CAMERA_PLAYBACK_ERROR_MESSAGE,
  QrCameraScannerController,
  computeScaledFrameSize,
  createQrFrameDecoder,
  requestRearCameraStream,
  type BarcodeDetectorConstructorLike,
  type CanvasElementLike,
  type MediaDevicesLike,
  type VideoElementLike,
} from "@/lib/client/qr-camera-scanner";

/**
 * Renders a real QR code string into an RGBA Uint8ClampedArray using `qrcode`
 * so `jsQR` decodes authentic QR geometry in tests.
 */
function renderQrToRgba(
  value: string,
  moduleSize = 6,
  quietZoneModules = 4
): { data: Uint8ClampedArray; width: number; height: number } {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const modules = qr.modules.size;
  const totalModules = modules + quietZoneModules * 2;
  const imgSize = totalModules * moduleSize;
  const data = new Uint8ClampedArray(imgSize * imgSize * 4);

  // Fill pure white background
  data.fill(255);

  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (!qr.modules.get(row, col)) continue;
      const startY = (row + quietZoneModules) * moduleSize;
      const startX = (col + quietZoneModules) * moduleSize;
      for (let dy = 0; dy < moduleSize; dy += 1) {
        for (let dx = 0; dx < moduleSize; dx += 1) {
          const offset = ((startY + dy) * imgSize + (startX + dx)) * 4;
          data[offset] = 0;
          data[offset + 1] = 0;
          data[offset + 2] = 0;
          data[offset + 3] = 255;
        }
      }
    }
  }

  return { data, width: imgSize, height: imgSize };
}

function createFakeStream() {
  const track = {
    stop: vi.fn(),
  };
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
}

function createFakeVideo(width: number, height: number): VideoElementLike & {
  attributes: Record<string, string>;
  playSpy: ReturnType<typeof vi.fn>;
  pauseSpy: ReturnType<typeof vi.fn>;
} {
  const attributes: Record<string, string> = {};
  const playSpy = vi.fn().mockResolvedValue(undefined);
  const pauseSpy = vi.fn();
  return {
    srcObject: null,
    readyState: 4,
    videoWidth: width,
    videoHeight: height,
    playsInline: false,
    muted: false,
    autoplay: false,
    attributes,
    playSpy,
    pauseSpy,
    setAttribute: (name: string, value: string) => {
      attributes[name] = value;
    },
    play: playSpy,
    pause: pauseSpy,
  };
}

function createFakeCanvasForFrame(frame: {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}): {
  canvas: CanvasElementLike;
  drawImageSpy: ReturnType<typeof vi.fn>;
} {
  const drawImageSpy = vi.fn();
  const canvas: CanvasElementLike = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: drawImageSpy,
      getImageData: () => frame,
    }),
  };
  return { canvas, drawImageSpy };
}

describe("Safari-compatible QR camera scanner (BarcodeDetector + jsQR fallback)", () => {
  it("falls back to local jsQR when BarcodeDetector is unavailable (iPhone Safari), uses rear camera + playsInline, stops tracks, and never logs QR content", async () => {
    const token = "appca_card_qr_safari_fallback_token_256bit_0001";
    const frame = renderQrToRgba(token);
    const { stream, track } = createFakeStream();
    const video = createFakeVideo(frame.width, frame.height);
    const { canvas, drawImageSpy } = createFakeCanvasForFrame(frame);

    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const mediaDevices: MediaDevicesLike = { getUserMedia };

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const detectedTokens: string[] = [];
      let resolveDetected!: () => void;
      const detectedPromise = new Promise<void>((resolve) => {
        resolveDetected = resolve;
      });

      const statusEvents: Array<{
        active: boolean;
        starting: boolean;
        engine: string | null;
      }> = [];

      const controller = new QrCameraScannerController({
        mediaDevices,
        barcodeDetectorCtor: null, // Simulates iPhone Safari (no BarcodeDetector)
        createCanvas: () => canvas,
        scanIntervalMs: 5,
        onStatusChange: (s) => statusEvents.push(s),
        onDetected: async (value) => {
          detectedTokens.push(value);
          resolveDetected();
        },
      });

      const started = await controller.start(video);
      expect(started).toBe(true);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(getUserMedia).toHaveBeenCalledWith({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      // iPhone Safari inline video configuration
      expect(video.playsInline).toBe(true);
      expect(video.muted).toBe(true);
      expect(video.attributes["playsinline"]).toBe("true");
      expect(video.attributes["webkit-playsinline"]).toBe("true");
      expect(video.playSpy).toHaveBeenCalledTimes(1);

      await detectedPromise;

      expect(detectedTokens).toEqual([token]);
      expect(drawImageSpy).toHaveBeenCalled();
      // Video enters visible startup state BEFORE becoming active, then resets cleanly
      expect(statusEvents[0]).toEqual({
        active: false,
        starting: true,
        engine: null,
      });
      expect(statusEvents[1]).toEqual({
        active: true,
        starting: false,
        engine: "jsqr",
      });
      expect(statusEvents[statusEvents.length - 1]).toEqual({
        active: false,
        starting: false,
        engine: null,
      });

      // Camera tracks & canvas memory released immediately after detection
      expect(controller.isActive()).toBe(false);
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(video.srcObject).toBeNull();
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);

      // QR content must never be logged to console
      const allLogged = [
        ...logSpy.mock.calls,
        ...infoSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ]
        .flat()
        .map(String)
        .join(" ");
      expect(allLogged).not.toContain(token);
    } finally {
      logSpy.mockRestore();
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("falls back to jsQR when BarcodeDetector fails to initialize, lacks qr_code support, or throws during detect()", async () => {
    const token = "appca_card_qr_init_and_runtime_fallback_token_0002";
    const frame = renderQrToRgba(token);
    const video = createFakeVideo(frame.width, frame.height);

    // Case 1: BarcodeDetector does not support qr_code
    class NoQrBarcodeDetector {
      static async getSupportedFormats() {
        return ["ean_13", "code_128"];
      }
      async detect() {
        return [];
      }
    }
    const decoder1 = await createQrFrameDecoder({
      barcodeDetectorCtor: NoQrBarcodeDetector as unknown as BarcodeDetectorConstructorLike,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
    });
    expect(decoder1.getEngine()).toBe("jsqr");
    expect(await decoder1.detect(video)).toBe(token);
    decoder1.dispose();

    // Case 2: BarcodeDetector constructor throws
    class ThrowingCtorBarcodeDetector {
      constructor() {
        throw new Error("BarcodeDetector not supported");
      }
      async detect() {
        return [];
      }
    }
    const decoder2 = await createQrFrameDecoder({
      barcodeDetectorCtor:
        ThrowingCtorBarcodeDetector as unknown as BarcodeDetectorConstructorLike,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
    });
    expect(decoder2.getEngine()).toBe("jsqr");
    expect(await decoder2.detect(video)).toBe(token);
    decoder2.dispose();

    // Case 3: BarcodeDetector throws at runtime during detect() -> seamless degrade to jsQR
    class RuntimeFailBarcodeDetector {
      static async getSupportedFormats() {
        return ["qr_code"];
      }
      async detect() {
        throw new Error("Video frame unsupported");
      }
    }
    const decoder3 = await createQrFrameDecoder({
      barcodeDetectorCtor:
        RuntimeFailBarcodeDetector as unknown as BarcodeDetectorConstructorLike,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
    });
    expect(decoder3.getEngine()).toBe("barcode_detector");
    expect(await decoder3.detect(video)).toBe(token);
    expect(decoder3.getEngine()).toBe("jsqr");
    decoder3.dispose();
  });

  it("preserves native BarcodeDetector when available and working for qr_code", async () => {
    const token = "appca_native_barcode_detector_token_256bit_0003";
    const detectSpy = vi.fn().mockResolvedValue([{ rawValue: token }]);
    const jsQrSpy = vi.fn();

    class NativeQrBarcodeDetector {
      static async getSupportedFormats() {
        return ["qr_code", "ean_13"];
      }
      detect = detectSpy;
    }

    const { stream, track } = createFakeStream();
    const video = createFakeVideo(640, 480);

    const detected: string[] = [];
    let resolveDetected!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDetected = resolve;
    });

    const controller = new QrCameraScannerController({
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
      barcodeDetectorCtor:
        NativeQrBarcodeDetector as unknown as BarcodeDetectorConstructorLike,
      jsQrDecode: jsQrSpy,
      scanIntervalMs: 5,
      onDetected: (val) => {
        detected.push(val);
        resolveDetected();
      },
    });

    await controller.start(video);
    expect(controller.getEngine()).toBe("barcode_detector");
    await done;

    expect(detected).toEqual([token]);
    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(jsQrSpy).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it("reports a clear permission-denied message without retrying getUserMedia and supports rear-camera constraint fallback", async () => {
    // 1. Permission denied (NotAllowedError)
    const deniedError = Object.assign(new Error("Permission denied"), {
      name: "NotAllowedError",
    });
    const deniedGetUserMedia = vi.fn().mockRejectedValue(deniedError);
    const errors: string[] = [];
    const video = createFakeVideo(640, 480);

    const controller = new QrCameraScannerController({
      mediaDevices: { getUserMedia: deniedGetUserMedia },
      barcodeDetectorCtor: null,
      onDetected: vi.fn(),
      onError: (msg) => errors.push(msg),
    });

    const started = await controller.start(video);
    expect(started).toBe(false);
    expect(controller.isActive()).toBe(false);
    expect(deniedGetUserMedia).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([CAMERA_PERMISSION_DENIED_MESSAGE]);

    // 2. OverconstrainedError degrades to simpler rear-camera constraint cleanly
    const { stream } = createFakeStream();
    const overconstrained = Object.assign(new Error("Overconstrained"), {
      name: "OverconstrainedError",
    });
    const fallbackGetUserMedia = vi
      .fn()
      .mockRejectedValueOnce(overconstrained)
      .mockResolvedValueOnce(stream);

    const resolvedStream = await requestRearCameraStream({
      getUserMedia: fallbackGetUserMedia,
    });
    expect(resolvedStream).toBe(stream);
    expect(fallbackGetUserMedia).toHaveBeenCalledTimes(2);
    expect(fallbackGetUserMedia).toHaveBeenNthCalledWith(2, {
      video: { facingMode: "environment" },
      audio: false,
    });
  });

  it("prevents repeated validations for the same QR within cooldown or while validation is in-flight", async () => {
    const token = "appca_dedupe_same_qr_token_256bit_0004";
    const frame = renderQrToRgba(token);

    let nowMs = 10_000;
    let releaseFirstValidation!: () => void;
    const firstValidationPending = new Promise<void>((resolve) => {
      releaseFirstValidation = resolve;
    });

    const onDetected = vi.fn().mockImplementation(async () => {
      await firstValidationPending;
    });

    const streams: Array<ReturnType<typeof createFakeStream>> = [];
    const getUserMedia = vi.fn().mockImplementation(async () => {
      const s = createFakeStream();
      streams.push(s);
      return s.stream;
    });

    const timers: Array<() => void> = [];
    const controller = new QrCameraScannerController({
      mediaDevices: { getUserMedia },
      barcodeDetectorCtor: null,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
      duplicateCooldownMs: 2_000,
      firstFrameTimeoutMs: 0,
      now: () => nowMs,
      setTimer: (fn) => {
        timers.push(fn);
        return timers.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {},
      onDetected,
    });

    const video = createFakeVideo(frame.width, frame.height);

    // 1. First scan detects QR -> stops camera and triggers onDetected once
    await controller.start(video);
    const tick1 = timers.pop()!;
    const firstTickPromise = Promise.resolve().then(() => tick1());
    await new Promise((r) => setTimeout(r, 10));

    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(false);
    expect(streams[0].track.stop).toHaveBeenCalledTimes(1);

    // 2. Re-opening and reading the same QR while first validation is STILL in-flight -> ignored
    await controller.start(video);
    timers.pop()!();
    await new Promise((r) => setTimeout(r, 10));
    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(streams[1].track.stop).toHaveBeenCalledTimes(1);

    // Finish first validation
    releaseFirstValidation();
    await firstTickPromise;

    // 3. Re-opening and reading the same QR within 2000ms cooldown -> still ignored
    nowMs += 500;
    await controller.start(video);
    timers.pop()!();
    await new Promise((r) => setTimeout(r, 10));
    expect(onDetected).toHaveBeenCalledTimes(1);

    // 4. After cooldown passes -> same QR can be intentionally validated again
    nowMs += 2_500;
    await controller.start(video);
    timers.pop()!();
    await new Promise((r) => setTimeout(r, 10));
    expect(onDetected).toHaveBeenCalledTimes(2);
  });

  it("releases a late-resolving MediaStream if stopped before getUserMedia resolves and scales large frames safely", async () => {
    let resolveMedia!: (stream: MediaStream) => void;
    const pendingMedia = new Promise<MediaStream>((resolve) => {
      resolveMedia = resolve;
    });

    const { stream, track } = createFakeStream();
    const video = createFakeVideo(1920, 1080);

    const controller = new QrCameraScannerController({
      mediaDevices: { getUserMedia: () => pendingMedia },
      barcodeDetectorCtor: null,
      onDetected: vi.fn(),
    });

    const startPromise = controller.start(video);
    // User leaves screen / closes scanner before permission prompt finishes
    controller.stop();
    resolveMedia(stream);

    const started = await startPromise;
    expect(started).toBe(false);
    expect(controller.isActive()).toBe(false);
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(video.srcObject).toBeNull();

    // Verify frame downscaling keeps aspect ratio and bounds memory on iPhone cameras
    expect(computeScaledFrameSize(1920, 1080, 720)).toEqual({
      width: 720,
      height: 405,
    });
    expect(computeScaledFrameSize(480, 360, 720)).toEqual({
      width: 480,
      height: 360,
    });
    expect(computeScaledFrameSize(0, 0, 720)).toBeNull();
  });

  it("isolates stale cleanup when cancelled and reopened during video.play()", async () => {
    const token = "appca_reopen_during_play_token_256bit_0005";
    const frame = renderQrToRgba(token);
    const stream1 = createFakeStream();
    const stream2 = createFakeStream();

    let resolvePlay1!: () => void;
    let rejectPlay1!: (err: Error) => void;
    let playCallCount = 0;

    const video = createFakeVideo(frame.width, frame.height);
    video.play = vi.fn().mockImplementation(() => {
      playCallCount += 1;
      if (playCallCount === 1) {
        return new Promise<void>((resolve, reject) => {
          resolvePlay1 = resolve;
          rejectPlay1 = reject;
        });
      }
      return Promise.resolve();
    });

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(stream1.stream)
      .mockResolvedValueOnce(stream2.stream);

    const errors: string[] = [];
    const detected: string[] = [];
    let resolveDetected!: () => void;
    const detectedDone = new Promise<void>((resolve) => {
      resolveDetected = resolve;
    });

    const controller = new QrCameraScannerController({
      mediaDevices: { getUserMedia },
      barcodeDetectorCtor: null,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
      scanIntervalMs: 15,
      onError: (msg) => errors.push(msg),
      onDetected: (val) => {
        detected.push(val);
        resolveDetected();
      },
    });

    // 1. Start attempt #1 -> suspends inside video.play()
    const attempt1Promise = controller.start(video);
    await new Promise((r) => setTimeout(r, 5));
    expect(playCallCount).toBe(1);

    // 2. Cancel attempt #1 and immediately reopen attempt #2
    controller.stop();
    const attempt2Started = await controller.start(video);
    expect(attempt2Started).toBe(true);
    expect(controller.isActive()).toBe(true);
    expect(video.srcObject).toBe(stream2.stream);

    // 3. Stale attempt #1's play() now resolves late -> MUST release ONLY stream1, NOT stop session #2!
    void rejectPlay1;
    resolvePlay1();
    const attempt1Result = await attempt1Promise;
    expect(attempt1Result).toBe(false);
    expect(stream1.track.stop).toHaveBeenCalled();
    expect(controller.isActive()).toBe(true);
    expect(video.srcObject).toBe(stream2.stream);
    expect(errors).toHaveLength(0);

    // 4. Session #2 continues running and decodes the QR cleanly
    await detectedDone;
    expect(detected).toEqual([token]);
    expect(stream2.track.stop).toHaveBeenCalledTimes(1);
  });

  it("isolates stale cleanup when cancelled and reopened during decoder initialization", async () => {
    const token = "appca_reopen_during_decoder_init_token_256bit_0006";
    const frame = renderQrToRgba(token);
    const stream1 = createFakeStream();
    const stream2 = createFakeStream();
    const video = createFakeVideo(frame.width, frame.height);

    let resolveFormats1!: (formats: string[]) => void;
    let formatCallCount = 0;

    class DelayedFormatsBarcodeDetector {
      static getSupportedFormats() {
        formatCallCount += 1;
        if (formatCallCount === 1) {
          return new Promise<string[]>((resolve) => {
            resolveFormats1 = resolve;
          });
        }
        // Session #2 falls back cleanly to jsQR
        return Promise.resolve([]);
      }
      async detect() {
        return [];
      }
    }

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(stream1.stream)
      .mockResolvedValueOnce(stream2.stream);

    const detected: string[] = [];
    let resolveDetected!: () => void;
    const detectedDone = new Promise<void>((resolve) => {
      resolveDetected = resolve;
    });

    const controller = new QrCameraScannerController({
      mediaDevices: { getUserMedia },
      barcodeDetectorCtor:
        DelayedFormatsBarcodeDetector as unknown as BarcodeDetectorConstructorLike,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
      scanIntervalMs: 15,
      onDetected: (val) => {
        detected.push(val);
        resolveDetected();
      },
    });

    // 1. Start attempt #1 -> suspends inside BarcodeDetector.getSupportedFormats()
    const attempt1Promise = controller.start(video);
    await new Promise((r) => setTimeout(r, 5));
    expect(formatCallCount).toBe(1);

    // 2. Cancel attempt #1 and immediately start attempt #2
    controller.stop();
    const attempt2Started = await controller.start(video);
    expect(attempt2Started).toBe(true);
    expect(controller.isActive()).toBe(true);
    expect(video.srcObject).toBe(stream2.stream);

    // 3. Attempt #1's getSupportedFormats() resolves late -> MUST NOT stop session #2!
    resolveFormats1(["qr_code"]);
    const attempt1Result = await attempt1Promise;
    expect(attempt1Result).toBe(false);
    expect(stream1.track.stop).toHaveBeenCalled();
    expect(controller.isActive()).toBe(true);
    expect(video.srcObject).toBe(stream2.stream);

    // 4. Session #2 finishes decoding normally
    await detectedDone;
    expect(detected).toEqual([token]);
    expect(stream2.track.stop).toHaveBeenCalledTimes(1);
  });

  it("reports error, releases camera, and allows retry when video.play() fails or no video frame arrives before timeout", async () => {
    const token = "appca_retry_after_play_and_timeout_token_256bit_0007";
    const frame = renderQrToRgba(token);

    // Part A: video.play() rejects on attempt #1, then succeeds on retry
    const streamFailPlay = createFakeStream();
    const streamRetry = createFakeStream();
    const videoA = createFakeVideo(frame.width, frame.height);
    videoA.play = vi
      .fn()
      .mockRejectedValueOnce(new Error("NotAllowedError: play blocked"))
      .mockResolvedValueOnce(undefined);

    const errorsA: string[] = [];
    const detectedA: string[] = [];
    let resolveDetectedA!: () => void;
    const doneA = new Promise<void>((resolve) => {
      resolveDetectedA = resolve;
    });

    const controllerA = new QrCameraScannerController({
      mediaDevices: {
        getUserMedia: vi
          .fn()
          .mockResolvedValueOnce(streamFailPlay.stream)
          .mockResolvedValueOnce(streamRetry.stream),
      },
      barcodeDetectorCtor: null,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
      scanIntervalMs: 5,
      onError: (msg) => errorsA.push(msg),
      onDetected: (val) => {
        detectedA.push(val);
        resolveDetectedA();
      },
    });

    const failedStart = await controllerA.start(videoA);
    expect(failedStart).toBe(false);
    expect(controllerA.isActive()).toBe(false);
    expect(streamFailPlay.track.stop).toHaveBeenCalledTimes(1);
    expect(videoA.srcObject).toBeNull();
    expect(errorsA).toEqual([CAMERA_PLAYBACK_ERROR_MESSAGE]);

    // Retry succeeds cleanly
    const retryStarted = await controllerA.start(videoA);
    expect(retryStarted).toBe(true);
    await doneA;
    expect(detectedA).toEqual([token]);

    // Part B: video produces no frames (readyState=0, videoWidth=0) -> firstFrameTimeout fires & releases camera
    const streamStalled = createFakeStream();
    const videoB = createFakeVideo(0, 0);
    videoB.readyState = 0;

    const errorsB: string[] = [];
    let resolveTimeoutErr!: () => void;
    const timeoutErrPromise = new Promise<void>((resolve) => {
      resolveTimeoutErr = resolve;
    });

    const controllerB = new QrCameraScannerController({
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(streamStalled.stream) },
      barcodeDetectorCtor: null,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
      scanIntervalMs: 10,
      firstFrameTimeoutMs: 35,
      onError: (msg) => {
        errorsB.push(msg);
        resolveTimeoutErr();
      },
      onDetected: vi.fn(),
    });

    const startedB = await controllerB.start(videoB);
    expect(startedB).toBe(true);
    await timeoutErrPromise;

    expect(errorsB).toEqual([CAMERA_NO_FRAME_TIMEOUT_MESSAGE]);
    expect(controllerB.isActive()).toBe(false);
    expect(streamStalled.track.stop).toHaveBeenCalledTimes(1);
    expect(videoB.srcObject).toBeNull();
  });

  it("times out when video.play() never settles, releases ONLY the hung attempt's camera, allows reopening, and ignores late settlement of the old attempt", async () => {
    const token = "appca_hanging_play_timeout_and_reopen_token_256bit_0008";
    const frame = renderQrToRgba(token);
    const hungStream = createFakeStream();
    const freshStream = createFakeStream();

    let resolveLateHungPlay!: () => void;
    let playCallCount = 0;

    const video = createFakeVideo(frame.width, frame.height);
    video.play = vi.fn().mockImplementation(() => {
      playCallCount += 1;
      if (playCallCount === 1) {
        // Simulates iOS Safari play() hanging indefinitely (never settles before timeout)
        return new Promise<void>((resolve) => {
          resolveLateHungPlay = resolve;
        });
      }
      return Promise.resolve();
    });

    const errors: string[] = [];
    const detected: string[] = [];
    let resolveDetected!: () => void;
    const detectedDone = new Promise<void>((resolve) => {
      resolveDetected = resolve;
    });

    const controller = new QrCameraScannerController({
      mediaDevices: {
        getUserMedia: vi
          .fn()
          .mockResolvedValueOnce(hungStream.stream)
          .mockResolvedValueOnce(freshStream.stream),
      },
      barcodeDetectorCtor: null,
      createCanvas: () => createFakeCanvasForFrame(frame).canvas,
      scanIntervalMs: 15,
      firstFrameTimeoutMs: 35,
      onError: (msg) => errors.push(msg),
      onDetected: (val) => {
        detected.push(val);
        resolveDetected();
      },
    });

    // 1. Attempt #1 hangs in video.play() -> startup timeout MUST fire, settle start() -> false, and release hungStream
    const hungStartResult = await controller.start(video);
    expect(hungStartResult).toBe(false);
    expect(controller.isActive()).toBe(false);
    expect(controller.isStarting()).toBe(false);
    expect(errors).toEqual([CAMERA_NO_FRAME_TIMEOUT_MESSAGE]);
    expect(hungStream.track.stop).toHaveBeenCalledTimes(1);
    expect(video.srcObject).toBeNull();

    // 2. Reopening the scanner works cleanly on freshStream
    const reopenResult = await controller.start(video);
    expect(reopenResult).toBe(true);
    expect(controller.isActive()).toBe(true);
    expect(video.srcObject).toBe(freshStream.stream);

    // 3. Even if the old hung play() finally resolves late, it MUST NOT touch the new session!
    resolveLateHungPlay();
    await new Promise((r) => setTimeout(r, 5));
    expect(controller.isActive()).toBe(true);
    expect(video.srcObject).toBe(freshStream.stream);
    expect(freshStream.track.stop).not.toHaveBeenCalled();

    // 4. New session decodes the QR cleanly and releases freshStream
    await detectedDone;
    expect(detected).toEqual([token]);
    expect(freshStream.track.stop).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it("declares jsqr as a runtime dependency in both package.json and package-lock.json and is reused in ScanPortal and DashboardScanner", () => {
    const root = process.cwd();
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, "package.json"), "utf8")
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const lock = JSON.parse(
      fs.readFileSync(path.join(root, "package-lock.json"), "utf8")
    ) as {
      packages?: Record<
        string,
        {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
          dev?: boolean;
        }
      >;
    };

    expect(pkg.dependencies?.jsqr).toBeTruthy();
    expect(pkg.devDependencies?.jsqr).toBeUndefined();
    expect(lock.packages?.[""]?.dependencies?.jsqr).toBeTruthy();
    expect(lock.packages?.[""]?.devDependencies?.jsqr).toBeUndefined();
    expect(lock.packages?.["node_modules/jsqr"]?.dev).not.toBe(true);

    const scanPortalSrc = fs.readFileSync(
      path.join(root, "components", "scan", "scan-portal.tsx"),
      "utf8"
    );
    const dashboardScannerSrc = fs.readFileSync(
      path.join(root, "components", "dashboard-scanner.tsx"),
      "utf8"
    );

    // Both components use the shared Safari-compatible hook with visible startup state
    expect(scanPortalSrc).toContain("useQrCameraScanner");
    expect(dashboardScannerSrc).toContain("useQrCameraScanner");
    expect(scanPortalSrc).toContain("cameraVisible");
    expect(dashboardScannerSrc).toContain("cameraVisible");
    expect(scanPortalSrc).not.toContain("BarcodeDetector");
    expect(dashboardScannerSrc).not.toContain("BarcodeDetector");

    // Both keep playsInline on <video> and manual Validar flow
    expect(scanPortalSrc).toContain("playsInline");
    expect(dashboardScannerSrc).toContain("playsInline");
    expect(scanPortalSrc).toContain("Validar");
    expect(dashboardScannerSrc).toContain("Validar");

    // On QR detection, both invoke executeScan (read-only /api/loyalty/scan or /api/coupons/validate), never handleEarn
    expect(scanPortalSrc).toContain("onDetected: executeScan");
    expect(dashboardScannerSrc).toContain("await executeScan(token)");
  });
});
