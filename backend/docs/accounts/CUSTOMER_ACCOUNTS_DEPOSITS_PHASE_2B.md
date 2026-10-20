# Cuentas de Clientes — fase 2B: depósitos en efectivo

Estado: **IMPLEMENTADO LOCALMENTE (schema 163) — GO técnico local; no READY FOR
PRODUCTION.** Autorización del propietario (2026-10-18): «Autorizo la propuesta
completa». Entrada: HEAD `065aa02`, producto 1.4.3, schema 162. Base local
persistente: 163 aplicada el 2026-10-19 con autorización expresa, respaldo
completo restaurado y verificado
([informe](../../../deployment/reports/local-schema163-applied-2026-10-19.md)).
Los retiros (164) están en [fase 2C](CUSTOMER_ACCOUNTS_WITHDRAWALS_PHASE_2C.md).
Producción NO VERIFICADA.

## 1. Qué hace un depósito

`POST /api/accounts/:accountId/deposits` (permiso `accounts.deposits.create`)
confirma, en **una sola transacción y un solo `PoolClient`**, en este orden:

1. **Cuentas**: llave comercial, cuenta ACTIVE sin `NO_CREDITS`/`TOTAL`,
   depositante = titular vigente (`PRIMARY_HOLDER`) aprobado y con documento,
   autorización regulatoria firmada verificada, declaración de conflictos
   vigente y sin conflicto (sin excepción OWNER), umbral de doble control del
   producto (fallo cerrado: no existe todavía el flujo de aprobación).
2. **Caja** (`cash-account-deposit.service.receiveAccountDeposit`): jornada
   abierta del propio usuario (bloqueo `FOR UPDATE`), caja física ACTIVE, misma
   moneda, día no cerrado, sin arqueo abierto, límite `CASH_INFLOW`, recibido −
   cambio = importe con billetes del catálogo, cambio con existencias de la
   gaveta, CJ de la serie global, movimiento `CUSTOMER_ACCOUNT_DEPOSIT`
   (INFLOW, origen `customer_account_deposit`) y denominaciones
   `CUSTOMER_ACCOUNT_DEPOSIT` (IN) / `CUSTOMER_DEPOSIT_CHANGE` (OUT).
3. **Contabilidad**: hecho `CUSTOMER_ACCOUNT_DEPOSIT` con origen el movimiento
   de Caja (`cash_movement`) y asiento explícito por roles: **débito
   `CASHIER_CASH_CONTROL`** (sucursal de la caja) y **crédito
   `CUSTOMER_DEPOSITS_LIABILITY`** (sucursal de la cuenta). Nunca ingreso. Sin
   las dos cuentas → `ACCOUNT_DEPOSIT_ACCOUNTING_NOT_CONFIGURED` y ROLLBACK; no
   hay hecho UNMAPPED. Período cerrado → error de la base.
4. **Comprobante**: número de la serie `ACCOUNT_VOUCHER` (`MOV-{YYYY}-{SEQ:6}`,
   configurable en Numeraciones).
5. **Subledger**: crédito `CASH_DEPOSIT` con el hecho contable (guarda 162:
   bloqueo de la cuenta, estado, restricción, conflicto, secuencia).
6. **Depósito** (`customer_account_deposits`) que une las piezas y
   **comprobante** (`customer_account_vouchers`, snapshot inmutable con huella
   SHA-256), y auditoría `ACCOUNT_DEPOSIT_RECORDED`.

Orden de bloqueos: jornada de caja → período contable → cuenta.

## 2. Garantías en la base (163)

- `customer_account_deposit_guard_163` (BEFORE INSERT, invoker/RLS) exige que
  movimiento de Caja, denominaciones, hecho POSTED, asiento de exactamente dos
  líneas (débito a una cuenta con rol de caja de gaveta, crédito a un pasivo con
  rol de depósitos) y crédito del subledger correspondan al depósito: importe,
  moneda, fecha, jornada, CJ, titular, autorización y conflicto.
- Disparadores diferidos a COMMIT: un movimiento de Caja de depósito, un crédito
  `CASH_DEPOSIT`, un hecho `CUSTOMER_ACCOUNT_DEPOSIT` o un depósito sin su
  comprobante no llegan al COMMIT (`ACCOUNT_DEPOSIT_INCOMPLETE`).
- Depósitos y comprobantes: sin UPDATE/DELETE/TRUNCATE (también el dueño de los
  objetos); runtime solo SELECT/INSERT. FORCE RLS por empresa.
- Restricciones protegidas ampliadas con el **mismo nombre** (sus verificaciones
  históricas las siguen reconociendo) y solo con valores nuevos:
  `cash_movements_type_valid_116`, `cash_movements_source_valid_118`,
  `cash_denomination_movements_source_valid_118`,
  `accounting_event_operation_valid_140`, `accounting_entry_operation_valid_140`,
  `accounting_role_code_valid_140`, módulos de numeración; nueva
  `cash_movements_account_deposit_link_163`. `accounting_role_account_compatible_140`
  añade `CUSTOMER_DEPOSITS_LIABILITY` = pasivo de naturaleza acreedora.
- `account_movement_types`: solo `CASH_DEPOSIT` pasa a ENABLED y sigue exigiendo
  hecho contable; el resto RESERVED.

## 3. Diferencias con la propuesta autorizada (más acotadas)

| Propuesta | Implementado | Motivo |
| --- | --- | --- |
| Origen contable `customer_account_deposit` | Origen `cash_movement` (el movimiento de Caja) | Evita tocar `accounting_source_exists_124`, `accounting_line_guard_124` (cuentas controladas por Caja) y la lista de orígenes; la cadena hecho → movimiento → depósito queda trazada por clave foránea. |
| Añadir la operación a `ACCOUNTING_ROLE_OPERATION_TYPES` | No se añade | Ese arreglo gobierna el reintento de hechos UNMAPPED por componentes; un depósito nunca queda UNMAPPED. |
| Denominación de cambio `CUSTOMER_ACCOUNT_DEPOSIT_CHANGE` | `CUSTOMER_DEPOSIT_CHANGE` | `source_type` es varchar(30). |
| — | `GET /accounts/:id/deposits/context` | La pantalla obtiene jornadas propias y denominaciones sin requerir permisos de Caja. |
| — | Generador de baseline verifica cada versión ≥137 tras su SQL | Alineado con D-007 / `migrate.sh`: verify162 afirma CASH_DEPOSIT RESERVED, verdad de su versión. Sin editar verify162. |

## 4. Idempotencia y concurrencia

Clave UUID del cliente + huella del comando (cuenta, actor, titular, importe,
jornada, desglose ordenado, nota). Bloqueo consultivo por clave: doble clic o
reintento tras timeout devuelve el mismo depósito (HTTP 200 `replayed`), otra
huella → 409 `IDEMPOTENCY_CONFLICT`. El movimiento de Caja usa el id del
depósito como clave; el hecho contable, su clave canónica; el subledger, el id
del depósito: ninguna pieza se duplica.

## 5. Conciliación

`GET /accounts/ledger/reconciliation`: por moneda, Σ saldos del subledger frente
al saldo acreedor de las cuentas con rol `CUSTOMER_DEPOSITS_LIABILITY` (líneas
POSTING), diferencia y estado `RECONCILED`/`DIFFERENCE`/`NOT_CONFIGURED`, y
depósitos con piezas faltantes o incoherentes. Informa; no corrige. Un asiento
manual o de apertura sobre la cuenta de pasivo se reporta como diferencia (la
cuenta no está controlada por un subledger en 163: riesgo documentado).

## 6. Pantalla

Detalle de cuenta: «Depósitos en efectivo» (titular fijo, caja propia, importe,
recibido y cambio por denominación, revisión, confirmación, comprobante con
impresión y reimpresión desde el historial). Los totales de ayuda se calculan en
centavos `BigInt`; el servidor recalcula. `/cuentas`: aviso actualizado (solo
depósitos; retiros, transferencias, pagos e intereses no), filtros en una fila
(Buscar alineado) y campos con los tokens del tema, también en oscuro.

## 7. Validación (2026-10-19, clústeres desechables)

| Prueba | Resultado |
| --- | --- |
| `postgres-customer-accounts-deposits.test.ts` (25 escenarios y contexto, 24 nodos) | RED en 162 (rol de pasivo inexistente); GREEN 24/24 |
| PostgreSQL completo (P0-1…P0-4, Financial E2E incluidos) | 1170/1170, 0 FAIL/0 SKIP |
| Backend unit | 1048 PASS/0 FAIL/205 SKIP condicionales (204 raíces PG + 1 Dart) |
| Frontend | verify PASS; 1393/1394 (FAIL `employee-form-dialog` preexistente); build PASS |
| E2E Cuentas | Chromium 3/3, WebKit 1/1 (depósito real, comprobante, filtros claro/oscuro; RED visual del botón 40 px) |
| E2E Numeraciones | Chromium 3/3, WebKit 1/1 |
| Upgrade 162→163 | 2 RED + 4 PASS (runtime no dueño, inmutabilidad, repetición) |

Batería de migraciones (raíz candidata privada, luego publicada): baselines
140–162→163 23/23, historias 153/156–162 y v1/v2, upgrades 158→159 a 162→163,
instalación limpia y vacía, matriz, backup/restore runtime, roles contables,
clean-install y contrato de despliegue PASS. Catálogo y evidencia v163:
`deployment/reports/baseline-compatibility-evidence-v163.json`; política v162
archivada en `deployment/reports/baseline-compatibility-policy-v162.json`.

## 8. Límites y pendientes

- No implementado: retiros, transferencias, intereses, comisiones, sobregiros,
  pagos de préstamos desde cuentas, débitos automáticos, depositantes terceros,
  reverso de depósitos y doble control de producto (umbral → rechazo).
- La cuenta de pasivo no queda marcada `controlled_by` (requeriría tocar
  `accounting_line_guard_124`); la conciliación detecta movimientos ajenos. El
  cambio exacto se propuso en la fase 2C y el propietario lo difirió (sección 5
  de [fase 2C](CUSTOMER_ACCOUNTS_WITHDRAWALS_PHASE_2C.md)).
- Llave comercial: el contrato de AlgoBack no publica `accounts`; en CLOUD el
  aviso del plan se mantiene y no hay depósitos. No se tocó Billing/AlgoBack.
- Revisión 2026-10-19 (fase 2C): las restricciones ampliadas en 163 conservan
  todos sus valores previos y solo añadieron los del depósito (verify 163/164);
  préstamos sin cambios funcionales (suites P0 y Financial E2E en PostgreSQL
  completo).
