# Cobertura contable de los hechos de negocio (schema 128)

Esta matriz es la autoridad de la regla ACC-INV-013: **todo hecho financiero
real que altera un subledger es de una de estas cuatro clases, y los de la
clase A tienen siempre su fila en `accounting_events`**, que termina POSTED
o UNMAPPED (o NO_GL_EFFECT cuando el hecho no cambia ninguna cuenta) y,
si el hecho se deshace, REVERSED o CANCELED. Nunca invisible.

Clases: **A** contabilizable (evento obligatorio) · **B** solo subledger ·
**C** solo datos maestros · **D** no implementado / no aplica.

La consulta `accountingCoverage` (`accounting.repository.ts`) implementa
esta matriz y `GET /accounting/reports/unaccounted` la expone; la
verificación 121 comprueba las filas de workouts, nóminas, UNMAPPED y
cobros anulados empresa por empresa. Cada fila cita la prueba que la
ejecuta contra PostgreSQL real.

## Matriz

| Hecho de negocio | Clase | OperationType | Componentes | Roles / mapeo | Efecto caja/banco | Asiento esperado | Conciliación de cartera | Estado esperado del evento | Test |
|---|---|---|---|---|---|---|---|---|---|
| Desembolso real por banco (`loan_disbursements` CONFIRMED, origen REAL, método TRANSFER/CHECK) | A | LOAN_DISBURSEMENT | — | mapeo por tipo | Banco −capital | Dr 1200 / Cr 1120 | +capital | POSTED / UNMAPPED | coverage §1 |
| Desembolso real en efectivo (método CASH) | A | LOAN_DISBURSEMENT_CASH | — | mapeo por tipo | Caja −capital (cash_movement LOAN_DISBURSEMENT, cubierto por el desembolso) | Dr 1200 / Cr 1105 | +capital | POSTED / UNMAPPED | coverage §5; cash-services §5 |
| Reverso de desembolso (`REVERSED`) | A | (mismo) | — | — | devuelve caja/banco | líneas invertidas | −capital | original REVERSED (o CANCELED si estaba UNMAPPED) | cash-services §5 |
| Desembolso interno de workout (origen WORKOUT_RESTRUCTURE_INTERNAL, método INTERNAL) | B (cubierto por el workout) | — | — | — | **ninguno** (sin cash_movement, fuera del flujo de caja de reportes, sin reverso) | ninguno | (lo asienta el workout) | sin evento propio | coverage §2 |
| Cobro confirmado (`payments` CONFIRMED) | A | LOAN_PAYMENT / _BANK / _CARD según método | PRINCIPAL, INTEREST, LATE_FEE, CHARGES, OTHER desde `payment_allocations` | control: PAYMENT_CASH/BANK/CARD_CONTROL; LOAN_PRINCIPAL_RECEIVABLE, INTEREST_INCOME, LATE_FEE_INCOME, OTHER_CHARGE_INCOME | Caja/Banco +importe | Dr medio / Cr 1200 capital, Cr 4100 interés, Cr 4200 mora, Cr 4300 cargos | −capital | POSTED / UNMAPPED | coverage §1, §4, §5; core §1–§2 |
| Anulación de cobro (`VOIDED`) | A | (mismo) | (mismos) | — | Caja/Banco −importe | líneas invertidas | +capital | REVERSED, o CANCELED si esperaba cuenta | coverage §1, §3; core §1 |
| Reconocimiento de interés | A (dentro del cobro) | — | INTEREST | INTEREST_INCOME | — | Cr 4100 solo lo cobrado | — | — | coverage §1 (4100 = interés cobrado, 0 tras anular) |
| Mora generada (derivada, no almacenada) | B | — | — | — | — | ninguno (no hay receivable de mora) | — | sin evento | coverage §4 (4200 = 0 hasta cobrar) |
| Mora cobrada | A (dentro del cobro) | — | LATE_FEE | LATE_FEE_INCOME | — | Cr 4200 solo lo cobrado | — | — | coverage §4; core §1 |
| Condonación de mora (`loan_late_fee_waivers`) | B (trazable: fila + auditoría LOAN_LATE_FEE_WAIVED) | — | — | — | — | ninguno: la mora nunca se reconoció | — | sin evento | coverage §4 |
| Cargo de originación (sumado a la primera cuota) | A (dentro del cobro) | — | CHARGES | OTHER_CHARGE_INCOME | el desembolso saca el capital íntegro | Cr 4300 al cobrarse | — | — | coverage §5 |
| Cargo retenido del desembolso / sumado al capital | D — **bloqueo de negocio/configuración**: el modelo no lo representa | — | — | — | — | — | — | — | — |
| Reestructuración / refinanciación aplicada (`loan_workouts` APPLIED; 122: capital propuesto ≤ vivo + capitalizable) | A | LOAN_WORKOUT | PRINCIPAL_INCREASE + CAPITALIZATION, o PRINCIPAL_DECREASE + WRITEDOWN, o ninguno | LOAN_PRINCIPAL_RECEIVABLE, WORKOUT_CAPITALIZATION, WORKOUT_PRINCIPAL_WRITEDOWN (sin cuenta por defecto) | **ninguno** | Dr 1200 / Cr capitalización · Dr condonación / Cr 1200 · ninguno | subledger antes = mayor antes; después = después (Δ = capital nuevo − capital vivo) | POSTED / UNMAPPED / NO_GL_EFFECT | coverage §2; backfill |
| Descuento comercial | D — no existe en el producto | — | — | — | — | — | — | — | — |
| Castigo de cartera (write-off) / recuperación | D — no existe en el producto; no se inventa | — | — | — | — | — | — | — | — |
| Diferencia de caja cerrada con compensatorio (`cash_reconciliation_differences` CLOSED con movimiento o custodia OFFICER) | A | SHORTAGE/OVERAGE, CASHIER_*, OFFICER_* | — | mapeo por tipo | según compensatorio | mapeo | — | POSTED / UNMAPPED | cash-services §6, §12; contract-gaps |
| Fondeo / retiro de bóveda, asignación y devolución de oficial (`cash_vault_movements` POSTED con origen propio) | A | VAULT_FUNDING, VAULT_WITHDRAWAL, OFFICER_FUNDING, OFFICER_FUND_RETURN | — | mapeo por tipo | Bóveda ± | mapeo | — | POSTED / UNMAPPED | cash-services §1, §7; core §1 |
| Entrega de fondos confirmada (`cash_fund_deliveries` CONFIRMED) | A | CASHIER_FUNDING / CASHIER_FUND_RETURN | — | mapeo por tipo | Caja ± | mapeo | — | POSTED / UNMAPPED | cash-services §2; coverage §1 (cobertura vacía tras confirmar) |
| Traspaso despachado (`cash_transfers` DISPATCHED, 128) | A | CASH_TRANSFER_DISPATCH | TRANSIT_CASH_IN + custodia de origen (`VAULT_CASH_OUT` / `CASHIER_CASH_OUT` / `OFFICER_CASH_OUT`) | `CASH_IN_TRANSIT_CONTROL` + control de la custodia de origen | entre custodias | roles | — | POSTED / UNMAPPED; REVERSED al devolverlo a su origen | S128§4; I128 |
| Traspaso recibido (`cash_transfers` RECEIVED/RECONCILED, 128) | A | CASH_TRANSFER_RECEIPT | custodia de destino (`VAULT_CASH_IN` / `CASHIER_CASH_IN` / `OFFICER_CASH_IN`) + TRANSIT_CASH_OUT | control de la custodia de destino + `CASH_IN_TRANSIT_CONTROL` | entre custodias | roles | — | POSTED / UNMAPPED; REVERSED al reversar (con su tramo de despacho) | cash-services §9; S128§5–§6 |
| Reconocimiento de efectivo histórico (`cash_legacy_regularizations`, 128) | A | LEGACY_CASH_REGULARIZATION | LEGACY_CASH_IN + custodia (`CASHIER_CASH_OUT` / `VAULT_CASH_OUT` / `OFFICER_CASH_OUT`) | `LEGACY_CASH_OPENING` + control de la custodia | ninguno (no hay movimiento físico: por eso existe el trámite) | roles | — | POSTED / UNMAPPED | S128§1–§3; I128 |
| Movimiento de caja libre (`cash_movements` POSTED sin origen) | A | CASH_INFLOW / CASH_OUTFLOW / BANK_DEPOSIT / BANK_WITHDRAWAL | — | cuenta de caja y banco mapeado en 141 para depósito/retiro | Caja ± (banco ∓ en depósito/retiro) | Dr Banco / Cr Caja, o Dr Caja / Cr Banco, sin P&L | — | POSTED; REVERSED al reversar | cash-services §3; operational-accounting 141 |
| Cierre de caja / de bóveda | B (constancia CHECKPOINT sin líneas) | CASHIER_CLOSURE / VAULT_CLOSURE | — | — | — | CHECKPOINT | — | sin evento (asiento de constancia) | cash-services §7, §12 |
| Nómina aprobada (`payroll_periods` APPROVED/CLOSED) | A | PAYROLL_ACCRUAL | GROSS_EARNINGS, NET_PAYABLE, DEDUCTIONS_WITHHELD, ADVANCE_RECOVERY (memo: se acredita al neto, 122) | PAYROLL_EXPENSE, PAYROLL_NET_PAYABLE, PAYROLL_DEDUCTIONS_PAYABLE (sin cuenta por defecto); EMPLOYEE_ADVANCES_RECEIVABLE **bloqueado** | ninguno | Dr gasto bruto / Cr neto por pagar (neto + adelantos descontados), Cr retenciones | — | POSTED / UNMAPPED / NO_GL_EFFECT (bruto 0) | coverage §6; backfill |
| Nómina anulada tras aprobarse | A | PAYROLL_ACCRUAL | (mismos) | — | ninguno | líneas invertidas | — | REVERSED / CANCELED | coverage §6 |
| Traslado de préstamo entre sucursales (`loan_branch_transfers`, 124) | A | LOAN_BRANCH_TRANSFER | PRINCIPAL_DECREASE @ sucursal anterior, PRINCIPAL_INCREASE @ nueva (capital vivo) | LOAN_PRINCIPAL_RECEIVABLE (por sucursal) | ninguno | Dr cartera @ nueva / Cr cartera @ anterior; sin P&L, sin cuenta puente | cuadra por sucursal y en total | POSTED / UNMAPPED / NO_GL_EFFECT (sin capital vivo) | audit-fixes §2; backfill 124 |
| Cobro asentado antes de la 120 con interés/mora/cargos acreditados a la cartera (124) | A (corrección formal) | LOAN_PAYMENT_RECLASSIFICATION (mismo origen `payment`) | PRINCIPAL_INCREASE (no capital), INTEREST, LATE_FEE, CHARGES, OTHER | LOAN_PRINCIPAL_RECEIVABLE, INTEREST_INCOME, LATE_FEE_INCOME, OTHER_CHARGE_INCOME | ninguno | Dr cartera (no capital) / Cr ingresos; el asiento histórico no se toca | corrige el descuadre histórico | POSTED / UNMAPPED (sin cuenta para algún rol) | backfill 124; verify 124 |
| Pago bancario de nómina aprobado y devengado (`accounting_payroll_payments`, 141) | A | PAYROLL_PAYMENT | — | PAYROLL_NET_PAYABLE + banco mapeado | Banco −neto | Dr neto por pagar / Cr Banco | — | POSTED; uno por período | operational-accounting 141; bloqueado si hay adelantos |
| Gasto directo/pending (`accounting_operational_expenses`, 141) | A | OPERATIONAL_EXPENSE | — | cuenta de gasto/activo, impuesto, retención, cuenta por pagar o banco mapeado | banco −neto si directo | Dr gasto/activo e impuesto; Cr retención y Banco o cuenta por pagar | — | POSTED | operational-accounting 141 |
| Pago posterior de gasto (`accounting_operational_expense_payments`, 141) | A | OPERATIONAL_EXPENSE_PAYMENT | — | cuenta por pagar + Caja/Banco | Caja/Banco −neto | Dr cuenta por pagar / Cr Caja/Banco | — | POSTED; reverso si Caja revierte | operational-accounting 141 |
| Adelanto a empleado otorgado | D — **BUSINESS BLOCKER**: no pasa por caja ni banco; por eso `EMPLOYEE_ADVANCES_RECEIVABLE` no se asigna (122) y el descuento va al neto por pagar | — | — | — | — | — | — | — | — |
| Cargo `WITHHELD_FROM_DISBURSEMENT` / `CAPITALIZED` | D — **fail closed** (122): rechazado al configurar el producto, al crear y al desembolsar (`LOAN_CHARGE_COLLECTION_UNSUPPORTED`) | — | — | — | — | — | — | — | coverage §5; `products.schemas.ts` |
| Producto, plan de cuentas, mapeos, roles, cuotas del cronograma, cambio de tasa | C | — | — | — | — | — | — | — | — |

## Lectura de la cobertura

`accountingCoverage(from, to)` devuelve, por hecho, `problem`:

- `MISSING_EVENT`: el hecho exige evento y no lo tiene;
- `UNEXPECTED_STATUS`: hay evento pero su estado no corresponde al estado
  de negocio (por ejemplo, cobro `VOIDED` con evento `POSTED` o `UNMAPPED`).

Un hecho `UNMAPPED` **no** es un huérfano: es visible en su cola y se
resuelve asignando cuentas. La conciliación de cartera lo cuenta como
`pendingEvents` y explica el descuadre con `reason: 'PENDING_EVENTS'`.

La cobertura trabaja en las dos direcciones (124). Hecho → evento: la
lista anterior. Evento → hecho: ningún hecho contable ni asiento nace sin
su hecho de negocio (`accounting_source_exists_124`, guardas de inserción;
`ACCOUNTING_SOURCE_NOT_FOUND`), y si alguno existiera —datos anteriores,
origen borrado— es bloqueador del cierre (`ORPHAN_ACCOUNTING_EVENTS`) y hace
fallar la verificación 124.

Pago de nómina: `payroll_periods.status = CLOSED` significa **cerrada para
edición**, no pagada. Solo `accounting_payroll_payments` cancela la obligación
contra banco. El pago automático se bloquea cuando la nómina incluye
adelantos, pues falta el desembolso contable inicial (141).

## Conciliación de cartera

`loanReconciliation` (`GET /accounting/reports/loans-reconciliation`): por
sucursal y moneda, y total por moneda,

- `subledgerBalance` = Σ (capital − capital cobrado en pagos confirmados) de
  los préstamos DISBURSED/ACTIVE/DEFAULTED/PAID;
- `ledgerBalance` = débitos − créditos de las líneas POSTING sobre la
  cuenta que resuelve el rol `LOAN_PRINCIPAL_RECEIVABLE` (original y
  reverso se suman por separado: un cobro anulado neta cero);
- `exceptions` con `reason`: `PENDING_EVENTS`, `ROLE_NOT_CONFIGURED`,
  `MISMATCH`.

Probada después de desembolso, cobro capital+interés, anulación, workout
sin cambio, capitalización, refinanciación a la baja, cobro anulado sin
cuenta y desembolso con cargo (`test/postgres-accounting-coverage.test.ts`).
Un cobro recibido en una sucursal distinta de la del préstamo descuadra la
sucursal (no el total por moneda): es una limitación conocida del corte por
sucursal.
