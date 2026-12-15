# Invariantes (schema 131)

Cada invariante tiene un identificador estable que no se reutiliza. Para
cada una se indica **dónde se hace cumplir**; una regla sin punto de
enforcement señalable no está documentada, está en `GAP`.

Leyenda de enforcement:

- **Servicio**: función de `src/modules/...` que rechaza la operación con
  un código de `ERROR_CATALOG.md`.
- **Base**: `CHECK`, `UNIQUE`, `FOREIGN KEY` o disparador de PostgreSQL que
  rechaza también un SQL directo del rol de la aplicación (`P0001`).
- **RLS**: política de fila por `tenant_id`, con `FORCE ROW LEVEL SECURITY`.
- **Test**: prueba que la demuestra ejecutándola contra PostgreSQL real
  (no una lectura estática del código). Las pruebas del archivo
  `test/postgres-cash-services.test.ts` se citan por subescenario (§n).

Estado de cada invariante: `OK` (servicio y base o servicio y test
ejecutado) · `PARCIAL` (falta base o falta test ejecutado; se dice cuál) ·
`GAP` (comportamiento actual contradice la regla o no hay enforcement).

---

## Libro de caja (CASH-INV)

### CASH-INV-001 — Un movimiento POSTED es inmutable; solo admite reverso · OK

Un `cash_movements` en `POSTED` no cambia de importe, sentido, tipo, jornada,
fecha, autor ni clave; no se borra; su único cambio de estado posible es
`POSTED → REVERSED` con motivo, autor y fecha de reverso. El reverso deja
constancia en el mismo libro (líneas de billetes `CASH_MOVEMENT_REVERSAL`) y
en el contable.

- Servicio: `cash.service.ts:reverseMovement` (única vía a `REVERSED`).
- Base: `trigger cash_movement_guard_113` (`CASH_MOVEMENT_IMMUTABLE`,
  `CASH_MOVEMENT_CANNOT_BE_DELETED`, `CASH_MOVEMENT_INVALID_TRANSITION`);
  `CHECK cash_movements_reversal_state_048`; `CHECK cash_movements_status_valid_048`.
- Test: `test/postgres-cash-ledger-immutability.test.ts` (UPDATE de importe,
  DELETE, transición inválida por SQL); `postgres-cash-services §5`.

### CASH-INV-002 — Una jornada que no está OPEN/REOPENED no recibe movimientos · PARCIAL (sin guarda de base; servicio y test completos)

Movimientos, reversos, cobros ligados, desembolsos, fondos adicionales y
devoluciones solo se aceptan sobre jornadas `OPEN` o `REOPENED`. Un cobro
sobre jornada ya enviada o cerrada solo se admite como `LATE_ADJUSTMENT`
cuando la empresa tiene la política `POST_CLOSURE_ADJUSTMENT`, y nunca
altera el cierre ya declarado.

- Servicio: `cash.service.ts:addMovement`, `reverseMovement`
  (`CASH_SESSION_NOT_OPERABLE`); `cash-disbursement.service.ts:disburseCash`,
  `reverseCashDisbursement` (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`);
  `cash-payment-link.service.ts:resolvePaymentCashContext`
  (`CASH_SESSION_CLOSED` / `LATE_ADJUSTMENT`); `cash-fund-delivery.service.ts:registerDelivery`
  (`CASH_SESSION_NOT_OPEN`), `registerReturn`; `payment-void.service.ts`
  (compensa billetes originales bajo lock incluso tras cierre si siguen
  disponibles; además `cash_post_closure_adjustments`, sin reescribir snapshot).
- Base: **ninguna** valida el estado de la jornada al insertar en
  `cash_movements` o `payments`. La base sí cierra la **fecha**
  (VAULT-INV-002) y congela el snapshot del cierre
  (`cash_session_closure_guard_113`), pero no la secuencia de estados.
- Test: `postgres-cash-services §6` (reverso sobre `CLOSED` →
  `CASH_SESSION_NOT_OPERABLE`); `test/cash-module.test.ts` «payments resolve
  session, branch, currency and direct-owner operation in backend».
  `test/postgres-cash-contract-gaps.test.ts` §2 (`addMovement` sobre `SUBMITTED` →
  `CASH_SESSION_NOT_OPERABLE`; cobro sobre jornada enviada → `CASH_SESSION_CLOSED`
  sin política y `LATE_ADJUSTMENT` con `POST_CLOSURE_ADJUSTMENT`, sin tocar el
  estado ni el cierre).

### CASH-INV-003 — No hay reapertura tras la entrega del efectivo · PARCIAL (ampliación pendiente de recertificación)

Una jornada no se reabre si ya existe una devolución `CASHIER_TO_OFFICER`
confirmada por entrega o traspaso formal (el efectivo ya no está en la gaveta),
ni mientras exista una entrega o un traspaso pendiente de resolución, ni desde `CLOSED`,
`OPEN`, `REOPENED`, `PENDING_FUNDING` o `CANCELLED`, ni si la fecha ya está
cerrada en bóveda o en el corte operativo. Reabrir exige el permiso
`cash.sessions.reopen` y deja auditoría `CASH_SESSION_REOPENED`.

- Servicio: `cash.service.ts:reopen` (`CASH_SESSION_HANDED_OFF`,
  `CASH_SESSION_HANDOFF_IN_PROGRESS`, `CASH_SESSION_REOPEN_INVALID`, `CASH_SESSION_REOPEN_DENIED`,
  `assertBusinessDayOpen`).
- Base: no guarda la transición (ver CASH-INV-002); sí impide que la
  fecha cerrada reciba movimientos posteriores (VAULT-INV-002).
- Test: `postgres-cash-services §6` (`CASH_SESSION_HANDED_OFF` tras la
  devolución confirmada; `CASH_SESSION_REOPEN_INVALID` tras `CLOSED`; nueva
  cobertura de devolución pendiente y cancelación, por ejecutar en PostgreSQL).

### CASH-INV-004 — La fecha de negocio es independiente de `created_at` · OK

Toda fila de caja lleva `operational_date`/`business_date` explícita,
calculada por el servidor en la zona horaria de la empresa, y viaja como
texto `YYYY-MM-DD`. Nunca se deriva de `created_at`, nunca la fija el
cliente y nunca cambia después.

- Servicio: `cash.repository.ts:operationalDate`
  (`CURRENT_TIMESTAMP AT TIME ZONE organization.timezone`);
  `src/core/database/connection.ts` (`setTypeParser(1082)`).
- Base: columnas `NOT NULL`; inmutables en `cash_movement_guard_113`,
  `cash_vault_movement_guard_113`, `cash_fund_delivery_guard_113`,
  `cash_session_guard_118`, `cash_officer_custody_guard_118`,
  `cash_transfer_guard_060`, `cash_difference_guard_062`,
  `cash_audit_guard_061`, `cash_vault_day_guard_115`.
- Test: `test/payment-database-date-contract.test.ts`;
  `test/postgres-payment-concurrency.test.ts` «una fecha escrita en la
  petición no llega al pago»; todo `postgres-cash-services` (cada flujo
  lee y compara fechas como texto; regresión de C1).

### CASH-INV-005 — Desembolso en efectivo ↔ movimiento de caja 1:1 · OK

Un desembolso `CASH` confirmado tiene exactamente un `cash_movements`
`LOAN_DISBURSEMENT` `OUTFLOW` con `source_type = 'loan_disbursement'` y
`source_id` igual al desembolso, en la misma jornada y por el mismo
importe; y ese movimiento no existe sin su desembolso. El reverso crea
otro movimiento (`INFLOW`, origen `loan_disbursement_reversal`), nunca marca
el original `REVERSED`.

- Servicio: `cash-disbursement.service.ts:disburseCash`,
  `reverseCashDisbursement`; `loan-lifecycle.service.ts` (mismo `tx`).
- Base: `trigger loan_disbursement_cash_complete_116` (diferido;
  `LOAN_DISBURSEMENT_CASH_MOVEMENT_MISSING` / `_MISMATCH`);
  `CHECK cash_movements_disbursement_link_116`;
  `CHECK loan_disbursements_cash_link_116`;
  `UNIQUE cash_movements_one_per_source_116`;
  `trigger cash_movement_source_reversal_118`.
- Test: `test/postgres-cash-disbursement.test.ts` («el desembolso saca el
  efectivo y ata las dos filas», «la base rechaza un desembolso en
  efectivo sin su movimiento», «la base rechaza una salida de caja de
  desembolso sin origen», «dos desembolsos simultáneos no vacían la caja
  dos veces»); `postgres-cash-services §5`.

### CASH-INV-006 — Cobro en efectivo ↔ caja coherente · OK

Un cobro `CASH` ligado a una jornada lleva `cash_session_id` y
`cash_register_id` juntos, de la misma sucursal, moneda y responsable;
cuenta en el esperado de la jornada mientras está `CONFIRMED`; toda
gaveta registra billetes recibidos y cambio para `responsible_user_id`,
también si la opera OWNER sin cajero asignado (ADR-015). Al anularse pasa a
`VOIDED` (nunca se borra), su asiento se reversa y los billetes originales
se compensan con `PAYMENT_VOID` si están disponibles, incluso tras cierre.
Sin desglose, el cobro se rechaza antes del hecho; declarado no crea inventario.

- Servicio: `cash-payment-link.service.ts:resolvePaymentCashContext`;
  `payment-registration.service.ts` (`CASH_DENOMINATION_REQUIRED` en
  toda jornada física; líneas `PAYMENT_RECEIVED`/`PAYMENT_CHANGE`);
  `cash.repository.ts:sessionSummary` (solo `status = 'CONFIRMED'`);
  `payment-void.service.ts`.
- Base: `CHECK payments_cash_session_pair_048`,
  `payments_cash_link_status_valid_048`, `payments_void_state_consistency`;
  `UNIQUE idx_payments_tenant_idempotency`;
  `trigger payments_reject_closed_day_067`.
- Test: `postgres-cash-services §4`; `test/cash-module.test.ts` «cash
  repository calculates from confirmed payments and compensating records»;
  `test/postgres-cash-reconciliation.test.ts`.

### CASH-INV-007 — El esperado lo calcula siempre el backend · OK

Ningún esperado (jornada, custodia del oficial, bóveda, arqueo) llega en la
petición. El cliente solo declara lo contado; el servidor calcula el
esperado desde sus libros y, una vez comparado, lo congela.

- Servicio: `cash.repository.ts:sessionSummary`;
  `cash-vault.repository.ts:custodyAvailableCash` +
  `cash-denomination.repository.ts:officerInventory`;
  `cash-vault.repository.ts:vaultBalance` + inventario de bóveda;
  `cash-audits.service.ts:declareAudit`.
- Base: `trigger cash_session_closure_guard_113` (`expected_total`,
  `snapshot` inmutables); `cash_audit_guard_061`
  (`CASH_AUDIT_COUNT_IMMUTABLE`); `cash_vault_day_guard_115`
  (`opening_expected`, `closing_expected` inmutables);
  `cash_officer_custody_guard_118` (`allocated_amount` inmutable).
- Test: `postgres-cash-services §6` (cuadre a ciegas), `§7` (custodia
  contra el libro del oficial); `test/postgres-vault-inventory-day.test.ts`
  «el cierre compara contra lo que calcula el servidor»;
  `test/postgres-cash-audits.test.ts`; `test/postgres-cash-custody-handoff.test.ts`.

### CASH-INV-008 — La suma de las denominaciones es igual al importe físico · OK (guarda de base solo en bóveda, por diseño ADR-002)

Toda operación que mueve billetes declara líneas cuya suma
`valor × cantidad` coincide exactamente con el importe, en la moneda del
contenedor, y una salida nunca deja el inventario negativo.

- Servicio: `cash-vault-denominations.service.ts:assertVaultLinesMatchAmount`,
  `assertVaultHasDenominations`; `cash.service.ts:addMovement`, `submit`;
  `cash-disbursement.service.ts`; `cash-fund-delivery.service.ts`;
  `cash-transfers.service.ts`; `cash-vault.service.ts:submitCustodyClosure`;
  `payment-registration.service.ts:recordCashPaymentDenominations`
  (`CASH_DENOMINATION_SUM_MISMATCH`, `CASH_DENOMINATION_INSUFFICIENT_INVENTORY`,
  `CASH_VAULT_DENOMINATION_INSUFFICIENT`, `CASH_OFFICER_DENOMINATION_INSUFFICIENT`).
- Base: `trigger cash_vault_movement_denomination_sum_114`
  (`CASH_VAULT_DENOMINATION_SUM_MISMATCH`, solo `cash_vault_movements` con
  `denominated = true`); `CHECK ..._quantity_positive`. **No hay suma en
  base para `cash_movements` ni para el libro del oficial.**
- Test: `test/postgres-vault-inventory-day.test.ts` («un desglose que no
  suma el importe rechaza el fondeo entero», «no sale de la bóveda un
  billete que no está dentro»); `test/postgres-cash-disbursement.test.ts`
  «un desglose que no suma el capital no desembolsa»;
  `postgres-cash-services §1, §7, §9`; `test/postgres-cash-contract-gaps.test.ts` §4
  (`INSERT` denominado sin líneas por SQL → `CASH_VAULT_DENOMINATION_SUM_MISMATCH`).

### CASH-INV-009 — Los libros de billetes son de solo inserción y reverso · OK

`cash_denomination_movements`, `cash_officer_denomination_movements` y
`cash_vault_denomination_movements` no admiten `UPDATE` ni `DELETE`. Un
error se corrige con líneas en sentido contrario ligadas a su hecho
(`PAYMENT_VOID`, `CASH_MOVEMENT_REVERSAL`, `LOAN_DISBURSEMENT_REVERSAL`,
`CASH_TRANSFER_RETURN`, `DIFFERENCE_COMPENSATION`).

- Servicio: `cash-denomination.repository.ts` solo inserta;
  `payment-void.service.ts`, `cash.service.ts:reverseMovement`,
  `cash-disbursement.service.ts:reverseCashDisbursement`,
  `cash-transfers.service.ts:reverseTransfer`.
- Base: `trigger cash_denomination_movement_guard_118`,
  `cash_officer_denomination_guard_118`, `cash_vault_denomination_guard_114`;
  `CHECK ..._source_valid_118` limita los orígenes.
- Test: `postgres-cash-services §10` (DELETE por SQL sobre los dos libros
  nuevos → `P0001`), `§4` (líneas `PAYMENT_VOID`), `§5`
  (`LOAN_DISBURSEMENT_REVERSAL`), `§9` (`CASH_TRANSFER_RETURN`);
  `test/postgres-cash-contract-gaps.test.ts` §4 (UPDATE/DELETE por SQL sobre el
  inventario de bóveda → `P0001`).

### CASH-INV-010 — Idempotencia exactamente una vez · OK

Repetir una petición con la misma clave de idempotencia devuelve el mismo
resultado que la primera vez: sin segunda fila, sin segunda auditoría, sin
reevaluar límites, sin reinsertar billetes, sin segundo asiento. Bajo
reintentos concurrentes solo una transacción inserta; las demás leen la
suya.

- Servicio: `cash.service.ts:addMovement` (`movementByIdempotencyKey` +
  `(xmax = 0) AS inserted`, secuencia asignada tras confirmar la inserción);
  `cash-fund-delivery.service.ts:registerDelivery` (`deliveryByIdempotencyKey`);
  `cash-transfers.repository.ts:createTransfer` (`ON CONFLICT` + `inserted`);
  `accounting-ledger.service.ts` (`entryByIdempotencyKey`);
  `cash-disbursement.service.ts` (clave = id del desembolso);
  `payment-idempotency.service.ts`.
- Base: `UNIQUE cash_movements_idempotency_unique_048` (tenant, jornada,
  clave); `cash_vault_movements_idempotency_unique_053`;
  `cash_fund_deliveries_idempotency_unique_054`;
  `cash_transfers_idempotency_unique_060`;
  `cash_sessions_idempotency_unique_048`;
  `cash_officer_custodies_idempotency_unique_053`;
  `cash_vault_days_idempotency_115`; `cash_audits_idempotency_unique_061`;
  `accounting_journal_entries_tenant_id_idempotency_key_key`;
  `idx_payments_tenant_idempotency`; `cash_movements_one_per_source_116`.
- Test: `postgres-cash-services §3` (tres reintentos en paralelo del mismo
  movimiento con billetes → un solo id, una auditoría, un asiento), `§2`
  (misma entrega); `test/postgres-cash-disbursement.test.ts` («repetir la
  petición no vacía la caja dos veces», «el asiento del desembolso es
  idempotente»); `test/postgres-payment-concurrency.test.ts` «la misma
  clave de idempotencia registra un solo pago»;
  `test/postgres-cash-transfers.test.ts`; `test/postgres-accounting.test.ts`.

### CASH-INV-011 — Las correcciones se hacen por reverso, nunca reescribiendo historia · OK

Cierres, expedientes, arqueos, entregas, traspasos, días de bóveda y
custodias conservan lo declarado y decidido. Una nueva declaración es una
revisión nueva (la anterior queda `SUPERSEDED`); una diferencia se resuelve
con un compensatorio, no editando el movimiento que la produjo.

- Servicio: `cash.repository.ts:createClosure` (revisiones),
  `cash-differences.service.ts:closeDifference`, `cash.service.ts:reverseMovement`.
- Base: `cash_session_closure_guard_113`, `cash_difference_guard_062`,
  `cash_difference_no_delete_062`, `cash_difference_events_immutable_062`,
  `cash_audit_guard_061`, `cash_audit_lines_immutable_061`,
  `cash_fund_delivery_guard_113`, `cash_transfer_guard_060`,
  `cash_vault_day_guard_115`, `cash_vault_day_count_guard_115`,
  `cash_session_guard_118`, `cash_officer_custody_guard_118`.
- Test: `test/postgres-cash-differences.test.ts` («sobrantes y faltantes se
  resuelven por expediente, nunca editando movimientos»: `IMMUTABLE`,
  `CANNOT_BE_DELETED`, `EVENT_IMMUTABLE`, `ALREADY_CLOSED`);
  `test/postgres-cash-audits.test.ts`; `test/postgres-cash-ledger-immutability.test.ts`;
  `postgres-cash-services §10`.

### CASH-INV-012 — Todo efectivo de apertura tiene un origen físico trazable · OK

Una jornada nace con `opening_amount = 0`. El fondo entra por una entrega
`OPENING` confirmada con billetes (cajas con cajero) o por un
`ADDITIONAL_FUND` con billetes registrado por el oficial (cajas sin
cajero). El cliente no puede declarar un fondo inicial.

- Servicio: `cash.service.ts:openSession` (`CASH_OPENING_AMOUNT_NOT_ALLOWED`,
  `CASH_REGISTER_REQUIRES_FUND_DELIVERY`), `addMovement`
  (`CASH_DENOMINATION_REQUIRED` en `ADDITIONAL_FUND`,
  `CASH_ADDITIONAL_FUND_REQUIRES_OFFICER`);
  `cash-fund-delivery.repository.ts:activateSession`.
- Base: `trigger cash_session_guard_118` (`CASH_SESSION_OPENING_IMMUTABLE`
  fuera de `PENDING_FUNDING`).
- Test: `postgres-cash-services §11` (`openingAmount` distinto de 0
  rechazado; fondo con billetes y asiento `CASH_INFLOW`), `§10` (UPDATE de
  `opening_amount` por SQL → `P0001`), `§2`.

### CASH-INV-013 — El módulo de Caja se exige en cada entrada mutable · OK

Con `organizations.cash_module_enabled = false` ninguna operación de
bóveda, custodia, entregas, traspasos, jornadas, movimientos, arqueos,
expedientes, desembolso en efectivo ni cobro ligado a jornada se ejecuta,
también cuando la llamada no entra por `/cash`.

- Servicio: `cash-guards.ts:assertCashModuleEnabled` invocado al inicio de
  cada función mutable de `cash.service.ts`, `cash-vault.service.ts`,
  `cash-vault-day.service.ts`, `cash-transfers.service.ts`,
  `cash-audits.service.ts`, `cash-differences.service.ts`,
  `cash-fund-delivery.service.ts`, `cash-disbursement.service.ts:disburseCash`
  y `cash-payment-link.service.ts:resolvePaymentCashContext` (con jornada);
  `cash-module.middleware.ts` en el router.
- Base: ninguna (es una capacidad de la empresa, no una regla de datos).
- Test: `postgres-cash-services §11` (`fundVault` con el módulo apagado →
  `CASH_MODULE_DISABLED`); `test/postgres-cash-contract-gaps.test.ts` §6 recorre las 39
  entradas mutables de jornadas, bóveda, custodia, entregas, traspasos,
  arqueos y expedientes con el módulo apagado: todas responden
  `CASH_MODULE_DISABLED`, incluido `reverseMovement` sobre un movimiento real.
  `test/dominican-production.test.ts` comprueba estáticamente la guarda.

### CASH-INV-014 — El reverso genérico no alcanza movimientos de hechos de negocio · OK

`POST /cash/movements/:id/reverse` no revierte movimientos con
`source_type` (desembolsos, sus reversos, compensatorios de expedientes,
devoluciones de traspaso) ni de tipo `LOAN_DISBURSEMENT`. Esos se
compensan solo desde su propio flujo.

- Servicio: `cash.service.ts:reverseMovement` (`CASH_MOVEMENT_SOURCE_BOUND`).
- Base: `trigger cash_movement_source_reversal_118`.
- Test: `postgres-cash-services §5` (servicio y `UPDATE ... SET status =
  'REVERSED'` por SQL → `P0001`).

### CASH-INV-015 — El reverso de un desembolso es atómico y exige la jornada abierta · OK

Reversar un desembolso deja, en una sola transacción, el desembolso
`REVERSED`, el préstamo sin desembolso vigente, un movimiento de entrada con
sus billetes y el asiento reversado. No existe el estado «préstamo
desembolsado, caja reversada, asiento posteado». Si la jornada de origen ya
no está abierta, el reverso se rechaza.

- Servicio: `financial-operations.service.ts` (`tx` única);
  `cash-disbursement.service.ts:reverseCashDisbursement`
  (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`).
- Base: `CHECK loan_disbursements_reversal_state_valid`;
  `UNIQUE cash_movements_one_per_source_116` (un solo reverso por
  desembolso); `trigger cash_movement_source_reversal_118`.
- Test: `test/postgres-cash-disbursement.test.ts` «el reverso devuelve el
  efectivo sin tocar la salida original»; `postgres-cash-services §5`;
  `test/postgres-cash-contract-gaps.test.ts` §3 (jornada `CLOSED` →
  `CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`; desembolso y préstamo intactos).

---

## Bóveda y custodia (VAULT-INV)

### VAULT-INV-001 — Cada unidad de efectivo tiene exactamente un custodio o lugar · OK

`VAULT`, `OFFICER`, `CASHBOX`, `IN_TRANSIT` o `BANK`; nunca dos a la vez.
El disponible del oficial descuenta todo lo entregado, reservado,
despachado o en tránsito por **ambos** circuitos (entregas y traspasos) y
solo suma lo contado al recibir. Un `VAULT_TO_OFFICER` exige custodia
abierta del receptor y entra en su libro; el cierre del día detecta dinero
con oficiales, en cajas, en tránsito o pendiente.

- Servicio: `cash-vault.repository.ts:custodyAvailableCash` (fórmula única);
  `cash-fund-delivery.service.ts:registerDelivery` y
  `cash-transfers.service.ts:requestTransfer`, `dispatchTransfer`,
  `receiveTransfer` (custodia ligada por `custody_id`, `CASH_CUSTODY_NOT_OPEN`,
  `CASH_CUSTODY_INSUFFICIENT_FUNDS`); `cash-vault-day.repository.ts:closingBlockers`;
  `cash.repository.ts:sessionSummary` (traspasos y entregas en el esperado).
- Base: `UNIQUE cash_officer_custodies_one_active_officer_053`,
  `..._one_active_vault_053`, `cash_sessions_one_active_register_048`,
  `..._one_active_user_currency_048`, `cash_vault_days_one_open_115`;
  `FOREIGN KEY cash_transfers_custody_fk_118`. La cantidad disponible no
  tiene constraint: la protege el bloqueo de VAULT-INV-009.
- Test: `postgres-cash-services §9` (sin custodia no recibe ni envía; más
  de lo custodiado se rechaza; el rechazado vuelve al origen y hasta
  entonces el día no cierra), `§2b`; `test/postgres-cash-custody-handoff.test.ts`;
  `test/cash-module.test.ts` «el esperado de caja incluye entregas,
  devoluciones y transferencias».

### VAULT-INV-002 — Un día de bóveda CLOSED no recibe operaciones · OK

Ninguna operación de caja o bóveda (movimientos de caja, movimientos de
bóveda, entregas, reapertura de jornada, compensación de cajero, cobros y
desembolsos por 067) se acepta con una fecha cuyo día de bóveda de esa
sucursal y moneda esté `CLOSED` o cuya fecha operativa esté cerrada por
conciliación.

- Servicio: `cash-guards.ts:assertBusinessDayOpen` (`CASH_VAULT_DAY_CLOSED`,
  `CASH_OPERATIONAL_DAY_CLOSED`) en `addMovement`, `reopen`,
  `closeDifference`; `cash-vault-day.service.ts:assertVaultDayOpen`
  (`CASH_VAULT_DAY_NOT_OPEN`) en fondeo, retiro, custodia, despacho,
  recepción y devolución de traspasos.
- Base: `function cash_assert_business_day_open_118` desde
  `trigger cash_movement_business_day_118` (`cash_movements`),
  `cash_fund_delivery_business_day_118` (`cash_fund_deliveries`),
  `cash_vault_movement_business_day_118` (`cash_vault_movements`);
  `payments_reject_closed_day_067`, `disbursements_reject_closed_day_067`.
- Test: `postgres-cash-services §8` (servicio → `CASH_VAULT_DAY_CLOSED`;
  `INSERT` directo → `P0001`); `test/postgres-vault-inventory-day.test.ts`
  «no se mueve efectivo sin haber contado la apertura»;
  `test/postgres-financial-reconciliation.test.ts` «una fecha operativa
  cerrada rechaza operaciones nuevas» (067).

### VAULT-INV-003 — El día no cierra con custodia, traspasos, entregas, jornadas o expedientes vivos · PARCIAL (sin guarda de base)

- Servicio: `cash-vault-day.repository.ts:closingBlockers` →
  `cash-vault-day.service.ts:closeVaultDay` (`CASH_VAULT_DAY_HAS_PENDING_WORK`):
  jornadas no `CLOSED`/`CANCELLED`, custodias no `CLOSED`, entregas
  `PENDING_CONFIRMATION`, traspasos vivos o rechazados sin devolver,
  expedientes fuera de `CLOSED_DIFFERENCE_STATUSES`.
- Base: ninguna (el `CHECK cash_vault_days_closing_state_115` valida la
  forma del cierre, no el trabajo pendiente).
- Test: `test/postgres-vault-inventory-day.test.ts` «el cierre se bloquea
  con una caja abierta y con un traspaso en curso»; `postgres-cash-services
  §9` (traspaso rechazado en tránsito), `§12` (expedientes cerrados no
  bloquean; estados leídos de la lista real).

### VAULT-INV-004 — Un día CLOSED es terminal y encadena con el siguiente · OK

Un día cerrado no cambia de estado ni de totales; sus conteos no se editan;
el cierre declarado es el esperado de la apertura siguiente y, si no
coincide con el libro, el día siguiente no abre.

- Servicio: `cash-vault-day.service.ts:openVaultDay`
  (`CASH_VAULT_CARRY_FORWARD_UNRESOLVED`, `CASH_VAULT_DAY_ALREADY_OPEN`).
- Base: `trigger cash_vault_day_guard_115` (`CASH_VAULT_DAY_ALREADY_CLOSED`,
  `CASH_VAULT_DAY_IMMUTABLE`, `CASH_VAULT_DAY_CANNOT_BE_DELETED`);
  `cash_vault_day_count_guard_115`; `CHECK cash_vault_days_closing_state_115`;
  `UNIQUE cash_vault_days_one_open_115`, `cash_vault_days_unique_115`.
- Test: `test/postgres-vault-inventory-day.test.ts` («no se abren dos días a
  la vez», «el día no abre si el cierre anterior no coincide con el
  libro», «el cierre aceptado de ayer es la apertura esperada de hoy»).
  `test/postgres-cash-contract-gaps.test.ts` §4 (`UPDATE`/`DELETE` por SQL sobre un día
  `CLOSED` y sus conteos → `P0001`).

### VAULT-INV-005 — Libro de bóveda = inventario de bóveda · OK

El saldo de la bóveda es la suma de sus movimientos `POSTED`; cada
movimiento denominado lleva billetes que suman su importe; ningún billete
sale si no está dentro.

- Servicio: `cash-vault-denominations.service.ts:assertVaultLinesMatchAmount`,
  `assertVaultHasDenominations`; `cash-vault.repository.ts:vaultBalance`.
- Base: `trigger cash_vault_movement_denomination_sum_114`;
  `cash_vault_movement_guard_113`; `cash_vault_denomination_guard_114`.
- Test: `test/postgres-vault-inventory-day.test.ts` («el fondeo mueve saldo
  e inventario a la vez», «no sale de la bóveda un billete que no está
  dentro»); `postgres-cash-services §7` (día cierra `balanced`).

### VAULT-INV-006 — La custodia del oficial se cuadra contra su propio libro · OK

El esperado del oficial, en total y por denominación, sale de
`custodyAvailableCash` y de `cash_officer_denomination_movements`, nunca de
lo que el oficial declara. Un oficial no despacha ni entrega billetes que
no tiene.

- Servicio: `cash-vault.service.ts:submitCustodyClosure`
  (`CASH_DENOMINATION_REQUIRED`, `CASH_DENOMINATION_SUM_MISMATCH`);
  `cash-denomination.repository.ts:officerInventory`,
  `assertOfficerHasDenominations` (`CASH_OFFICER_DENOMINATION_INSUFFICIENT`)
  en `registerDelivery` y `dispatchTransfer`.
- Base: `trigger cash_officer_custody_guard_118`;
  `cash_officer_denomination_guard_118`; `UNIQUE cash_officer_denomination_unique_118`.
- Test: `postgres-cash-services §7` (declaración contra el libro: 304 × 2000),
  `§9` (libro del oficial tras `VAULT_TO_OFFICER`), `§10`.

### VAULT-INV-007 — Entregas con doble confirmación; el descuadre es un expediente · OK

Una entrega la registra una parte y la confirma la otra con su propio
conteo. Confirmación exacta → `CONFIRMED` y el efectivo cambia de manos en
los dos libros de billetes; distinta → `REJECTED`, terminal, con expediente
`FUND_DELIVERY` (`custody_kind = 'HANDOFF'`) y sin mover nada.

- Servicio: `cash-fund-delivery.service.ts:confirmDelivery`
  (`CASH_DELIVERY_CONFIRM_DENIED`, `CASH_DELIVERY_NOT_PENDING`).
- Base: `trigger cash_fund_delivery_guard_113`
  (`CASH_FUND_DELIVERY_ALREADY_CLOSED`, `_INVALID_TRANSITION`, `_IMMUTABLE`);
  `CHECK cash_fund_deliveries_state_054`, `_direction_matches_type_054`.
- Test: `postgres-cash-services §2`, `§6`;
  `test/postgres-cash-vault-custody.test.ts` (rechazo terminal);
  `test/postgres-cash-custody-handoff.test.ts`; `test/postgres-cash-contract-gaps.test.ts` §1
  (confirmación con otro importe → `REJECTED`, expediente `FUND_DELIVERY`/`HANDOFF`,
  billetes intactos, y `UPDATE`/`DELETE` por SQL → `P0001`).

### VAULT-INV-008 — Un traspaso no entrega dinero antes de contarlo · OK

El destino recibe solo en `receiveTransfer` con importe confirmado igual al
enviado; un importe distinto rechaza el traspaso y abre expediente
`TRANSIT`; la máquina de estados vive en la base.

- Servicio: `cash-transfers.service.ts` (todos los pasos).
- Base: `trigger cash_transfer_guard_060`,
  `cash_transfer_no_cashier_to_cashier_060`; `CHECK cash_transfers_*_060`;
  `UNIQUE cash_transfers_one_reversal_060`.
- Test: `test/postgres-cash-transfers.test.ts` («doble control, estados y
  reverso»: `INVALID_TRANSITION`, `IMMUTABLE`, `CASHIER_TO_CASHIER_DENIED`);
  `postgres-cash-services §9`.

### VAULT-INV-009 — El disponible se decide bajo bloqueo; solo una petición gana · OK

- Servicio: `cash-vault.repository.ts:activeCustodyForOfficerForUpdate`
  (`SELECT ... FOR UPDATE`) antes de calcular el disponible en
  `registerDelivery`, `requestTransfer` y `dispatchTransfer`.
- Base: bloqueo de fila (no hay constraint sobre la cantidad).
- Test: `postgres-cash-services §2b` (tres conexiones reales sobre el
  último efectivo: una `CONFIRMED`, dos `CASH_CUSTODY_INSUFFICIENT_FUNDS` /
  `CASH_DELIVERY_ALREADY_PENDING`).

### VAULT-INV-010 — Una custodia CLOSED es terminal · OK

Cerrada la custodia y devuelto el remanente a la bóveda
(`RETURN_FROM_OFFICER`, salida del libro del oficial, `OFFICER_FUND_RETURN`),
la custodia no vuelve a ningún otro estado: `allocated_amount` contaría como
disponible un efectivo que ya está en la bóveda. Reabrir desde `SUBMITTED`,
`UNDER_REVIEW`, `APPROVED` o `REJECTED` exige además la fecha viva en los
dos cortes, como la jornada del cajero (ADR-007).

- Servicio: `cash-vault.service.ts:reopenCustody` rechaza `OPEN`, `REOPENED`,
  `CANCELLED` y `CLOSED` (`CASH_CUSTODY_REOPEN_INVALID`); comprueba
  `assertVaultDayOpen` (`CASH_VAULT_DAY_NOT_OPEN`) y `assertBusinessDayOpen`
  sobre `operational_date` de la custodia (`CASH_VAULT_DAY_CLOSED`,
  `CASH_OPERATIONAL_DAY_CLOSED`).
- Base: `trigger cash_officer_custody_status_guard_119`
  (`CASH_CUSTODY_ALREADY_CLOSED`: ningún `UPDATE` saca una fila de `CLOSED`);
  `cash_officer_custody_guard_118` sigue fijando identidad e importes.
- Test: `postgres-cash-services §7b` (servicio y `UPDATE` SQL a `REOPENED` y
  a `OPEN` con el rol de la aplicación → `P0001`; bóveda y libro del oficial
  intactos); `§13` (`CASH_OPERATIONAL_DAY_CLOSED` sobre `SUBMITTED`; con la
  fecha reabierta, `REOPENED`). Sin prueba ejecutada de
  `CASH_VAULT_DAY_NOT_OPEN` en esta entrada.

### VAULT-INV-011 — Separación de funciones en aprobaciones · OK

Nadie aprueba, revisa, arquea o autoriza adicionalmente lo que él mismo
declaró, solicitó o es responsable.

- Servicio: `CASH_SELF_REVIEW_DENIED`, `CASH_SELF_APPROVAL_DENIED`,
  `CASH_CUSTODY_SELF_REVIEW_DENIED`, `CASH_CUSTODY_SELF_APPROVAL_DENIED`,
  `CASH_TRANSFER_SELF_APPROVAL_DENIED`, `CASH_AUDIT_SELF_AUDIT_DENIED`,
  `CASH_AUDIT_SELF_RESOLUTION_DENIED`, `CASH_DIFFERENCE_SELF_REVIEW_DENIED`,
  `CASH_DIFFERENCE_ADDITIONAL_APPROVAL_DENIED`.
- Base: `CHECK cash_transfers_approval_shape_060` (`approved_by <> requested_by`),
  `cash_audits_separation_of_duties_061`, `cash_difference_reviewer_not_responsible_062`.
- Test: `test/postgres-cash-transfers.test.ts`; `test/postgres-cash-audits.test.ts`;
  `test/cash-module.test.ts` («officer custody never self-approves…», «the
  owner closes their own session directly without self-approval»).

---

## Contabilidad (ACC-INV)

### ACC-INV-001 — Un asiento POSTED es inmutable; solo admite reverso · OK

Un asiento pasa a `REVERSED` únicamente con su asiento de reverso ya
insertado, POSTED y apuntándole (`reversal_of_entry_id`); el reverso copia
las líneas invertidas, sean dos o más. El hecho contable (evento) sigue el
mismo camino.

- Servicio: `accounting-ledger.service.ts:reverseAccountingEvent` (evento y
  asiento `REVERSAL:<id>` con líneas invertidas; original → `REVERSED` enlazado).
- Base: `trigger accounting_entry_guard_063` (`ACCOUNTING_ENTRY_IMMUTABLE`,
  `_ALREADY_REVERSED`, `_ALREADY_EXPORTED`), `accounting_entry_no_delete_063`,
  `accounting_line_no_update_063`, `accounting_line_no_delete_063`;
  `trigger accounting_entry_reversal_guard_120`
  (`ACCOUNTING_ENTRY_REVERSAL_REQUIRED`); `CHECK accounting_entry_reversal_shape_120`;
  `trigger accounting_event_guard_120`; `CHECK accounting_event_shape_120`.
- Test: `test/postgres-accounting.test.ts` (`ACCOUNTING_ENTRY_IMMUTABLE`,
  `_CANNOT_BE_DELETED`, `ACCOUNTING_LINE_IMMUTABLE`, reverso);
  `test/postgres-accounting-core.test.ts` §1 (anulación multilínea, evento y asiento
  REVERSED enlazados), §6 (`UPDATE ... SET status='REVERSED'` por SQL →
  `P0001`); `postgres-cash-services §4, §5`.

### ACC-INV-002 — El método determina el medio de cobro y el tipo de operación · OK

`CASH` debita el rol `PAYMENT_CASH_CONTROL` (1105 por defecto), lo bancario
`PAYMENT_BANK_CONTROL` (1120), la tarjeta `PAYMENT_CARD_CONTROL` (sin cuenta
por defecto, nunca cae al banco); el desembolso en efectivo acredita la caja,
no bancos. El reverso encuentra el hecho por el tipo del método y, si no, por
el histórico.

- Servicio: `accounting-ledger.service.ts:paymentOperationType`,
  `paymentControlRole`, `disbursementOperationType`; usados en
  `payment-registration.service.ts`, `payment-void.service.ts`,
  `loan-lifecycle.service.ts`, `financial-operations.service.ts`.
- Base: `CHECK accounting_entry_operation_valid_118`,
  `accounting_mapping_operation_valid_118`, `accounting_role_code_valid_120`,
  `accounting_event_control_role_valid_120`.
- Test: `test/postgres-accounting-core.test.ts` §1 (CASH → 1105), §2 (banco → 1120;
  tarjeta sin rol → UNMAPPED; con rol → asiento), §4; `postgres-cash-services §5`
  (`LOAN_DISBURSEMENT_CASH` 1200/1105 y su reverso);
  `test/accounting-module.test.ts`.

### ACC-INV-003 — Sin cuenta para cualquier rol o mapeo necesario, el hecho entero queda UNMAPPED; nunca se inventa una cuenta ni se asienta parcialmente · OK

- Servicio: `accounting-ledger.service.ts:recordAccountingEvent`,
  `recordAllocatedAccountingEvent` (todos los roles del reparto se resuelven
  antes de insertar una sola línea), `leaveUnmapped` (evento `UNMAPPED`, fila
  en la cola con la lista de lo que falta, auditoría
  `ACCOUNTING_OPERATION_UNMAPPED`); `retryAccountingEvent` desde la cola
  (`accounting.service.ts:resolveUnmapped`, `ACCOUNTING_MAPPING_STILL_MISSING`).
- Base: `UNIQUE accounting_unmapped_operation_tenant_id_source_type_source__key`;
  `UNIQUE accounting_mapping_one_active_063`, `accounting_role_one_active_120`;
  `CHECK accounting_event_shape_120` (UNMAPPED sin asiento).
- Test: `test/postgres-accounting-core.test.ts` §2 (tarjeta sin rol y rol de interés
  retirado: sin líneas, evento UNMAPPED con detalle; configurado el rol, la
  cola asienta el reparto completo); `test/postgres-cash-disbursement.test.ts`;
  `test/postgres-accounting.test.ts`.

### ACC-INV-004 — Un asiento tiene al menos dos líneas, débitos = créditos = importe, sobre cuentas activas y posteables, en período abierto · OK

- Servicio: `recordAccountingEvent` (dos líneas por mapeo),
  `recordAllocatedAccountingEvent` (una por el medio de cobro y una por cada
  componente; la suma de componentes debe ser el importe); `periodForDate`.
- Base: `trigger accounting_entry_balanced_120` en líneas y en el asiento
  (`ACCOUNTING_ENTRY_REQUIRES_LINES`, `_NOT_BALANCED`, `_AMOUNT_MISMATCH`,
  `ACCOUNTING_CHECKPOINT_CANNOT_HAVE_LINES`); `accounting_line_guard_120`
  (`ACCOUNTING_ACCOUNT_INACTIVE`, `_NOT_POSTABLE`);
  `accounting_entry_period_open_063` (`ACCOUNTING_PERIOD_CLOSED`);
  `CHECK accounting_entry_amount_positive_063`.
- Test: `test/postgres-accounting-core.test.ts` §1 (cuatro líneas), §6 (sin líneas, desbalanceado,
  cuenta inactiva → `P0001`); `test/postgres-accounting.test.ts`
  (`ACCOUNTING_ENTRY_NOT_BALANCED`, `ACCOUNTING_PERIOD_CLOSED`);
  `test/postgres-cash-contract-gaps.test.ts` §5 (`ACCOUNTING_ENTRY_REQUIRES_LINES`).

### ACC-INV-005 — La contabilidad es idempotente por hecho · OK

Clave `tipo:origen:id` para el hecho y su asiento, `REVERSAL:<id>` para el
reverso. Un hecho produce a lo sumo un asiento efectivo por muchos
reintentos, también concurrentes.

- Servicio: `repository.upsertEvent` (`ON CONFLICT DO NOTHING` + lectura
  bloqueada del existente); `settled()` devuelve el asiento de un evento
  POSTED/REVERSED; `insertEntry` con `ON CONFLICT` e `inserted`.
- Base: `UNIQUE (tenant_id, idempotency_key)` en `accounting_events` y en
  `accounting_journal_entries`; `UNIQUE accounting_entry_one_per_event_120`,
  `accounting_event_one_entry_120`, `accounting_event_one_reversal_120`.
- Test: `test/postgres-accounting-core.test.ts` §3 (tres reintentos paralelos → un
  evento, un asiento, cuatro líneas), §6 (segundo asiento para el mismo
  hecho → `P0001`); `test/postgres-accounting.test.ts`;
  `test/postgres-cash-disbursement.test.ts`; `postgres-cash-services §3`.

### ACC-INV-006 — Sobrantes y faltantes se asientan según en qué manos ocurrieron · OK

Un faltante de cajero nunca mueve el libro físico ni la cuenta de la
bóveda; ajusta la jornada y la cuenta del cajero. Uno de oficial ajusta la
cuenta del oficial. Uno de bóveda ajusta la bóveda. `custody_kind` lo fija
el origen del expediente, no el cliente.

- Servicio: `cash-differences.service.ts:custodyKindForOrigin`,
  `closeDifference` (ramas `VAULT`/`CASHIER`/`OFFICER`/`TRANSIT`/`HANDOFF`);
  `cash-audits.service.ts` (`custodyKind` por `audit_type`).
- Base: `CHECK cash_difference_custody_kind_118`,
  `cash_difference_origin_kind_valid_118`, `cash_reconciliation_origin_valid_118`;
  `trigger cash_difference_custody_kind_118` (deriva el valor si falta).
- Test: `postgres-cash-services §6` (faltante 2.000: `CASHIER_SHORTAGE`
  5900/1105, bóveda intacta, 1105 → 0,00 al cerrar), `§12` (arqueo de
  cajero → `custody_kind = 'CASHIER'`), `§9` (`TRANSIT`).

### ACC-INV-007 — El movimiento físico y el asiento comparten origen · OK

Cada asiento referencia `source_type` + `source_id` del hecho
(`payment`, `loan_disbursement`, `cash_movement`, `cash_vault_movement`,
`cash_fund_delivery`, `cash_transfer`, `cash_reconciliation_difference`,
`cash_session_closure`, `cash_vault_day`, `cash_officer_custody`) y el
movimiento físico lleva el mismo id como origen o clave de idempotencia.

- Servicio: convención de `recordAccountingEvent` en cada módulo (tabla en
  `ACCOUNTING_FLOW.md`); `disburseCash` (`idempotencyKey = disbursementId`,
  `source_id = disbursementId`); `closeDifference` (`sourceId = differenceId`).
- Base: `accounting_journal_entries.source_type/source_id NOT NULL` e
  inmutables (`accounting_entry_guard_063`); `cash_movements_one_per_source_116`.
- Test: `postgres-cash-services` (`journal(sourceType, sourceId)` por cada
  hecho); `test/accounting-module.test.ts`.

### ACC-INV-008 — Un expediente CLOSED tiene su compensatorio registrado · PARCIAL (sin guarda de base)

Cerrar sin compensación deja saldo fantasma; por eso `registerCompensation
= false` no cierra: el expediente permanece en su estado (`APPROVED`,
`JUSTIFIED`, …) y sigue bloqueando el cierre del día.

- Servicio: `cash-differences.service.ts:closeDifference`
  (`CASH_DIFFERENCE_COMPENSATION_REQUIRED`).
- Base: ninguna liga `status = 'CLOSED'` a `compensation_movement_id` /
  `compensation_vault_movement_id`.
- Test: `postgres-cash-services §6`.

### ACC-INV-009 — Todo asiento POSTING nace de un hecho contable durable con estado · OK

`accounting_events` es el hecho: identidad, fecha de negocio, importe,
componentes y estado `PENDING → UNMAPPED | POSTED`, `UNMAPPED → POSTED`,
`POSTED → REVERSED`. Un asiento POSTING sin evento no existe; los
checkpoints no llevan evento.

- Servicio: `accounting-ledger.service.ts` (`upsertEvent` antes de cualquier
  línea; `markEventUnmapped/Posted/Reversed`).
- Base: `CHECK accounting_entry_event_required_120`, `accounting_event_status_valid_120`,
  `accounting_event_shape_120`; `trigger accounting_event_guard_120`
  (`ACCOUNTING_EVENT_IMMUTABLE`, `_INVALID_TRANSITION`, `_CANNOT_BE_DELETED`);
  `accounting_component_guard_120`.
- Test: `test/postgres-accounting-core.test.ts` §1, §2, §6 (asiento sin evento, evento
  borrado o alterado → `P0001`); `algocredito_verify_120` (todo POSTING con
  evento y estados coincidentes).

### ACC-INV-010 — Un cobro se asienta por su reparto real; contabilidad no lo recalcula · OK

Dr medio de cobro por el total; Cr cartera por el capital, Cr ingresos por
interés, mora y cargos por lo que Pagos escribió en `payment_allocations`.
Los componentes quedan guardados en el evento para que la resolución desde
la cola asiente exactamente lo mismo.

- Servicio: `payment-registration.service.ts` (componentes desde
  `receiptAllocationMinor`); `accounting-ledger.service.ts:recordAllocatedAccountingEvent`
  (`ACCOUNTING_ALLOCATION_MISMATCH` si la suma no es el importe).
- Base: `accounting_event_components` (`CHECK accounting_component_valid_120`,
  `_amount_positive_120`, inmutables); `accounting_entry_balanced_120`.
- Test: `test/postgres-accounting-core.test.ts` §1 (100/8/2 → 1200/4100/4200), §2, §4.

### ACC-INV-011 — Las cuentas controladas por un subledger solo las mueven los hechos de ese subledger; el origen de todo asiento es formal · OK

`controlled_by` `CASH` (1100, 1105, 1108), `LOANS` (1200), `BANK` (1120).
No existe journal manual en la aplicación y el rol de ejecución tampoco
puede simularlo por SQL: el origen tiene que ser uno de los hechos formales.

- Servicio: no hay ruta que cree asientos libres.
- Base: `CHECK accounting_entry_source_valid_120`, `accounting_event_source_valid_120`;
  `trigger accounting_line_guard_120` (`ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED`);
  `CHECK accounting_account_controlled_by_valid_120`.
- Test: `test/postgres-accounting-core.test.ts` §6 (origen `'manual'` → `23514`; cartera
  desde un movimiento de caja y caja desde un cierre → `P0001`).

### ACC-INV-012 — El plan de cuentas no reinterpreta la historia · OK

Una cuenta con líneas no cambia de código, tipo, naturaleza ni control; no
se borra. Una cuenta inactiva o no posteable no recibe líneas, mapeos ni
roles. Una cuenta usada por un mapeo o rol activo no se desactiva.

- Servicio: `accounting.service.ts:updateAccount` (`ACCOUNTING_ACCOUNT_IN_USE`),
  `saveMapping`, `saveAccountRole` (`ACCOUNTING_ACCOUNT_INACTIVE`, `_NOT_POSTABLE`);
  `repository.resolveMapping`, `resolveRole` (solo cuentas activas y posteables).
- Base: `trigger accounting_account_guard_120` (`ACCOUNTING_ACCOUNT_HISTORY_LOCKED`,
  `_IN_USE`, `_CANNOT_BE_DELETED`, `_IMMUTABLE`);
  `accounting_mapping_account_guard_120`, `accounting_role_account_guard_120`;
  `accounting_line_guard_120`.
- Test: `test/postgres-accounting-core.test.ts` §5.

### CASH-INV-016 — Con el módulo de Caja activo, un cobro en efectivo entra por una jornada abierta · OK

Un cobro `CASH` sin jornada no tiene movimiento de caja, billetes ni
custodia: no se registra (`CASH_SESSION_REQUIRED`), también para el
propietario y para quien tenga `cash.reconciliation.bypass`. Con el módulo
apagado no existe libro físico con el que divergir y el cobro manual sigue
(`DIRECT_OWNER`/`DIRECT_BYPASS`). `LEGACY_UNLINKED` es solo histórico.

- Servicio: `cash-payment-link.service.ts:resolvePaymentCashContext`.
- Base: ninguna (política de flujo; la coherencia cobro ↔ jornada la cubre
  CASH-INV-006).
- Test: `test/postgres-accounting-core.test.ts` §4.

### ACC-INV-013 — Todo hecho de negocio contabilizable tiene su evento, y el evento termina POSTED, UNMAPPED, NO_GL_EFFECT o (si el hecho se deshizo) REVERSED/CANCELED · OK

La autoridad es HECHO DE NEGOCIO ↔ `accounting_events`, no una consulta a
tres tablas. La matriz `ACCOUNTING_EVENT_COVERAGE.md` declara qué hechos
son contabilizables y qué estado debe tener su evento según el estado de
negocio; `accountingCoverage` los recorre y lista los huérfanos (sin evento
o con evento en un estado que no corresponde).

- Servicio: `accounting.repository.ts:accountingCoverage` (expuesto en
  `GET /accounting/reports/unaccounted`); cada módulo llama al motor en la
  misma transacción del hecho (`workouts.service.ts:postWorkoutApply`,
  `payroll.service.ts` APROBAR/ANULAR, `payment-void.service.ts`, …).
- Base: `CHECK accounting_event_status_valid_121`, `_shape_121`;
  `trigger accounting_event_guard_121` (transiciones; `CANCELED` y
  `NO_GL_EFFECT` terminales); `algocredito_verify_121` (workout aplicado o
  nómina aprobada sin evento, UNMAPPED sin pendiente, cobro anulado con
  evento UNMAPPED → FALLO).
- Test: `test/postgres-accounting-coverage.test.ts` §1–§7 (cobertura vacía
  tras cada flujo; §7 huérfano detectado); `deployment/tests/accounting-backfill-121.test.sh`.

### ACC-INV-014 — Un workout no mueve dinero; contabiliza solo el cambio neto de cartera · OK

Capital vivo del préstamo sustituido (capital − capital cobrado en pagos
confirmados) frente al capital del resultante. Igual → `NO_GL_EFFECT` sin
asiento. Sube → Dr cartera / Cr `WORKOUT_CAPITALIZATION`. Baja → Dr
`WORKOUT_PRINCIPAL_WRITEDOWN` / Cr cartera. El desembolso que crea el workout
es `WORKOUT_RESTRUCTURE_INTERNAL`, método `INTERNAL`, sin caja, sin evento
de desembolso, fuera del flujo de caja de los reportes y sin reverso.

- Servicio: `workouts.service.ts:postWorkoutApply`;
  `financial-operations.service.ts:postDisbursementReversal`
  (`WORKOUT_INTERNAL` → 409); `reports.repository.ts` (flujo de caja excluye
  `origin <> 'REAL_DISBURSEMENT'`).
- Base: `CHECK loan_disbursements_origin_valid_121`, `_origin_shape_121`
  (interno ⇒ `INTERNAL` y sin `cash_*`), `_method_valid_121`;
  `accounting_line_guard_121` (cartera admite `loan_workout`).
- Test: `test/postgres-accounting-coverage.test.ts` §2 (sin cambio,
  +2,000, −12,000; sin movimiento de caja; reverso rechazado; replay).

### ACC-INV-015 — El interés y la mora se reconocen solo al cobro, una vez · OK

Política vigente (cash-basis): ningún devengo automático. `INTEREST_INCOME`
y `LATE_FEE_INCOME` reciben exactamente lo que `payment_allocations`
escribió para pagos confirmados; la mora es derivada (no hay cuenta por
cobrar de mora) y una condonación (`loan_late_fee_waivers`) no toca el
mayor porque nunca hubo ingreso ni receivable reconocido. Un cargo de
originación va sumado a la primera cuota y se reconoce al cobrarse
(`OTHER_CHARGE_INCOME`); el desembolso saca el capital íntegro.

- Servicio: `payment-registration.service.ts` (único camino que acredita
  4100/4200/4300); `late-fee-waiver.service.ts` (sin llamada al motor, a
  propósito); `amortization.service.ts:generateSchedule` (cargo en cuota 1).
- Base: `accounting_line_guard_121` (cartera solo desde
  payment/loan_disbursement/loan_workout).
- Test: `test/postgres-accounting-coverage.test.ts` §1 (4100 = interés
  cobrado; 0 tras anular), §4 (mora 0 en el mayor hasta cobrarse;
  condonación sin evento; cobro posterior no la reconoce), §5 (cargo).

### ACC-INV-016 — Aprobar una nómina devenga; anularla reversa; el pago no se contabiliza porque no se registra · OK

`PAYROLL_ACCRUAL` al aprobar: Dr `PAYROLL_EXPENSE` bruto / Cr
`PAYROLL_NET_PAYABLE` neto, Cr `PAYROLL_DEDUCTIONS_PAYABLE` retenciones,
Cr `EMPLOYEE_ADVANCES_RECEIVABLE` adelantos descontados. Sin roles
asignados el hecho queda UNMAPPED. Anular una nómina aprobada reversa el
devengo (o cancela el hecho si seguía UNMAPPED). El cierre no genera pago
en el mayor: el módulo no registra medio ni cuenta de pago (bloqueo de
negocio documentado).

- Servicio: `payroll.service.ts:recordPayrollAccrual`,
  `postPayrollCancellation`.
- Base: `CHECK accounting_component_valid_121`, `accounting_role_code_valid_121`.
- Test: `test/postgres-accounting-coverage.test.ts` §6.

### ACC-INV-017 — Un hecho anulado antes de asentarse no se asienta nunca · OK

Reversar un hecho `UNMAPPED`/`PENDING` lo deja `CANCELED` y cierra su
pendiente en la cola (`accounting_unmapped_operations.status = 'CANCELED'`).
Resolver la cola después no puede asentar un cobro que ya no existe.

- Servicio: `accounting-ledger.service.ts:reverseAccountingEvent`;
  `accounting.service.ts:resolveUnmapped` (`ACCOUNTING_UNMAPPED_ALREADY_RESOLVED`).
- Base: `trigger accounting_event_guard_121` (`CANCELED` terminal);
  `CHECK accounting_unmapped_status_valid_121`, `_resolved_fields_121`.
- Test: `test/postgres-accounting-coverage.test.ts` §3.

### ACC-INV-018 — La cartera del subledger cuadra con la cuenta del rol LOAN_PRINCIPAL_RECEIVABLE, sin ajustes automáticos · OK

Subledger: Σ (capital − capital cobrado en pagos confirmados) de los
préstamos con dinero fuera (DISBURSED/ACTIVE/DEFAULTED/PAID). Mayor:
débitos − créditos de la cuenta que el rol resuelve por sucursal y moneda
(nunca `'1200'` fijo). Un descuadre se reporta como excepción
(`PENDING_EVENTS`, `ROLE_NOT_CONFIGURED`, `MISMATCH`); nada se ajusta.

- Servicio: `accounting.repository.ts:loanReconciliation`,
  `accounting.service.ts:loanReconciliation`
  (`GET /accounting/reports/loans-reconciliation`).
- Base: ninguna (es una lectura).
- Test: `test/postgres-accounting-coverage.test.ts` (cuadra tras
  desembolso, cobro, anulación, tres workouts, cobro anulado sin cuenta y
  desembolso con cargo; no cuadra y lo dice mientras el workout está UNMAPPED).

### ACC-INV-019 — Un período solo cambia de estado por el flujo formal, con actor, motivo y rastro; CLOSED nunca vuelve a OPEN · OK

`OPEN → CLOSING → CLOSED`; `CLOSED → REOPENED` (motivo obligatorio) `→
CLOSING → CLOSED`; `CLOSING → OPEN/REOPENED` solo como cierre abortado.
Cada transición queda en `accounting_period_transitions` (inmutable).

- Servicio: `accounting.service.ts:closePeriod`, `reopenPeriod`
  (`reopenPeriodSchema` exige motivo); `repository.closePeriodInDatabase`,
  `reopenPeriodInDatabase`.
- Base (124): `function accounting_period_close_124`,
  `accounting_period_reopen_124`, `accounting_period_transition_124`
  (interna); `trigger accounting_period_guard_124`
  (`ACCOUNTING_PERIOD_WORKFLOW_REQUIRED`, `_INVALID_TRANSITION`,
  `_REOPEN_REASON_REQUIRED`, `_IMMUTABLE`, `_CANNOT_BE_DELETED`); `CHECK
  accounting_period_status_valid_122`, `_shape_122`; `trigger
  accounting_period_transition_guard_124`. Ver ACC-INV-028.
- Test: `test/postgres-accounting-close.test.ts` §2 (SQL `CLOSED → OPEN`,
  transición directa, reapertura sin motivo, borrado, edición e inserción
  del rastro; historial de transiciones).

### ACC-INV-020 — Un período no se cierra con bloqueadores; el backend los calcula · OK

Bloquean: hechos UNMAPPED o sin asentar del período, hechos de negocio sin
evento o con estado indebido, reversos inconsistentes, asientos inválidos,
nóminas sin devengar, cartera descuadrada (total por moneda), caja
descuadrada y días de bóveda abiertos (módulo activo). Con bloqueadores la
transacción se deshace entera y el intento se audita.

También bloquean (124) los hechos contables sin hecho de negocio
(`ORPHAN_ACCOUNTING_EVENTS`) y los traslados de préstamo sin hecho.

- Servicio: `accounting.service.ts:periodPreflight`, `closePeriod`
  (`ACCOUNTING_PERIOD_CLOSE_BLOCKED` con el preflight en `details`);
  `repository.periodBlockers`.
- Base (124): `accounting_period_blockers_124` calcula los bloqueadores para
  toda la empresa y `accounting_period_close_124` los recalcula dentro del
  cierre con la fila del período bloqueada: ningún preflight del cliente se
  acepta (ACC-INV-027, ACC-INV-028).
- Test: `test/postgres-accounting-close.test.ts` §1 (caja descuadrada, día
  de bóveda abierto), §2 (UNMAPPED, huérfano, cartera descuadrada, cierre
  válido, auditoría del intento bloqueado).

### ACC-INV-021 — Ningún asiento entra en un período CLOSED o CLOSING; el reverso de un asiento de período cerrado no lo reabre · OK

El reverso se asienta con la fecha operativa del día del reverso en el
período que la contiene; si no admite asientos, la anulación del hecho de
negocio no se confirma. El original conserva fecha y período.

- Servicio: `accounting-ledger.service.ts:reverseAccountingEvent` (política
  documentada); `error.middleware.ts` traduce `ACCOUNTING_PERIOD_CLOSED`.
- Base: `trigger accounting_entry_insert_guard_124` (sustituye a
  `accounting_entry_period_open_122`; `ACCOUNTING_PERIOD_CLOSED`) y
  `accounting_event_insert_guard_124` (el hecho tampoco nace, ni UNMAPPED;
  ACC-INV-033).
- Test: `test/postgres-accounting-close.test.ts` §2 (cobro y CHECKPOINT por
  SQL rechazados; anulación rechazada con el período cerrado y aceptada tras
  reabrir con motivo; original REVERSED enlazado, misma fecha y período).

### ACC-INV-022 — Reporte, balance de comprobación y mayor derivan solo de asientos válidos, con semántica explícita del reverso · OK

`grossPostings`, `reversals`, `reversedAmount`, `netEffect`,
`effectiveEntries`; y (124) las cifras históricas estables de un período:
`activityInPeriod` (originales fechados en el rango, cualquiera que sea su
estado hoy), `reversalsInPeriod` (reversos fechados en el rango),
`subsequentReversals` (actividad del rango reversada por asientos fechados
después del rango: información, no reescritura) y `currentNetEffect`
(= `netEffect`, lo vigente). Un reverso asentado en un período posterior no
cambia la actividad ni los reversos del período cerrado. Balance de
comprobación: saldo inicial, débitos y créditos del rango, saldo final; Σ
débitos = Σ créditos en el total. Mayor: saldo corrido con trazabilidad
línea → asiento → hecho → origen (→ movimiento físico para caja).

- Servicio: `repository.report`, `trialBalance`, `generalLedger`;
  `accounting.service.ts:trialBalance` (`balanced`, `interbranchPosition`).
- Base: ninguna (lecturas sobre `accounting_journal_lines`/`_entries`).
- Test: `test/postgres-accounting-close.test.ts` §1 (balance cuadra, 1200
  abre en 0 y cierra en 95,000, mayor con saldo corrido y referencia
  física), §2 (cobro 5,000 + reverso: bruto 10,000, reversos 5,000, neto 0);
  `test/postgres-accounting-audit-fixes.test.ts` §8 (actividad del período
  estable tras el reverso; `subsequentReversals`).

### ACC-INV-023 — Cada línea lleva su sucursal; las conciliaciones por sucursal leen la línea · OK

Medio de cobro en la sucursal que cobró; cartera e ingresos en la del
préstamo; traspaso de bóveda a bóveda: crédito en origen, débito en
destino. Sin cuenta puente inventada: el balance de una sucursal sola
muestra su posición entre sucursales.

- Servicio: `accounting-ledger.service.ts` (líneas con `branchId`,
  componentes con sucursal, `creditBranchId`), `payment-registration.service.ts`.
- Base: `accounting_journal_lines.branch_id NOT NULL`, `FK
  accounting_line_branch_fk_122`; `accounting_event_components.branch_id`.
- Test: `test/postgres-accounting-close.test.ts` §1 (traspaso
  `DEBIT 1100@NORTE / CREDIT 1100@PRINCIPAL`; cobro cruzado
  `DEBIT 1120@PRINCIPAL / CREDIT 1200@NORTE, 4100@NORTE`; cartera cuadra por
  sucursal).

### ACC-INV-024 — La caja física se concilia por roles técnicos, por sucursal y moneda, sin ajuste automático · OK

Bóveda, gavetas y oficiales contra `VAULT_CASH_CONTROL`,
`CASHIER_CASH_CONTROL`, `OFFICER_CASH_CONTROL`. Nunca `'1100'` fijo.

- Servicio: `repository.cashReconciliation`; `accounting.service.ts:cashReconciliation`.
- Base: `CHECK accounting_role_code_valid_122`; roles sembrados por la 122 y
  por `seedDefaultAccounting`.
- Test: `test/postgres-accounting-close.test.ts` §1 (seis custodias OK con
  cuenta de rol; un billete fantasma en el libro del oficial → descuadre y
  cierre bloqueado), §3 (roles con código y nombre).

### ACC-INV-025 — Roles bloqueados y cargos no soportados fallan cerrados · OK

`EMPLOYEE_ADVANCES_RECEIVABLE` no admite cuenta (el adelanto no pasa por
caja); su descuento se acredita al neto por pagar. Un cargo con
`collection` distinto de `FIRST_INSTALLMENT` se rechaza al configurar, al
crear y al desembolsar.

- Servicio: `accounting.service.ts:saveAccountRole`
  (`ACCOUNTING_ROLE_BLOCKED`); `products.schemas.ts` (`collection`);
  `amortization.service.ts:assertSupportedCharges`
  (`LOAN_CHARGE_COLLECTION_UNSUPPORTED`) desde `loans.service.ts` y
  `loan-lifecycle.service.ts`.
- Base: ninguna (validación de entrada).
- Test: `test/postgres-accounting-coverage.test.ts` §6 (rol bloqueado,
  neto incluye adelanto); `test/postgres-accounting-close.test.ts` §3.

### ACC-INV-026 — Un workout no inventa cartera: capital propuesto ≤ capital vivo + capitalizable · OK

Capital vivo = capital − capital cobrado en pagos confirmados
(`payment_allocations`); capitalizable = interés y cargos vencidos no
cobrados; por debajo es condonación explícita.

- Servicio: `workouts.service.ts:postLoanWorkout`
  (`PRINCIPAL_EXCEEDS_OUTSTANDING`; `principalOutstandingAtRequest`,
  `principalWritedown` en la propuesta).
- Base: ninguna.
- Test: `test/postgres-accounting-coverage.test.ts` §2 (52,000 sobre 50,000
  vivos rechazado; +500 solo por capitalización; −10,500 como condonación).

---

### ACC-INV-027 — El cierre de período evalúa toda la empresa, nunca la sucursal del solicitante · OK

El período pertenece a la empresa. Sus bloqueadores los calcula la base
(`accounting_period_blockers_124`) con el alcance de sucursal suspendido; el
servicio ejecuta preflight y cierre en un contexto de control de toda la
empresa (`withAccountingControl`), sin depender de `X-Branch-Id` ni de
`branches.view-all`. El permiso para cerrar sigue siendo RBAC.

- Servicio: `accounting.service.ts:withAccountingControl`, `periodPreflight`,
  `closePeriod`.
- Base: `accounting_period_blockers_124` (SECURITY DEFINER; fuerza
  `app.branch_scope_enabled = false` dentro y lo restaura).
- Test: `test/postgres-accounting-audit-fixes.test.ts` §1 (huérfano solo en
  Norte; cierre desde la principal rechazado).

### ACC-INV-028 — El estado de un período solo cambia por el flujo formal de la base, sin testigo falsificable · OK

`accounting_period_close_124` (bloquea, calcula bloqueadores, CLOSING →
CLOSED) y `accounting_period_reopen_124` (CLOSED → REOPENED con motivo) son
las únicas entradas; `accounting_period_transition_124` es interna y solo
admite ser invocada desde ellas (pila de llamadas, no un GUC). Las tres son
SECURITY DEFINER; en producción el rol de la aplicación no tiene UPDATE
sobre `accounting_periods`, ni INSERT/UPDATE/DELETE sobre el rastro, ni
EXECUTE sobre la transición interna (`migrate.sh`). Ningún preflight enviado
por el cliente se acepta.

- Base: `accounting_period_guard_124`, `accounting_period_transition_guard_124`,
  `accounting_stack_includes_124`; `deployment/scripts/migrate.sh` (REVOKE).
- Test: `test/postgres-accounting-audit-fixes.test.ts` §4 (testigo manual,
  función directa, suplantación desde `pg_temp`, rastro falso);
  `deployment/tests/accounting-backfill-124.test.sh` (rol runtime real sin
  privilegios de dueño).

### ACC-INV-029 — Todo hecho contable y todo asiento prueban su hecho de negocio · OK

`source_type` y `source_id` tienen que existir en su tabla
(`accounting_source_exists_124`) al insertar el evento y el asiento. Un
hecho contable sin hecho de negocio en un período es bloqueador
(`ORPHAN_ACCOUNTING_EVENTS`) y hace fallar la verificación 124. La cobertura
trabaja en las dos direcciones: hecho → evento (`accountingCoverage`) y
evento → hecho (guarda, bloqueador y verify).

Desde la 127 la comprobación no depende del `search_path` de quien escribe.
PostgreSQL recorre `pg_temp` antes que el resto cuando no aparece en el
`search_path`, así que el rol de la aplicación podía crear `pg_temp.payments`
con una fila inventada y hacer que la guarda diera por bueno un origen
inexistente. Toda función contable fija ahora `search_path = pg_catalog,
public, pg_temp` —con `pg_temp` en último lugar— y las guardas del camino de
escritura nombran cada tabla de negocio como `public.<tabla>`. Ninguna pasó a
SECURITY DEFINER: la comprobación sigue viendo solo la empresa que escribe,
bajo su propia RLS.

- Base: `accounting_event_insert_guard_124`, `accounting_entry_insert_guard_124`
  (`ACCOUNTING_SOURCE_NOT_FOUND`); `accounting_component_insert_guard_124`;
  `accounting_source_exists_124` y el resto de funciones `accounting_*` con
  `search_path` propio (127).
- Test: `test/postgres-accounting-audit-fixes.test.ts` §5;
  `test/postgres-accounting-source-integrity.test.ts` §1;
  `deployment/tests/accounting-backfill-124.test.sh`;
  `deployment/tests/accounting-source-integrity-127.test.sh`.

### ACC-INV-030 — El traslado de un préstamo entre sucursales es un hecho contable · OK

`LOAN_BRANCH_TRANSFER` (origen `loan_branch_transfers`): el capital vivo sale
de la sucursal anterior (`PRINCIPAL_DECREASE` @ anterior) y entra en la nueva
(`PRINCIPAL_INCREASE` @ nueva); sin capital vivo, `NO_GL_EFFECT`. Total de la
empresa igual, sin P&L, sin cuenta puente. Un traslado sin hecho es huérfano
y bloquea el cierre. Los traslados anteriores a la 124 reciben su hecho por
el capital vivo a la fecha del traslado.

- Servicio: `branches.service.ts:recordLoanBranchTransfer`.
- Base: `accounting_line_guard_124` (cartera admite `loan_branch_transfer`);
  vocabulario `_124`; relleno en `algocredito_upgrade_124`.
- Test: `test/postgres-accounting-audit-fixes.test.ts` §2;
  `deployment/tests/accounting-backfill-124.test.sh`.

### ACC-INV-031 — Una diferencia de custodia del oficial deja su libro de billetes cuadrado con el mayor · OK

Al cerrar el expediente OFFICER se registra en
`cash_officer_denomination_movements` (origen `DIFFERENCE_COMPENSATION`) la
diferencia contada por denominación (IN el sobrante, OUT el faltante), a la
vez que el asiento contra la cuenta del oficial. Después: libro del oficial
= cuenta del oficial en el mayor. El expediente conoce su custodia
(`custody_id`).

- Servicio: `cash-differences.service.ts:closeDifference` (rama OFFICER);
  `cash-vault.service.ts:submitCustodyClosure` (enlaza la custodia).
- Base: `cash_officer_denomination_source_124`, `cash_difference_custody_fk_124`.
- Test: `test/postgres-accounting-audit-fixes.test.ts` §3 (sobrante y
  faltante; conciliación OFFICER OK).

### ACC-INV-032 — Un cobro histórico que acreditó a la cartera más que su capital tiene su reclasificación formal · OK

Los cobros asentados antes de la 120 (`Cr cartera` por el importe entero)
reciben un evento `LOAN_PAYMENT_RECLASSIFICATION` (mismo origen `payment`)
que mueve solo la parte no capital desde la cartera a sus ingresos
(`Dr cartera` / `Cr interés, mora, cargos`), calculada desde
`payment_allocations`. El asiento histórico no se toca; sin cuenta para
algún rol el evento queda UNMAPPED en la cola y el cierre sigue bloqueado.
Idempotente por clave.

- Base: relleno en `algocredito_upgrade_124` (§8a); verify 124 falla si queda
  un cobro sin reclasificar.
- Test: `deployment/tests/accounting-backfill-124.test.sh` (110 = 100 + 8 +
  2 → reclasificación 10; cartera cuadra).

### ACC-INV-033 — Un hecho nuevo toma la fila de su período y no entra en uno que no admita asientos, ni como UNMAPPED · OK

La guarda de inserción del evento resuelve y bloquea el período de su fecha
(`accounting_period_for_date_124`) y rechaza `ACCOUNTING_PERIOD_CLOSED` si
no está OPEN/REOPENED. Un cierre en curso y un hecho nuevo se serializan:
nada se cuela entre el preflight y el COMMIT del cierre.

- Base: `accounting_event_insert_guard_124`.
- Test: `test/postgres-accounting-audit-fixes.test.ts` §6 (dos conexiones).

### ACC-INV-034 — Un asiento POSTED no cambia momento, hecho ni enlaces; su fecha pertenece a su período; roles y mapeos solo se retiran · OK

`created_at`, `event_id` y `reversal_of_entry_id` son inmutables; el paso a
REVERSED con su reverso enlazado ocurre solo dentro de
`accounting_entry_mark_reversed_124`; un reverso nace enlazado a su original
y a un hecho de reverso del mismo hecho e importe. `operational_date` está
dentro de `[period_start, period_end]` de su `period_id`. Una fila de
`accounting_account_roles` o `accounting_operation_mappings` solo pasa de
ACTIVE a INACTIVE con actor y momento; cualquier cambio es una fila nueva;
no se borran.

- Base: `accounting_entry_update_guard_124`, `accounting_entry_insert_guard_124`
  (`ACCOUNTING_ENTRY_PERIOD_MISMATCH`, `ACCOUNTING_ENTRY_REVERSAL_INVALID`),
  `accounting_configuration_guard_124`.
- Test: `test/postgres-accounting-audit-fixes.test.ts` §7.

---

## Aislamiento (RLS-INV)

### RLS-INV-001 — Toda tabla del dominio tiene RLS habilitada y forzada · OK

Incluye las tablas de 118 (`cash_officer_denomination_movements`). El rol
de ejecución no es superusuario ni tiene `BYPASSRLS`; las pruebas
PostgreSQL corren con ese rol.

- Base: políticas por `tenant_id` en las 48 tablas `cash_*` y
  `accounting_*` (incluidas `accounting_events`, `accounting_event_components`
  y `accounting_account_roles`, 120) (`relrowsecurity = true`, `relforcerowsecurity = true`);
  `algocredito_verify_118` comprueba la tabla nueva.
- Test: `test/postgres-rls-coverage.test.ts` («ninguna tabla con tenant_id
  se queda sin seguridad por fila»); aislamiento funcional en
  `test/postgres-vault-inventory-day.test.ts` «la bóveda de otra empresa no
  se ve ni se cuenta», `test/postgres-cash-reconciliation.test.ts`,
  `test/postgres-financial-integrity.test.ts`.

### RLS-INV-002 — Migraciones y verificaciones ven los datos de todas las empresas sin BYPASSRLS · OK

Ningún rol de la aplicación ni el migrador tiene `BYPASSRLS`. Una migración
que convierte datos suspende `FORCE ROW LEVEL SECURITY` en las tablas que
toca y lo restablece en la misma transacción (120, 121) o recorre las
empresas fijando `app.tenant_id` sin suspender nada (124). Toda verificación
con comprobaciones de datos —de solo lectura— recorre `organizations` (sin
RLS, tenga o no usuarios cada empresa) y fija `app.tenant_id` por empresa
con `set_config(..., true)`; si una empresa no muestra su sucursal principal
(que el alta crea siempre) bajo su contexto, la verificación falla: un PASS
vacío no es un PASS. La 124 convirtió la verificación 120, que examinaba los
datos sin contexto y pasaba en vacío bajo RLS forzada.

- Base: `algocredito_upgrade_121` §0/§7; `algocredito_verify_120` §datos,
  `algocredito_verify_121` §5–§6, `algocredito_verify_122`,
  `algocredito_verify_124` §3.
- Test: `test/postgres-accounting-coverage.test.ts` §8 (rol sin BYPASSRLS,
  cero hechos sin contexto, la verificación 121 examina ≥ 12 hechos, RLS
  forzada en 7 tablas); `deployment/tests/accounting-backfill-121.test.sh`
  (la migración completa datos y deja FORCE activo);
  `deployment/tests/accounting-backfill-124.test.sh` (verify 124 como
  migrador falla con una empresa sin usuarios y un período sin rastro, y
  pasa una vez corregida; 120–124 en solo lectura).

### ACC-INV-035 — Un hecho de negocio tiene un solo hecho contable vivo · OK

Por cada `(tenant_id, source_type, source_id)` existe como mucho un hecho
contable que no sea reverso, más —solo para los cobros anteriores a la 120— su
reclasificación formal de la 124, que tampoco se repite y que ninguna
operación vuelve a crear. El reverso queda fuera: lleva `reversal_of_event_id`
y ya está limitado a uno por hecho (`accounting_event_one_reversal_120`).

Antes de la 127 la idempotencia solo cubría (tipo de operación, origen), así
que un segundo hecho con otro tipo de operación y otra `idempotency_key`
entraba, se asentaba y ningún bloqueador lo veía: el mayor recibía un
resultado que ningún hecho de negocio explicaba. La migración 127 **aborta**
si la base ya trae duplicados; resolverlos (revertir o cancelar el hecho
sobrante) es una decisión contable, no un relleno.

- Base: `accounting_event_one_live_per_source_127`,
  `accounting_event_one_reclassification_per_source_127`;
  `accounting_event_insert_guard_124` (`ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED`).
- Verify: `algocredito_verify_127` (índices, y por empresa ningún hecho de
  negocio con más de un hecho contable vivo ni hecho contable con más de un
  asiento).
- Test: `test/postgres-accounting-source-integrity.test.ts` §2–§3;
  `deployment/tests/accounting-source-integrity-127.test.sh`.

### ACC-INV-036 — El efectivo despachado y todavía no recibido es una posición de tránsito, no un descuadre · OK

Un traspaso tiene dos momentos contables. Al despacharse, el efectivo sale de
la custodia de origen hacia la cuenta de tránsito de esa sucursal
(`CASH_TRANSFER_DISPATCH`: Dr tránsito / Cr custodia de origen); al recibirse,
sale del tránsito y entra en la custodia de destino (`CASH_TRANSFER_RECEIPT`:
Dr custodia de destino / Cr tránsito). El efecto neto sobre las cuentas es el
mismo que antes de la 128 —débito a quien recibe, crédito a quien entrega— y
no aparece ningún resultado: mover efectivo entre custodias no reconoce
ingreso ni gasto.

Antes de la 128 el hecho contable nacía entero en la recepción, así que entre
el despacho y la recepción el mayor decía más efectivo del que el conteo
físico encontraba y la conciliación lo llamaba descuadre; un despacho a fin de
mes bloqueaba el cierre aunque el dinero estuviera localizado. La cuenta de
tránsito del mayor tiene que decir exactamente lo que dicen los traspasos en
curso (despachados, no recibidos y no devueltos): si no coinciden hay un
traspaso perdido, devuelto sin cerrar su tránsito o contabilizado dos veces, y
eso sí impide cerrar (`CASH_IN_TRANSIT_MISMATCH`). Un traspaso recibido, o
devuelto a su origen, deja el tránsito en cero: devolverlo revierte su tramo
de despacho, y reversar uno completo revierte los dos.

- Base: `accounting_event_leg_128` y `accounting_event_one_live_per_source_129`
  (un hecho vivo por tramo, sin contar los cancelados); vocabulario `_128`.
  Desde la 129 la guarda de inserción comprueba cada tramo contra el estado
  real del traspaso: el despacho exige `dispatched_at`, la recepción exige
  `received_at` y su despacho vivo, y ningún otro tipo de operación puede
  ocupar un tramo (`ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED`). Un hecho cancelado
  —que nunca movió una cuenta— libera su cupo, así que un traspaso no queda
  sin poder contabilizarse, y desde la 130 tampoco lo reclama la cobertura del
  cierre: ese cupo liberado y esa cobertura dicen ya lo mismo. Desde la 130 el
  despacho exige además la salida física real de la custodia de origen
  (`cash_transfer_dispatch_evidence_130`): el retiro de bóveda, los billetes
  del oficial o los del cajero, enlazados a ese traspaso, en su sucursal, su
  moneda, su sentido y su importe exacto, sin poder repetirse
  (`cash_vault_movement_one_per_transfer_leg_130`). Sin esa salida no hay
  despacho contable (`ACCOUNTING_TRANSFER_EVIDENCE_MISSING`), así que un
  faltante físico no puede reclasificarse como efectivo en tránsito. Desde la
  131 esa evidencia es además indeleble: `source_type` y `source_id` de un
  movimiento de bóveda son inmutables (`CASH_VAULT_MOVEMENT_IMMUTABLE`), un
  movimiento de traspaso exige nombrar su traspaso y cuadrar con él
  (`cash_vault_movement_transfer_source_131`, `CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH`)
  y no puede anularse mientras sostenga un despacho contabilizado
  (`CASH_VAULT_MOVEMENT_BACKS_POSTED_DISPATCH`). Los tramos obligatorios los
  deriva `cash_transfer_required_legs_131` del estado real del traspaso y el
  cierre los exige uno a uno (`MISSING_TRANSFER_LEGS`, `UNEXPECTED_TRANSFER_LEGS`),
  con el tránsito medido traspaso por traspaso (`TRANSFER_TRANSIT_MISMATCH`)
  antes de agregarse por moneda: dos traspasos con errores opuestos ya no se
  compensan.
- Servicio: `dispatchTransfer`, `receiveTransfer`, `reverseTransfer`
  (`cash-transfers.service.ts`).
- Bloqueador: `CASH_IN_TRANSIT_MISMATCH` (`accounting_period_blockers_124`).
- Verify: `algocredito_verify_128` (el tránsito del mayor frente a los
  traspasos en curso, empresa por empresa); `algocredito_verify_130` (ningún
  tramo de despacho vivo sin su salida física); `algocredito_verify_131`
  (procedencia completa, tramos obligatorios, tránsito por traspaso y vínculo
  entre hecho contable y asiento).
- Test: `test/postgres-cash-transit-and-legacy.test.ts` §4–§7;
  `test/postgres-transfer-evidence.test.ts`;
  `test/postgres-provenance-and-leg-integrity.test.ts`;
  `deployment/tests/provenance-and-leg-integrity-131.test.sh`;
  `deployment/tests/accounting-legacy-and-transit-128.test.sh`;
  `deployment/tests/accounting-transfer-evidence-and-coverage-130.test.sh`.

### ACC-INV-037 — El efectivo de cobros sin jornada se reconoce por un trámite, nunca solo · OK

Los cobros en efectivo sin jornada —los anteriores al módulo de Caja
(`LEGACY_UNLINKED`) y los registrados con el módulo apagado (`DIRECT_OWNER`,
`DIRECT_BYPASS`)— dejaron su importe en la cuenta de control de una custodia
sin jornada, movimiento ni billete que lo respalde. Con el módulo encendido no
pueden nacer más: el efectivo entra siempre por una jornada abierta.

Ese saldo se reconoce por un trámite administrativo
(`cash_legacy_regularizations`, permiso `cash.legacy.regularize`) que lo lleva
a su propia cuenta —`Dr efectivo histórico / Cr control de la custodia`— con
actor, motivo y fecha. No inventa billetes, jornadas ni movimientos; no toca
un solo cobro ni asiento original; no reconoce ingreso ni gasto. El importe no
lo elige quien firma: lo dicen los cobros, y repetir el trámite no duplica
nada porque lo pendiente se recalcula contra lo ya reconocido. Mientras quede
saldo sin reconocer, el período no cierra (`PENDING_LEGACY_CASH`): fail-closed.
Reconocido, la conciliación de esa custodia cuadra y cualquier descuadre real
posterior vuelve a verse.

- Base: `cash_legacy_regularizations` (RLS forzada, aislamiento por empresa y
  alcance por sucursal restrictivo, inmutable por
  `cash_legacy_regularization_guard_128`); rol `LEGACY_CASH_OPENING`. Desde la
  129 el importe lo demuestra la base: `cash_legacy_pending_129` recalcula el
  histórico elegible menos lo reconocido y
  `cash_legacy_regularization_insert_guard_129` rechaza el INSERT sin
  pendiente, con pendiente negativo o con otro importe; el bloqueador une por
  fuera, así que un reconocimiento sin histórico que lo explique bloquea en
  vez de desaparecer del cálculo. Desde la 130 el reconocimiento entra además
  en la cobertura del cierre: mientras no tenga su hecho contable asentado,
  `MISSING_ACCOUNTING_EVENTS` lo reclama, de modo que escribir la fila no
  apaga su bloqueador antes de que exista el asiento.
- Servicio: `getLegacyCashPending`, `postLegacyCashRegularization`
  (`cash-legacy.service.ts`).
- Bloqueador: `PENDING_LEGACY_CASH` (`accounting_period_blockers_124`).
- Verify: `algocredito_verify_128` y `algocredito_verify_130` (cada
  reconocimiento con su hecho contable).
- Test: `test/postgres-cash-transit-and-legacy.test.ts` §1–§3, §8;
  `deployment/tests/accounting-legacy-and-transit-128.test.sh`;
  `deployment/tests/accounting-transfer-evidence-and-coverage-130.test.sh`.

---

## Resumen

| Estado | Invariantes |
|---|---|
| OK | CASH-INV-001, 003, 004, 005, 006, 007, 008, 009, 010, 011, 012, 013, 014, 015, 016; VAULT-INV-001, 002, 004, 005, 006, 007, 008, 009, 010, 011; ACC-INV-001 a 007, 009 a 037; RLS-INV-001, 002 |
| PARCIAL | CASH-INV-002 (sin guarda de base para el estado de la jornada), VAULT-INV-003 (sin guarda de base), ACC-INV-008 (sin guarda de base) |
| GAP | — (VAULT-INV-010 cerrado por ADR-007 y migración 119) |

Ver `README.md` → *Change Control* para modificar cualquiera de ellas.


## Refuerzo P0-2 de invariantes existentes (schema 145)

- Idempotencia exige contenido monetario idéntico, además de clave idéntica.
  Movimientos/transferencias distintos fallan con 409; submit guarda clave y
  huella en el snapshot existente sin reescribir cierres antiguos.
- El esperado conserva cobros confirmados de un método desactivado; el método
  deja de admitir cobros nuevos, sin borrar su contribución histórica.
- Reversar un ingreso manual o cobro no puede producir unidades físicas negativas.
  Se verifica inventario bajo lock antes de mutar dinero o contabilidad.
- El replay autorizado no repite apertura, movimiento, cierre ni auditoría.
  No habilita nuevas operaciones sobre una sesión cerrada.

Pruebas reales y alcance: [CASH_P0_2_AUDIT](CASH_P0_2_AUDIT.md),
`test/postgres-cash-p0.test.ts`; decisión [ADR-014](adr/ADR-014-replay-y-reconciliacion-operativa.md).

## Evidencia P0-4.1 — custodia del responsable (schema145)

ADR-015 sustituye exclusivamente ADR-002 punto5. CASH-INV-006/008 aplican
a OWNER y a cajero asignado: `resolvePaymentCashContext` obtiene custodio
del responsable persistido con lock de jornada; `postPayments` rechaza
CASH sin recibido antes del INSERT y valida recibido−cambio exacto;
`addMovement`, `submit` y `disburseCash` exigen evidencia física en toda
gaveta. El conteo vacío sigue válido para declarado0. `postPaymentVoid`
compensa originales bajo el mismo lock, sin crear billetes ni refund si
las denominaciones ya salieron. Snapshot previo permanece inmutable.

`postgres-financial-e2e.test.ts`: rechazo/retry sin efectos, same-key tras
precondición legítima, recibido/cambio, retiro de cajero concurrente
rechazado, custodia estable, pago/depósito y pago/cierre serializados,
historia nominal detectada y cierre bloqueado por el control existente.
Accounting y sus guardas no cambian; no existe enforcement DB de suma
global en Caja y esta mejora no afirma haberlo añadido.
