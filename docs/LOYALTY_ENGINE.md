# Pulso — Loyalty Engine (Motor de Fidelización)

## 1. Modelo Unificado

Pulso opera los tres tipos de programas de fidelización sobre una única arquitectura transaccional (`0008_loyalty_engine_rpcs.sql` + `lib/features/loyalty/`), preservando separación estricta de unidades:

| Tipo de programa | Unidad en `loyalty_accounts` / `loyalty_ledger` | Importe de compra | Reglas clave (`loyalty_program_versions.rules`) |
| :--- | :--- | :--- | :--- |
| **`VISITS`** | `VISITS` (sellos enteros) | Opcional (obligatorio solo si `minPurchaseMinor > 0`) | `stampsRequired`, `stampsPerVisit`, `rewardName`, `cooldownMinutes`, `allowSurplusRollover`, `minPurchaseMinor`. |
| **`POINTS`** | `POINTS` (puntos enteros) | **Obligatorio** (`purchase_amount_minor > 0`) | `pointsPerUnit`, `currencyUnitMinor` (ej. `1000` = \$10 MXN), `rounding` (`FLOOR` por defecto), `minPurchaseMinor`, `maxPointsPerOperation`. |
| **`CASHBACK`** | `CASHBACK_MINOR` (centavos `BIGINT`) | **Obligatorio** (`purchase_amount_minor > 0`) | `cashbackBps` (`500` = 5.00%), `rounding` (`ROUND_HALF_UP` por defecto), `minPurchaseMinor`, `minRedeemMinor`, `maxEarnPerOperationMinor`. |

> **Regla monetaria**: toda cifra de dinero se representa en centavos enteros (`BIGINT`). Ejemplo: una compra de \$250.00 MXN (`25000` centavos) al 5% (`500 bps`) acredita exactamente `1250` centavos (\$12.50 MXN).

---

## 2. Reglas de Cálculo y Redondeo

La función determinista `pulso_apply_rounding(numerator, denominator, strategy)` (espejada en `lib/features/loyalty/rules-calculator.ts`) ejecuta aritmética entera pura:

- **`FLOOR`**: trunca hacia abajo (predeterminado en `POINTS`).
- **`ROUND_HALF_UP`**: redondea `>= 0.5` hacia arriba (predeterminado en `CASHBACK`).
- **`CEIL`**: redondea cualquier residuo positivo hacia arriba.

### Ciclo de recompensas en `VISITS`

1. Al acumular sellos, se inserta el movimiento `EARN (+stampsPerVisit)` en `loyalty_ledger`.
2. Si `balance_after_earn >= stampsRequired`:
   - Se desbloquea(n) `floor(balance_after_earn / stampsRequired)` registro(s) en `reward_entitlements` con `status = 'AVAILABLE'` y snapshot inmutable del premio (`reward_snapshot`).
   - Se registra el movimiento compensatorio de reinicio de ciclo en `loyalty_ledger` para mantener `loyalty_accounts.balance === SUM(loyalty_ledger.amount)`.
   - Si `allowSurplusRollover = true`, los sellos excedentes pasan al nuevo ciclo; si es `false`, el saldo reinicia en `0`.
3. Al canjear físicamente el premio (`rpc_loyalty_redeem`), se bloquea el `reward_entitlement` con `FOR UPDATE`, se verifica `status = 'AVAILABLE'` y no vencido, y se marca `REDEEMED`, evitando cualquier doble canje.

---

## 3. Atomicidad, Idempotencia y Concurrencia

Cada operación en `rpc_loyalty_earn` y `rpc_loyalty_redeem` ejecuta los siguientes pasos en **una sola transacción SQL**:

1. Verificación de `idempotency_key` en `commercial_operations(business_id, idempotency_key)`:
   - Misma clave + mismo `request_fingerprint` → devuelve el resultado original (`idempotentReplay: true`) sin acreditar ni descontar dos veces.
   - Misma clave + distinto `request_fingerprint` → rechaza con `IDEMPOTENCY_CONFLICT` (`409` / SQLSTATE `40001`).
2. Validación de empleado activo, sucursal activa y asignación en `employee_branches`.
3. Resolución de `loyalty_card_tokens(token_hash)` activo dentro del negocio.
4. Bloqueo pesimista **`SELECT ... FROM loyalty_accounts ... FOR UPDATE`** para serializar escaneos concurrentes de múltiples cajeros sobre la misma tarjeta.
5. Validación de programa `ACTIVE`, disponibilidad en `loyalty_program_branches`, versión de reglas vigente (`effective_until IS NULL`) y `cooldownMinutes` (en `VISITS`).
6. Cálculo de recompensa en el servidor (nunca se confía en cálculos del cliente).
7. Inserción en `commercial_operations` y movimiento inmutable en `loyalty_ledger`.
8. Actualización de `loyalty_accounts` (`balance`, `lifetime_earned`/`lifetime_redeemed`, `balance_version + 1`).
9. Desbloqueo o canje de `reward_entitlements` cuando aplique.
10. Inserción de eventos en `outbox_events` (`loyalty.transaction.completed`, `loyalty.balance.updated`, `reward.unlocked`, `reward.redeemed`).

Si cualquier paso falla, PostgreSQL revierte la transacción completa.

---

## 4. Inmutabilidad, Reversiones y Versionado de Reglas

- **Libro mayor inmutable**: `trg_loyalty_ledger_immutable` bloquea cualquier `UPDATE` o `DELETE` sobre `loyalty_ledger`.
- **Política de reversión (`rpc_loyalty_reverse`)**:
  - Solo `OWNER`/`ADMIN`, con motivo obligatorio (`>= 3` caracteres) y prevención de doble reversión (`uq_commercial_operations_single_reversal`).
  - Marca la operación original como `REVERSED`, crea una nueva operación `REVERSAL` vinculada vía `original_operation_id`, revoca entitlements aún `AVAILABLE` e inserta movimientos compensatorios en `loyalty_ledger`.
  - **Protección ante premio consumido**: si un entitlement generado ya fue `REDEEMED` o la reversión dejaría `balance < 0`, la reversión automática se bloquea explícitamente y se requiere un `ADJUSTMENT` administrativo auditado (`rpc_loyalty_adjust`).
- **Cambios de reglas sin efecto retroactivo**: editar reglas cierra la versión anterior (`effective_until = now()`) e inserta `version + 1`. Las transacciones históricas conservan su `program_version_id` original.
