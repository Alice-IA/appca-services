# Pulso — Guía de Despliegue, Entorno de Pruebas (MVP) y Operación

Esta guía cubre tanto el **entorno actual de pruebas/validación MVP** (sin dominio personalizado, Resend en modo sandbox, Google Wallet y Apple PassKit en preparación) como los pasos exactos para pasar a **producción**.

---

## 1. Variables de Entorno

Copia `.env.example` a `.env.local` (o configúralas en Secrets de tu proveedor de despliegue e InsForge).

| Variable | Alcance | Requerida en MVP | Descripción |
| :--- | :--- | :---: | :--- |
| `NEXT_PUBLIC_APP_URL` | Público | Sí | URL del frontend (ej. `http://localhost:3000` en local o URL de staging). |
| `NEXT_PUBLIC_DEFAULT_TIMEZONE` | Público | Sí | `America/Mexico_City`. |
| `NEXT_PUBLIC_DEFAULT_CURRENCY` | Público | Sí | `MXN`. |
| `NEXT_PUBLIC_INSFORGE_URL` | Público | Sí (backend real) | URL base del proyecto InsForge (`https://<app>.region.insforge.app`). |
| `NEXT_PUBLIC_INSFORGE_ANON_KEY` | Público | Sí (backend real) | Anon key pública de InsForge (sujeta a RLS). |
| `INSFORGE_API_KEY` | **Solo servidor** | Sí (backend real) | Admin API key de InsForge. Nunca prefijar con `NEXT_PUBLIC_`. |
| `PULSO_OPERATOR_SESSION_SECRET` | **Solo servidor** | Recomendada | Secreto aleatorio ≥ 32 bytes para firma de sesiones de caja. |
| `PULSO_OUTBOX_CRON_SECRET` | **Solo servidor** | Sí (Outbox) | Secreto compartido entre `pg_cron` y `process-outbox`. |
| `RESEND_API_KEY` | **Solo servidor** | Sí (Emails) | API Key de Resend (ya configurada en tu entorno de pruebas). |
| `RESEND_FROM_EMAIL` | **Solo servidor** | Opcional en pruebas | En pruebas sin dominio usa `Pulso <onboarding@resend.dev>` (predeterminado). En producción: dominio verificado DNS (SPF/DKIM/DMARC). |
| `GOOGLE_WALLET_ISSUER_ID` | **Solo servidor** | Al activar Google Wallet | Issuer ID de Google Pay & Wallet Console. |
| `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL` | **Solo servidor** | Al activar Google Wallet | Correo del Service Account en Google Cloud IAM. |
| `GOOGLE_WALLET_PRIVATE_KEY` | **Solo servidor** | Al activar Google Wallet | Llave privada PEM con saltos escapados `\n`. |
| `APPLE_WALLET_*` (6 variables) | **Solo servidor** | Al tramitar cert Apple | Team ID, Pass Type ID, `.p12` Base64, password, WWDR PEM Base64 y `webServiceURL`. |

---

## 2. Secuencia de Provisionamiento en InsForge

### Paso 1 — Aplicar migraciones SQL en orden estricto

Ejecuta las **10 migraciones versionadas** en `insforge/migrations/` en orden numérico (`0001` → `0010`):

1. `0001_extensions_and_enums.sql`
2. `0002_identity_and_multitenancy.sql`
3. `0003_customers_and_programs.sql`
4. `0004_accounts_operations_ledger.sql`
5. `0005_wallet_outbox_notifications_audit.sql`
6. `0006_security_rls_and_storage.sql`
7. `0007_identity_onboarding_rpcs.sql`
8. `0008_loyalty_engine_rpcs.sql`
9. `0009_reports_engine_rpcs.sql`
10. `0010_outbox_worker_rpcs.sql`

> **Regla de seguridad**: nunca ejecutes migraciones destructivas ni `insforge/seeds/dev_seed_8_weeks.sql` en producción. El archivo de seed exige explícitamente `SET LOCAL pulso.allow_dev_seed = 'true';`.

### Paso 2 — Crear buckets de InsForge Storage

Provisiona ambos buckets siguiendo `insforge/policies/storage.sql`:

- `public-brand-assets`: lectura pública, MIME `image/png`, `image/jpeg`, `image/webp`, máximo 2 MB, escritura solo `OWNER`/`ADMIN` bajo `businesses/<business_id>/...`.
- `private-business-files`: privado (URLs firmadas), máximo 10 MB.

### Paso 3 — Desplegar Edge Functions y Cron Outbox

Despliega cada función plana ubicada en `insforge/functions/` (cargando las variables en InsForge Secrets):
`business-onboarding`, `employee-pin-auth`, `employee-session-revoke`, `loyalty-scan`, `loyalty-earn`, `loyalty-redeem`, `reports-overview`, `process-outbox`, `campaigns-dispatch`.

Luego registra la tarea periódica de `insforge/schedules/outbox-cron.sql` (cada 1 minuto vía `pg_cron` o InsForge Cron Jobs) apuntando a `process-outbox` o `/api/outbox/process` con header `X-Pulso-Cron-Secret`.

---

## 3. Notas específicas del Entorno de Pruebas (MVP Actual)

- **Resend sin dominio propio**: mientras no tengas dominio personalizado, `RESEND_FROM_EMAIL` usa `Pulso <onboarding@resend.dev>`. Recuerda que en el modo sandbox de Resend solo se entregan correos a la dirección registrada como dueña de la cuenta Resend. Al comprar tu dominio, verifica los registros SPF/DKIM en Resend y actualiza `RESEND_FROM_EMAIL`.
- **Google Wallet en pruebas**: el `reviewStatus` de `LoyaltyClass` está configurado en `UNDER_REVIEW`, permitiendo añadir pases a usuarios de prueba registrados en tu Google Wallet Console antes de pasar a publicación pública.
- **Apple Wallet antes de certificación**: el adaptador PassKit (`/api/wallet/apple/v1/[...passkit]`) y el generador `pass.json`/`manifest.json` ya están listos, pero bloquean la firma `.pkpass` con `503` mientras no cargues certificados válidos de Apple Developer (sin certificados autofirmados).

---

## 4. Comandos de Validación Local y CI

```bash
npm test         # Suite completa Vitest (unit, integration, security, E2E)
npm run typecheck # Verificación estricta TypeScript (tsc --noEmit)
npm run lint      # ESLint (Next.js Core Web Vitals + TypeScript)
npm run build     # Compilación de producción Next.js 16 (Turbopack)
```

---

## 5. Backups, Restauración y Recuperación ante Fallos

1. **Backups PostgreSQL**: verificar backups automáticos diarios (PITR / snapshots) en el panel de InsForge antes de lanzar a producción; realizar al menos un simulacro trimestral de restauración en un proyecto clonado.
2. **Eventos Outbox fallidos (Dead-Letter)**:
   - Consultar eventos con `status = 'FAILED'` en `outbox_events` filtrados por `business_id` y revisar `last_error`.
   - Una vez resuelta la causa (ej. credencial vencida o caída temporal de Resend/Google), reprocesar mediante `public.rpc_requeue_failed_outbox_event(business_id, event_id)` (solo `OWNER`/`ADMIN`, auditado automáticamente).
3. **Incidencias en caja**:
   - Ante un PIN comprometido, ejecutar `POST /api/employees/pin-reset` (revoca al instante todas las sesiones activas).
   - Ante una compra mal registrada, usar `POST /api/loyalty/reverse` (conserva historial inmutable y genera movimiento compensatorio).


---

## Guía Rápida de Activación Completa (InsForge + Stripe + Resend + Wallet)

1. **Configurar variables**: copia `.env.example` a `.env.local` y completa las credenciales reales de tu proyecto InsForge, Stripe (Test Mode) y Resend (`RESEND_API_KEY`).
2. **Verificar entorno antes de desplegar**:
   ```bash
   npm run verify:env
   ```
3. **Aplicar las 13 migraciones SQL en orden** (`0001` hasta `0013`) en PostgreSQL de InsForge + políticas de Storage (`insforge/policies/storage.sql`) + cron Outbox (`insforge/schedules/outbox-cron.sql`).
4. **Desplegar las 12 Edge Functions** de `insforge/functions/` (incluyendo `billing-create-checkout`, `billing-create-portal-session` y `stripe-webhook`) y cargar los Secrets privados en InsForge.
5. **Conectar Webhook de Stripe** apuntando a `https://<tu-dominio>/api/billing/webhook` (o la Edge Function `stripe-webhook`) y verificar con una tarjeta de prueba de Stripe Test Mode.
6. **Validar build y pruebas locales**:
   ```bash
   npm test
   npm run typecheck
   npm run lint
   npm run build
   ```
