# Pulso — Arquitectura y Políticas de Seguridad

## 1. Aislamiento Multi-Tenant en Capas

Pulso implementa defensa en profundidad para que ningún usuario, operador o cliente de un negocio pueda leer ni modificar información de otro negocio:

1. **Integridad estructural en PostgreSQL**: todas las tablas dependientes del negocio emplean **claves foráneas compuestas `(business_id, id)`** (`branches`, `employees`, `customers`, `loyalty_programs`, `loyalty_accounts`, `rewards`, `commercial_operations`, etc.). Es estructuralmente imposible vincular un empleado, sucursal o cuenta de un tenant con otro.
2. **Row Level Security forzado (`ENABLE` + `FORCE ROW LEVEL SECURITY`)**: habilitado en las **28 tablas** del esquema (`0006_security_rls_and_storage.sql`).
3. **Verificación explícita en servidor y RPCs**: todas las APIs y Edge Functions resuelven la identidad desde el JWT verificado de InsForge Auth o desde `operator_sessions`, y validan `business_memberships` (`status = 'ACTIVE'`) y rol directamente en PostgreSQL antes de actuar. Nunca se confía en `business_id`, `branch_id`, `employee_id` ni `role` enviados por el frontend.

---

## 2. Matriz de Permisos por Rol

| Capacidad | `OWNER` | `ADMIN` | `EMPLOYEE` | Cliente final (público) |
| :--- | :---: | :---: | :---: | :---: |
| Gestionar miembros y roles del negocio | Sí | No | No | No |
| Editar configuración, sucursales y programas | Sí | Sí | No | No |
| Crear/rotar PIN de empleados y revocar sesiones | Sí | Sí | No | No |
| Escanear tarjetas, acreditar y canjear en sucursal asignada | Sí | Sí | Sí (sucursal asignada) | No |
| Revertir operaciones / Ajustes manuales de saldo | Sí | Sí | No | No |
| Consultar módulo **Informes** (`get_report_*`) | Sí | Sí | **No** | No |
| Crear y despachar campañas de recuperación | Sí | Sí | No | No |
| Modificar `loyalty_accounts.balance`, `loyalty_ledger` o `audit_logs` directamente | **No** (solo RPCs) | **No** (solo RPCs) | **No** (solo RPCs) | **No** |

---

## 3. Tablas Estrictamente Privadas (Sin Políticas Cliente)

Las siguientes tablas tienen RLS forzado y **cero políticas de acceso cliente**, por lo que ningún rol `anon` ni `authenticated` puede consultarlas directamente vía PostgREST:

- `employee_credentials` (hashes y sales de PIN)
- `operator_sessions` (hashes de tokens de sesión de caja)
- `pin_auth_attempts` (registro de intentos de PIN e IP hasheada)
- `wallet_device_registrations` (push tokens de dispositivos Apple Wallet)
- `outbox_events` (cola asíncrona interna)

---

## 4. Seguridad de PIN y Sesiones de Operador

- **Sin texto plano**: los PIN nunca se guardan en claro ni se muestran nuevamente tras su generación (`oneTimePin` de un solo uso).
- **Hashing**: **PBKDF2-SHA256** con `120 000` iteraciones, salt aleatorio criptográfico de 16 bytes y comparación en tiempo constante (`timingSafeEqual` en Node / comparación XOR constante en Deno WebCrypto).
- **Protección contra fuerza bruta**: 5 intentos fallidos consecutivos bloquean al operador durante **15 minutos** (`locked_until`), registrando cada intento en `pin_auth_attempts`.
- **Autorización por dispositivo**: un PIN por sí solo nunca concede acceso global al backend. Solo puede emitir una sesión de operador dentro de una terminal/sucursal previamente autorizada por un `OWNER`/`ADMIN`.
- **Revocación instantánea**: restablecer el PIN incrementa `credential_version` y revoca inmediatamente todas las `operator_sessions` activas del empleado.

---

## 5. Seguridad de Códigos QR y Funciones `SECURITY DEFINER`

- **Tokens QR (`loyalty_card_tokens`)**: se generan con 32 bytes aleatorios (`base64url`) y en la base de datos solo se persiste su `SHA-256` (`token_hash`). El QR nunca contiene nombre, correo, teléfono, saldo ni PIN; funciona únicamente como identificador de cuenta revocable.
- **Hardening de funciones `SECURITY DEFINER`**:
  - Todas fijan explícitamente `SET search_path = public, pg_temp`.
  - Todas ejecutan `REVOKE ALL ON FUNCTION ... FROM PUBLIC`.
  - Las RPCs de mutación de saldos (`rpc_loyalty_earn`, `rpc_loyalty_redeem`, `rpc_loyalty_reverse`, `rpc_loyalty_adjust`) y `rpc_verify_operator_session` / `rpc_claim_outbox_events` no tienen `GRANT` para `authenticated` ni `anon` (solo `service_role` / backend privilegiado).

---

## 6. Storage, Secretos y Logging Sanitizado

- **Separación de clientes SDK**: `lib/insforge/admin-client.ts` verifica `typeof window !== "undefined"` en tiempo de ejecución y no se re-exporta desde `lib/insforge/index.ts`.
- **Storage**: bucket público `public-brand-assets` restringido por prefijo `businesses/<business_id>/<purpose>/<uuid>.<ext>`, lista blanca MIME (`image/png`, `image/jpeg`, `image/webp`) y límite de 2 MB. Ningún secreto, `.p12`, clave privada ni `RESEND_API_KEY` se almacena en Storage.
- **Logging (`lib/observability/logger.ts`)**: `sanitizeLogMetadata` redacta recursivamente cualquier propiedad que contenga `pin`, `password`, `secret`, `token`, `apiKey`, `privateKey`, `authorization`, `cookie`, `pushToken`, `cert` o `p12` antes de emitir logs JSON con `correlationId`.

---

## 7. Rotación de Credenciales y Secretos

1. **`INSFORGE_API_KEY`**: rotar desde el panel de InsForge, actualizar en variables de servidor (Vercel/InsForge Secrets) y redesplegar sin exponer nunca como `NEXT_PUBLIC_*`.
2. **`PULSO_OPERATOR_SESSION_SECRET` / `PULSO_OUTBOX_CRON_SECRET`**: generar 32+ bytes aleatorios (`openssl rand -hex 32`), actualizar en servidor y en el job `pg_cron`.
3. **`RESEND_API_KEY`**: revocar clave anterior en Resend después de validar entregas con la nueva clave.
4. **Google Wallet Service Account**: crear nueva llave JSON en Google Cloud IAM, actualizar `GOOGLE_WALLET_PRIVATE_KEY`, verificar `POST /api/wallet/issue` y eliminar la llave anterior.
5. **Certificados Apple Wallet (`.p12` / WWDR)**: renovar al menos 30 días antes del vencimiento anual en Apple Developer Portal, actualizar Secrets y validar descarga `.pkpass` en dispositivo iOS.


---

## Controles de Seguridad SaaS (Facturación, Cupones y Storage)

1. **Webhooks de Stripe**: verificación HMAC-SHA256 sobre `request.text()` con `crypto.timingSafeEqual`, tolerancia de 300 s, deduplicación por `stripe_event_id` y protección fuera de orden por `last_stripe_event_created_at`. `billing_webhook_events` no tiene políticas RLS de cliente.
2. **Autoridad de precios y clientes Stripe**: el servidor resuelve `stripe_price_id` desde variables de entorno privadas y `stripe_customer_id` desde `billing_customers` según el `business_id` validado. El Portal de Facturación exige rol `OWNER`.
3. **Entitlements en Backend**: límites de sucursales (`branches.max`), acceso a Cashback (`programs.cashback`), publicación de tarjetas, cupones (`coupons.enabled`) y cuota mensual de campañas (`campaigns.manual_monthly_limit`) se aplican en servicios y RPCs de PostgreSQL, nunca solo en UI.
4. **Concurrencia de cupones y privacidad QR**: los tokens de cupón solo se almacenan como hash SHA-256 (`coupons.token_hash`), no contienen PII y el canje se serializa con `SELECT ... FOR UPDATE` + `idempotency_key`.
5. **Redacción en producción**: `GET /api/system/status` y `ServiceUnavailableView` omiten nombres de variables de entorno y detalles internos cuando `NODE_ENV=production`.
