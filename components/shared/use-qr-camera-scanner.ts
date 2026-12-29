"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  QrCameraScannerController,
  type QrDecoderEngine,
} from "@/lib/client/qr-camera-scanner";

export interface UseQrCameraScannerOptions {
  onDetected: (token: string) => void | Promise<void>;
  onError?: (message: string) => void;
  minTokenLength?: number;
  duplicateCooldownMs?: number;
  firstFrameTimeoutMs?: number;
}

export interface UseQrCameraScannerReturn {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  cameraActive: boolean;
  cameraStarting: boolean;
  cameraVisible: boolean;
  cameraMessage: string | null;
  decoderEngine: QrDecoderEngine | null;
  startCamera: () => Promise<boolean>;
  stopCamera: () => void;
  clearCameraMessage: () => void;
  resetDuplicateGuard: () => void;
}

/**
 * Shared React hook wrapping `QrCameraScannerController` for both Appca Scan
 * and Dashboard Scanner.
 *
 * Exposes `cameraVisible` (`cameraActive || cameraStarting`) so `<video playsInline>`
 * stays visible throughout Safari startup (avoiding iOS Safari stalls when playing
 * into a `display: none` element), and releases the camera stream on stop, detection,
 * unmount, `pagehide`, or `visibilitychange`.
 */
export function useQrCameraScanner(
  options: UseQrCameraScannerOptions
): UseQrCameraScannerReturn {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onDetectedRef = useRef(options.onDetected);
  const onErrorRef = useRef(options.onError);
  const minTokenLength = options.minTokenLength;
  const duplicateCooldownMs = options.duplicateCooldownMs;
  const firstFrameTimeoutMs = options.firstFrameTimeoutMs;

  useEffect(() => {
    onDetectedRef.current = options.onDetected;
    onErrorRef.current = options.onError;
  }, [options.onDetected, options.onError]);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraMessage, setCameraMessage] = useState<string | null>(null);
  const [decoderEngine, setDecoderEngine] = useState<QrDecoderEngine | null>(null);

  const controllerRef = useRef<QrCameraScannerController | null>(null);

  const getController = useCallback((): QrCameraScannerController => {
    if (!controllerRef.current) {
      controllerRef.current = new QrCameraScannerController({
        minTokenLength,
        duplicateCooldownMs,
        firstFrameTimeoutMs,
        onDetected: (token) => onDetectedRef.current(token),
        onError: (msg) => {
          setCameraMessage(msg);
          onErrorRef.current?.(msg);
        },
        onStatusChange: ({ active, starting, engine }) => {
          setCameraActive(active);
          setCameraStarting(starting);
          setDecoderEngine(engine);
        },
      });
    }
    return controllerRef.current;
  }, [duplicateCooldownMs, firstFrameTimeoutMs, minTokenLength]);

  const stopCamera = useCallback(() => {
    controllerRef.current?.stop();
    setCameraActive(false);
    setCameraStarting(false);
    setDecoderEngine(null);
  }, []);

  const startCamera = useCallback(async (): Promise<boolean> => {
    setCameraMessage(null);
    const video = videoRef.current;
    if (!video) {
      return false;
    }
    return getController().start(video);
  }, [getController]);

  const clearCameraMessage = useCallback(() => {
    setCameraMessage(null);
  }, []);

  const resetDuplicateGuard = useCallback(() => {
    controllerRef.current?.resetDuplicateGuard();
  }, []);

  // Release camera tracks on unmount, navigation/pagehide, or app backgrounding (iOS Safari)
  useEffect(() => {
    const handlePageHide = () => {
      controllerRef.current?.stop();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        controllerRef.current?.stop();
      }
    };

    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      controllerRef.current?.stop();
    };
  }, []);

  return {
    videoRef,
    cameraActive,
    cameraStarting,
    cameraVisible: cameraActive || cameraStarting,
    cameraMessage,
    decoderEngine,
    startCamera,
    stopCamera,
    clearCameraMessage,
    resetDuplicateGuard,
  };
}
