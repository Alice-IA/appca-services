# Pulso — Documentación de APIs, Edge Functions y RPCs

## Convenciones generales

### Formato de respuesta estándar

Todas las rutas HTTP de Pulso devuelven JSON con `x-correlation-id` en headers y el siguiente sobre tipado:

```json
// Éxito
{
  "ok": true,
  "data": { "...": "..." },
  "correlationId": "uuid-v4"
}

// Error
{
  "ok": false,
  "error": {
    "code": "VALIDATION_ERROR | UNAUTHORIZED | FORBIDDEN | NOT_FOUND | CONFLICT | IDEMPOTENCY_CONFLICT | RATE_LIMITED | CONFIGURATION_ERROR | EXTERNAL_PROVIDER_ERROR | DATABASE_ERROR | INTERNAL_ERROR",
    "message": "Descripción clara del error",
    "details": {}
  },
  "correlationId": "uuid-v4"
}
```

### Mecanismos de autenticación

| Mecanismo | Header / Cookie | Uso |
| :--- | :--- | :--- |
| **InsForge Auth SSR** | Cookies HTTP-only (`insforge_access_token`) o `Authorization: Bearer <jwt>` | Propietarios (`OWNER`), administradores (`ADMIN`) y empleados con cuenta. |
| **Sesión de operador (PIN)** | `X-Pulso-Operator-Token: <raw_token>` | Escáner de caja autorizado en una sucursal específica. El backend resuelve `business_id`, `branch_id` y `employee_id` desde PostgreSQL; jamás confía en IDs enviados en el body. |
| **Cron interno Outbox** | `X-Pulso-Cron-Secret: <PULSO_OUTBOX_CRON_SECRET>` | Ejecución periódica del worker `process-outbox`. |
| **Apple PassKit** | `Authorization: ApplePass <auth_token>` | Endpoints oficiales de protocolo Apple Wallet PassKit v1. |
| **Público con rate-limit** | Sin auth (limitado por IP) | Inscripción de clientes finales vía `enrollmentSlug`. |

---

## 1. Autenticación (`/api/auth/*`)

| Método y Ruta | Auth | Descripción |
| :--- | :--- | :--- |
| `POST /api/auth/signup` | Público | Registra cuenta en InsForge Auth (`email`, `password` mín. 8 chars, `fullName`, `phone?`). |
| `POST /api/auth/login` | Público | Inicia sesión con correo/contraseña y establece cookies SSR de InsForge. |
| `POST /api/auth/logout` | Cookie/JWT | Cierra sesión y limpia cookies de autenticación. |
| `POST /api/auth/refresh` | Cookie | Rota el token de acceso usando `createRefreshAuthRouter` de `@insforge/sdk/ssr`. |
| `GET /api/auth/me` | Cookie/JWT | Devuelve `{ user, businesses }` con las membresías activas del usuario. |

---

## 2. Negocios, Sucursales y Empleados

| Método y Ruta | Auth / Rol | Entrada clave | Efecto / RPC |
| :--- | :--- | :--- | :--- |
| `POST /api/businesses/onboarding` | JWT | `{ name, industry?, phone?, currency, timezone, defaultBranch: { name, address } }` | Invoca `rpc_business_onboarding`: crea atómicamente `profiles`, `businesses`, membresía `OWNER`, primera sucursal y `audit_logs`. |
| `PATCH /api/businesses/settings` | `OWNER` / `ADMIN` | `{ businessId, name?, timezone?, settings?: { inactivity_days?, points_near_reward_pct?, operator_session_ttl_hours? } }` | Actualiza configuración del negocio y registra auditoría. |
| `GET /api/dashboard/bootstrap` | JWT | `?businessId=<uuid>` | Carga negocios, sucursales, programas, empleados, clientes y operaciones recientes. Indica `configured: false` si faltan variables InsForge. |
| `GET/POST/DELETE /api/branches` | `OWNER` / `ADMIN` (GET: miembros) | `businessId`, `name`, `address`, `branchId` | Lista, crea o archiva lógicamente (`status = 'ARCHIVED'`) sucursales del negocio. |
| `POST /api/employees` | `OWNER` / `ADMIN` | `{ businessId, fullName, username?, email?, branchIds[], generatePin }` | Crea empleado, asigna sucursales, almacena **PBKDF2-SHA256** en `employee_credentials` y devuelve `oneTimePin` **una sola vez**. |
| `POST /api/employees/pin-auth` | JWT (`OWNER`/`ADMIN` del dispositivo) | `{ businessId, branchId, identifier, pin, deviceLabel }` | Valida asignación de sucursal, bloqueo por fuerza bruta (5 fallos → 15 min) y hash PIN; emite `sessionToken` opaco con vigencia configurable (12 h). |
| `POST /api/employees/pin-reset` | `OWNER` / `ADMIN` | `{ businessId, employeeId }` | Rota hash, incrementa `credential_version`, revoca inmediatamente sesiones activas y devuelve nuevo `oneTimePin`. |
| `POST /api/employees/session-revoke` | `OWNER` / `ADMIN` | `{ businessId, sessionId }` | Invoca `rpc_revoke_operator_session`. |

---

## 3. Motor de Fidelización (`/api/loyalty/*`)

| Método y Ruta | Auth / Rol | Entrada clave | Notas críticas |
| :--- | :--- | :--- | :--- |
| `POST /api/loyalty/programs` | `OWNER` / `ADMIN` | `{ businessId, name, enrollmentSlug, rules, branchIds[], design?, rewards?, publishImmediately }` | Crea programa, versión 1 de reglas JSONB, diseño inicial, recompensas y asignación a sucursales. |
| `PATCH /api/loyalty/programs/:programId` | `OWNER` / `ADMIN` | `{ businessId, status?, rules? }` | Transiciona estado (`ACTIVE`/`PAUSED`/`ARCHIVED`) o crea nueva versión inmutable de reglas cerrando `effective_until`. |
| `POST /api/loyalty/enroll` | Público (20 req/min/IP) | `{ enrollmentSlug, fullName, email?, phone?, birthDate?, consents }` | Deduplica cliente por email/teléfono E.164, crea cuenta idempotente, emite token QR opaco (`token_hash`), guarda consentimientos y encola eventos Outbox. |
| `POST /api/loyalty/scan` | `Operator Token` (`loyalty:scan`) | `{ cardToken }` | **Solo lectura.** Valida token, cuenta, programa activo y sucursal habilitada; devuelve saldo y recompensas disponibles sin modificar nada. |
| `POST /api/loyalty/earn` | `Operator Token` (`loyalty:earn`) | `{ cardToken, operationType, purchaseAmountMinor?, receiptReference?, commercialGroupId?, idempotencyKey }` | Ejecuta `rpc_loyalty_earn` (transacción SQL atómica con `FOR UPDATE`, cálculo en servidor, `loyalty_ledger` y `outbox_events`). |
| `POST /api/loyalty/redeem` | `Operator Token` (`loyalty:redeem`) | `{ cardToken, rewardId?, entitlementId?, cashbackAmountMinor?, idempotencyKey }` | Ejecuta `rpc_loyalty_redeem` previniendo doble canje y saldo insuficiente. |
| `POST /api/loyalty/reverse` | `OWNER` / `ADMIN` | `{ businessId, originalOperationId, reason, idempotencyKey }` | Ejecuta `rpc_loyalty_reverse` con movimiento compensatorio; bloquea si el premio ya fue canjeado. |
| `POST /api/loyalty/adjust` | `OWNER` / `ADMIN` | `{ businessId, branchId, employeeId, loyaltyAccountId, deltaAmount, reason, idempotencyKey }` | Ejecuta `rpc_loyalty_adjust` auditado manteniendo `balance >= 0`. |
| `GET /api/customers` / `GET /api/operations` | JWT (miembros) | `?businessId=<uuid>&limit=50` | Consulta clientes/cuentas e historial reciente de transacciones. |

---

## 4. Informes, Wallet, Notificaciones y Outbox

| Método y Ruta | Auth / Rol | Descripción |
| :--- | :--- | :--- |
| `GET /api/reports/overview` | `OWNER` / `ADMIN` | Ejecuta las 6 RPCs analíticas (`get_report_kpis`, `get_retention_metrics`, `get_retention_trend`, `get_employee_activity`, `get_inactive_customers`, `get_near_reward_customers`) + resumen y hallazgos deterministas. |
| `POST /api/wallet/issue` | `OWNER` / `ADMIN` / `EMPLOYEE` | Emite enlace firmado `Add to Google Wallet` (`https://pay.google.com/gp/v/save/<jwt>`) y reporta disponibilidad de certificados Apple Wallet. |
| `GET/POST/DELETE /api/wallet/apple/v1/[...passkit]` | `ApplePass <token>` | Adaptador oficial Apple Wallet PassKit v1 (registro/baja de dispositivos, consulta de pases actualizados, descarga `.pkpass` y `/log`). |
| `POST /api/notifications/preview` | `OWNER` / `ADMIN` | Calcula destinatarios elegibles vs. omitidos por consentimiento o límite de frecuencia antes de despachar. |
| `POST /api/campaigns/dispatch` | `OWNER` / `ADMIN` | Valida pertenencia multi-tenant, consentimientos y frecuencia; registra `campaigns` + `notifications` y encola `notification.requested` en `outbox_events` (o guarda `DRAFT` si el canal no tiene credenciales). |
| `POST /api/outbox/process` | `X-Pulso-Cron-Secret` | Procesa lotes de `outbox_events` mediante `rpc_claim_outbox_events` (`SKIP LOCKED`) con backoff exponencial. |

---

## 5. Edge Functions de InsForge (`insforge/functions/`)

Todas respetan la restricción de **un único endpoint plano** por función:

- `business-onboarding`
- `employee-pin-auth`
- `employee-session-revoke`
- `loyalty-scan`
- `loyalty-earn`
- `loyalty-redeem`
- `reports-overview`
- `process-outbox`
- `campaigns-dispatch`


---

## Endpoints SaaS añadidos (Dashboard completo, Facturación, Campañas y Cupones)

### Sistema y Storage
- `GET /api/system/status` (`?probe=1` opcional): estado centralizado de InsForge, Stripe, Resend, Google Wallet y Apple Wallet (redacta nombres de variables en producción).
- `POST /api/storage/brand-asset`: carga `multipart/form-data` a `business-assets` (PNG/JPG/WEBP, máx. 2 MB, prefijo `${businessId}/`).

### Dashboard operativo completo
- `GET/PATCH /api/profile`: perfil personal del usuario autenticado.
- `GET/PATCH /api/businesses/members`: gestión de roles `OWNER`/`ADMIN`/`EMPLOYEE` (protege al último `OWNER`).
- `PATCH /api/branches`: edición persistente de sucursales (nombre, dirección, teléfono, zona horaria, estado).
- `GET/PATCH /api/employees/[employeeId]`: actividad real, sesiones activas, bloqueo/reactivación, transferencia y archivado.
- `GET/POST /api/customers`, `GET/PATCH /api/customers/[customerId]`, `POST /api/customers/[customerId]/resend-link`.
- `GET /api/loyalty/programs/[programId]/stats` (`?days=7|30|90&format=csv`), `POST /api/loyalty/programs/[programId]/duplicate`.
- `GET /api/loyalty/enroll/[slug]` y página pública `/enroll/[slug]`.

### Facturación Stripe (Next.js + Edge Functions)
- `GET /api/billing/overview`
- `POST /api/billing/checkout` (Edge Function: `billing-create-checkout`)
- `POST /api/billing/portal` (Edge Function: `billing-create-portal-session`, solo `OWNER`)
- `POST /api/billing/webhook` (Edge Function: `stripe-webhook`, raw body + firma HMAC-SHA256)

### Notification Center, Campañas y Cupones QR
- `GET /api/notifications/center`
- `PUT /api/notifications/automations`
- `POST/PATCH /api/campaigns`
- `GET /api/campaigns/[campaignId]/analytics`
- `POST /api/coupons/claim`, `POST /api/coupons/validate`, `POST /api/coupons/redeem`
- `GET /api/coupons/public/[token]` y página pública `/coupon/[token]`
