# Pulso — Reports Engine (Informes y Analítica Comercial)

## 1. Propósito del Módulo

El módulo **Informes** (`/dashboard/reports` + pestaña Informes del dashboard) responde tres preguntas clave para el propietario del negocio:

1. **¿Mis clientes están regresando?** (proporción de clientes recurrentes y tendencia semanal).
2. **¿Cuánto gastan cuando regresan?** (ticket promedio de clientes recurrentes y cobertura de importes).
3. **¿Qué está pasando en mi negocio cuando no estoy presente?** (actividad neta por empleado y sucursal, clientes inactivos y clientes cerca del premio).

Todas las agregaciones se calculan en **PostgreSQL** (`0009_reports_engine_rpcs.sql`) restringidas exclusivamente a roles `OWNER` y `ADMIN`.

---

## 2. Periodos, Zonas Horarias y Comparación Justa

- **Almacenamiento**: todas las marcas de tiempo se guardan en UTC (`TIMESTAMPTZ`).
- **Construcción de periodos (`lib/features/reports/period-window.ts`)**: se calculan en la zona horaria del negocio (`America/Mexico_City` por defecto) utilizando **intervalos semiabiertos** `[start_utc, end_utc)` para evitar duplicar operaciones en bordes de medianoche.
- **Semana predeterminada**: `THIS_WEEK`, comenzando el **lunes a las 00:00** hora local.
- **Comparación justa para periodos parciales**: cuando el periodo seleccionado está en curso (`TODAY`, `THIS_WEEK`, `THIS_MONTH`), el periodo anterior se recorta exactamente al mismo lapso transcurrido (ej. lunes 00:00 → jueves 14:30 de esta semana contra lunes 00:00 → jueves 14:30 de la semana anterior).

---

## 3. Definiciones Exactas de Métricas

| Métrica | Fuente de verdad | Fórmula / Regla |
| :--- | :--- | :--- |
| **Tarjetas activas** | `loyalty_accounts` + `loyalty_account_status_history` | Cuentas únicas cuyo estado al cierre `p_end_at` era `ACTIVE`. **Nunca** cuenta pases instalados en Wallet. |
| **Clientes nuevos** | `loyalty_accounts` (`MIN(enrolled_at)`) | Clientes únicos cuya primera inscripción ocurre dentro de `[start, end)`. No duplica clientes con múltiples tarjetas. |
| **Recompensas emitidas** | `loyalty_ledger` (`EARN`) unido a `commercial_operations` (`COMPLETED`) | Agregadas **por unidad separada** (`visits`, `points`, `cashbackMinor`). Jamás se suman sellos, puntos y centavos entre sí. |
| **Premios canjeados** | `commercial_operations` (`REDEMPTION`, `COMPLETED`) | Conteo de canjes válidos + `cashbackRedeemedMinor` para programas `CASHBACK`. |
| **Ticket promedio de clientes recurrentes** | `commercial_operations` deduplicadas por `COALESCE(commercial_group_id, id)` | Suma de `purchase_amount_minor > 0` de clientes recurrentes dividida entre sus compras elegibles. Si no hay compras elegibles devuelve `null` y la UI muestra **"Datos insuficientes"** (nunca `\$0`). Incluye cobertura: *"Calculado sobre el X% de las compras registradas"*. |
| **Clientes que regresan** | `commercial_operations` (`PURCHASE`/`VISIT`, `COMPLETED`) | Cliente con ≥ 1 visita válida en `[start, end)` y ≥ 1 visita válida estrictamente anterior a `start`. Fórmula: `(recurrentes / activos_del_periodo) × 100`. Identificada como **proporción de clientes recurrentes**, no retención por cohortes. |
| **Variaciones porcentuales** | `metrics-math.ts` | Relativa: `((actual - anterior) / anterior) × 100` (si `anterior = 0` → **"Sin referencia previa"**). Entre porcentajes (retención): **puntos porcentuales (`pp`)** exactos (`64% - 46% = +18 pp`, nunca `+18%`). |
| **Actividad por empleado** | `commercial_operations` + `employees` | Excluye `REVERSED`, preserva empleados `INACTIVE`/`ARCHIVED` con historial, nunca expone PINs ni interpreta mayor volumen como mejor desempeño automático. |
| **Clientes inactivos** | Última visita válida (`MAX(occurred_at)`) | Calculado siempre **al día de hoy (`now()`)** independientemente del filtro histórico. Umbral inicial: `> 21 días` (configurable en `businesses.settings.inactivity_days`). Excluye clientes sin ninguna visita previa. |
| **Clientes cerca del premio** | `loyalty_accounts` + reglas vigentes + `rewards` | `VISITS`: faltan 1–2 sellos. `POINTS`: ≥ 80% de la próxima recompensa activa sin haberla alcanzado. `CASHBACK`: ≥ 80% de `minRedeemMinor` si existe meta, o segmento explícito **`CASHBACK_AVAILABLE`** si no hay mínimo de canje. |

---

## 4. Resumen Semanal y Hallazgos Deterministas

El resumen ejecutivo horizontal y la tarjeta *"Lo más relevante"* (`lib/features/reports/metrics-math.ts`) se generan con **reglas deterministas puras** (sin LLM):

- Nunca afirma causalidad (ej. nunca dice *"Pulso provocó un aumento en ventas"*).
- Nunca inventa hallazgos para métricas con valor `null` o datos insuficientes.

---

## 5. Rendimiento e Índices Analíticos (`EXPLAIN ANALYZE`)

Las consultas se apoyan en índices compuestos definidos en `0004_accounts_operations_ledger.sql`:

- `idx_commercial_ops_business_occurred (business_id, occurred_at DESC)`
- `idx_commercial_ops_branch_occurred (business_id, branch_id, occurred_at DESC)`
- `idx_commercial_ops_program_occurred (business_id, program_id, occurred_at DESC)`
- `idx_commercial_ops_customer_occurred (business_id, customer_id, occurred_at DESC)`
- `idx_commercial_ops_employee_occurred (business_id, employee_id, occurred_at DESC)`
- `idx_loyalty_ledger_account_created (business_id, loyalty_account_id, created_at DESC)`

Antes de pasar a tráfico alto en producción, valida los planes en staging con:

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT public.get_report_kpis(
  '<business_uuid>'::uuid,
  now() - INTERVAL '7 days',
  now(),
  NULL,
  NULL
);
```
