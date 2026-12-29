# Appca — Arquitectura de Despliegue Separado

Este repositorio compila y despliega **tres experiencias independientes** para **Appca** (*Aplicaciones para Comercio y Administración*, producto MVP: **Appca Loyalty**), manteniendo InsForge como backend único de persistencia, autenticación y funciones.

| Experiencia | Dominio | Plataforma | Runtime | Comando de build | Salida / Dockerfile |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Appca Landing** | `https://appca.app` | Cloudflare Pages | Sitio estático (`output: "export"`) | `npm run build:landing` | `apps/landing/out` |
| **Appca Dashboard** | `https://dashboard.appca.app` | Dockploy | Node.js / Next.js Server + `app/api` | `npm run build:dashboard` | `docker/dashboard.Dockerfile` |
| **Appca Scan** | `https://scan.appca.app` | Dockploy | Node.js / Next.js Mobile PWA | `npm run build:scan` | `docker/scan.Dockerfile` |

---

## 1. Mapa de archivos por experiencia

### A. Landing estática (`apps/landing/`)
- `apps/landing/next.config.ts` — configuración aislada con `output: "export"`, `images: { unoptimized: true }`, `trailingSlash: true`.
- `apps/landing/app/` — únicamente las 5 rutas de marketing:
  - `/` (`page.tsx`)
  - `/beneficios` (`beneficios/page.tsx`)
  - `/como-funciona` (`como-funciona/page.tsx`)
  - `/precios` (`precios/page.tsx`)
  - `/faq` (`faq/page.tsx`)
- Componentes compartidos usados por la landing: `components/appca-wordmark.tsx`, `components/site-header.tsx`, `components/pulso-hero.tsx`, `components/how-it-works-section.tsx`, `components/benefits-section.tsx`, `components/pricing-section.tsx`, `components/faq-section.tsx`, `components/card-designer.tsx`, `components/locale-provider.tsx`, `lib/translations.ts`, `lib/config/public-urls.ts`.
- **No incluye** `app/api`, `/dashboard`, `/login`, InsForge ni secretos.

### B. Dashboard + Backend API (raíz del repositorio)
- `next.config.ts` — servidor Next.js completo (activa `output: "standalone"` solo cuando `NEXT_OUTPUT_STANDALONE=1` en Docker).
- `proxy.ts` — refresco de sesión InsForge SSR + CORS explícito únicamente para los endpoints de Appca Scan.
- `app/dashboard/**`, `app/login/**`, `app/enroll/[slug]/**`, `app/coupon/[token]/**`.
- `app/api/**` — todas las rutas API permanecen en el servidor del Dashboard:
  - `/api/health` (healthcheck Dockploy)
  - `/api/auth/*` (login, signup, logout, me, refresh, oauth)
  - `/api/billing/*` (checkout, portal, change-plan, webhook, overview, reconcile, downgrade-selection, entitlements, invoices, plans, products, subscriptions)
  - `/api/businesses/*`, `/api/branches/*`, `/api/customers/*`, `/api/dashboard/bootstrap`
  - `/api/employees/*` (incluyendo `pin-auth` y `session-revoke` usados por Scan)
  - `/api/loyalty/*` (incluyendo `scan`, `earn`, `redeem` usados por Scan)
  - `/api/coupons/*` (incluyendo `validate` y `redeem` usados por Scan)
  - `/api/scan/branch/[slug]` (contexto público de solo lectura de la sucursal para Scan)
  - `/api/campaigns/*`, `/api/notifications/*`, `/api/operations`, `/api/outbox/process`, `/api/reports/overview`, `/api/storage/brand-asset`, `/api/system/status`, `/api/wallet/*`.

### C. Appca Scan (`apps/scan/` + `components/scan/`)
- `apps/scan/next.config.ts` — app Next.js independiente enfocada en móvil/PWA.
- `apps/scan/public/manifest.webmanifest` y `apps/scan/public/icon.svg` — soporte PWA instalable.
- `apps/scan/app/page.tsx` — pantalla de entrada por identificador o enlace de sucursal.
- `apps/scan/app/branch/[slug]/page.tsx` y `apps/scan/app/[slug]/page.tsx` — portal móvil de caja por sucursal (`https://scan.appca.app/branch/<slug>` o `https://scan.appca.app/<slug>`).
- `apps/scan/app/api/health/route.ts` — healthcheck ligero para Dockploy (sin secretos ni DB).
- `components/scan/scan-portal.tsx` — flujo móvil completo:
  1. Resuelve contexto visual de sucursal (`GET /api/scan/branch/[slug]`) — el enlace **nunca** autoriza operaciones por sí solo.
  2. Autorización del dispositivo por propietario/administrador vía InsForge Auth (`Authorization: Bearer <accessToken>`).
  3. Inicio de turno del empleado mediante usuario + PIN (`POST /api/employees/pin-auth`), validando sucursal activa y habilitada en servidor.
  4. Escaneo QR con cámara (`getUserMedia` + `BarcodeDetector` con respaldo manual), acreditación (`POST /api/loyalty/earn`), canje (`POST /api/loyalty/redeem`), validación/canje de cupones (`POST /api/coupons/validate`, `POST /api/coupons/redeem`) y revocación de sesión (`POST /api/employees/session-revoke`).

---

## 2. Configuración por plataforma

### Cloudflare Pages — Appca Landing (`https://appca.app`)
- **Framework preset**: None (Custom build)
- **Build command**: `npm ci && npm run build:landing`
- **Build output directory**: `apps/landing/out`
- **Variables de entorno (solo nombres, públicas)**:
  - `NEXT_PUBLIC_APP_URL` (`https://appca.app`)
  - `NEXT_PUBLIC_DASHBOARD_URL` (`https://dashboard.appca.app`)
  - `NEXT_PUBLIC_DEFAULT_CURRENCY` (`MXN`)
  - `NEXT_PUBLIC_DEFAULT_TIMEZONE` (`America/Mexico_City`)
- *No requiere* `NEXT_PUBLIC_INSFORGE_URL`, `NEXT_PUBLIC_INSFORGE_ANON_KEY` ni ninguna variable privada.

### Dockploy — Appca Dashboard (`https://dashboard.appca.app`)
- **Nombre del servicio**: `Appca Dashboard`
- **Dockerfile**: `docker/dashboard.Dockerfile`
- **Contexto de build**: raíz del repositorio (`.`)
- **Puerto interno**: `3000`
- **Healthcheck**: `GET /api/health`
- **Variables públicas (build + runtime)**:
  - `NEXT_PUBLIC_APP_URL` (`https://dashboard.appca.app`)
  - `NEXT_PUBLIC_SCAN_URL` (`https://scan.appca.app`)
  - `NEXT_PUBLIC_DEFAULT_CURRENCY` (`MXN`)
  - `NEXT_PUBLIC_DEFAULT_TIMEZONE` (`America/Mexico_City`)
  - `NEXT_PUBLIC_INSFORGE_URL`
  - `NEXT_PUBLIC_INSFORGE_ANON_KEY`
- **Variables privadas (solo runtime en Dockploy)**:
  - `SCAN_ALLOWED_ORIGINS` (opcional; por defecto incluye `https://scan.appca.app`)
  - `INSFORGE_API_KEY`
  - `PULSO_OPERATOR_SESSION_SECRET`
  - `PULSO_OUTBOX_CRON_SECRET`
  - `PULSO_BILLING_RECONCILE_SECRET` (si aplica)
  - `STRIPE_SECRET_KEY`
  - `STRIPE_WEBHOOK_SECRET`
  - `STRIPE_PORTAL_CONFIGURATION_ID` (opcional)
  - `STRIPE_PRICE_ESSENTIAL_MONTHLY`
  - `STRIPE_PRICE_ESSENTIAL_YEARLY`
  - `STRIPE_PRICE_GROWTH_MONTHLY`
  - `STRIPE_PRICE_GROWTH_YEARLY`
  - `STRIPE_PRICE_ENTERPRISE_MONTHLY`
  - `STRIPE_PRICE_ENTERPRISE_YEARLY`
  - `RESEND_API_KEY`
  - `RESEND_FROM_EMAIL`
  - `APPLE_WALLET_PASS_TYPE_ID`
  - `APPLE_WALLET_SIGNER_CERT_P12_BASE64`
  - `APPLE_WALLET_SIGNER_CERT_PASSWORD`
  - `APPLE_WALLET_TEAM_ID`
  - `APPLE_WALLET_WEB_SERVICE_URL`
  - `APPLE_WALLET_WWDR_CERT_PEM_BASE64`
  - `APPLE_WALLET_APNS_ENABLED` (`false` por defecto; activar solo tras verificar el worker y probar en iPhone)
  - `APPLE_WALLET_APNS_ENVIRONMENT` (`production` | `staging` | `test`)
  - `APPLE_WALLET_APNS_HOST` (opcional; en workers desplegados restringido a `https://api.push.apple.com`)
  - `APPLE_WALLET_APNS_CERT_P12_BASE64` (opcional; respaldo al `.p12` de firma)
  - `APPLE_WALLET_APNS_CERT_PASSWORD` (opcional; respaldo a la contraseña de firma)
  - `APPLE_WALLET_APNS_CRON_SECRET` (opcional; respaldo a `PULSO_OUTBOX_CRON_SECRET`)
  - `GOOGLE_WALLET_ISSUER_ID`
  - `GOOGLE_WALLET_PRIVATE_KEY`
  - `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL`
- **Workers programados (Dockploy Schedule / Cron HTTP)**:
  - Cola general Outbox (Google Wallet, campañas, notificaciones): `POST https://<dashboard-host>/api/outbox/process` con header `x-pulso-cron-secret`.
  - Cola exclusiva Apple Wallet APNs: `POST https://<dashboard-host>/api/wallet/apple/apns/process` con header `x-pulso-cron-secret` (consumiendo `apple_wallet_push_jobs` tras aplicar `docs/migrations/0016_apple_wallet_push_queue.sql`).

### Dockploy — Appca Scan (`https://scan.appca.app`)
- **Nombre del servicio**: `Appca Scan`
- **Dockerfile**: `docker/scan.Dockerfile`
- **Contexto de build**: raíz del repositorio (`.`)
- **Puerto interno**: `3001`
- **Healthcheck**: `GET /api/health`
- **Variables públicas (build + runtime, sin secretos)**:
  - `NEXT_PUBLIC_APP_URL` (`https://scan.appca.app`)
  - `NEXT_PUBLIC_DASHBOARD_API_URL` (`https://dashboard.appca.app`)
  - `NEXT_PUBLIC_DEFAULT_CURRENCY` (`MXN`)
  - `NEXT_PUBLIC_DEFAULT_TIMEZONE` (`America/Mexico_City`)
  - `NEXT_PUBLIC_INSFORGE_URL`
  - `NEXT_PUBLIC_INSFORGE_ANON_KEY`
- **Prohibido inyectar en Appca Scan**: `INSFORGE_API_KEY`, `STRIPE_*`, `RESEND_*`, `APPLE_WALLET_*`, `GOOGLE_WALLET_*`, `PULSO_*_SECRET`.

---

## 3. Política de CORS y seguridad entre `scan.appca.app` y `dashboard.appca.app`

- `proxy.ts` + `lib/http/scan-cors.ts` habilitan CORS **únicamente** para orígenes explícitos (`https://scan.appca.app` y `SCAN_ALLOWED_ORIGINS`) y **exclusivamente** en los endpoints de Scan:
  - `/api/health`
  - `/api/scan/branch/*`
  - `/api/employees/pin-auth`
  - `/api/employees/session-revoke`
  - `/api/loyalty/scan`
  - `/api/loyalty/earn`
  - `/api/loyalty/redeem`
  - `/api/coupons/validate`
  - `/api/coupons/redeem`
- Ninguna ruta administrativa, de facturación o Stripe expone encabezados CORS.
- No se depende de cookies cross-site: `pin-auth` valida `Authorization: Bearer <accessToken>` de InsForge y emite el token opaco `X-Pulso-Operator-Token` ligado en base de datos a `(business_id, branch_id, employee_id)`.
