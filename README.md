# Appca Services

Dashboard administrativo, Appca Scan (PWA móvil de caja) y rutas API de servidor para **Appca Loyalty**. InsForge se administra externamente en su VPS y no se almacena en este repositorio.

## Despliegues en Dockploy

| Servicio | Dominio | Dockerfile | Puerto interno | Healthcheck |
| --- | --- | --- | --- | --- |
| Appca Dashboard | `https://dashboard.appca.app` | `docker/dashboard.Dockerfile` | `3000` | `GET /api/health` |
| Appca Scan | `https://scan.appca.app` | `docker/scan.Dockerfile` | `3001` | `GET /api/health` |

## CORS e integración Dashboard ↔ Scan

- **Appca Scan** consume las rutas API del Dashboard usando la variable pública `NEXT_PUBLIC_DASHBOARD_API_URL=https://dashboard.appca.app`.
- El **Dashboard** expone CORS explícito (`proxy.ts` + `lib/http/scan-cors.ts`) únicamente para los endpoints de Scan (`/api/health`, `/api/scan/branch/*`, `/api/employees/pin-auth`, `/api/employees/session-revoke`, `/api/loyalty/scan`, `/api/loyalty/earn`, `/api/loyalty/redeem`, `/api/coupons/validate`, `/api/coupons/redeem`).
- Los orígenes permitidos por defecto incluyen `https://scan.appca.app` y pueden extenderse con `SCAN_ALLOWED_ORIGINS` (o `NEXT_PUBLIC_SCAN_URL`).
- El enlace de sucursal (`https://scan.appca.app/branch/<slug>`) solo identifica el contexto visual de la sucursal; toda operación requiere autorización del dispositivo + autenticación por PIN del empleado validada en servidor.

## Comandos locales

```bash
npm ci
npm run typecheck
npm run lint
npm run build           # Dashboard (Next.js server)
npm run build:scan      # Appca Scan (apps/scan)
npm test
```

Inyecta las variables privadas únicamente mediante Dockploy (ver `.env.example`). Nunca subas `.env.local` ni certificados `.p12`/`.pem`.
