# ADR-008 — Hecho contable durable, asientos por reparto real y cuentas controladas por subledger

- Estado: vigente desde la migración 120 (septiembre de 2026).
- Reemplaza parcialmente: ADR-003 (el método sigue decidiendo el medio de
  cobro, pero un cobro ya no se asienta con un par fijo débito/crédito por
  tipo de operación, sino por su reparto real a través de roles de cuenta).

## Contexto

La auditoría contable de septiembre de 2026 encontró cuatro fallos de fondo
en el motor de la 063:

1. Un cobro de 110 con 100 de capital, 8 de interés y 2 de mora se asentaba
   entero contra la cartera. Ningún ingreso llegaba al libro mayor y la
   cartera contable divergía del subledger de préstamos con cada cuota.
2. El motor exigía exactamente dos líneas por asiento
   (`accounting_entry_balanced_063`), así que un asiento por reparto era
   imposible por construcción.
3. No existía una entidad que representara el hecho contable: solo el
   asiento y una cola de "sin cuenta". Un hecho sin asentar no tenía estado.
4. Por SQL con el rol de la aplicación se podía marcar un asiento REVERSED
   sin reverso, crear un POSTING sin líneas, inventar un origen `'manual'` y
   subir la cuenta de caja sin ningún libro físico detrás. Y un cobro en
   efectivo sin jornada (`DIRECT_OWNER`, `DIRECT_BYPASS`) subía la caja del
   cajero sin custodia.

## Decisión

1. **`accounting_events` es el hecho contable.** Uno por hecho de negocio,
   con identidad `tipo:origen:id`, fecha de negocio, importe, componentes del
   reparto y estado: `PENDING` → `UNMAPPED` | `POSTED`; `UNMAPPED` → `POSTED`;
   `POSTED` → `REVERSED`. `READY` queda reservado. El evento apunta a su
   asiento (uno como máximo) y a su reverso; el reverso es otro evento con
   `reversal_of_event_id`. Un reintento devuelve el evento existente y, si
   está UNMAPPED, lo vuelve a intentar con la misma identidad.
2. **Asientos multilínea.** Mínimo dos líneas, débitos = créditos = importe
   del asiento, comprobado por PostgreSQL al confirmar la transacción
   (`accounting_entry_balanced_120`, también disparado desde el propio
   asiento para que un POSTING sin líneas no se confirme).
3. **Roles de cuenta.** `accounting_account_roles` dice qué cuenta representa
   `LOAN_PRINCIPAL_RECEIVABLE`, `INTEREST_INCOME`, `LATE_FEE_INCOME`,
   `OTHER_CHARGE_INCOME`, `PAYMENT_CASH_CONTROL`, `PAYMENT_BANK_CONTROL` y
   `PAYMENT_CARD_CONTROL`, por tenant, moneda y opcionalmente sucursal. Un
   cobro se asienta como Dr medio de cobro por el total y Cr por cada
   componente del reparto que Pagos escribió (`payment_allocations`).
   Contabilidad no recalcula el reparto. Si falta la cuenta de cualquier rol
   necesario, no hay asiento parcial: el evento queda UNMAPPED diciendo qué
   falta. La tarjeta no tiene rol por defecto (fail closed, sin caída al banco).
4. **Cuentas controladas por subledger.** `controlled_by` (`CASH`, `LOANS`,
   `BANK`) en el plan de cuentas; una línea sobre una cuenta controlada solo
   puede venir de un origen de ese subledger (`accounting_line_guard_120`).
   El origen de todo asiento es uno de los hechos formales del sistema
   (`accounting_entry_source_valid_120`); no existe `'manual'`, ni en la
   aplicación ni por SQL.
5. **Cuentas.** Inactiva o no posteable: sin líneas, sin mapeos, sin roles.
   Con historia: código, tipo, naturaleza y control fijos. Usada por un
   mapeo o rol activo: no se desactiva.
6. **Efectivo sin custodia.** Con el módulo de Caja activo, un cobro en
   efectivo exige jornada abierta para todo el mundo (`CASH_SESSION_REQUIRED`);
   `DIRECT_OWNER` y `DIRECT_BYPASS` quedan solo para métodos no efectivo. Con
   el módulo apagado no existe libro físico con el que divergir y el cobro
   manual sigue siendo el camino normal. `LEGACY_UNLINKED` es historia.
7. **Migraciones con datos de tenant.** Las tablas con `FORCE ROW LEVEL
   SECURITY` alcanzan al dueño: una migración que convierte datos suspende
   `FORCE` en las tablas que toca y lo restablece en la misma transacción.
   La 120 repara además los mapeos de la 118 que la RLS forzada dejó sin
   instalar.

## Consecuencias

- El plan por defecto añade `4100` ingresos por intereses, `4200` ingresos
  por mora y `4300` ingresos por cargos; los roles por defecto apuntan a
  ellas. El contable puede reasignarlos desde Contabilidad → Roles.
- Los asientos anteriores a la 120 (dos líneas, capital e interés juntos
  en la cartera) no se reescriben: reciben su evento con el estado que
  tenían y se reversan tal como se asentaron.
- Las verificaciones (`verify`) ejecutadas por el migrador siguen sujetas a
  RLS: sus comprobaciones sobre datos de tenant son vacías salvo que se
  ejecuten con un rol con `BYPASSRLS`. Pendiente de una decisión propia.
- Fase 1: no cierra el reconocimiento de ingresos por devengo, nómina,
  reestructuraciones ni los bloqueadores del cierre de período.

## Invariantes

ACC-INV-001 (reverso con forma), ACC-INV-002 (método → medio de cobro),
ACC-INV-003 (UNMAPPED sin asiento parcial), ACC-INV-004 (multilínea
balanceada), ACC-INV-005 (idempotencia por evento), ACC-INV-009 a
ACC-INV-012 (hecho durable, reparto real, cuentas controladas, plan
inmutable con historia), CASH-INV-016 (efectivo sin custodia).

## Evidencia

- `algocredito_upgrade_120_accounting_core.sql`, `algocredito_verify_120_accounting_core.sql`.
- `src/modules/accounting/accounting-ledger.service.ts`
  (`recordAccountingEvent`, `recordAllocatedAccountingEvent`,
  `retryAccountingEvent`, `reverseAccountingEvent`),
  `accounting.repository.ts` (eventos, roles), `accounting.service.ts`
  (roles, cola), `payment-registration.service.ts`,
  `cash-payment-link.service.ts`.
- `test/postgres-accounting-core.test.ts`, `test/postgres-accounting.test.ts`,
  `test/postgres-cash-services.test.ts` §4.
