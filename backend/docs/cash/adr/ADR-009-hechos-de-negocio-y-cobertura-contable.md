# ADR-009 — Todo hecho de negocio contabilizable tiene su evento; políticas de reconocimiento

- Estado: vigente desde la migración 121 (septiembre de 2026).
- Complementa: ADR-008 (hecho contable durable y asientos por reparto).

## Contexto

Con la 120 el motor contable ya tenía un hecho durable, asientos multilínea
y roles de cuenta, pero seguían existiendo hechos financieros reales que
alteraban un subledger sin que Contabilidad se enterara:

1. Una reestructuración o refinanciación cancelaba el préstamo original y
   creaba otro con un "desembolso" que nadie entregó, sin ningún hecho
   contable: la cartera del mayor se quedaba con el capital vivo del
   préstamo cancelado mientras el subledger mostraba el del nuevo.
2. Ese desembolso interno se contaba como salida de dinero en los reportes
   de flujo de caja y admitía "reverso".
3. Una nómina aprobada no reconocía ninguna obligación.
4. Un cobro que esperaba cuenta (UNMAPPED) y se anulaba seguía en la cola:
   resolverla después habría asentado un cobro inexistente.
5. El reporte de "sin contabilizar" miraba tres tablas y el resto quedaba
   fuera; la conciliación de cartera no existía.
6. Las verificaciones de migración pasaban en vacío bajo RLS forzada.

## Decisión

1. **Hecho de negocio ↔ evento.** La matriz `ACCOUNTING_EVENT_COVERAGE.md`
   declara qué hechos son contabilizables y en qué estado debe terminar su
   evento. `accountingCoverage` la recorre y lista los huérfanos; la
   verificación 121 falla si un workout aplicado o una nómina aprobada no
   tiene evento. Los hechos físicos cubiertos por otro hecho (el movimiento
   de caja de un desembolso, el de bóveda de un traspaso, el compensatorio
   de una diferencia) no se cuentan dos veces.
2. **Workouts.** El evento `LOAN_WORKOUT` asienta solo el cambio neto de
   cartera: capital del préstamo resultante menos capital vivo del
   sustituido (capital − capital cobrado en pagos confirmados, la misma
   autoridad que la conciliación). Igual → `NO_GL_EFFECT`, sin asiento.
   Sube → `PRINCIPAL_INCREASE` (Dr cartera) + `CAPITALIZATION`
   (Cr `WORKOUT_CAPITALIZATION`). Baja → `PRINCIPAL_DECREASE` (Cr cartera)
   + `WRITEDOWN` (Dr `WORKOUT_PRINCIPAL_WRITEDOWN`). Los roles WORKOUT_* no
   tienen cuenta por defecto: la contrapartida de una capitalización (ingreso
   o pasivo diferido) es una decisión contable del tenant; hasta entonces el
   hecho queda UNMAPPED y visible. No se crea ningún movimiento de caja.
3. **Desembolso interno.** `loan_disbursements.origin` distingue
   `REAL_DISBURSEMENT` de `WORKOUT_RESTRUCTURE_INTERNAL`. El interno lleva
   método `INTERNAL`, no puede tener caja, no produce evento de desembolso,
   queda fuera del flujo de caja de los reportes y no se revierte: un
   workout equivocado se corrige con otro workout.
4. **Interés y mora: al cobro.** Se confirma la política existente: no hay
   devengo automático ni receivable de mora; `payment_allocations` es la
   única autoridad y solo el registro de pagos acredita 4100/4200/4300. Una
   condonación de mora es un hecho del subledger (trazado en
   `loan_late_fee_waivers` y auditoría) sin evento contable, porque nunca
   hubo ingreso reconocido que reversar.
5. **Cargos de originación.** El modelo actual suma el cargo a la primera
   cuota y lo cobra con ella; el desembolso saca el capital íntegro. Las
   variantes "retenido del desembolso" y "sumado al capital" no existen en
   el modelo y quedan como bloqueo de negocio/configuración, no se
   inventan.
6. **Nómina.** Aprobar devenga (`PAYROLL_ACCRUAL`: bruto contra neto a
   pagar, retenciones y adelantos descontados); anular una aprobada reversa
   (o cancela si seguía UNMAPPED). Los roles PAYROLL_* y
   `EMPLOYEE_ADVANCES_RECEIVABLE` no tienen cuenta por defecto. El pago de
   la nómina no se contabiliza: el módulo no registra por qué medio ni
   desde qué cuenta se pagó, y el otorgamiento de adelantos tampoco pasa
   por caja. Ambos quedan como bloqueo documentado.
7. **Anulación antes de asentar.** Reversar un hecho UNMAPPED lo deja
   `CANCELED` (terminal, sin asiento) y cierra su pendiente en la cola.
8. **Conciliación de cartera.** Subledger de préstamos contra la cuenta que
   el rol `LOAN_PRINCIPAL_RECEIVABLE` resuelve por sucursal y moneda; los
   descuadres se reportan con su causa (hechos pendientes, rol sin cuenta,
   descuadre real) y nunca se ajustan.
9. **Verify bajo RLS.** Nadie recibe `BYPASSRLS`. Las verificaciones
   recorren `organizations` (sin RLS) fijando `app.tenant_id` por empresa y
   fallan si el contexto no muestra filas que tienen que existir. Las
   migraciones siguen el patrón de la 120 (suspender FORCE en la
   transacción) y, tras un UPDATE con disparadores diferidos, ejecutan
   `SET CONSTRAINTS ALL IMMEDIATE` antes de cualquier `ALTER TABLE`.

## Consecuencias

- Los workouts aplicados y las nóminas aprobadas antes de la 121 reciben su
  evento en la migración (NO_GL_EFFECT o UNMAPPED con pendiente): el
  contable los verá en la cola y decidirá los roles. Los desembolsos
  internos existentes pasan a `INTERNAL`.
- Defecto colateral corregido en el camino: `postWorkoutApply` insertaba el
  préstamo resultante sin `policy_version_id`, `policy_snapshot` ni
  sucursales, columnas obligatorias desde hace tiempo; aplicar un workout
  fallaba. Ahora las hereda del préstamo sustituido.
- Write-off y recuperaciones no existen en el producto: no se inventan.
- Bloqueos que siguen abiertos: pago de nómina y otorgamiento de adelantos
  sin medio registrado; cargos retenidos del desembolso; reconocimiento por
  devengo (no es la política); cierre de período sin bloqueadores;
  conciliación de caja limitada a bóveda vs. `'1100'`.

## Invariantes

ACC-INV-013 a ACC-INV-018, RLS-INV-002.

## Evidencia

- `algocredito_upgrade_121_accounting_business_events.sql`,
  `algocredito_verify_121_accounting_business_events.sql`.
- `src/modules/workouts/workouts.service.ts`, `payroll.service.ts`,
  `financial-operations.service.ts`, `accounting-ledger.service.ts`,
  `accounting.repository.ts` (`accountingCoverage`, `loanReconciliation`),
  `reports.repository.ts`.
- `test/postgres-accounting-coverage.test.ts`,
  `deployment/tests/accounting-backfill-121.test.sh`.
