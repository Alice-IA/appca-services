# Pulso — Arquitectura Backend (InsForge)

## Resumen

Pulso es una plataforma SaaS multi-tenant de fidelización digital compatible con **Apple Wallet** y **Google Wallet**, orientada inicialmente a negocios locales en México (`MXN`, `es-MX`, `America/Mexico_City`).

Soporta tres tipos de programas de fidelización bajo un único motor:

- `VISITS`: acumulación de sellos / visitas con desbloqueo de recompensas.
- `POINTS`: acumulación de puntos enteros según monto de compra y reglas de redondeo.
- `CASHBACK`: acumulación de saldo monetario en centavos (`BIGINT`) para futuras compras.

## Stack y principios

- **Frontend**: Next.js 16 (App Router + Turbopack), React 19, TypeScript, Tailwind CSS 4, Lucide Icons.
- **Backend**: **InsForge** (`@insforge/sdk` v1.5+), PostgreSQL con Row Level Security (RLS), Edge Functions (Deno), Storage y `pg_cron`.
- **Validación**: Zod en frontend, Server Actions, Route Handlers y Edge Functions.
- **Sin infraestructura innecesaria**: no se introducen servidores Express/NestJS, Redis, BullMQ ni bases analíticas OLAP independientes en el MVP.

## Separación de clientes InsForge (`lib/insforge/`)

| Archivo | Runtime | Nivel de privilegio | Uso |
| :--- | :--- | :--- | :--- |
| `lib/insforge/browser-client.ts` | Cliente / Navegador | Anon + Cookies SSR (RLS activo) | Consultas autenticadas del dashboard, Realtime selectivo. |
| `lib/insforge/server-client.ts` | Solo servidor (Next.js SSR / Route Handlers / Server Actions) | Scoped al usuario vía cookies o JWT (RLS activo) | Lecturas SSR, acciones de autenticación y rotación de cookies (`/api/auth/refresh`). |
| `lib/insforge/admin-client.ts` | **Exclusivo servidor / Edge Functions** | `INSFORGE_API_KEY` (omite RLS) | Inscripción pública controlada, validación de PIN, worker `process-outbox`, adaptador PassKit. Nunca re-exportado en `lib/insforge/index.ts`. |

> **Regla del SDK**: todas las inserciones mediante `client.database.from(...).insert([{ ... }])` deben pasarse en formato de arreglo (`[{ ... }]`) y manejar el contrato `{ data, error }` con `unwrapSdkResponse` / `normalizeInsForgeError`.

## Fuente de verdad y atomicidad

1. **PostgreSQL** es la única fuente de verdad de saldos, operaciones comerciales y libro mayor (`loyalty_ledger`).
2. **Apple Wallet y Google Wallet** son vistas sincronizadas de `loyalty_accounts` controladas por `balance_version`. Una falla de Wallet nunca revierte una transacción confirmada en PostgreSQL.
3. Toda operación de acumulación, canje, reversión o ajuste se ejecuta dentro de una única transacción SQL (`FOR UPDATE`, idempotencia, `commercial_operations`, `loyalty_ledger` inmutable y evento en `outbox_events`).

## Nota técnica: Apple Wallet PassKit y Edge Functions de InsForge

Las funciones serverless de InsForge exponen un único endpoint plano por función y **no soportan rutas anidadas**. Dado que el protocolo oficial de Apple Wallet PassKit exige rutas REST anidadas (`/v1/devices/{deviceLibraryIdentifier}/registrations/{passTypeIdentifier}/{serialNumber}`, `/v1/passes/{passTypeIdentifier}/{serialNumber}`), Pulso implementa un adaptador liviano en **Next.js App Router Route Handlers** (`app/api/wallet/apple/v1/[...passkit]`) que valida la autenticación PassKit y delega la persistencia en PostgreSQL/InsForge sin añadir microservicios ni servidores independientes.

## Configuración de entorno

1. Copia `.env.example` a `.env.local`.
2. Completa `NEXT_PUBLIC_INSFORGE_URL`, `NEXT_PUBLIC_INSFORGE_ANON_KEY` y `INSFORGE_API_KEY` (solo servidor).
3. Configura los buckets de Storage definidos en `insforge/policies/storage.sql`.
4. Aplica las migraciones en orden estricto (`insforge/migrations/0001_*.sql` → `0006_*.sql`).
