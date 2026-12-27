# Pulso — Arquitectura SaaS Modular y Multiproducto

Este documento define la arquitectura objetivo y operativa de **Pulso** como **monolito modular multiproducto** sobre una única instancia de **InsForge**, manteniendo **Pulso Loyalty** como único producto del MVP.

## 1. Dominios del Monolito Modular (`src/`)

| Dominio | Ruta | Responsabilidad | Dependencias permitidas |
| :--- | :--- | :--- | :--- |
| **Pulso Core** | `src/core/` | Autenticación, organizaciones (`businesses`), membresías (`business_memberships`), usuarios, empleados, sucursales compartidas (`branches` + `product_branch_assignments`), directorio central de clientes (`customers` + `customer_consents`), roles y permisos (`roles`, `permissions`, `role_permissions`, `membership_permission_grants`). | `src/shared/`, `lib/insforge/` |
| **Pulso Billing** | `src/billing/` | Catálogo global de productos (`products`), planes por producto (`billing_plans`), precios (`billing_prices`), entitlements (`plan_entitlements`), clientes Stripe (`billing_customers`), suscripciones por producto (`subscriptions`), facturas centralizadas (`billing_invoices`), webhooks idempotentes (`billing_webhook_events`), consumo (`feature_usage`) y **Entitlements Service**. | `src/core/`, `src/shared/`, `lib/insforge/` |
| **Pulso Shared Services** | `src/shared/` | Infraestructura transversal: notificaciones (Resend / entrega por lotes), Storage, auditoría inmutable (`audit_logs`) y Transactional Outbox (`outbox_events`). | `lib/insforge/` |
| **Pulso Products** | `src/products/loyalty/` | Producto MVP **Pulso Loyalty**: programas, tarjetas, escáner, transacciones/ledger, recompensas, Apple Wallet y Google Wallet, campañas, cupones e informes de fidelización. | `src/core/`, `src/billing/`, `src/shared/`, `lib/insforge/` |

> **Regla invariante**: `src/core/`, `src/billing/` y `src/shared/` **nunca** importan desde `src/products/*`. No existen dependencias circulares.

## 2. Separación de Permisos (RBAC) vs. Entitlements Comerciales

Toda operación protegida dentro de un producto evalúa **dos capas independientes**:

1. **Autorización de usuario (Pulso Core — RBAC)**:
   - ¿El usuario pertenece a la organización y cuenta con el permiso requerido (p. ej. `loyalty.cards.manage`, `loyalty.scanner.use`, `loyalty.campaigns.manage`, `billing.manage`, `organization.branches.manage`) en el producto y sucursal correspondientes?
2. **Autorización comercial (Pulso Billing — Entitlements Service)**:
   - ¿La organización tiene una suscripción operativa (`active` o `trialing`) al producto correspondiente cuyo plan habilita el `feature_key` (p. ej. `loyalty.cashback.enabled`, `loyalty.coupons.enabled`, `loyalty.campaigns.monthly_limit`, `loyalty.branches.max`) y cuenta con cuota disponible?

Ningún producto consulta directamente a Stripe. Todos consultan `src/billing/entitlements/`.

## 3. Sucursales Compartidas, Límites por Producto y Política de Downgrade

- `public.branches` pertenece a la organización (`public.businesses`) en **Pulso Core**, no a Loyalty.
- **Equivalencia conceptual SQL**: `public.businesses` ≡ *Organization*, `public.business_memberships` ≡ *Organization Members*, `business_id` ≡ `organizationId`. Se conservan los nombres físicos existentes sin crear vistas paralelas.
- Una organización puede crear y administrar todas sus sucursales físicas en Core.
- La habilitación de una sucursal para un producto específico se modela en `public.product_branch_assignments (business_id, product_id, branch_id, status, enabled_at)`.
- Los límites de sucursales (p. ej. `loyalty.branches.max`: 1 en Esencial, 3 en Crecimiento, 10 en Enterprise) se aplican transaccionalmente por producto al asignar/habilitar sucursales (`rpc_assign_product_branch` con bloqueo `FOR UPDATE`).
- **Política de downgrade de sucursales**:
  - Las reducciones de plan se programan para entrar en vigor al finalizar el periodo contratado (`subscription_branch_downgrades.effective_at`), conservando operaciones y límites actuales hasta dicha fecha.
  - El propietario (`OWNER`) puede elegir en Facturación qué sucursales conservar (`rpc_save_downgrade_branch_selection`); si no elige, el backend conserva prioritariamente `branches.is_primary = true` y luego las sucursales habilitadas más antiguas (`enabled_at ASC`).
  - Al entrar en vigor el nuevo plan, `rpc_apply_branch_downgrade` deshabilita únicamente las asignaciones excedentes en `product_branch_assignments` (`status = 'DISABLED'`), sin eliminar sucursales, clientes, tarjetas ni historial; pueden reactivarse en cuanto el plan vuelva a tener capacidad.

## 4. Decisión Técnica: Stripe vía Edge Functions Centralizadas y Fuente de Precios

- Toda la lógica privada de Stripe se ejecuta exclusivamente dentro de las **9 Edge Functions de InsForge** (`insforge/functions/billing-*` y `stripe-webhook`, escritas en el formato de sandbox InsForge `module.exports = async function (req)` con `createClient` inyectado). Las rutas API de Next.js (`app/api/billing/*`) actúan únicamente como adaptadores delgados.
- **Fuente autorizada de precios**: `public.billing_prices.stripe_price_id` es la única fuente válida de Price IDs durante Checkout, Webhooks y Reconciliación (sin fallbacks silenciosos a variables de entorno). Se sincroniza en desarrollo con `node scripts/sync-stripe-prices.mjs`.
- **Portal consolidado**: un único Stripe Customer Portal por negocio (configurable mediante `STRIPE_PORTAL_CONFIGURATION_ID` en InsForge Secrets para restringir cambios de plan únicamente dentro de los planes autorizados del mismo producto).
- **Protección de reconciliación**: `billing-reconcile` exige rol `OWNER` (`billing.manage`) o el secreto interno `X-Pulso-Internal-Secret` (`PULSO_BILLING_RECONCILE_SECRET`).

## 5. Guía de Incorporación de un Nuevo Producto (Sin Modificar Loyalty)

Para incorporar en el futuro un nuevo producto (ej. CRM, ERP o Menús Digitales):

1. **Registrar el producto en el catálogo**: insertar una fila en `public.products` (`code`, `name`, `description`, `status = 'active'`).
2. **Registrar sus planes**: insertar sus planes en `public.billing_plans` asociados a su `product_id` con `code` único dentro del producto (`UNIQUE(product_id, code)`).
3. **Configurar sus precios**: insertar sus precios en `public.billing_prices` (`plan_id`, `billing_interval`, `currency`, `unit_amount_minor`, `stripe_price_id`, `status`).
4. **Definir sus entitlements**: insertar las claves `<producto>.*` en `public.plan_entitlements` (sin modificar la lógica interna de `src/billing/entitlements/`). Registrar también sus permisos RBAC `<producto>.*` en `public.permissions`.
5. **Configurar Stripe**: crear los productos y precios recurrentes en la misma cuenta Stripe de Pulso y guardar sus `stripe_price_id` en `public.billing_prices`. El endpoint único de `stripe-webhook` resolverá automáticamente `product_id`, `plan_id` y `price_id`.
6. **Implementar el dominio del producto**: crear `src/products/<producto>/` aislado de `src/products/loyalty/`.
7. **Integrarlo con los servicios centrales**: consumir `src/core/` (organizaciones, usuarios, sucursales vía `product_branch_assignments`, clientes y permisos RBAC), `src/billing/entitlements/` y `src/shared/` (notificaciones, auditoría, outbox, storage).
8. **Habilitarlo en el dashboard**: exponer sus secciones en la navegación cuando la organización contrate el producto; `DashboardBilling` ya renderiza múltiples suscripciones y el catálogo agrupado por producto sin tocar código de Loyalty.
