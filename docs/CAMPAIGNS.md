# Pulso — Campañas Promocionales, Automatizaciones y Cupones Limitados

## 1. Notification Center (4 Pestañas)

Disponible en el módulo **Notificaciones** del dashboard (`components/notifications/notification-center.tsx`):

1. **Resumen**: envíos aceptados por proveedor (últimos 30 días), campañas activas y programadas, cupones reclamados y canjeados, errores de envío, cuota mensual de campañas del plan y disponibilidad real de canales.
2. **Campañas**: listado, Constructor de Campañas, vista previa orientativa, confirmación explícita antes de lanzamiento, duplicado, cancelación de borradores/programadas, pausa de promociones activas y modal de analítica.
3. **Automatizaciones**: 7 disparadores separados de las campañas manuales (`REWARD_AVAILABLE`, `BIRTHDAY`, `INACTIVE_CUSTOMER`, `NEAR_REWARD`, `CASHBACK_AVAILABLE`, `GOOGLE_REVIEW`, `NEARBY_PROXIMITY`).
4. **Historial**: registro filtrable por canal y estado desde `notification_deliveries`, mostrando intentos, error real y referencia del proveedor.

> **Transparencia de métricas**: Pulso nunca presenta un envío `ACCEPTED` por Resend o Wallet como mensaje leído por el cliente, ni inventa tasas de apertura de Apple/Google Wallet.

## 2. Tipos de Campaña y Segmentación

- **7 tipos**: `ANNOUNCEMENT`, `FLASH_PROMOTION`, `LIMITED_COUPON`, `DISCOUNT_COUPON`, `FREE_PRODUCT`, `REWARD_MULTIPLIER`, `CUSTOMER_RECOVERY`.
- **11 segmentos**: Todos, por Programa, por Sucursal, Inactivos (+21 días), Cerca del premio, Nuevos (14 días), Recurrentes, Con saldo disponible, Nivel Plata, Nivel Oro y Selección manual.
- **Consentimiento estricto**: Todo cliente con `customer_consents(purpose = 'PROMOTIONAL', consent_status = 'REVOKED')` es excluido tanto al estimar la audiencia como **revalidado en vivo justo antes de enviar** dentro del worker Outbox.

## 3. Motor de Promociones y Cupones Limitados

Una campaña de comunicación puede existir sin cupón. Cuando incluye una promoción canjeable (`promotions`), sus reglas son estructuradas y validadas en PostgreSQL (`0012_campaigns_promotions_coupons.sql`).

### Modalidad A — Primeros en canjear (`FIRST_TO_REDEEM`)
- La promoción se comunica a la audiencia elegible y permite hasta `total_limit` canjes válidos en caja.
- El canje se ejecuta atómicamente vía `rpc_redeem_coupon` con bloqueo `FOR UPDATE` sobre la fila de `promotions`.

### Modalidad B — Primeros en reclamar (`FIRST_TO_CLAIM`)
- El cliente reclama una unidad mediante `POST /api/coupons/claim` → `rpc_claim_coupon` (`FOR UPDATE`), recibiendo un token opaco de 256 bits (en BD solo se guarda `token_hash` SHA-256) y acceso público en `/coupon/[token]`.
- Las reservas vencidas (`status = 'CLAIMED' AND expires_at <= now()`) son expiradas automáticamente y devueltas al inventario disponible.

### Concurrencia e Idempotencia
- Si quedan **2 cupones** y **5 operadores** intentan canjearlos simultáneamente, `FOR UPDATE` garantiza que exactamente **2** se completen y **3** reciban `409 CONFLICT` (`Promoción agotada`).
- Todo canje exige `idempotency_key` única por negocio y conserva un `benefit_snapshot` inmutable + registro en `audit_logs`.
- **Operación sin POS**: Al validar un cupón en el Escáner (`POST /api/coupons/validate`), Pulso muestra claramente las condiciones y recuerda al operador verificar manualmente los productos aplicables y compra mínima en caja.

## 4. Canales y Degradación Independiente

El procesador por lotes (`lib/features/notifications/batch-campaign-dispatcher.ts`, invocado por `outbox-processor.ts` para `campaign.dispatch.requested`) despacha en lotes acotados (50 destinatarios por ciclo, reencolando continuación automáticamente):
- **Correo electrónico (Resend)**: plantillas HTML/texto escapadas contra XSS (`buildCampaignPromotionEmail`).
- **Google Wallet**: `OfferClass`/`OfferObject` para cupones con QR y `POST /loyaltyObject/{id}/addMessage` (`TEXT_AND_NOTIFY`) para avisos en pases existentes.
- **Apple Wallet PassKit**: constructor `buildAppleCouponPassJson` y actualización de campos con `changeMessage`; mientras falten los certificados oficiales de Apple Developer se registra `SKIPPED` sin afectar el envío por Email ni Google Wallet.

## 5. Analítica de Campañas (`0013_campaign_analytics_and_tiers.sql`)

`rpc_get_campaign_analytics` distingue explícitamente:
- **Canjes directamente vinculados** (`coupon_redemptions` y `commercial_operations` enlazadas).
- **Actividad posterior a 14 días** (clientes de la audiencia que visitaron tras el envío — asociación observacional sin atribución causal).
