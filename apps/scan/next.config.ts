import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.resolve(__dirname, "../..");

/**
 * Dedicated Next.js configuration for Appca Scan (Dockploy — `https://scan.appca.app`).
 * Contains ONLY the mobile employee scanner PWA (zero Stripe, Wallet, Resend, or admin secrets).
 */
const nextConfig: NextConfig = {
  ...(process.env.NEXT_OUTPUT_STANDALONE === "1"
    ? { output: "standalone" as const }
    : {}),
  turbopack: {
    root: repoRoot,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
