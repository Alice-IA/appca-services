#!/usr/bin/env node
/**
 * Syncs Stripe Price IDs into `public.billing_prices.stripe_price_id` in PostgreSQL (InsForge).
 * By default ONLY allows Stripe Test Mode keys (`sk_test_...`) to prevent accidental live writes.
 *
 * Usage:
 *   node scripts/sync-stripe-prices.mjs
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const ALLOW_LIVE = process.argv.includes("--allow-live");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const map = {};
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map[k] = v;
  }
  return map;
}

const env = { ...loadEnvFile(path.join(ROOT, ".env.local")), ...process.env };
const baseUrl = env.NEXT_PUBLIC_INSFORGE_URL?.trim()?.replace(/\/+$/, "");
const apiKey = env.INSFORGE_API_KEY?.trim();
const stripeSecret = env.STRIPE_SECRET_KEY?.trim();

if (!baseUrl || !apiKey) {
  console.error("Error: NEXT_PUBLIC_INSFORGE_URL e INSFORGE_API_KEY son obligatorias.");
  process.exit(1);
}

if (stripeSecret?.startsWith("sk_live_") && !ALLOW_LIVE) {
  console.error("Bloqueado por seguridad: STRIPE_SECRET_KEY corresponde a LIVE MODE. Usa --allow-live explícitamente si corresponde.");
  process.exit(1);
}

const MAPPINGS = [
  { productCode: "loyalty", planCode: "ESSENTIAL", interval: "MONTHLY", envVar: "STRIPE_PRICE_ESSENTIAL_MONTHLY" },
  { productCode: "loyalty", planCode: "ESSENTIAL", interval: "YEARLY", envVar: "STRIPE_PRICE_ESSENTIAL_YEARLY" },
  { productCode: "loyalty", planCode: "GROWTH", interval: "MONTHLY", envVar: "STRIPE_PRICE_GROWTH_MONTHLY" },
  { productCode: "loyalty", planCode: "GROWTH", interval: "YEARLY", envVar: "STRIPE_PRICE_GROWTH_YEARLY" },
  { productCode: "loyalty", planCode: "ENTERPRISE", interval: "MONTHLY", envVar: "STRIPE_PRICE_ENTERPRISE_MONTHLY" },
  { productCode: "loyalty", planCode: "ENTERPRISE", interval: "YEARLY", envVar: "STRIPE_PRICE_ENTERPRISE_YEARLY" },
];

async function rawSql(query) {
  const res = await fetch(`${baseUrl}/api/database/advance/rawsql`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      apikey: apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.message || json.error || `HTTP ${res.status}`);
  }
  return json;
}

async function main() {
  let updated = 0;
  for (const item of MAPPINGS) {
    const priceId = env[item.envVar]?.trim();
    if (!priceId) {
      console.warn(`  ○ SKIP ${item.productCode}/${item.planCode}/${item.interval} (${item.envVar} no configurada)`);
      continue;
    }
    if (!/^price_[a-zA-Z0-9_]+$/.test(priceId)) {
      throw new Error(`Formato inválido para ${item.envVar}`);
    }

    const sql = `
      UPDATE public.billing_prices bp
      SET stripe_price_id = '${priceId}', status = 'active', active = true
      FROM public.billing_plans pl
      JOIN public.products pr ON pr.id = pl.product_id
      WHERE bp.plan_id = pl.id
        AND pr.code = '${item.productCode}'
        AND pl.code = '${item.planCode}'
        AND bp.billing_interval = '${item.interval}'::public.billing_interval
      RETURNING pr.code AS product_code, pl.code AS plan_code, bp.billing_interval, bp.stripe_price_id;
    `;
    const result = await rawSql(sql);
    if (result.rows?.length === 1) {
      console.log(`  ✓ SYNCED ${item.productCode}/${item.planCode}/${item.interval}`);
      updated += 1;
    } else {
      console.warn(`  ! NO ROW MATCHED ${item.productCode}/${item.planCode}/${item.interval}`);
    }
  }
  console.log(`\nSincronización completada: ${updated}/${MAPPINGS.length} precios actualizados en public.billing_prices.`);
}

main().catch((err) => {
  console.error("Error sincronizando precios:", err.message);
  process.exit(1);
});
