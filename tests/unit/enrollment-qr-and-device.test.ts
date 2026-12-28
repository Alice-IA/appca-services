import jsQR from "jsqr";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { deriveStableApplePassAuthToken } from "@/lib/features/wallet/apple-wallet";
import {
  ENROLLMENT_LINK_UNAVAILABLE_MESSAGE,
  buildEnrollmentQrSvgData,
  generateEnrollmentQrPngDataUrl,
  pngDataUrlToBytes,
  resolveEnrollmentShareUrl,
  sanitizeQrDownloadFilename,
} from "@/lib/qr/enrollment-qr";
import {
  APPLE_WALLET_PREPARED_COPY,
  GOOGLE_WALLET_PREPARED_COPY,
  createWalletIssuanceController,
  detectWalletDevice,
} from "@/lib/wallet/device-wallet";

/**
 * Rasterizes the SVG `<path>` produced by `buildEnrollmentQrSvgData()` into an RGBA
 * pixel buffer so `jsQR` decodes the exact same geometry rendered in `<EnrollmentQrCode />`.
 */
function decodeQrFromSvgPath(url: string): string | null {
  const svgData = buildEnrollmentQrSvgData(url);
  const scale = 8;
  const imgSize = svgData.viewBoxSize * scale;
  const rgba = new Uint8ClampedArray(imgSize * imgSize * 4);
  rgba.fill(255); // White background (#ffffff)

  const cellRegex = /M(\d+) (\d+)h1v1h-1z/g;
  let match: RegExpExecArray | null;
  while ((match = cellRegex.exec(svgData.pathData)) !== null) {
    const col = Number(match[1]);
    const row = Number(match[2]);
    for (let dy = 0; dy < scale; dy += 1) {
      for (let dx = 0; dx < scale; dx += 1) {
        const px = col * scale + dx;
        const py = row * scale + dy;
        const idx = (py * imgSize + px) * 4;
        rgba[idx] = 0x17;
        rgba[idx + 1] = 0x17;
        rgba[idx + 2] = 0x1d;
        rgba[idx + 3] = 255;
      }
    }
  }

  const decoded = jsQR(rgba, imgSize, imgSize);
  return decoded?.data ?? null;
}

async function decodeQrFromDownloadedPng(url: string): Promise<{
  decoded: string | null;
  width: number;
  height: number;
  topLeftRgb: [number, number, number];
}> {
  const dataUrl = await generateEnrollmentQrPngDataUrl(url);
  const bytes = pngDataUrlToBytes(dataUrl);
  const png = PNG.sync.read(Buffer.from(bytes));
  const decoded = jsQR(
    new Uint8ClampedArray(png.data),
    png.width,
    png.height
  );
  return {
    decoded: decoded?.data ?? null,
    width: png.width,
    height: png.height,
    topLeftRgb: [png.data[0], png.data[1], png.data[2]],
  };
}

describe("Enrollment QR URL resolution, visible SVG decoding & PNG download decoding", () => {
  it("resolves production public URL and decodes both visible SVG and downloaded PNG to the exact URL", async () => {
    const res = resolveEnrollmentShareUrl({
      enrollmentSlug: "tarjeta-de-puntos",
      configuredAppUrl: "https://dashboard.appca.app/",
      windowOrigin: "https://dashboard.appca.app",
      nodeEnv: "production",
    });

    expect(res.status).toBe("ready");
    expect(res.canRenderQr).toBe(true);
    expect(res.shareable).toBe(true);
    expect(res.isLocalhost).toBe(false);
    expect(res.warning).toBeNull();
    expect(res.url).toBe("https://dashboard.appca.app/enroll/tarjeta-de-puntos");

    // 1. Decode exact visible SVG QR
    expect(decodeQrFromSvgPath(res.url!)).toBe(
      "https://dashboard.appca.app/enroll/tarjeta-de-puntos"
    );

    // 2. Decode exact downloaded PNG file & verify crisp 1024px white-background quiet zone
    const pngInfo = await decodeQrFromDownloadedPng(res.url!);
    expect(pngInfo.decoded).toBe(
      "https://dashboard.appca.app/enroll/tarjeta-de-puntos"
    );
    expect(pngInfo.width).toBe(1024);
    expect(pngInfo.height).toBe(1024);
    expect(pngInfo.topLeftRgb).toEqual([255, 255, 255]);
    expect(sanitizeQrDownloadFilename("tarjeta-de-puntos")).toBe(
      "appca-qr-tarjeta-de-puntos.png"
    );
  });

  it("allows localhost preview in development with warning and decodes the exact localhost URL", async () => {
    const res = resolveEnrollmentShareUrl({
      enrollmentSlug: "tarjeta-de-puntos",
      configuredAppUrl: "http://localhost:3000",
      windowOrigin: "http://localhost:3000",
      nodeEnv: "development",
    });

    expect(res.status).toBe("localhost_preview");
    expect(res.canRenderQr).toBe(true);
    expect(res.isLocalhost).toBe(true);
    expect(res.shareable).toBe(false);
    expect(res.warning).toMatch(/localhost/i);
    expect(res.url).toBe("http://localhost:3000/enroll/tarjeta-de-puntos");

    expect(decodeQrFromSvgPath(res.url!)).toBe(
      "http://localhost:3000/enroll/tarjeta-de-puntos"
    );
    const pngInfo = await decodeQrFromDownloadedPng(res.url!);
    expect(pngInfo.decoded).toBe(
      "http://localhost:3000/enroll/tarjeta-de-puntos"
    );
  });

  it("respects NEXT_PUBLIC_DASHBOARD_URL over NEXT_PUBLIC_APP_URL when both are configured", () => {
    const res = resolveEnrollmentShareUrl({
      enrollmentSlug: "tarjeta-de-puntos",
      configuredDashboardUrl: "https://panel.appca.app/",
      configuredAppUrl: "https://dashboard.appca.app/",
      nodeEnv: "production",
    });

    expect(res.status).toBe("ready");
    expect(res.url).toBe("https://panel.appca.app/enroll/tarjeta-de-puntos");
  });

  it("rejects missing config in production even when windowOrigin is a valid HTTPS URL", () => {
    const res = resolveEnrollmentShareUrl({
      enrollmentSlug: "tarjeta-de-puntos",
      configuredDashboardUrl: undefined,
      configuredAppUrl: "",
      windowOrigin: "https://dashboard.appca.app",
      nodeEnv: "production",
    });

    expect(res.status).toBe("missing_public_origin");
    expect(res.canRenderQr).toBe(false);
    expect(res.url).toBeNull();
    expect(res.shareable).toBe(false);
    expect(res.warning).toBe(ENROLLMENT_LINK_UNAVAILABLE_MESSAGE);
  });

  it("rejects HTTP, localhost, loopback, private IPs, and local hostnames in production", () => {
    const disallowedOrigins = [
      "http://dashboard.appca.app",
      "http://localhost:3000",
      "https://localhost:3000",
      "https://127.0.0.1:3000",
      "https://[::1]:3000",
      "https://10.0.0.15",
      "https://172.16.0.4",
      "https://192.168.1.50",
      "https://169.254.10.20",
      "https://100.64.0.1",
      "https://[fd00::1]",
      "https://[fe80::1]",
      "https://appca.local",
      "https://dashboard.internal",
      "https://appca-dashboard",
    ];

    for (const origin of disallowedOrigins) {
      const res = resolveEnrollmentShareUrl({
        enrollmentSlug: "tarjeta-de-puntos",
        configuredAppUrl: origin,
        windowOrigin: "https://dashboard.appca.app",
        nodeEnv: "production",
      });

      expect(res.status, `Expected ${origin} to be rejected in production`).toBe(
        "missing_public_origin"
      );
      expect(res.canRenderQr).toBe(false);
      expect(res.url).toBeNull();
      expect(res.shareable).toBe(false);
      expect(res.warning).toBe(ENROLLMENT_LINK_UNAVAILABLE_MESSAGE);
    }
  });

  it("does not generate an example QR when the program has no valid enrollment slug", () => {
    for (const badSlug of [null, undefined, "", "   ", "../evil", "a/b"]) {
      const res = resolveEnrollmentShareUrl({
        enrollmentSlug: badSlug,
        configuredAppUrl: "https://dashboard.appca.app",
        nodeEnv: "production",
      });
      expect(res.status).toBe("missing_slug");
      expect(res.canRenderQr).toBe(false);
      expect(res.url).toBeNull();
      expect(res.warning).toBe(ENROLLMENT_LINK_UNAVAILABLE_MESSAGE);
    }
  });
});

describe("Device detection & deduplicated device-aware Wallet issuance", () => {
  it("accurately classifies iOS, iPadOS desktop-mode, Android, desktop, and ambiguous devices", () => {
    expect(
      detectWalletDevice({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      })
    ).toBe("ios");

    // iPadOS Safari desktop mode
    expect(
      detectWalletDevice({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 5,
      })
    ).toBe("ios");

    expect(
      detectWalletDevice({
        userAgent:
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
      })
    ).toBe("android");

    // Desktop macOS & Windows -> "other"
    expect(
      detectWalletDevice({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
        platform: "MacIntel",
        maxTouchPoints: 0,
      })
    ).toBe("other");

    expect(
      detectWalletDevice({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
        platform: "Win32",
        maxTouchPoints: 0,
      })
    ).toBe("other");

    // Ambiguous / conflicting / empty -> "other"
    expect(
      detectWalletDevice({ userAgent: "Mozilla/5.0 (Android; iPhone)" })
    ).toBe("other");
    expect(detectWalletDevice({ userAgent: "" })).toBe("other");
    expect(detectWalletDevice(null)).toBe("other");
  });

  const sampleTarget = {
    businessId: "11111111-1111-4111-8111-111111111111",
    loyaltyAccountId: "33333333-3333-4333-8333-333333333333",
    qrCardToken: "opaque_token_device_test_1234567890",
  };

  it("auto-issues Apple .pkpass on iOS once and prevents duplicate requests on rerender or double tap", async () => {
    let resolveApple!: (val: {
      ok: true;
      blob: Blob;
      filename: string;
      message: string;
    }) => void;
    const appleMock = vi.fn(
      () =>
        new Promise<{
          ok: true;
          blob: Blob;
          filename: string;
          message: string;
        }>((resolve) => {
          resolveApple = resolve;
        })
    );
    const googleMock = vi.fn();

    const controller = createWalletIssuanceController({
      requestApplePass: appleMock,
      requestGoogleLink: googleMock,
    });

    // Simulate auto-issue + simultaneous double-tap + StrictMode duplicate effect
    const firstPromise = controller.autoIssueForDevice("ios", sampleTarget);
    const secondAuto = await controller.autoIssueForDevice("ios", sampleTarget);
    const doubleTap = await controller.issue("APPLE", sampleTarget);

    expect(secondAuto).toEqual({ status: "skipped_duplicate" });
    expect(doubleTap).toEqual({ status: "skipped_duplicate" });
    expect(appleMock).toHaveBeenCalledTimes(1);
    expect(googleMock).not.toHaveBeenCalled();

    resolveApple({
      ok: true,
      blob: new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], {
        type: "application/vnd.apple.pkpass",
      }),
      filename: "appca-loyalty-test.pkpass",
      message: APPLE_WALLET_PREPARED_COPY,
    });

    const firstResult = await firstPromise;
    expect(firstResult?.status).toBe("ready");
    if (firstResult?.status === "ready" && firstResult.platform === "APPLE") {
      expect(firstResult.filename).toBe("appca-loyalty-test.pkpass");
      expect(firstResult.message).toBe(APPLE_WALLET_PREPARED_COPY);
      expect(firstResult.fromCache).toBe(false);
    }

    // Re-tapping uses cached pass without another network request
    const cachedTap = await controller.issue("APPLE", sampleTarget);
    expect(cachedTap.status).toBe("ready");
    if (cachedTap.status === "ready") {
      expect(cachedTap.fromCache).toBe(true);
    }
    expect(appleMock).toHaveBeenCalledTimes(1);
  });

  it("auto-issues Google Wallet link on Android once and does not call Apple", async () => {
    const appleMock = vi.fn();
    const googleMock = vi.fn(async () => ({
      ok: true as const,
      saveUrl: "https://pay.google.com/gp/v/save/test-jwt",
    }));

    const controller = createWalletIssuanceController({
      requestApplePass: appleMock,
      requestGoogleLink: googleMock,
    });

    const first = await controller.autoIssueForDevice("android", sampleTarget);
    const duplicate = await controller.autoIssueForDevice("android", sampleTarget);

    expect(first).toEqual({
      status: "ready",
      platform: "GOOGLE",
      saveUrl: "https://pay.google.com/gp/v/save/test-jwt",
      message: GOOGLE_WALLET_PREPARED_COPY,
      fromCache: false,
    });
    expect(duplicate).toEqual({ status: "skipped_duplicate" });
    expect(googleMock).toHaveBeenCalledTimes(1);
    expect(appleMock).not.toHaveBeenCalled();
  });

  it("does NOT auto-issue on desktop or unknown device", async () => {
    const appleMock = vi.fn();
    const googleMock = vi.fn();
    const controller = createWalletIssuanceController({
      requestApplePass: appleMock,
      requestGoogleLink: googleMock,
    });

    const res = await controller.autoIssueForDevice("other", sampleTarget);
    expect(res).toBeNull();
    expect(appleMock).not.toHaveBeenCalled();
    expect(googleMock).not.toHaveBeenCalled();
  });

  it("handles failure gracefully and allows clean retry without creating duplicates", async () => {
    const googleMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        message: "Error temporal al generar enlace.",
      })
      .mockResolvedValueOnce({
        ok: true as const,
        saveUrl: "https://pay.google.com/gp/v/save/recovered-jwt",
      });

    const controller = createWalletIssuanceController({
      requestGoogleLink: googleMock,
    });

    const failed = await controller.autoIssueForDevice("android", sampleTarget);
    expect(failed).toEqual({
      status: "error",
      platform: "GOOGLE",
      message: "Error temporal al generar enlace.",
    });

    // Explicit manual retry succeeds cleanly
    const retried = await controller.issue("GOOGLE", sampleTarget, {
      forceRefresh: true,
    });
    expect(retried).toEqual({
      status: "ready",
      platform: "GOOGLE",
      saveUrl: "https://pay.google.com/gp/v/save/recovered-jwt",
      message: GOOGLE_WALLET_PREPARED_COPY,
      fromCache: false,
    });
    expect(googleMock).toHaveBeenCalledTimes(2);
  });

  it("derives a stable Apple PassKit authenticationToken across auto-issue and retries so installed passes stay valid", () => {
    const env = {
      PULSO_OPERATOR_SESSION_SECRET: "test-only-stable-secret-for-unit-test",
    };

    const first = deriveStableApplePassAuthToken({
      businessId: sampleTarget.businessId,
      loyaltyAccountId: sampleTarget.loyaltyAccountId,
      serialNumber: "PULSO-333333333333",
      env,
    });
    const retry = deriveStableApplePassAuthToken({
      businessId: sampleTarget.businessId,
      loyaltyAccountId: sampleTarget.loyaltyAccountId,
      serialNumber: "PULSO-333333333333",
      env,
    });
    const otherAccount = deriveStableApplePassAuthToken({
      businessId: sampleTarget.businessId,
      loyaltyAccountId: "99999999-9999-4999-8999-999999999999",
      serialNumber: "PULSO-999999999999",
      env,
    });

    expect(first.rawToken.length).toBeGreaterThanOrEqual(32);
    expect(first.rawToken).toBe(retry.rawToken);
    expect(first.tokenHash).toBe(retry.tokenHash);
    expect(first.rawToken).not.toBe(otherAccount.rawToken);
    expect(first.tokenHash).not.toBe(otherAccount.tokenHash);
  });
});
