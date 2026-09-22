# Modelo de dominio de Caja

> El documento nació con schema 119. Schema, baseline y estado vigentes se
> consultan en [`../../../../docs/PROJECT_STATE.md`](../../../../docs/PROJECT_STATE.md).

## Tres libros que deben coincidir

Todo efectivo físico se representa tres veces, y el dominio existe para que
las tres representaciones nunca se separen:

| Libro | Qué registra | Tablas |
|---|---|---|
| **Dinero** | Importes por lugar de custodia, con fecha operativa e idempotencia. | `cash_vault_movements`, `cash_movements`, `cash_fund_deliveries`, `cash_transfers`, `cash_officer_custodies.allocated_amount`, `payments` (cobros confirmados en una jornada) |
| **Billetes** | Unidades por denominación que entran y salen de cada lugar. | `cash_vault_denomination_movements`, `cash_officer_denomination_movements`, `cash_denomination_movements` |
| **Contable** | Asientos de partida doble por hecho de negocio, resueltos por mapeo configurable. | `accounting_journal_entries`, `accounting_journal_lines`, `accounting_operation_mappings`, `accounting_unmapped_operations` |

Los tres libros son de solo inserción: las correcciones se hacen con un
movimiento compensatorio o un asiento de reverso, nunca editando ni
borrando la fila original (ver `INVARIANTS.md`, CASH-INV-001, CASH-INV-011,
ACC-INV-001).

## Lugares de custodia

Cada unidad de efectivo está en exactamente uno de estos lugares (ADR-001):

| Lugar | Contenedor | Libro de dinero | Libro de billetes |
|---|---|---|---|
| `VAULT` | `cash_branch_vaults` (una por sucursal y moneda) | `cash_vault_movements` POSTED | `cash_vault_denomination_movements` |
| `OFFICER` | `cash_officer_custodies` OPEN/REOPENED (una por oficial y moneda, una por bóveda) | `allocated_amount` ± entregas ± traspasos (`custodyAvailableCash`) | `cash_officer_denomination_movements` |
| `CASHBOX` | `cash_sessions` OPEN/REOPENED (una por caja, una por responsable y moneda) | `opening_amount` + cobros CONFIRMED + movimientos POSTED + entregas/devoluciones CONFIRMED + traspasos (`sessionSummary`) | `cash_denomination_movements` |
| `IN_TRANSIT` | `cash_transfers` DISPATCHED (y REJECTED tras despacho hasta que vuelve) | descontado del origen, no sumado al destino | descontado del origen |
| `BANK` | Sin contenedor físico; solo contable (cuenta 1120 por defecto) | — | — |

El lugar cambia únicamente por un hecho con doble confirmación o con
recepción contada: entrega confirmada por la contraparte, traspaso
recibido, custodia abierta contra bóveda contada, remanente devuelto al
cerrar la custodia.

## Entidades

### Bóveda: `cash_branch_vaults`

Implícita: se crea al primer uso (`ensureVault`) por tenant, sucursal y
moneda (`UNIQUE cash_branch_vaults_unique_053`). Su saldo es la suma de
`cash_vault_movements` POSTED (`INFLOW` − `OUTFLOW`); nunca se guarda como
columna.

### Día de bóveda: `cash_vault_days`

Corte diario de la bóveda: `business_date`, conteo de apertura
(`opening_expected` calculado por el servidor, `opening_declared` contado,
`opening_difference`), conteo de cierre, `previous_day_id`. Uno abierto por
bóveda (`UNIQUE cash_vault_days_one_open_115`), uno por fecha
(`cash_vault_days_unique_115`). Sus líneas de conteo
(`cash_vault_day_count_lines`, fase `OPENING`/`CLOSING`) son inmutables.

### Movimientos de bóveda: `cash_vault_movements`

Tipos: `FUND_IN`, `ALLOCATE_TO_OFFICER`, `RETURN_FROM_OFFICER`,
`WITHDRAWAL`, `FORMAL_ADJUSTMENT`. Origen formal (`source_type`):
`VAULT_FUNDING`, `VAULT_WITHDRAWAL`, `OFFICER_ALLOCATION`,
`OFFICER_RETURN`, `CASH_TRANSFER`, `DIFFERENCE_COMPENSATION`,
`VAULT_DAY_ADJUSTMENT`. Cuando `denominated = true` la base exige que las
líneas de billetes sumen el importe (`trigger
cash_vault_movement_denomination_sum_114`).

### Custodia del oficial: `cash_officer_custodies`

Asignación diaria de una fracción de la bóveda a un oficial, bajo una
política (`cash_custody_policy_versions.officer_allocation_percent`).
Columnas congeladas tras la apertura (`trigger
cash_officer_custody_guard_118`): `allocated_amount`,
`vault_balance_at_open`, `allocation_percent`, `operational_date`, etc. Su
cierre pasa por `cash_officer_custody_closures` (revisiones, la anterior
queda `SUPERSEDED`) y sus líneas por denominación. Una vez `CLOSED` no
cambia de estado (`trigger cash_officer_custody_status_guard_119`,
ADR-007).

### Libro de billetes del oficial: `cash_officer_denomination_movements`

Nuevo en 118. Orígenes: `OFFICER_ALLOCATION`, `FUND_DELIVERY`,
`FUND_RETURN`, `CASH_TRANSFER`, `CASH_TRANSFER_RETURN`, `OFFICER_RETURN`.
Único por `(tenant, custodia, origen, id de origen, denominación)`; solo
inserción (`trigger cash_officer_denomination_guard_118`). El esperado por
denominación al cerrar la custodia sale de aquí (`officerInventory`).

### Caja y jornada: `cash_registers`, `cash_sessions`

La caja es un punto físico o virtual por sucursal y moneda. La jornada es
el contenedor del efectivo del cajero: `operational_date`,
`responsible_user_id`, `opening_amount` (0 al crearse; solo cambia al
confirmar la entrega de apertura mientras está `PENDING_FUNDING`), estado.
Su cuadre pasa por `cash_session_closures` (revisiones, `snapshot`
inmutable), `cash_session_closure_lines` (por método) y
`cash_session_closure_denomination_lines`.

### Movimientos de caja: `cash_movements`

Tipos (`CHECK cash_movements_type_valid_116`): `ADDITIONAL_FUND`,
`WITHDRAWAL`, `AUTHORIZED_EXPENSE`, `DEPOSIT`, `FORMAL_ADJUSTMENT`,
`LOAN_DISBURSEMENT`, `OTHER`. Origen formal (`source_type`, `CHECK
cash_movements_source_valid_118`): `loan_disbursement`,
`loan_disbursement_reversal`, `cash_reconciliation_difference`,
`cash_transfer_return`; un solo movimiento por origen (`UNIQUE
cash_movements_one_per_source_116`). Los cobros **no** son movimientos:
viven en `payments` con `cash_session_id`/`cash_register_id` y entran al
esperado por su propia vía.

### Libro de billetes del cajero: `cash_denomination_movements`

Orígenes (`CHECK cash_denomination_movements_source_valid_118`):
`FUND_DELIVERY`, `PAYMENT_RECEIVED`, `PAYMENT_CHANGE`, `PAYMENT_VOID`,
`CASH_MOVEMENT`, `CASH_MOVEMENT_REVERSAL`, `CLOSURE_ADJUSTMENT`,
`LOAN_DISBURSEMENT`, `LOAN_DISBURSEMENT_REVERSAL`, `CASH_TRANSFER`,
`CASH_TRANSFER_RETURN`, `DIFFERENCE_COMPENSATION`. Solo inserción
(`trigger cash_denomination_movement_guard_118`).

### Entregas y devoluciones: `cash_fund_deliveries`

Entre oficial y cajero, siempre con doble confirmación. `delivery_type`
`OPENING`/`ADDITIONAL` (dirección `OFFICER_TO_CASHIER`) y `RETURN`
(`CASHIER_TO_OFFICER`). Líneas declaradas (`cash_fund_delivery_lines`) y
confirmadas (`cash_fund_delivery_confirmation_lines`). Ligada a la custodia
del oficial (`custody_id`) y, cuando ya existe, a la jornada
(`cash_session_id`). Identidad y monto inmutables (`trigger
cash_fund_delivery_guard_113`).

### Traspasos: `cash_transfers`

Tipos: `VAULT_TO_OFFICER`, `OFFICER_TO_CASHIER`, `CASHIER_TO_OFFICER`,
`OFFICER_TO_VAULT`, `VAULT_TO_VAULT`, `EXTRAORDINARY`. Desde 118 llevan
`custody_id` cuando un oficial envía o recibe, y esa custodia reserva el
efectivo desde la solicitud. Un traspaso reversado se compensa con **otro
traspaso** en sentido inverso (`reversal_of_transfer_id`, uno por original).
Un traspaso rechazado tras despacharse vuelve a su origen marcando
`reversed_at` sin cambiar de estado.

### Arqueos: `cash_audits`

Arqueo sorpresa de cajero, oficial o bóveda. Uno abierto por caja, por
custodio y por bóveda (índices parciales `cash_audits_one_open_*_061`).
Congela la caja mientras está `OPEN`/`DECLARED`
(`assertNoOpenAudit`). Su conteo es inmutable una vez declarado y su
diferencia se enruta a un expediente.

### Expedientes de diferencia: `cash_reconciliation_differences`

Un expediente por hecho de descuadre. `origin`: `CASHIER_CLOSURE`,
`OFFICER_CLOSURE`, `VAULT_CLOSURE`, `SURPRISE_AUDIT`, `CASH_TRANSFER`,
`DENOMINATION_COUNT`, `FUND_DELIVERY`. `custody_kind` (118): `VAULT`,
`CASHIER`, `OFFICER`, `TRANSIT`, `HANDOFF`; decide qué libro se ajusta al
cerrar. Historia en `cash_difference_events` (inmutable) y billetes en
`cash_difference_denomination_lines`. Nunca se borra (`trigger
cash_difference_no_delete_062`). Los estados que cuentan como resueltos son
una sola lista en código: `CLOSED_DIFFERENCE_STATUSES = ['CLOSED',
'RESOLVED', 'ACCEPTED']` (`cash-differences.repository.ts`).

### Cobros y desembolsos

- `payments`: `cash_session_id` y `cash_register_id` van juntos o ninguno
  (`CHECK payments_cash_session_pair_048`); `cash_link_status` describe
  cómo se ligó el cobro a caja (`SESSION_LINKED`, `DIRECT_OWNER`,
  `DIRECT_BYPASS`, `LEGACY_UNLINKED`, `LATE_ADJUSTMENT`). Un cobro anulado
  pasa a `VOIDED`; la fila no se borra.
- `loan_disbursements`: con método `CASH` exige sucursal, importe y moneda,
  y al confirmarse debe apuntar a su movimiento de caja (`trigger
  loan_disbursement_cash_complete_116`, diferido al final de la
  transacción). Un reverso deja el desembolso `REVERSED` y crea un
  movimiento de entrada con origen `loan_disbursement_reversal`.
  `origin` (121): `REAL_DISBURSEMENT` (método `CASH`/`TRANSFER`/`CHECK`,
  con evento contable) o `WORKOUT_RESTRUCTURE_INTERNAL` (método `INTERNAL`,
  sin caja, sin evento propio, sin reverso: lo cubre el workout).
- `loan_workouts` (121): al aplicarse (`APPLIED`) produce el evento
  `LOAN_WORKOUT` con el cambio neto de cartera; el préstamo resultante
  hereda política y sucursales del sustituido.
- `payroll_periods` (121): al aprobarse produce el evento `PAYROLL_ACCRUAL`;
  anular una aprobada lo reversa. El cierre no contabiliza el pago.

### Contabilidad

- `accounting_chart_of_accounts`: plan por tenant. El alta siembra
  `1100` Efectivo en bóveda, `1105` Efectivo en caja (cajero), `1108`
  Efectivo bajo custodia (oficial), `1120` Bancos, `1200` Cartera de
  préstamos por cobrar, `4100` Ingresos por intereses, `4200` Ingresos por
  mora, `4300` Ingresos por cargos y comisiones, `4900` Ingresos por
  sobrantes de caja, `5900` Gastos por faltantes de caja
  (`seedDefaultAccounting`). Desde 120 cada cuenta dice si admite líneas
  (`allows_posting`) y qué subledger la controla (`controlled_by`: `CASH`
  para 1100/1105/1108, `BANK` para 1120, `LOANS` para 1200). El contable
  puede cambiar nombres y activar/desactivar; código, tipo y naturaleza
  quedan fijos en cuanto hay historia.
- `accounting_operation_mappings`: por tenant, sucursal (o global), tipo de
  operación y moneda; una activa por combinación (`UNIQUE
  accounting_mapping_one_active_063`). Asienta los hechos de dos líneas
  (bóveda, custodia, entregas, traspasos, movimientos, diferencias,
  desembolsos).
- `accounting_account_roles` (120): qué cuenta representa cada rol del
  reparto de cobros (`LOAN_PRINCIPAL_RECEIVABLE`, `INTEREST_INCOME`,
  `LATE_FEE_INCOME`, `OTHER_CHARGE_INCOME`) y cada medio de cobro
  (`PAYMENT_CASH_CONTROL`, `PAYMENT_BANK_CONTROL`, `PAYMENT_CARD_CONTROL`,
  este último sin cuenta por defecto). Un rol activo por combinación. Roles
  121 sin cuenta por defecto: `WORKOUT_CAPITALIZATION`,
  `WORKOUT_PRINCIPAL_WRITEDOWN`, `PAYROLL_EXPENSE`, `PAYROLL_NET_PAYABLE`,
  `PAYROLL_DEDUCTIONS_PAYABLE`, `EMPLOYEE_ADVANCES_RECEIVABLE`.
- `accounting_events` (120): el hecho contable, uno por hecho de negocio
  (`tipo:origen:id`), con fecha de negocio, importe, `control_role`,
  componentes del reparto (`accounting_event_components`: `PRINCIPAL`,
  `INTEREST`, `LATE_FEE`, `CHARGES`, `OTHER`; 121: `PRINCIPAL_INCREASE`,
  `CAPITALIZATION`, `PRINCIPAL_DECREASE`, `WRITEDOWN`, `GROSS_EARNINGS`,
  `NET_PAYABLE`, `DEDUCTIONS_WITHHELD`, `ADVANCE_RECOVERY`, cada uno con su
  lado del asiento) y estado `PENDING` / `UNMAPPED` / `READY` / `POSTED` /
  `REVERSED` / `CANCELED` (121: anulado antes de asentarse) / `NO_GL_EFFECT`
  (121: documentado, importe 0, sin asiento); apunta a su asiento (uno) y a
  su reverso (otro evento). Nunca se borra ni retrocede.
- `accounting_periods` (122/124): `OPEN` / `CLOSING` / `CLOSED` / `REOPENED`
  con actor, motivo y momento de cierre y reapertura (`reopen_count`);
  toda transición pasa por `accounting_period_close_124` /
  `accounting_period_reopen_124` (la transición técnica `_124` es interna) y
  queda en `accounting_period_transitions` (inmutable, escrita solo desde
  el flujo; con el resultado de los bloqueadores del cierre).
- `loan_branch_transfers` (124): hecho contabilizable (`LOAN_BRANCH_TRANSFER`):
  el capital vivo sale de la sucursal anterior y entra en la nueva.
- `accounting_events` (124): `source_type`/`source_id` tienen que existir en
  su tabla al nacer (`accounting_source_exists_124`); nuevo tipo
  `LOAN_PAYMENT_RECLASSIFICATION` (corrección formal de los cobros asentados
  antes de la 120, mismo origen `payment`).
- `cash_reconciliation_differences.custody_id` (124): custodia del oficial
  cuyo cuadre abrió el expediente; `cash_officer_denomination_movements`
  admite `DIFFERENCE_COMPENSATION`.
- `accounting_journal_lines.branch_id` (122): sucursal de cada línea (el
  medio de cobro donde se cobró; cartera e ingresos donde vive el préstamo;
  crédito de un traspaso en la sucursal origen). `accounting_event_components.branch_id`
  guarda la sucursal del componente para reintentos.
- `accounting_journal_entries`: `entry_kind` `POSTING` (al menos dos
  líneas, débitos = créditos = importe, nacido de un evento y con origen
  formal) o `CHECKPOINT` (sin líneas ni evento; constancia de un cierre).
  Clave de idempotencia `tipo:origen:id`. Estados `POSTED` y `REVERSED`; el
  reverso es otro asiento enlazado (`reversal_of_entry_id` /
  `reversed_by_entry_id`) y un asiento solo pasa a `REVERSED` con él.
- `accounting_unmapped_operations`: cola de hechos que no pudieron
  asentarse por falta de cuenta (mapeo o rol); cada pendiente apunta a su
  evento `UNMAPPED`; resolverla reintenta el mismo evento con el mismo
  reparto. Estados `PENDING`, `RESOLVED`, `CANCELED` (121: su hecho se
  anuló antes de asentarse).

## Fecha operativa y tiempo

- `operational_date` / `business_date` es la fecha del negocio en la zona
  horaria de la empresa (`cash.repository.ts:operationalDate`:
  `CURRENT_TIMESTAMP AT TIME ZONE organization.timezone`), no la fecha de
  `created_at`. Una operación registrada a las 00:30 UTC del día siguiente
  pertenece al día operativo local.
- PostgreSQL `date` viaja como texto `YYYY-MM-DD` en toda la aplicación:
  `src/core/database/connection.ts` registra `pg.types.setTypeParser(1082,
  v => v)` (ADR-005). Ningún servicio convierte fechas con `Date`.
- Dos cortes independientes vigilan la fecha: el día de bóveda de la
  sucursal (`cash_vault_days.status = 'CLOSED'`) y el cierre operativo por
  conciliación (`operational_day_is_closed_067`). Ambos se comprueban en
  servicio (`cash-guards.ts:assertBusinessDayOpen`) y en la base
  (`cash_assert_business_day_open_118`).

## Aislamiento por empresa

Toda tabla con `tenant_id` tiene RLS habilitada y **forzada**
(`relrowsecurity` y `relforcerowsecurity`), incluida
`cash_officer_denomination_movements` (118). El rol de ejecución no es
superusuario ni tiene `BYPASSRLS`. `test/postgres-rls-coverage.test.ts`
falla si aparece una tabla con `tenant_id` sin política o sin `FORCE`.
