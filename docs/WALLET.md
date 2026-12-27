# Pulso — Integración Wallet (Google Wallet, Apple Wallet PassKit y Transactional Outbox)

## Principios fundamentales

1. **PostgreSQL (`loyalty_accounts`) es la única fuente de verdad** de saldos y estados. Apple Wallet y Google Wallet solo reflejan proyecciones sincronizadas.
2. **Versionado monótono (`balance_version`)**: toda sincronización valida `incomingBalanceVersion > last_synced_version` para evitar que eventos retrasados o fuera de orden sobrescriban un saldo más reciente.
3. **Aislamiento de fallos**: una falla de red o cuota de Google/Apple **nunca** revierte una operación comercial ni un movimiento del `loyalty_ledger`. El evento permanece en `outbox_events` para reintento con backoff exponencial.
4. **Tokens QR seguros**: el código QR incrustado en el pase contiene exclusivamente el token opaco de 256 bits (`loyalty_card_tokens`); jamás datos personales, saldos ni PINs.

---

## Google Wallet (Implementado)

- **Módulo**: `lib/features/wallet/google-wallet.ts` y `lib/features/wallet/wallet-sync-service.ts`.
- **Autenticación**: Service Account con firma **JWT RS256** (`createSign("RSA-SHA256")`) e intercambio OAuth2 (`https://oauth2.googleapis.com/token`).
- **Capacidades**:
  - Creación/actualización de `LoyaltyClass` por programa (`<issuerId>.pulso_program_<programId>`).
  - Creación/actualización de `LoyaltyObject` por cuenta (`<issuerId>.pulso_account_<accountId>`) con soporte para `VISITS`, `POINTS` y `CASHBACK` (centavos convertidos a `micros` MXN).
  - Generación de enlaces firmados `Add to Google Wallet` (`https://pay.google.com/gp/v/save/<jwt>`).
  - Desactivación de pases (`state: "INACTIVE"`) cuando el programa o cuenta se desactiva.

### Credenciales requeridas (Secrets / `.env.local`)

```env
GOOGLE_WALLET_ISSUER_ID=
GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL=
GOOGLE_WALLET_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

---

## Apple Wallet / PassKit (Base y adaptador listos · Firma pendiente de certificación)

### Restricción arquitectónica documentada de InsForge

Las funciones serverless de InsForge admiten únicamente un endpoint plano (`/functions/<nombre>`) y **no admiten rutas REST anidadas**. El protocolo oficial de Apple PassKit exige 5 endpoints con rutas anidadas bajo `/v1/devices/...` y `/v1/passes/...`.

Para cumplir el protocolo oficial **sin introducir un servidor Express/Fastify aparte**, Pulso expone el adaptador liviano en **Next.js App Router**:

- `POST /api/wallet/apple/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}/{serialNumber}`
- `DELETE /api/wallet/apple/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}/{serialNumber}`
- `GET /api/wallet/apple/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}`
- `GET /api/wallet/apple/v1/passes/{passTypeIdentifier}/{serialNumber}`
- `POST /api/wallet/apple/v1/log`

### Estado actual y pasos al obtener certificado Apple Developer

- Ya están implementados: constructor `pass.json` (`storeCard`), generador `manifest.json` (SHA-1), validación `Authorization: ApplePass <token>` contra `wallet_passes.auth_token_hash`, persistencia en `wallet_device_registrations` y el adaptador completo de rutas.
- **Sin certificados autofirmados**: mientras no se soliciten ni carguen las credenciales de Apple Developer, `signAndPackageApplePass` y `GET .../passes/...` responden `503` indicando qué variables faltan.
- Cuando cuentes con tu cuenta de Apple Developer:
  1. Crea un **Pass Type ID** (`pass.mx.pulso.loyalty`) y descarga el certificado firmado + tu llave privada en `.p12`.
  2. Descarga el certificado **Apple WWDR (G4)** en PEM.
  3. Carga las variables `APPLE_WALLET_TEAM_ID`, `APPLE_WALLET_PASS_TYPE_ID`, `APPLE_WALLET_SIGNER_CERT_P12_BASE64`, `APPLE_WALLET_SIGNER_CERT_PASSWORD`, `APPLE_WALLET_WWDR_CERT_PEM_BASE64` y `APPLE_WALLET_WEB_SERVICE_URL` exclusivamente en Secrets de servidor (nunca en Storage público).
  4. Prueba la descarga `.pkpass` y actualización APNs HTTP/2 en un iPhone físico.

---

## Transactional Outbox (`0010_outbox_worker_rpcs.sql`)

- `rpc_claim_outbox_events`: reclama lotes con `FOR UPDATE SKIP LOCKED` y recupera eventos cuyo `locked_until` expiró.
- `rpc_complete_outbox_event` / `rpc_fail_outbox_event`: backoff exponencial (`30s` → `3600s`) hasta `max_attempts` (8 por defecto), marcando como `FAILED` (dead-letter) sin pérdida de historial.
- `rpc_requeue_failed_outbox_event`: reprocesamiento administrativo autorizado para `OWNER`/`ADMIN` con entrada en `audit_logs`.
- Programación recomendada: `insforge/schedules/outbox-cron.sql` (cada 1 minuto vía `pg_cron`).
