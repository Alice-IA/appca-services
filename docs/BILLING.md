# Pulso — Facturación, Suscripciones Stripe y Plan Entitlements

## 1. Arquitectura de Facturación

- **Fuente de verdad financiera**: **Stripe** (Checkout, Customer Portal, Subscriptions e Invoices), centralizado en `src/billing/` e independiente de Pulso Loyalty.
- **Proyección operativa**: **PostgreSQL (InsForge)** almacena el catálogo multiproducto y el espejo sincronizado en `products`, `billing_plans`, `billing_prices`, `plan_entitlements`, `billing_customers`, `subscriptions`, `billing_invoices`, `billing_webhook_events`, `feature_usage` y `product_branch_assignments` (migraciones `0011` y `0014`).
- **Sistema único**: Pulso consolida toda su facturación en **Edge Functions centralizadas de InsForge** (`billing-get-products`, `billing-get-plans`, `billing-get-subscriptions`, `billing-create-checkout`, `billing-create-portal-session`, `billing-get-invoices`, `billing-get-entitlements`, `billing-reconcile`, `stripe-webhook`) con un único `Stripe Customer` por organización y una suscripción independiente por producto. Consulta [MULTIPRODUCT_ARCHITECTURE.md](./MULTIPRODUCT_ARCHITECTURE.md).

## 2. Catálogo de Planes (MXN) y Matriz de Entitlements

| Plan | Mensual (MXN) | Anual -10% (MXN) | Sucursales máx. | Programas | Cupones QR y Referidos | Campañas manuales / mes |
| --- | ---: | ---: | ---: | --- | :---: | ---: |
| **Esencial** (`ESSENTIAL`) | $279 | $3,013 | 1 | Visitas y Puntos | No | 0 |
| **Crecimiento** (`GROWTH`) | $549 | $5,929 | 3 | Visitas, Puntos y Cashback + Plata/Oro | Sí | 3 |
| **Enterprise** (`ENTERPRISE`) | $799 | $8,629 | 10 | Todo Crecimiento + Multisucursal | Sí | 10 |

Para negocios con **más de 10 sucursales**, el apartado Facturación ofrece contacto comercial directo para un plan a medida.

### Acceso sin suscripción activa (Onboarding)
Un propietario sin suscripción activa puede:
- Completar el alta de su negocio y crear su primera sucursal inicial.
- Editar información básica del negocio y su perfil.
- Crear y guardar tarjetas en estado **borrador (`DRAFT`)**.
- Contratar su plan en **Facturación**.

Operaciones bloqueadas sin suscripción `active`/`trialing`:
- Publicar programas (`ACTIVE`), crear programas de Cashback, crear sucursales adicionales al límite, emitir cupones promocionales y lanzar campañas manuales.

## 3. Configuración en Stripe (Test Mode)

1. Crea 3 productos en el Dashboard de Stripe (en **Test Mode**): `Pulso Esencial`, `Pulso Crecimiento` y `Pulso Enterprise`.
2. Para cada producto crea 2 precios recurrentes en **MXN**:
   - Esencial: `279.00 MXN / month` y `3013.00 MXN / year`.
   - Crecimiento: `549.00 MXN / month` y `5929.00 MXN / year`.
   - Enterprise: `799.00 MXN / month` y `8629.00 MXN / year`.
3. Configura en `.env.local` (y en InsForge Secrets):
   ```env
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   STRIPE_PRICE_ESSENTIAL_MONTHLY=price_...
   STRIPE_PRICE_ESSENTIAL_YEARLY=price_...
   STRIPE_PRICE_GROWTH_MONTHLY=price_...
   STRIPE_PRICE_GROWTH_YEARLY=price_...
   STRIPE_PRICE_ENTERPRISE_MONTHLY=price_...
   STRIPE_PRICE_ENTERPRISE_YEARLY=price_...
   ```
4. Activa el **Customer Portal** en Stripe (Settings → Billing → Customer portal) permitiendo cambios de plan, actualización de método de pago y cancelación al final del periodo.
5. Configura el Webhook apuntando a `POST /api/billing/webhook` (o la Edge Function `stripe-webhook`) escuchando los eventos:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.paid`
   - `invoice.payment_failed`
   - `invoice.finalized`

### Prueba local con Stripe CLI
```bash
stripe listen --forward-to http://localhost:3000/api/billing/webhook
```

## 4. Seguridad de Webhooks e Idempotencia

- Firma verificada con HMAC-SHA256 sobre el **cuerpo crudo (`request.text()`)** usando comparación de tiempo constante (`crypto.timingSafeEqual`) y ventana de tolerancia de 300 segundos.
- Deduplicación garantizada por `billing_webhook_events(stripe_event_id UNIQUE)`.
- Protección contra eventos fuera de orden mediante `subscriptions.last_stripe_event_created_at`: un evento antiguo nunca sobrescribe un estado más reciente.
- El backend nunca confía en `priceId`, importes ni `stripe_customer_id` enviados desde el navegador.
- El Portal de Facturación está restringido exclusivamente al rol `OWNER`.

## 5. Nota Fiscal (México — CFDI vs. Stripe)

Los comprobantes descargables en la tabla de Facturación corresponden a recibos y facturas de Stripe (`hosted_invoice_url` / `invoice_pdf_url`). La emisión de **CFDI fiscal mexicano (SAT)** es un flujo independiente y no se afirma ni sustituye automáticamente con los recibos de Stripe.
