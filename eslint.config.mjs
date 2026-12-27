import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "apps/**/.next/**",
    "apps/**/out/**",
    "next-env.d.ts",
    "apps/**/next-env.d.ts",
    "insforge/functions/**",
  ]),
]);

export default eslintConfig;
