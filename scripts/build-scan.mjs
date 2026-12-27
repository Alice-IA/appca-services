#!/usr/bin/env node
/**
 * Appca Scan — Standalone Mobile PWA Build for Dockploy (`apps/scan`).
 * Runs `next build apps/scan` with a strictly public-only environment (ZERO server secrets).
 */

import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const SCAN_DIR = path.join(ROOT, "apps", "scan");

const cleanEnv = {
  PATH: process.env.PATH,
  PATHEXT: process.env.PATHEXT,
  SYSTEMROOT: process.env.SYSTEMROOT,
  COMSPEC: process.env.COMSPEC,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  NODE_ENV: "production",
  NEXT_OUTPUT_STANDALONE: process.env.NEXT_OUTPUT_STANDALONE || "0",
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL || "https://scan.appca.app",
  NEXT_PUBLIC_DASHBOARD_API_URL:
    process.env.NEXT_PUBLIC_DASHBOARD_API_URL || "https://dashboard.appca.app",
  NEXT_PUBLIC_DEFAULT_CURRENCY:
    process.env.NEXT_PUBLIC_DEFAULT_CURRENCY || "MXN",
  NEXT_PUBLIC_DEFAULT_TIMEZONE:
    process.env.NEXT_PUBLIC_DEFAULT_TIMEZONE || "America/Mexico_City",
  NEXT_PUBLIC_INSFORGE_URL:
    process.env.NEXT_PUBLIC_INSFORGE_URL || "https://wallet.argus-ai.dev",
  NEXT_PUBLIC_INSFORGE_ANON_KEY:
    process.env.NEXT_PUBLIC_INSFORGE_ANON_KEY || "",
};

const nextBin = path.join(
  ROOT,
  "node_modules",
  "next",
  "dist",
  "bin",
  "next"
);

console.log("[build:scan] Building Appca Scan PWA in apps/scan...");
const res = spawnSync(process.execPath, [nextBin, "build", SCAN_DIR], {
  cwd: ROOT,
  env: cleanEnv,
  stdio: "inherit",
});

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

console.log("[build:scan] Appca Scan build succeeded (0 private secrets required).");
