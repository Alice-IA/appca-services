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

## Apple Wallet / PassKit y cola exclusiva de actualizaciones automáticas vía APNs

### Restricción arquitectónica documentada de InsForge

Las funciones serverless de InsForge admiten únicamente un endpoint plano (`/functions/<nombre>`) y **no admiten rutas REST anidadas**. El protocolo oficial de Apple PassKit exige 5 endpoints con rutas anidadas bajo `/v1/devices/...` y `/v1/passes/...`.

Para cumplir el protocolo oficial **sin introducir un servidor Express/Fastify aparte**, Appca expone el adaptador en **Next.js App Router**:

- `POST /api/wallet/apple/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}/{serialNumber}`
- `DELETE /api/wallet/apple/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}/{serialNumber}`
- `GET /api/wallet/apple/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}`
- `GET /api/wallet/apple/v1/passes/{passTypeIdentifier}/{serialNumber}`
- `POST /api/wallet/apple/v1/log`

### Credencial verificada para APNs de Apple Wallet (PassKit)

- **Protocolo y credencial**: las notificaciones de actualización de pases (`pass.*`, p. ej. `pass.appca.loyalty`) usan **HTTP/2 con TLS mutuo (mTLS)** autenticándose con el **certificado `.p12` (certificado + llave privada) del mismo Pass Type ID** con el que se firman los `.pkpass` (no llaves `.p8`).
- **Endpoint APNs**: `https://api.push.apple.com:443/3/device/{pushToken}` (PassKit nunca utiliza `api.sandbox.push.apple.com`). En cualquier worker desplegado (`production` o `staging`), el host queda restringido exclusivamente a `https://api.push.apple.com` (puertos `443`/`2197`).
- **Headers y payload vacío**: `apns-topic: <APPLE_WALLET_PASS_TYPE_ID>`, `apns-push-type: background`, `apns-priority: 5`, cuerpo estrictamente vacío `{}` (sin saldo ni PII).
- **Validación X.509**: antes de conectar a APNs, se valida la vigencia del certificado, la correspondencia de la llave privada y la coincidencia exacta del Pass Type ID (`UID`/`CN`) con `APPLE_WALLET_PASS_TYPE_ID`.

### Variables de entorno (solo servidor Dashboard / worker; nunca en Scan ni Landing)

| Variable | Requerida | Descripción |
| :--- | :---: | :--- |
| `APPLE_WALLET_TEAM_ID` | Sí | Team ID de Apple Developer. |
| `APPLE_WALLET_PASS_TYPE_ID` | Sí | Pass Type ID del entorno (p. ej. `pass.appca.loyalty`). |
| `APPLE_WALLET_WEB_SERVICE_URL` | Sí | URL HTTPS base del adaptador PassKit (`https://<host>/api/wallet/apple/v1`). |
| `APPLE_WALLET_SIGNER_CERT_P12_BASE64` | Sí | Certificado `.p12` del Pass Type ID en Base64 (firma `.pkpass` y mTLS APNs por defecto). |
| `APPLE_WALLET_SIGNER_CERT_PASSWORD` | Sí | Contraseña del `.p12` del Pass Type ID. |
| `APPLE_WALLET_WWDR_CERT_PEM_BASE64` | Sí | Certificado intermedio Apple WWDR (G4) en Base64/PEM. |
| `APPLE_WALLET_APNS_ENABLED` | Sí (para push) | Interruptor explícito (`true` / `false`, por defecto `false`). Mantener en `false` hasta verificar el worker y probar en iPhone. |
| `APPLE_WALLET_APNS_ENVIRONMENT` | Recomendada | `production`, `staging` o `test`. |
| `APPLE_WALLET_APNS_HOST` | Opcional | Por defecto `https://api.push.apple.com`. Solo sustituible por loopback en pruebas unitarias (`APPLE_WALLET_APNS_ENVIRONMENT=test` y `NODE_ENV=test`). |
| `APPLE_WALLET_APNS_CERT_P12_BASE64` | Opcional | `.p12` dedicado para APNs mTLS; por defecto reutiliza `APPLE_WALLET_SIGNER_CERT_P12_BASE64`. |
| `APPLE_WALLET_APNS_CERT_PASSWORD` | Opcional | Contraseña del `.p12` dedicado de APNs. |
| `APPLE_WALLET_APNS_CRON_SECRET` | Opcional | Secreto exclusivo para `POST /api/wallet/apple/apns/process` (respaldo a `PULSO_OUTBOX_CRON_SECRET`). |
| `PULSO_OUTBOX_CRON_SECRET` | Sí | Secreto compartido para autenticar `POST /api/outbox/process` (y respaldo para `/api/wallet/apple/apns/process`). |

### Migración aditiva `0016_apple_wallet_push_queue.sql` y worker exclusivo

- **100 % aditiva (rollback seguro)**: `docs/migrations/0016_apple_wallet_push_queue.sql` **no modifica, borra ni reemplaza** `outbox_events` ni ninguna de las RPC existentes (`rpc_claim_outbox_events`, `rpc_complete_outbox_event`, `rpc_fail_outbox_event`, `rpc_requeue_failed_outbox_event`). Un rollback del código del Dashboard no requiere revertir la migración.
- **Encolado en la misma transacción**: el trigger `trg_outbox_enqueue_apple_wallet_push` sobre `outbox_events` (`AFTER INSERT WHEN event_type = 'loyalty.balance.updated'`) inserta en `public.apple_wallet_push_jobs` dentro de la misma transacción que confirma el saldo (`rpc_loyalty_earn`, `rpc_loyalty_redeem`, `rpc_loyalty_adjust`, `rpc_loyalty_reverse`).
- **Worker separado**: `POST https://<dashboard-host>/api/wallet/apple/apns/process` (header `x-pulso-cron-secret`) consume exclusivamente `apple_wallet_push_jobs` mediante las 4 RPC nuevas con `lease_token`:
  - `rpc_claim_apple_wallet_push_jobs`
  - `rpc_renew_apple_wallet_push_lease`
  - `rpc_complete_apple_wallet_push_job`
  - `rpc_fail_apple_wallet_push_job`
- **Aislamiento y reintentos**:
  - Seguimiento por dispositivo (`wallet_device_registrations.last_apns_accepted_version`, monótono) independiente de `wallet_passes.last_synced_version`.
  - Verificación de reserva vigente antes de persistir cambios en `wallet_device_registrations`, re-evaluación ante escrituras condicionales sin filas (rotación de token), respeto estricto al `timestamp` de APNs `410`, y no borrado ante `DeviceTokenNotForTopic` o `410` sin `timestamp` válido.
  - Distinción explícita entre **Encolado → APNs aceptado (`200`) → Wallet descargó el pase (`GET /v1/passes/...`) → Aviso visible (controlado por iOS con `changeMessage` `%@`)**, y entre causas `DISABLED`, `INVALID_CONFIGURATION` y `TRANSIENT`.

---

## Transactional Outbox existente (Google Wallet, campañas y notificaciones)

- Permanece intacto sobre `public.outbox_events` y las RPC originales (`rpc_claim_outbox_events`, `rpc_complete_outbox_event`, `rpc_fail_outbox_event`, `rpc_requeue_failed_outbox_event`) consumido por `POST /api/outbox/process`.
