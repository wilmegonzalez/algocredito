# Flujo contable

## Principios

- Los módulos operativos no conocen cuentas. Declaran «ocurrió esta
  operación, por este importe, referenciando este registro»
  (`accounting-ledger.service.ts:recordAccountingEvent`) dentro de la misma
  transacción que confirma el hecho. Qué cuenta se debita y cuál se acredita
  lo resuelve `accounting_operation_mappings` por tenant, sucursal (o
  global), tipo de operación y moneda (`accounting.repository.ts:resolveMapping`).
- **Sin mapeo no hay asiento y no se inventa cuenta**: el hecho queda en
  `accounting_unmapped_operations` (estado `PENDING`) con auditoría
  `ACCOUNTING_OPERATION_UNMAPPED`; la operación de origen **no** se bloquea.
  El contable configura el mapeo y resuelve la cola
  (`accounting.service.ts`, `ACCOUNTING_MAPPING_STILL_MISSING` si sigue sin
  mapeo).
- Un asiento `POSTING` tiene al menos dos líneas, debe y haber iguales al
  importe (`trigger accounting_entry_balanced_120`, también desde el
  asiento para que ninguno quede sin líneas); sus cuentas están activas y
  admiten líneas; nunca se edita ni se borra (`accounting_entry_guard_063`,
  `accounting_entry_no_delete_063`, `accounting_line_immutable_063`); solo
  pasa a `REVERSED` con su asiento de reverso enlazado
  (`accounting_entry_reversal_guard_120`).
- Su origen es uno de los hechos formales del sistema
  (`accounting_entry_source_valid_120`); no existe journal manual, ni en la
  aplicación ni por SQL. Las cuentas controladas por un subledger
  (`controlled_by` `CASH`, `LOANS`, `BANK`) solo reciben líneas de los hechos
  de ese subledger (`accounting_line_guard_120`).
- Un `CHECKPOINT` (cierres de caja y de bóveda) no tiene líneas ni mueve
  cuentas; deja constancia auditable.
- Clave de idempotencia `tipo:origen:id` única por tenant
  (`UNIQUE accounting_journal_entries_tenant_id_idempotency_key_key`):
  repetir la operación nunca duplica el asiento ni la incidencia.
- El período contable de la fecha operativa debe estar `OPEN`
  (`trigger accounting_entry_period_open_063` → `ACCOUNTING_PERIOD_CLOSED`).

Las cuentas citadas abajo son las **del plan sembrado por defecto**
(`seedDefaultAccounting`: 1100 bóveda, 1105 caja del cajero, 1108 custodia
del oficial, 1120 bancos, 1200 cartera, 4900 ingresos por sobrantes, 5900
gastos por faltantes). Un tenant puede remapearlas; el sistema solo sabe el
tipo de operación.

## El método decide el tipo de operación

`accounting-ledger.service.ts`:

```
paymentOperationType(method):
  CASH                                   -> LOAN_PAYMENT
  CARD                                   -> LOAN_PAYMENT_CARD
  TRANSFER, BANK_DEPOSIT, CHECK,
  DIRECT_DEBIT, DIGITAL, OTHER, resto    -> LOAN_PAYMENT_BANK

disbursementOperationType(method):
  CASH                                   -> LOAN_DISBURSEMENT_CASH
  TRANSFER, CHECK                        -> LOAN_DISBURSEMENT
```

(ADR-003.) Los reversos buscan el asiento primero por el tipo que
corresponde al método y, si no existe, por el tipo histórico anterior a 118
(`legacyOperationTypes: ['LOAN_PAYMENT']` / `['LOAN_DISBURSEMENT']`), para
que un cobro bancario asentado en agosto de 2026 como `LOAN_PAYMENT` pueda
reversarse.

## Catálogo de operaciones

`CHECK accounting_entry_operation_valid_118` y
`accounting_mapping_operation_valid_118` admiten exactamente estos tipos.

| Tipo | Hecho que lo produce | Origen (`source_type`) | Mapeo por defecto (Dr / Cr) |
|---|---|---|---|
| `VAULT_FUNDING` | `fundVault` | `cash_vault_movement` | 1100 / 1120 |
| `VAULT_WITHDRAWAL` | `withdrawVault` | `cash_vault_movement` | 1120 / 1100 |
| `OFFICER_FUNDING` | `openCustody`; recepción `VAULT_TO_OFFICER` | `cash_vault_movement`; `cash_transfer` | 1108 / 1100 |
| `CASHIER_FUNDING` | confirmación de entrega `OPENING`/`ADDITIONAL`; recepción `OFFICER_TO_CASHIER` | `cash_fund_delivery`; `cash_transfer` | 1105 / 1108 |
| `CASHIER_FUND_RETURN` | confirmación de devolución `RETURN`; recepción `CASHIER_TO_OFFICER` | `cash_fund_delivery`; `cash_transfer` | 1108 / 1105 |
| `OFFICER_FUND_RETURN` | `closeCustody` (remanente); recepción `OFFICER_TO_VAULT` | `cash_vault_movement`; `cash_transfer` | 1100 / 1108 |
| `LOAN_PAYMENT` | cobro `CASH` | `payment` | 1105 / 1200 |
| `LOAN_PAYMENT_BANK` | cobro `TRANSFER`, `BANK_DEPOSIT`, `CHECK`, `DIRECT_DEBIT`, `DIGITAL`, `OTHER` | `payment` | 1120 / 1200 |
| `LOAN_PAYMENT_CARD` | cobro `CARD` | `payment` | **sin mapeo por defecto** → `UNMAPPED` hasta que el contable configure la cuenta de compensación del adquirente |
| `LOAN_DISBURSEMENT_CASH` | desembolso `CASH` | `loan_disbursement` | 1200 / 1105 |
| `LOAN_DISBURSEMENT` | desembolso `TRANSFER`/`CHECK` | `loan_disbursement` | 1200 / 1120 |
| `CASH_INFLOW` | movimiento de caja entrante (`ADDITIONAL_FUND` sin cajero, `OTHER`, …) | `cash_movement` | 1105 / 1120 |
| `CASH_OUTFLOW` | movimiento de caja saliente (`AUTHORIZED_EXPENSE`, `WITHDRAWAL`, …) | `cash_movement` | 1120 / 1105 |
| `BANK_DEPOSIT` | movimiento `DEPOSIT` `OUTFLOW` | `cash_movement` | 1120 / 1105 |
| `BANK_WITHDRAWAL` | movimiento `WITHDRAWAL` `INFLOW` | `cash_movement` | 1105 / 1120 |
| `CASH_TRANSFER` | recepción `VAULT_TO_VAULT` / `EXTRAORDINARY` (débito en la sucursal que recibe, crédito en la que envía) | `cash_transfer` | 1100 / 1100 |
| `SHORTAGE` / `OVERAGE` | cierre de expediente `custody_kind = 'VAULT'` | `cash_reconciliation_difference` | 5900 / 1100 · 1100 / 4900 |
| `CASHIER_SHORTAGE` / `CASHIER_OVERAGE` | cierre de expediente `CASHIER` | `cash_reconciliation_difference` | 5900 / 1105 · 1105 / 4900 |
| `OFFICER_SHORTAGE` / `OFFICER_OVERAGE` | cierre de expediente `OFFICER` | `cash_reconciliation_difference` | 5900 / 1108 · 1108 / 4900 |
| `CASHIER_CLOSURE` | cierre de jornada (checkpoint) | `cash_session_closure` | sin líneas |
| `VAULT_CLOSURE` | cierre de día de bóveda; cierre de custodia (checkpoint) | `cash_vault_day`; `cash_officer_custody` | sin líneas |

Los expedientes `TRANSIT` y `HANDOFF` no generan asiento: en el primero el
dinero vuelve por su traspaso; en el segundo nada cambió de manos.

## El hecho contable (120)

Cada operación posteable crea primero su fila en `accounting_events`
(`tipo:origen:id`, fecha de negocio, importe, `control_role` y componentes
del reparto) y solo después su asiento. Estados: `PENDING` al nacer;
`UNMAPPED` si falta la cuenta de algún rol o mapeo (con su fila en la cola
de Pendientes); `POSTED` con su único asiento; `REVERSED` con un evento y
asiento de reverso enlazados. `READY` está reservado y no se usa. Un
reintento devuelve el evento existente; uno `UNMAPPED` se vuelve a intentar
con la misma identidad y el mismo reparto (`retryAccountingEvent`, que es lo
que ejecuta «Resolver» en Pendientes).

## Cobros: asiento por reparto real (120)

Un cobro no se asienta con un par fijo de cuentas. Pagos escribe el reparto
en `payment_allocations` (capital, interés, mora, cargos) y contabilidad lo
copia línea a línea con los **roles de cuenta** (`accounting_account_roles`):

```
Dr  PAYMENT_<MEDIO>_CONTROL      total del cobro       (1105 efectivo · 1120 banco · tarjeta sin cuenta por defecto)
Cr  LOAN_PRINCIPAL_RECEIVABLE    capital               (1200)
Cr  INTEREST_INCOME              interés               (4100)
Cr  LATE_FEE_INCOME              mora                  (4200)
Cr  OTHER_CHARGE_INCOME          cargos                (4300)
```

Solo aparecen las líneas con importe. Si falta la cuenta de cualquier rol
necesario, no hay asiento parcial: el evento entero queda `UNMAPPED` y la
fila de Pendientes dice qué rol falta. El `operation_type` del cobro sigue
siendo `LOAN_PAYMENT` / `LOAN_PAYMENT_BANK` / `LOAN_PAYMENT_CARD` a efectos de
reporte y de reverso; los mapeos por tipo de esos tres ya no se usan para
asentar cobros nuevos (siguen valiendo para reversar los anteriores a 120,
que se asentaron con dos líneas).

Ejemplo real (`test/postgres-accounting-core.test.ts` §1): cuota vencida de
100 de capital, 8 de interés y penalidad fija de 2; cobro de 110 en
efectivo dentro de la jornada del cajero:

```
Dr 1105 110.00 · Cr 1200 100.00 · Cr 4100 8.00 · Cr 4200 2.00
```

y su anulación, con las cuatro líneas invertidas y el original REVERSED.

## Casos por método

### CASH

```
Cobro en efectivo          LOAN_PAYMENT              Dr 1105 total · Cr 1200 capital · Cr 4100 interés · Cr 4200 mora · Cr 4300 cargos
Anulación del cobro        REVERSAL:<asiento>        líneas invertidas (original -> REVERSED)
Desembolso en efectivo     LOAN_DISBURSEMENT_CASH    Dr 1200  Cr 1105
Reverso del desembolso     REVERSAL:<asiento>        Dr 1105  Cr 1200   (original -> REVERSED)
```

Un cobro en efectivo exige jornada abierta mientras el módulo de Caja esté
activo (`CASH_SESSION_REQUIRED`, ADR-008): sin movimiento de caja y sin
custodia no hay entrada a 1105. Con el módulo apagado no existe libro físico
y el cobro manual (`DIRECT_OWNER`/`DIRECT_BYPASS`) se asienta igual.

El movimiento de caja y el asiento comparten `source_id`: el cobro
(`payment.id`) o el desembolso (`loan_disbursement.id`). El movimiento de
caja del desembolso lleva `source_type = 'loan_disbursement'` y el mismo
id como `idempotency_key`.

### BANK / TRANSFER

```
Cobro por transferencia    LOAN_PAYMENT_BANK         Dr 1120 total · Cr 1200 · Cr 4100 · Cr 4200 · Cr 4300 (por reparto)
Desembolso por transferencia o cheque
                           LOAN_DISBURSEMENT         Dr 1200  Cr 1120
Depósito desde caja        BANK_DEPOSIT              Dr 1120  Cr 1105
Retiro del banco a caja    BANK_WITHDRAWAL           Dr 1105  Cr 1120
```

No existe libro físico bancario en este dominio: `BANK` es un lugar solo
contable.

### CARD

```
Cobro con tarjeta          LOAN_PAYMENT_CARD         rol PAYMENT_CARD_CONTROL sin cuenta por defecto
                                                     -> evento UNMAPPED + accounting_unmapped_operations (PENDING)
```

Cuando el contable asigna la cuenta de compensación del adquirente al rol
`PAYMENT_CARD_CONTROL` y resuelve la cola, el mismo evento se asienta con su
reparto guardado. Nunca cae automáticamente al banco. Mientras tanto la
anulación del cobro devuelve `NOT_POSTED` y no crea reverso.

### Sobrantes y faltantes

Qué cuenta de efectivo se ajusta lo decide `custody_kind` del expediente,
nunca un parámetro del cliente (ADR-003, H1):

```
Faltante de cajero         CASHIER_SHORTAGE          Dr 5900  Cr 1105   + FORMAL_ADJUSTMENT OUT en la jornada
Sobrante de cajero         CASHIER_OVERAGE           Dr 1105  Cr 4900   + FORMAL_ADJUSTMENT IN  en la jornada
Faltante de oficial        OFFICER_SHORTAGE          Dr 5900  Cr 1108   (sin movimiento físico)
Sobrante de oficial        OFFICER_OVERAGE           Dr 1108  Cr 4900
Faltante de bóveda         SHORTAGE                  Dr 5900  Cr 1100   + FORMAL_ADJUSTMENT OUT en bóveda
Sobrante de bóveda         OVERAGE                   Dr 1100  Cr 4900   + FORMAL_ADJUSTMENT IN  en bóveda
```

Tras compensar un faltante de cajero de 2.000 sobre un esperado de 210.000:
la jornada espera 208.000, el oficial recibe físicamente 208.000, 1105 queda
en 0,00 al cerrar y 1100 no se mueve. Demostrado en
`test/postgres-cash-services.test.ts §6`.

### Reverso

`accounting-ledger.service.ts:reverseAccountingEvent`:

1. Localiza el asiento original por clave (tipo del método, luego tipos
   históricos). Si no existe → `{ reversed: false, reason: 'NOT_POSTED' }`
   (el hecho nunca se contabilizó por falta de mapeo). Si ya está
   `REVERSED` → `ALREADY_REVERSED`.
2. Inserta un asiento con clave `REVERSAL:<id original>` (idempotente), el
   mismo `entry_kind`, importe y cuentas, con cada línea en sentido
   contrario, y `reversal_of_entry_id` apuntando al original.
3. Marca el original `REVERSED` con `reversed_by_entry_id`. La base impide
   marcarlo dos veces o cambiar el enlace (`accounting_entry_guard_063`).

El original nunca se edita. Un asiento ya exportado no cambia de lote
(`ACCOUNTING_ENTRY_ALREADY_EXPORTED`).

Quién invoca el reverso y cuándo:

| Hecho reversado | Quién | Además del asiento |
|---|---|---|
| Cobro anulado | `payment-void.service.ts` | billetes `PAYMENT_VOID` si la jornada sigue abierta; ajuste posterior si no |
| Desembolso en efectivo reversado | `financial-operations.service.ts` | movimiento de caja `INFLOW` con origen `loan_disbursement_reversal` y billetes `LOAN_DISBURSEMENT_REVERSAL`; jornada abierta obligatoria |
| Movimiento de caja reversado | `cash.service.ts:reverseMovement` | original `REVERSED`; billetes `CASH_MOVEMENT_REVERSAL` |
| Traspaso reversado | `cash-transfers.service.ts:reverseTransfer` | traspaso inverso nuevo que mueve el dinero de vuelta |

## Hechos de negocio fuera de Caja y Pagos (121)

La matriz completa está en `ACCOUNTING_EVENT_COVERAGE.md`. Resumen de las
políticas vigentes, confirmadas contra el código y probadas:

### Interés y mora: al cobro (cash-basis)

No existe devengo automático ni cuenta por cobrar de interés o mora. La
mora es derivada (días de atraso contra la fecha operativa, menos lo
cobrado y lo condonado). El único camino que acredita `INTEREST_INCOME`,
`LATE_FEE_INCOME` y `OTHER_CHARGE_INCOME` es el registro de pagos, con lo
que `payment_allocations` escribió. Una condonación de mora
(`loan_late_fee_waivers`) no toca el mayor porque nunca hubo ingreso
reconocido; queda trazada en su tabla y en auditoría.

### Cargos de originación

El producto suma sus cargos a la primera cuota. El desembolso saca el
capital íntegro (efectivo o banco) y el cargo se reconoce al cobrarse.
Retener el cargo del desembolso o sumarlo al capital no está modelado:
bloqueo de negocio/configuración, no se inventa.

### Reestructuración y refinanciación

```
Δ = capital del préstamo resultante − (capital del sustituido − capital cobrado en pagos confirmados)
Δ = 0   →  evento LOAN_WORKOUT en NO_GL_EFFECT, sin asiento
Δ > 0   →  Dr LOAN_PRINCIPAL_RECEIVABLE Δ / Cr WORKOUT_CAPITALIZATION Δ
Δ < 0   →  Dr WORKOUT_PRINCIPAL_WRITEDOWN |Δ| / Cr LOAN_PRINCIPAL_RECEIVABLE |Δ|
```

Sin movimiento de caja: el desembolso que crea el workout es interno
(`origin = 'WORKOUT_RESTRUCTURE_INTERNAL'`, método `INTERNAL`), no se
contabiliza como salida, no entra en el flujo de caja de los reportes y no
se revierte. Los roles WORKOUT_* no tienen cuenta por defecto: hasta que el
contable los asigne, el hecho queda UNMAPPED y visible; al asignarlos, la
cola lo asienta con el mismo reparto y la cartera vuelve a cuadrar.

### Nómina

```
APROBAR  →  Dr PAYROLL_EXPENSE bruto
            Cr PAYROLL_NET_PAYABLE neto
            Cr PAYROLL_DEDUCTIONS_PAYABLE retenciones (deducciones sin adelanto)
            Cr EMPLOYEE_ADVANCES_RECEIVABLE adelantos descontados
ANULAR (aprobada)  →  reverso línea a línea (o CANCELED si seguía UNMAPPED)
CERRAR             →  sin asiento: el módulo no registra medio ni cuenta de pago
```

Roles sin cuenta por defecto. Bloqueos: pago de nómina y otorgamiento de
adelantos no pasan por caja ni banco.

### Anulación de un hecho que esperaba cuenta

Reversar un hecho UNMAPPED lo deja `CANCELED` y cierra su pendiente en la
cola (`accounting_unmapped_operations.status = 'CANCELED'`). Nunca se
asienta un cobro anulado.

### Conciliación de cartera

`GET /accounting/reports/loans-reconciliation`: Σ capital vivo del
subledger contra el saldo de la cuenta del rol `LOAN_PRINCIPAL_RECEIVABLE`
por sucursal y moneda; descuadres con causa (`PENDING_EVENTS`,
`ROLE_NOT_CONFIGURED`, `MISMATCH`), sin ajuste automático.

## Períodos, reportes y control (122/124)

### Cierre y reapertura

`OPEN → CLOSING → CLOSED`; reabrir exige motivo (`CLOSED → REOPENED`) y el
período vuelve a cerrarse por el mismo camino. Desde la 124 el cierre lo
decide la base: `accounting_period_close_124` bloquea la fila del período,
calcula los bloqueadores para **toda la empresa** —nunca la sucursal del
solicitante— (hechos UNMAPPED o sin asentar, hechos contables sin hecho de
negocio, hechos de negocio sin evento —incluidos los traslados de
préstamo—, reversos inconsistentes, asientos inválidos o con fecha fuera de
su período, nóminas sin devengar, cartera y caja descuadradas, días de
bóveda abiertos) y solo sin ellos pasa a CLOSED con su rastro; con
bloqueadores nada cambia, los devuelve y el intento se audita. Ningún
preflight enviado por el cliente se acepta. La base rechaza cualquier cambio
de estado fuera del flujo formal (detectado por la pila de llamadas, no por
un GUC), ningún hecho nuevo nace con fecha en un período CLOSING/CLOSED
(toma la fila del período al nacer, aunque fuera a quedar UNMAPPED) y
ningún asiento entra en ellos (`ACCOUNTING_PERIOD_CLOSED`, traducido a
error de dominio).

### Reverso de un asiento de período cerrado

El reverso se asienta con la fecha operativa del día en que se reversa, en
el período de esa fecha; si no admite asientos, la anulación no se
confirma. El original conserva su fecha y su período, pasa a REVERSED y
queda enlazado (`reversal_of_entry_id`). Nunca se reabre en silencio.

### Reporte, balance de comprobación y mayor

```
grossPostings       = Σ asientos POSTING del rango (originales + reversos)
reversals           = Σ asientos que reversan otro (= reversalsInPeriod)
reversedAmount      = Σ originales que quedaron REVERSED (estado actual)
netEffect           = Σ asientos POSTED que no son reverso (= currentNetEffect)
activityInPeriod    = Σ originales fechados en el rango, cualquiera que sea su
                      estado hoy (cifra histórica estable, 124)
reversalsInPeriod   = Σ reversos fechados en el rango (estable, 124)
subsequentReversals = Σ originales del rango reversados por asientos fechados
                      después del rango (información, no reescritura, 124)
```

Un reverso asentado en un período posterior no cambia `activityInPeriod`
ni `reversalsInPeriod` del período cerrado: aparece en
`subsequentReversals` y baja `currentNetEffect`. El balance de
comprobación del período cerrado no cambia nunca.

Balance de comprobación (`/accounting/reports/trial-balance`): por cuenta y
moneda, saldo inicial, débitos y créditos del rango y saldo final; en el
total de la empresa Σ débitos = Σ créditos. Mayor
(`/accounting/ledger?accountId`): fecha de negocio, momento del asiento,
asiento, hecho, origen, descripción, débito, crédito y saldo corrido; para
caja, referencia al movimiento físico.

### Sucursal por línea

```
Cobro de un préstamo de NORTE cobrado en PRINCIPAL:
  Dr 1120 @PRINCIPAL 5,000 · Cr 1200 @NORTE 4,500 · Cr 4100 @NORTE 500
Traspaso de bóveda PRINCIPAL → NORTE 100,000:
  Dr 1100 @NORTE 100,000 · Cr 1100 @PRINCIPAL 100,000
```

La conciliación de cartera y la de caja leen la sucursal de la línea. No hay
cuenta puente: el balance de una sucursal sola muestra su
`interbranchPosition` (débitos − créditos) y el total de la empresa cuadra.

### Conciliación de caja física

Bóveda (libro de bóveda), gavetas (inventario de billetes de caja) y
oficiales (libro de billetes del oficial) contra las cuentas de los roles
`VAULT_CASH_CONTROL`, `CASHIER_CASH_CONTROL`, `OFFICER_CASH_CONTROL`, por
sucursal y moneda y en total. Descuadre = excepción; nunca ajuste.

### Adelantos y cargos: fail closed

`EMPLOYEE_ADVANCES_RECEIVABLE` no se asigna (`ACCOUNTING_ROLE_BLOCKED`): el
descuento del adelanto va al neto por pagar hasta que exista un flujo de
otorgamiento con caja. Un cargo con `collection` distinto de
`FIRST_INSTALLMENT` se rechaza al configurar, crear y desembolsar.

## Verificación

`test/postgres-cash-services.test.ts` comprueba, asiento por asiento, tipo,
estado `POSTED`/`REVERSED`, importe, cuenta debitada y acreditada y número
de asientos por origen (`journal(tenant, sourceType, sourceId)`), y los
saldos por cuenta al final (`balances`). `test/postgres-accounting.test.ts`
cubre balance, idempotencia, período cerrado, inmutabilidad y exportación.
`test/helpers/cash-fixture.ts` siembra el plan y los mapeos como el alta
real, de modo que ningún PASS depende de operaciones `UNMAPPED` salvo la
tarjeta, que se comprueba explícitamente como `UNMAPPED`.
`test/postgres-accounting-coverage.test.ts` recorre desembolso, cobro,
anulación, tres workouts, cobro anulado sin cuenta, mora y condonación,
cargo de originación y nómina, comprobando evento + asiento + subledger y
la cobertura vacía tras cada hecho; `deployment/tests/accounting-backfill-121.test.sh`
ejecuta la migración 121 sobre datos anteriores a ella.
`test/postgres-accounting-close.test.ts` recorre dos sucursales (traspaso
de bóveda, cobro cruzado, desembolso en efectivo), las conciliaciones por
sucursal, el balance de comprobación, el mayor y el ciclo completo de
cierre: bloqueadores, cierre válido, reapertura con motivo, guardas SQL y
reverso de un cobro de período cerrado.
