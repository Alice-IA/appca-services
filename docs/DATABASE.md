# Pulso — Esquema de Base de Datos (PostgreSQL / InsForge)

## Convenciones de diseño

- **Claves primarias**: `UUID` generados con `gen_random_uuid()` (`pgcrypto`).
- **Aislamiento multi-tenant estructural**: las tablas dependientes del negocio emplean claves foráneas compuestas `(business_id, id)` para impedir a nivel relacional cualquier cruce entre dos negocios.
- **Unidades**:
  - Dinero (`purchase_amount_minor`, saldo/movimientos de `CASHBACK`): enteros `BIGINT` en **centavos** (ej. `$12.50 MXN` = `1250`).
  - Puntos y visitas: enteros `BIGINT`. Nunca se mezclan unidades distintas.
- **Fechas**: almacenadas en UTC (`TIMESTAMPTZ`). Los periodos analíticos se construyen en la zona horaria del negocio usando intervalos semiabiertos `[inicio, fin)`.
- **Inmutabilidad**: `loyalty_ledger`, `audit_logs` y `loyalty_account_status_history` son tablas *append-only* protegidas por el trigger `pulso_prevent_mutation()`.

## Migraciones versionadas (`insforge/migrations/`)

| Orden | Archivo | Contenido |
| :--- | :--- | :--- |
| 1 | `0001_extensions_and_enums.sql` | Extensión `pgcrypto`, 25 enums de dominio y triggers compartidos (`pulso_set_updated_at`, `pulso_prevent_mutation`). |
| 2 | `0002_identity_and_multitenancy.sql` | `profiles`, `businesses`, `business_memberships`, `branches`, `employees`, `employee_branches`, `employee_credentials`, `operator_sessions`, `pin_auth_attempts`. |
| 3 | `0003_customers_and_programs.sql` | `customers`, `customer_consents`, `loyalty_programs`, `loyalty_program_versions`, `loyalty_program_branches`, `card_designs`, `rewards`. |
| 4 | `0004_accounts_operations_ledger.sql` | `loyalty_accounts`, `loyalty_account_status_history`, `loyalty_card_tokens`, `reward_entitlements`, `commercial_operations`, `loyalty_ledger`. |
| 5 | `0005_wallet_outbox_notifications_audit.sql` | `wallet_passes`, `wallet_device_registrations`, `outbox_events`, `campaigns`, `notifications`, `audit_logs`. |
| 6 | `0006_security_rls_and_storage.sql` | Helpers `SECURITY DEFINER` (`search_path` fijado), `ENABLE + FORCE ROW LEVEL SECURITY` en las 28 tablas y políticas multi-tenant. |
| 7 | `0007_identity_onboarding_rpcs.sql` | RPCs `rpc_business_onboarding`, `rpc_verify_operator_session` y `rpc_revoke_operator_session`. |
| 8 | `0008_loyalty_engine_rpcs.sql` | RPCs atómicas `rpc_loyalty_earn`, `rpc_loyalty_redeem`, `rpc_loyalty_reverse`, `rpc_loyalty_adjust` y `pulso_apply_rounding`. |
| 9 | `0009_reports_engine_rpcs.sql` | RPCs analíticas `get_report_kpis`, `get_retention_metrics`, `get_retention_trend`, `get_employee_activity`, `get_inactive_customers` y `get_near_reward_customers`. |
| 10 | `0010_outbox_worker_rpcs.sql` | RPCs del Transactional Outbox `rpc_claim_outbox_events` (`SKIP LOCKED`), `rpc_complete_outbox_event`, `rpc_fail_outbox_event` y `rpc_requeue_failed_outbox_event`. |

## Políticas de Storage (`insforge/policies/storage.sql`)

- **`public-brand-assets`** (lectura pública, escritura restringida a `OWNER`/`ADMIN` del negocio): logos, imágenes de tarjeta, iconos y avatares (`image/png`, `image/jpeg`, `image/webp`, máx. 2 MB), prefijo obligatorio `businesses/<business_id>/<purpose>/<uuid>.<ext>`.
- **`private-business-files`** (privado, URLs firmadas): reportes/archivos privados del negocio (máx. 10 MB).
- **Prohibición explícita**: ningún certificado de Apple (`.p12`, WWDR), clave privada de Google Service Account ni `RESEND_API_KEY` debe guardarse en Storage; pertenecen exclusivamente a Secrets de servidor.

## Aplicación de migraciones

Cuando el proyecto InsForge esté enlazado con credenciales válidas, ejecuta las migraciones en orden secuencial:

```bash
# Ejemplo con CLI de InsForge o psql apuntando a la instancia de desarrollo
npx @insforge/cli db migrations up
```

> Nunca ejecutes migraciones destructivas ni seeds de demostración contra entornos de producción.


---

## Ampliación SaaS — Migraciones `0011` a `0013`

### `0011_billing_plans_subscriptions_entitlements.sql`
Agrega 8 tablas con `ENABLE` + `FORCE ROW LEVEL SECURITY`:
- `billing_plans`, `billing_prices`, `plan_entitlements` (catálogo MXN precargado de forma idempotente: Esencial \$279/\$3,013, Crecimiento \$549/\$5,929, Enterprise \$799/\$8,629).
- `billing_customers`, `subscriptions`, `billing_invoices`, `feature_usage` (lectura restringida a `OWNER`/`ADMIN`; cero escrituras directas de cliente).
- `billing_webhook_events` (sin políticas cliente; exclusivo de rol de servidor para idempotencia de webhooks Stripe).
- RPCs `SECURITY DEFINER` (`SET search_path = public, pg_temp`): `rpc_get_business_entitlements`, `rpc_consume_feature_usage` (`FOR UPDATE`), `rpc_create_branch_with_limit`.

### `0012_campaigns_promotions_coupons.sql`
Extiende `campaigns` y agrega 7 tablas con `ENABLE` + `FORCE ROW LEVEL SECURITY`:
- `campaign_recipients`, `promotions`, `promotion_branches`, `coupons`, `coupon_redemptions`, `notification_deliveries`, `notification_automations`.
- RPCs `SECURITY DEFINER`: `rpc_claim_coupon` (Modalidad B con devolución de reservas expiradas) y `rpc_redeem_coupon` (Modalidades A y B con bloqueo `FOR UPDATE` e idempotencia).

### `0013_campaign_analytics_and_tiers.sql`
- `rpc_get_notification_center_summary` y `rpc_get_campaign_analytics` (separa canjes directos de actividad posterior no causal).

### `0014_multiproduct_core_billing_rbac.sql`
Evoluciona el esquema a una **arquitectura SaaS modular y multiproducto** sin renombrados destructivos:
- **Equivalencia conceptual SQL**: se conservan `public.businesses` (≡ *Organization*), `public.business_memberships` (≡ *Organization Members*) y `business_id` (≡ `organizationId`) sin crear vistas redundantes.
- Agrega `products` (precargado únicamente con `loyalty` — Pulso Loyalty), `product_branch_assignments`, `subscription_branch_downgrades`, `roles`, `permissions`, `role_permissions` y `membership_permission_grants` con `ENABLE + FORCE ROW LEVEL SECURITY`.
- Agrega `branches.is_primary` (índice único parcial de una sucursal principal activa por negocio) para la política determinista de downgrade.
- Adapta `billing_plans`, `billing_prices` (con `stripe_price_id` como fuente autorizada), `plan_entitlements`, `subscriptions`, `billing_invoices`, `feature_usage` y `audit_logs` con `product_id`, FKs compuestas `(product_id, plan_id)` y `(plan_id, price_id)`, `last_synced_at`, e índice único parcial `uq_subscriptions_active_per_product` por `(business_id, product_id)`.
- Agrega RPCs `SECURITY DEFINER` (`SET search_path = public, pg_temp`): `rpc_get_product_entitlements`, `rpc_consume_product_feature_usage`, `rpc_assign_product_branch`, `pulso_branch_enabled_for_product`, `rpc_save_downgrade_branch_selection`, `rpc_apply_branch_downgrade` y `rpc_has_permission`.

### `0015_welcome_bonus_atomic_enrollment.sql` (archivo listo en `docs/migrations/0015_welcome_bonus_atomic_enrollment.sql`)
**Orden de aplicación:** paso **15**, inmediatamente después de `0014_multiproduct_core_billing_rbac.sql` y **antes** de desplegar la actualización de enrolamiento del Dashboard.
- Agrega el enum `public.welcome_bonus_status` (`NOT_APPLICABLE`, `PENDING`, `CREDITED`) y las columnas `welcome_bonus_status` (default `'NOT_APPLICABLE'`), `welcome_bonus_amount` (default `0`) y `welcome_bonus_program_version_id` en `public.loyalty_accounts`. Ninguna cuenta preexistente queda en `PENDING` ni recibe abonos retroactivos.
- Agrega el índice parcial `idx_loyalty_accounts_pending_welcome_bonus` sobre `loyalty_accounts (business_id, id) WHERE welcome_bonus_status = 'PENDING'`.
- Agrega la RPC atómica `public.rpc_enroll_account_with_welcome_bonus` (`SECURITY DEFINER`, `REVOKE ALL FROM PUBLIC`) que crea la cuenta, invoca `public.rpc_loyalty_adjust` con clave determinista `welcome-bonus:<loyalty_account_id>` y marca `welcome_bonus_status = 'CREDITED'` en **una sola transacción SQL**, y permite reintentar de forma idempotente cualquier cuenta en `PENDING` sin usar `balance = 0`.
