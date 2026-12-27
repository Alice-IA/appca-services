import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildScanCorsHeaders,
  isScanApiPathname,
} from "@/lib/http/scan-cors";
import { buildBranchScanSlug } from "@/app/api/scan/branch/[slug]/route";

const ROOT = process.cwd();

describe("Appca Services separation & security boundaries", () => {
  it("does not include insforge backend source folder or marketing pages", () => {
    expect(fs.existsSync(path.join(ROOT, "insforge"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "app", "beneficios"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "app", "como-funciona"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "app", "precios"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "app", "faq"))).toBe(false);
  });

  it("allows CORS only for allowlisted Scan endpoints and origins", () => {
    expect(isScanApiPathname("/api/scan/branch/fondue-centro")).toBe(true);
    expect(isScanApiPathname("/api/employees/pin-auth")).toBe(true);
    expect(isScanApiPathname("/api/loyalty/earn")).toBe(true);
    expect(isScanApiPathname("/api/billing/checkout")).toBe(false);
    expect(isScanApiPathname("/api/outbox/process")).toBe(false);

    const prodEnv = { NODE_ENV: "production" };
    const allowedHeaders = buildScanCorsHeaders("https://scan.appca.app", prodEnv);
    expect(allowedHeaders?.["Access-Control-Allow-Origin"]).toBe(
      "https://scan.appca.app"
    );

    const blockedHeaders = buildScanCorsHeaders("https://evil.example.com", prodEnv);
    expect(blockedHeaders).toBeNull();
  });

  it("builds normalized branch slugs cleanly", () => {
    expect(buildBranchScanSlug("FonDue", "Sucursal Principal")).toBe(
      "fondue-sucursal-principal"
    );
    expect(buildBranchScanSlug("Café Central", "Colonia Roma Norte")).toBe(
      "cafe-central-colonia-roma-norte"
    );
  });

  it("keeps Dockploy Dockerfiles free of baked private secrets", () => {
    const dashboardDockerfile = fs.readFileSync(
      path.join(ROOT, "docker", "dashboard.Dockerfile"),
      "utf8"
    );
    const scanDockerfile = fs.readFileSync(
      path.join(ROOT, "docker", "scan.Dockerfile"),
      "utf8"
    );

    for (const secretName of [
      "INSFORGE_API_KEY",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "RESEND_API_KEY",
      "APPLE_WALLET_",
      "GOOGLE_WALLET_",
      "PULSO_OPERATOR_SESSION_SECRET",
    ]) {
      expect(dashboardDockerfile).not.toContain(secretName);
      expect(scanDockerfile).not.toContain(secretName);
    }

    expect(dashboardDockerfile).toContain("NEXT_OUTPUT_STANDALONE=1");
    expect(dashboardDockerfile).toContain("/api/health");
    expect(scanDockerfile).toContain("NEXT_OUTPUT_STANDALONE=1");
    expect(scanDockerfile).toContain("/api/health");
  });
});
