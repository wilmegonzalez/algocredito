# ADR-010 — Cierre de período con preflight, sucursal por línea y control contable

- Estado: vigente desde la migración 122 (septiembre de 2026).
- Complementa: ADR-008 (núcleo), ADR-009 (cobertura de hechos).

## Contexto

Con la 121 ningún hecho de negocio quedaba invisible, pero el mayor todavía
no era auditable de punta a punta:

1. Un período se cerraba con un clic: sin comprobar hechos sin cuenta,
   huérfanos ni conciliaciones; se reabría sin motivo; y por SQL se podía
   volver `CLOSED → OPEN` sin dejar rastro.
2. El reporte sumaba original y reverso como actividad (cobro 110 + reverso
   110 = 220 en dos transacciones).
3. El "balance general" era un balance de comprobación que además excluía
   los originales reversados e incluía sus reversos: descuadraba por diseño.
4. La conciliación de caja comparaba la bóveda contra el código `'1100'`
   fijo, y solo la bóveda.
5. Las líneas no tenían sucursal: un traspaso de bóveda a bóveda y un cobro
   de un préstamo de otra sucursal cuadraban en total y descuadraban por
   sucursal, sin forma de corregirlo.
6. `EMPLOYEE_ADVANCES_RECEIVABLE` podía acreditarse sin que existiera nunca
   el débito del adelanto (no hay flujo de otorgamiento con caja).
7. Un workout admitía cualquier `proposedPrincipal`, y `principalRemaining`
   confundía cargos con capital.
8. Un cargo "retenido del desembolso" o "capitalizado" no está modelado,
   pero nada impedía configurarlo y contabilizarlo como si lo estuviera.

## Decisión

1. **Períodos.** Máquina de estados `OPEN → CLOSING → CLOSED`, `CLOSED →
   REOPENED` (con motivo) `→ CLOSING → CLOSED`; `CLOSING → OPEN/REOPENED`
   solo como cierre abortado. Toda transición pasa por la función de la base
   `accounting_period_transition_122(tenant, período, estado, actor, motivo,
   preflight)`, que deja el testigo que exige `accounting_period_guard_122`
   y escribe `accounting_period_transitions` (inmutable). Un `UPDATE` directo
   del estado —incluido `CLOSED → OPEN`— lo rechaza PostgreSQL
   (`ACCOUNTING_PERIOD_WORKFLOW_REQUIRED`); `CLOSED → OPEN` no existe como
   transición ni por la función. Un asiento solo entra en OPEN o REOPENED
   (`accounting_entry_period_open_122`).
2. **Preflight.** El backend calcula los bloqueadores dentro de la misma
   transacción del cierre: hechos UNMAPPED o sin asentar del período,
   hechos de negocio sin evento o con estado indebido (cobertura), reversos
   inconsistentes, asientos inválidos, nóminas sin devengar, cartera
   descuadrada (total por moneda), caja descuadrada y días de bóveda
   abiertos (con el módulo activo). Con bloqueadores, la transacción se
   deshace entera (el período queda como estaba) y el intento se audita
   (`ACCOUNTING_PERIOD_CLOSE_BLOCKED`). Avisos, no bloqueos: cartera
   descuadrada solo por sucursal, módulo de Caja apagado, conciliación
   bancaria inexistente (no hay subledger bancario en el producto).
3. **Reverso de un período cerrado.** El reverso se asienta con la fecha
   operativa del día del reverso, en el período que la contiene; si ese
   período no admite asientos, la anulación del hecho de negocio no se
   confirma (`ACCOUNTING_PERIOD_CLOSED`, traducido a error de dominio). El
   original conserva su fecha de negocio y su período, pasa a REVERSED y
   queda enlazado. Nunca se reabre un período en silencio.
4. **Reporte.** Métricas explícitas: `grossPostings` (todos los asientos),
   `reversals` (asientos que reversan), `reversedAmount` (originales
   reversados), `netEffect` (vigente), `entries` y `effectiveEntries`.
5. **Balance de comprobación.** Por cuenta y moneda: saldo inicial (todo lo
   anterior al rango), débitos y créditos del rango y saldo final, solo
   desde líneas de asientos POSTING (originales y reversos por igual).
   Σ débitos = Σ créditos en el total de la empresa. El reporte
   `GENERAL_BALANCE` se llama ahora «Balance de comprobación» (código
   conservado por compatibilidad); no se implementa un estado de situación
   porque el plan no clasifica lo suficiente.
6. **Mayor por cuenta.** Fecha de negocio, momento de asiento, asiento,
   hecho, origen, descripción, débito, crédito y saldo corrido; para caja,
   referencia al movimiento físico (`physicalReference`).
7. **Sucursal por línea.** `accounting_journal_lines.branch_id` (NOT NULL) y
   `accounting_event_components.branch_id`. El medio de cobro está en la
   sucursal que cobró; la cartera y los ingresos, en la del préstamo; un
   traspaso de bóveda a bóveda acredita la caja de la sucursal origen y
   debita la de destino. Las conciliaciones por sucursal leen la sucursal de
   la línea. Sin cuenta puente inventada: el balance de una sucursal sola
   muestra su `interbranchPosition` (débitos − créditos) y el total cuadra.
8. **Conciliación de caja por roles.** `VAULT_CASH_CONTROL`,
   `CASHIER_CASH_CONTROL`, `OFFICER_CASH_CONTROL`, sembrados desde las
   cuentas controladas por Caja del alta (1100/1105/1108) y asignables por
   el contable. Subledgers: libro de bóveda, inventario de gavetas y libro de
   billetes del oficial (solo inserción). Por sucursal y moneda y total;
   nunca se ajusta.
9. **Adelantos.** `EMPLOYEE_ADVANCES_RECEIVABLE` no se puede asignar
   (`ACCOUNTING_ROLE_BLOCKED`): el otorgamiento del adelanto no pasa por
   caja ni banco. El componente `ADVANCE_RECOVERY` se guarda como hecho y se
   acredita al neto por pagar: el mayor muestra la obligación antes de
   compensar adelantos. Bloqueo de negocio documentado; el pago de nómina
   sigue NOT IMPLEMENTED / BUSINESS BLOCKER.
10. **Workouts.** `proposedPrincipal` ≤ capital vivo (capital − capital
    cobrado en pagos confirmados) + lo vencido no capital si se capitaliza
    (`PRINCIPAL_EXCEEDS_OUTSTANDING`); por debajo es condonación explícita
    (`principalWritedown` en la propuesta). Interés y cargos vencidos se
    calculan desde `payment_allocations`; los cargos no se mezclan con el
    capital salvo capitalización pedida.
11. **Cargos.** `collection` en el cargo del producto: solo
    `FIRST_INSTALLMENT` está soportado; `WITHHELD_FROM_DISBURSEMENT` y
    `CAPITALIZED` se rechazan con nombre al configurar y, si llegaran por
    otra vía, al crear o desembolsar (`LOAN_CHARGE_COLLECTION_UNSUPPORTED`).
12. **Errores.** Los `P0001` contables se traducen en el middleware a
    errores de dominio (`code` + mensaje); nunca llegan crudos a la pantalla.

## Consecuencias

- Migración 122 rellena `branch_id` en las líneas existentes desde su
  asiento (suspendiendo la guarda de inmutabilidad de líneas solo para eso y
  ejecutando las comprobaciones diferidas antes de alterar la tabla).
- Contabilidad → Control muestra cobertura, cartera, caja y balance de
  comprobación con estados OK / Pendiente / Sin cuenta / Descuadre; el
  cierre muestra los bloqueadores antes de pedir el motivo; reabrir exige
  motivo; los roles se eligen por código y nombre de cuenta.
- Bloqueos que siguen: pago de nómina y otorgamiento de adelantos sin
  medio; cargos retenidos/capitalizados; sin subledger bancario; posiciones
  entre sucursales sin cuenta puente (decisión explícita).

## Invariantes

ACC-INV-019 a ACC-INV-026.

## Evidencia

- `algocredito_upgrade_122_accounting_period_close.sql`, `algocredito_verify_122_*.sql`.
- `accounting.repository.ts` (`transitionPeriod`, `periodPreflightChecks`,
  `cashReconciliation`, `trialBalance`, `generalLedger`, `report`),
  `accounting.service.ts` (`computePreflight`, `closePeriod`, `reopenPeriod`),
  `accounting-ledger.service.ts` (líneas con sucursal, `mergeLines`,
  `ADVANCE_RECOVERY → PAYROLL_NET_PAYABLE`), `error.middleware.ts`,
  `workouts.service.ts`, `products.schemas.ts`, `amortization.service.ts`.
- `test/postgres-accounting-close.test.ts`,
  `deployment/tests/accounting-backfill-121.test.sh`.
