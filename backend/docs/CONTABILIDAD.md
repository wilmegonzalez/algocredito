# Integración contable (upgrade `063`)

> Desde la 138 la contabilidad de cada empresa tiene configuración propia y un
> plan de cuentas jerárquico: ver «Configuración contable y plan de cuentas
> (138)». Desde la 139, diario general con asientos manuales y cierre blando;
> desde la 140, la cartera devengada integrada con el mayor: ver las secciones
> finales. El reparto de cobros en asientos multilínea, los roles de
> cuenta y el cierre de período son de la 120–136
> ([cash/ACCOUNTING_EVENT_COVERAGE.md](cash/ACCOUNTING_EVENT_COVERAGE.md)).

Cada operación financiera confirmada en AlgoCredito —fondeo de bóveda,
entregas al oficial y al cajero, pagos, desembolsos, entradas y salidas de
efectivo, transferencias, devoluciones, sobrantes, faltantes, depósitos y
retiros bancarios, y cierres— genera un evento contable dentro de la misma
transacción PostgreSQL que la confirma.

El motor comparte hechos, períodos y diario entre módulos. Caja, Pagos y
Préstamos declaran el origen y la operación; los casos nuevos de banco y gasto
usan además las cuentas explícitas que el contable vinculó al banco, gasto,
impuesto, retención o cuenta por pagar. El backend verifica cada cuenta y
PostgreSQL asegura el cuadre y la unicidad. Esto permite que AlgoCredito tenga
contabilidad interna hoy y, más adelante, exporte hacia un sistema externo
sin tocar ningún módulo operativo.

## Modelo

- `accounting_chart_of_accounts` — catálogo de cuentas por tenant: código,
  nombre, tipo (`ASSET`, `LIABILITY`, `EQUITY`, `INCOME`, `EXPENSE`) y saldo
  normal (`DEBIT`/`CREDIT`). Una cuenta usada en un asiento nunca se puede
  eliminar (`ON DELETE RESTRICT` desde `accounting_operation_mappings` y
  `accounting_journal_lines`); se desactiva con `is_active`.
- `accounting_periods` — períodos mensuales, `OPEN` por defecto. Un asiento
  solo se inserta si su período está abierto
  (`accounting_entry_period_open_063`).
- `accounting_operation_mappings` — una fila por tenant, tipo de operación y
  moneda, opcionalmente acotada a una sucursal (`branch_id NULL` = todas).
  Solo una fila `ACTIVE` a la vez por combinación
  (`accounting_mapping_one_active_063`); guardar una nueva desactiva la
  anterior y conserva el historial.
- `accounting_journal_entries` — el asiento. `entry_kind = 'POSTING'` exige
  exactamente dos líneas balanceadas; `entry_kind = 'CHECKPOINT'` (cierres de
  caja y de bóveda) no lleva líneas, porque no mueve dinero por sí mismo: el
  efectivo ya se contabilizó en cada movimiento de la jornada o la custodia.
- `accounting_journal_lines` — líneas del asiento, *insert-only*.
- `accounting_unmapped_operations` — operaciones confirmadas sin cuenta
  configurada. No bloquean Caja.
- `accounting_export_batches` — lotes de exportación hacia un sistema
  contable externo.

## Los 15 tipos de operación posteables

| Tipo | Origen | Cuenta débito por defecto | Cuenta crédito por defecto |
| --- | --- | --- | --- |
| `VAULT_FUNDING` | `cash-vault.service.ts::fundVault` | Efectivo en bóveda | Bancos |
| `VAULT_WITHDRAWAL` | `cash-vault.service.ts::withdrawVault` | Bancos | Efectivo en bóveda |
| `OFFICER_FUNDING` | `openCustody` o transferencia `VAULT_TO_OFFICER` | Custodia del oficial | Efectivo en bóveda |
| `CASHIER_FUNDING` | `confirmDelivery` (oficial→cajero) o transferencia `OFFICER_TO_CASHIER` | Efectivo en caja | Custodia del oficial |
| `CASHIER_FUND_RETURN` | `confirmDelivery` (cajero→oficial) o transferencia `CASHIER_TO_OFFICER` | Custodia del oficial | Efectivo en caja |
| `OFFICER_FUND_RETURN` | Cierre de custodia o transferencia `OFFICER_TO_VAULT` | Efectivo en bóveda | Custodia del oficial |
| `LOAN_PAYMENT` | `payment-registration.service.ts` | Efectivo en caja | Cartera por cobrar |
| `LOAN_DISBURSEMENT` | `loan-lifecycle.service.ts::postLoanDisbursement` | Cartera por cobrar | Bancos |
| `CASH_INFLOW` | `cash.service.ts::addMovement` (INFLOW genérico) | Efectivo en caja | Bancos |
| `CASH_OUTFLOW` | `cash.service.ts::addMovement` (OUTFLOW genérico) | Bancos | Efectivo en caja |
| `CASH_TRANSFER` | Transferencia `VAULT_TO_VAULT` o `EXTRAORDINARY` | Efectivo en bóveda (destino) | Efectivo en bóveda (origen) |
| `OVERAGE` | `cash-differences.service.ts::closeDifference` | Efectivo en bóveda | Ingresos por sobrantes |
| `SHORTAGE` | `cash-differences.service.ts::closeDifference` | Gastos por faltantes | Efectivo en bóveda |
| `BANK_DEPOSIT` | Movimiento `DEPOSIT` + `OUTFLOW` | Bancos | Efectivo en caja |
| `BANK_WITHDRAWAL` | Movimiento `WITHDRAWAL` + `INFLOW` | Efectivo en caja | Bancos |

Más `CASHIER_CLOSURE` y `VAULT_CLOSURE` (cierres): `entry_kind = 'CHECKPOINT'`,
sin cuentas ni líneas, solo constancia auditable del cierre.

`CASH_TRANSFER` es el único tipo que resuelve dos sucursales a la vez (origen
y destino): el resto ocurre entera dentro de una sola sucursal, porque bóveda,
oficial y cajero siempre pertenecen a la misma sucursal.

`CASHIER_FUNDING`/`OFFICER_FUNDING`/`CASHIER_FUND_RETURN`/`OFFICER_FUND_RETURN`
tienen dos mecanismos de origen posibles (el circuito histórico de custodia y
entregas, y el sistema formal de transferencias de cinco pasos): ambos
contabilizan igual, con `source_id` distinto, así que nunca se duplican.

## El motor: `accounting-ledger.service.ts`

```ts
recordAccountingEvent(client, {
  tenantId, operationType, sourceType, sourceId, branchId, currency,
  amount, operationalDate, description, actorId
})
```

1. Deriva `idempotencyKey = ${operationType}:${sourceType}:${sourceId}`. Si ya
   existe un asiento con esa clave, la devuelve sin duplicar nada: llamar dos
   veces al mismo origen (reintento, replay) es seguro.
2. Resuelve el mapeo (`branch_id` exacto antes que "todas las sucursales")
   para la sucursal, tipo y moneda.
3. Si no hay mapeo configurado, inserta la operación en
   `accounting_unmapped_operations` y **no lanza ningún error**: la operación
   de origen (fondear la bóveda, recibir un pago…) se confirma igual. Esto es
   central al desacoplamiento: la configuración contable nunca bloquea Caja.
4. Si hay mapeo, resuelve el período (lo crea `OPEN` si no existe) e inserta
   el asiento con sus dos líneas, dentro de la misma transacción.

```ts
recordAccountingCheckpoint(client, {
  tenantId, operationType: 'CASHIER_CLOSURE' | 'VAULT_CLOSURE', ...
})
```

Constancia sin líneas para los cierres, con las mismas garantías de
idempotencia.

```ts
reverseAccountingEvent(client, {
  tenantId, operationType, sourceType, sourceId, operationalDate, reason, actorId
})
```

Busca el asiento original por su clave de idempotencia derivada. Si nunca se
posteó (porque no había mapeo), no hace nada (`{reversed:false, reason:'NOT_POSTED'}`).
Si ya estaba reversado, tampoco duplica
(`{reversed:false, reason:'ALREADY_REVERSED'}`). En caso contrario, crea un
asiento compensatorio con las líneas invertidas (débito↔crédito) y marca el
original `REVERSED`. El asiento original **nunca se edita**.

## Débito = crédito, verificado en PostgreSQL

`accounting_entry_balanced_063` es una restricción diferida
(`CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`) que suma las
líneas de cada asiento al terminar la transacción: si no hay exactamente dos
líneas balanceadas para un `POSTING`, o hay alguna línea para un
`CHECKPOINT`, la transacción entera falla con `ACCOUNTING_ENTRY_NOT_BALANCED`.
Esto es independiente de cualquier bug de la aplicación.

## Un asiento confirmado no se edita ni se borra

- `accounting_line_no_update_063` / `accounting_line_no_delete_063`: las
  líneas son *insert-only*.
- `accounting_entry_guard_063`: congela sucursal, tipo, origen, moneda,
  monto, fecha operativa y descripción; solo permite la transición
  `POSTED → REVERSED` una vez, y fijar `export_batch_id` una única vez.
- `accounting_entry_no_delete_063`: ningún asiento se borra jamás.

## Prevención de duplicados

`UNIQUE (tenant_id, idempotency_key)` en `accounting_journal_entries`, más
`ON CONFLICT DO NOTHING` en el `INSERT`: dos intentos de contabilizar la
misma operación de origen nunca crean dos asientos.

## Períodos contables

`GET/POST /api/accounting/periods` — cerrar un período
(`accounting.periods.manage`, sensible) impide nuevos asientos con fecha
operativa dentro de ese rango; reabrirlo los vuelve a permitir. Un reverso se
postea con la fecha operativa **actual**, nunca reabriendo un período
cerrado.

## Catálogo y mapeo configurables

```text
GET/POST   /api/accounting/accounts
PATCH      /api/accounting/accounts/:accountId
GET/PUT    /api/accounting/mappings
```

`accounting.accounts.manage` y `accounting.mappings.manage` son sensibles:
solo el propietario los otorga.

## Operaciones sin cuenta configurada

```text
GET  /api/accounting/unmapped
POST /api/accounting/unmapped/:unmappedId/resolve
```

Reprocesar vuelve a pasar por `recordAccountingEvent`: si el mapeo ya existe,
postea el asiento y marca la fila `RESOLVED`; si sigue faltando, informa el
error sin tocar nada.

## Reportes y conciliación

- `GET /api/accounting/reports/unaccounted` — operaciones confirmadas de
  Caja, pagos o préstamos sin ningún asiento ni fila de "sin mapeo"
  asociada. En operación normal debería estar siempre vacío: es la prueba de
  que ningún origen dejó de llamar al motor contable.
- `GET /api/accounting/reports/reconciliation` — compara el saldo derivado
  del libro de bóveda (`cash_vault_movements`) contra el saldo contable de la
  cuenta `1100` para esa sucursal y moneda.
- `GET /api/accounting/entries/report` — resumen agrupado por sucursal, tipo
  de operación o moneda.

## Exportación hacia sistemas contables externos

```text
GET/POST /api/accounting/exports
GET      /api/accounting/exports/:batchId/download
```

Un lote (`accounting.export`, sensible) toma todos los asientos `POSTING` no
exportados en un rango de fechas, sucursal y moneda opcionales, les fija
`export_batch_id` (una única vez, protegido por el guarda de inmutabilidad) y
queda disponible como CSV descargable con una línea por línea de asiento
(cuenta, dirección, monto).

## Semilla por tenant

Una empresa nueva recibe configuración contable, plan de cuentas, mapeos, roles
y período del mes al registrarse
(`accounting.repository.ts::seedDefaultAccounting`, llamada desde
`registration.service.ts` y `bootstrap.service.ts`). Desde la 138 el catálogo
sale de la plantilla `RD_LENDING_SME` con `accounting_initialize_138`, la misma
función con la que la migración convirtió a las empresas existentes.

## Precisión monetaria

Igual que el resto de Caja: montos como texto decimal exacto en la frontera,
convertidos a unidades mínimas con `moneyToMinor`/`minorToMoneyText`
(`shared/money.ts`). Nunca punto flotante en un monto contable.

## Instalación

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_063_accounting_integration.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_063_accounting_integration.sql
```

`deployment/scripts/migrate.sh` la aplica automáticamente en orden numérico.

Prueba real del backend:

```bash
APP_TEST_DATABASE_URL="$DATABASE_URL" npm run test:postgres
```

## Límites y evolución

- Cada tipo de operación mapea a **un** par de cuentas (un débito, un
  crédito). Pagos que quieran separar capital, interés, mora y cargos en
  líneas distintas pueden hacerlo sin cambiar el esquema: `accounting_journal_lines`
  ya admite N líneas por asiento; solo falta que el llamador construya más de
  dos.
- `CASH_TRANSFER` entre sucursales que comparten la misma cuenta "Efectivo en
  bóveda" (mapeo por defecto) produce un asiento que se cancela a sí mismo
  (mismo débito y crédito). Es válido pero poco informativo; se resuelve
  creando cuentas de bóveda por sucursal y mapeos específicos por sucursal.
- La exportación genera CSV bajo demanda a partir de los asientos del lote;
  no persiste el archivo, así que descargarlo dos veces siempre reconstruye
  el mismo contenido a partir de los mismos asientos marcados.

## Configuración contable y plan de cuentas (138)

### Modelo

- `accounting_settings` (una fila por empresa, FORCE RLS): perfil
  (`RD_LENDING_SME`, `RD_SB_SUPERVISED`, `CUSTOM`), edición de plantilla
  aplicada, moneda base (DOP), mes de inicio del ejercicio, marco contable y su
  edición, zona horaria y momento de inicialización. Perfil y edición no
  cambian tras inicializar; moneda base y zona horaria, desde el primer asiento.
- `accounting_chart_templates` / `accounting_chart_template_accounts`:
  plantillas globales versionadas e inmutables (solo las escriben las
  migraciones; el rol runtime no tiene INSERT/UPDATE/DELETE).
- `accounting_chart_of_accounts` pasa a árbol en la misma tabla:
  `parent_id`, `level` (lo fija el padre), `is_system` (cuenta de la
  plantilla), `accounting_profile` y `currency_restriction`. `account_type` es
  la clase, `normal_balance` la naturaleza y `allows_posting` si es posteable.
  La API expone ambos nombres (`accountClass`/`accountType`,
  `normalSide`/`normalBalance`, `isPostable`/`allowsPosting`).

### Reglas que garantiza la base

Una raíz por clase (código 1–5, agrupadora, activa); una subcuenta es de la
clase de su padre y el padre es agrupador; solo hojas reciben líneas, roles y
mapeos; una agrupadora con subcuentas activas no se desactiva; una cuenta con
asientos no deja de ser posteable ni cambia código, clase o naturaleza; una del
sistema no cambia su estructura ni se borra; ninguna cuenta con asientos,
subcuentas, mapeos o roles se borra; una cuenta restringida a una moneda no
recibe líneas, roles ni mapeos en otra. La naturaleza no se deduce de la clase:
1290 (provisión) y 1590 (depreciación acumulada) son contracuentas acreedoras.

### Catálogo `RD_LENDING_SME` 2026.1

Catálogo estándar de AlgoCrédito para prestamistas y financieras no sujetas al
catálogo regulatorio de la Superintendencia de Bancos. **No es un catálogo
exigido por ley.** 94 cuentas: raíces 1 Activo, 2 Pasivo, 3 Patrimonio,
4 Ingresos, 5 Gastos; grupos de dos dígitos (11 Efectivo y equivalentes,
12 Cartera de préstamos…) y hojas de cuatro. Conserva los códigos que ya
usaban Caja, Pagos y Préstamos (1100, 1105, 1108, 1110, 1120, 1195, 1200, 4100,
4200, 4300, 4900, 5900) y sus controles de subledger.

### API y permisos

| Método y ruta | Permiso |
| --- | --- |
| `GET /api/accounting/accounts` | `accounting.view` |
| `POST /api/accounting/accounts` (`parentId`, `code`, `name`, `normalSide?`, `isPostable?`, `currencyRestriction?`) | `accounting.accounts.manage` |
| `PATCH /api/accounting/accounts/:accountId` | `accounting.accounts.manage` |
| `DELETE /api/accounting/accounts/:accountId` (solo propia y sin uso) | `accounting.accounts.manage` |
| `GET /api/accounting/settings` | `accounting.view` |
| `POST /api/accounting/settings/initialize` | `accounting.settings.manage` |
| `PUT /api/accounting/settings` | `accounting.settings.manage` |
| `GET /api/accounting/chart-templates` | `accounting.view` |

`accounting.settings.manage` y `accounting.accounts.manage` son sensibles
(solo los concede el propietario) y ninguno implica al otro.

### Interfaz

Contabilidad → Plan de cuentas: configuración de la empresa y árbol con código,
nombre, naturaleza (con aviso de contracuenta), tipo (clase y
posteable/agrupadora) y estado; búsqueda, plegado, subcuentas bajo una
agrupadora y borrado solo de cuentas propias sin uso. Los selectores de mapeos
y roles solo ofrecen hojas posteables activas.

## Diario general y períodos (139)

### Modelo

- El diario es el que ya existía (`accounting_journal_entries` y
  `accounting_journal_lines`): no hay un segundo libro. Solo contiene asientos
  `POSTED` y `REVERSED`; un borrador vive en `accounting_manual_entries` y sus
  líneas, así que ninguna consulta de saldos puede contarlo.
- Cada asiento lleva `entry_number` (secuencia global, única y creciente por
  empresa; puede tener huecos), `entry_type` (`OPERATIONAL`, `MANUAL`,
  `OPENING_BALANCE`, `REVERSAL`, `CHECKPOINT`), `source_module`,
  `correlation_id` (el reverso hereda la del original), `posted_by` y
  `posted_at`. La fecha contable es `operational_date`. Los fija la base al
  insertar y no cambian.
- Cada línea tiene `debit` y `credit` generados desde dirección e importe
  (uno y solo uno positivo), moneda (la del asiento), importe en moneda de la
  transacción y tipo de cambio (una sola moneda por asiento: tipo 1),
  descripción y dimensiones de sucursal, cliente, préstamo y producto con
  claves compuestas por empresa.
- Períodos mensuales con `fiscal_year` (según el mes de inicio de la empresa,
  rotulado por el año en que termina). Estados `OPEN`, `SOFT_CLOSED`,
  `CLOSING`, `CLOSED`, `REOPENED`.

### Posteo de un asiento manual

1. Quien tiene `accounting.journal.create` crea el borrador con sus líneas
   (`Idempotency-Key`: un reintento devuelve el mismo documento). Solo
   cuentas hojas, activas y fuera de los subledgers de Caja y Préstamos; en un
   saldo de apertura, solo activo, pasivo y patrimonio (Bancos se admite).
2. Otra persona con `accounting.journal.post` lo asienta.
   `accounting_post_manual_entry_139` toma el documento (`FOR UPDATE`),
   exige autor distinto de quien asienta, al menos dos líneas y débitos =
   créditos > 0, y crea hecho, asiento y líneas en la misma transacción, por
   el mismo camino que cualquier hecho: período, origen, cuenta, subledger y
   cuadre al COMMIT. Un documento ya asentado devuelve su asiento.
3. Asentado no se edita ni se borra; se corrige con su reverso
   (`reverseAccountingEvent`), de fecha igual o posterior al original.

### Cierre blando

`accounting_period_soft_close_139` deja el período en `SOFT_CLOSED`: los hechos
operativos (Caja, Cobros, Préstamos, Nómina) se rechazan con
`ACCOUNTING_PERIOD_CLOSED` y los asientos manuales y de apertura (y sus
reversos) entran. `accounting_period_soft_reopen_139` lo devuelve a `OPEN` o
`REOPENED`. El cierre formal parte también de `SOFT_CLOSED`. Un período
`CLOSED` no admite ningún asiento. El mes de inicio del ejercicio no cambia
desde el primer asiento o el primer período que deja de estar abierto.

### Reportes

| Método y ruta | Permiso |
| --- | --- |
| `GET /api/accounting/journal` (Libro Diario: asientos con sus líneas, por fecha y número) | `accounting.view` |
| `GET /api/accounting/ledger` (Libro Mayor con saldo corrido y número de asiento) | `accounting.view` |
| `GET /api/accounting/reports/trial-balance` (con `hierarchy`: el árbol acumulado) | `accounting.view` |
| `GET /api/accounting/entries/:entryId` (líneas con dimensiones, reparto, reverso) | `accounting.view` |
| `GET/POST /api/accounting/journal-entries`, `PUT …/:id`, `POST …/:id/cancel` | `accounting.journal.create` |
| `POST /api/accounting/journal-entries/:id/post`, `…/:id/reverse` | `accounting.journal.post` |
| `POST /api/accounting/periods/:id/soft-close`, `…/soft-reopen`, `…/close`, `…/reopen` | `accounting.period.manage` |

Interfaz: Contabilidad → Libros (balance → cuenta → asiento → líneas),
Asientos manuales y Períodos.

## Cartera integrada con el mayor (140)

Préstamos, cuotas y pagos siguen siendo el subledger: dicen lo que el cliente
debe. Contabilidad no recalcula esa deuda; recibe hechos del dominio y asienta
su efecto con el préstamo como dimensión.

### Hechos integrados

| Hecho del dominio | Asiento |
| --- | --- |
| Desembolso | DR cartera (rol `LOAN_PRINCIPAL_RECEIVABLE`, siempre activo) / CR caja o banco. El mapeo no admite un gasto. |
| Devengo de interés | DR `INTEREST_RECEIVABLE` / CR `INTEREST_INCOME` |
| Devengo de mora | DR `LATE_FEE_RECEIVABLE` / CR `LATE_FEE_INCOME` |
| Cargos | DR `LOAN_FEE_RECEIVABLE` / CR según tratamiento |
| Cobro | DR caja/banco por el total / CR cartera por el capital / CR interés, mora y cargos por cobrar hasta lo reconocido; lo no reconocido (cobro adelantado, base de efectivo) a su ingreso |
| Anulación de cobro | Reverso enlazado (`reversal_of_entry_id`) con las mismas líneas y dimensiones |
| Condonación de mora | Reduce lo reconocido: DR `LATE_FEE_INCOME` / CR `LATE_FEE_RECEIVABLE` |
| Reestructuración / refinanciamiento | Sale el capital del sustituido y entra el del resultante; lo capitalizado cubre primero lo reconocido por cobrar y el resto queda por realizar (`WORKOUT_CAPITALIZATION`, 1296), que se realiza al cobrar capital; una condonación la absorbe primero lo capitalizado sin realizar y el resto va a `WORKOUT_PRINCIPAL_WRITEDOWN`. No se inventa ingreso. |
| Provisión | DR `CREDIT_LOSS_EXPENSE` / CR `CREDIT_LOSS_ALLOWANCE` (liberación al revés) |
| Castigo | DR provisión (hasta lo provisionado) + DR `CHARGE_OFF_LOSS_EXPENSE` + DR comisiones diferidas y capitalizado pendientes / CR cartera, interés, mora y cargos por cobrar |
| Cobro de un castigado | DR caja/banco / CR `CHARGED_OFF_RECOVERY_INCOME` |

### Motor

`loan-accounting.service.ts` compara lo que la política manda reconocer hoy
con la posición del préstamo (derivada de los componentes de sus hechos vivos,
`loan_accounting_position_140`) y asienta la diferencia como un ajuste
(`loan_accounting_adjustments`, origen `loan_accounting_adjustment`). Corre en
la transacción de cada hecho (cobro: antes y después; anulación, desembolso,
reverso de desembolso, condonación, cambio de tasa, reestructuración) y por
lote (`POST /api/accounting/loan-accounting/accrual-runs`, trabajo en cola,
un préstamo por transacción). La provisión va por su propio lote.

Idempotencia y concurrencia: la fila del préstamo se toma `FOR UPDATE`; cada
ajuste lleva una clave de ejecución única por préstamo y clase; la base
rechaza un ajuste calculado sobre una posición vieja
(`LOAN_ACCOUNTING_POSITION_STALE`), una posición reconocida negativa
(`LOAN_ACCOUNTING_POSITION_NEGATIVE`) y, al COMMIT, un ajuste cuyo hecho no
mueve exactamente su importe. Repetir un lote no asienta nada dos veces.

### Política contable (versionada, `accounting.settings.manage`)

- Base: `ACCRUAL` (por defecto) o `CASH`.
- Devengo del interés: `DAILY` (por días dentro del período de cada cuota;
  por defecto) o `DUE_DATE`.
- Suspensión del devengo por días de atraso: sin valor por defecto. Ninguna
  regla regulatoria (p. ej. 90 días de la SB) se impone a una empresa que no
  la adopta.
- Tratamiento de cada clase de cargo (`ORIGINATION_FEE`, `SERVICE_FEE`,
  `LEGAL_FEE`, `INSURANCE`, `TAX`, `OTHER`; interés y mora son del motor):
  `IMMEDIATE_INCOME`, `EFFECTIVE_INTEREST` (diferida y reconocida como interés
  en proporción al ingreso por interés efectivo del préstamo), `RECEIVABLE`
  (reembolso de gasto, sin ingreso), `PASS_THROUGH` (por cuenta de terceros),
  `TAX`. El producto guarda la clase de cada cargo y el préstamo la congela.

### Provisión y castigo

`PUT /api/accounting/credit-loss-policy` (`accounting.provision.manage`):
exposición (`PRINCIPAL` o `PRINCIPAL_AND_ACCRUED`) y tramos por días de atraso
que define la empresa; sin política no se provisiona. Castigo:
`POST /api/accounting/charge-offs` (`accounting.charge_off.request`) y
`…/:id/approve|reject` (`accounting.charge_off.approve`, otra persona). Un
préstamo castigado ya no devenga ni se provisiona; sus cobros son recuperación.

### Conciliación cartera ↔ mayor

`GET /api/accounting/reports/portfolio-reconciliation` compara por concepto
(capital, intereses, mora, otros cargos) lo que la cartera manda tener en el
mayor con lo que dice el mayor, y explica la diferencia: falta devengar,
reconocido sin asentar (hechos sin cuenta) y sin explicar (asientos manuales
sobre la cartera, mapeos a otra cuenta, líneas sin préstamo). `…/loans` lista
los préstamos con diferencia y `…/loans/:loanId` baja hasta las líneas, los
ajustes y los hechos pendientes. Interfaz: Contabilidad → Cartera.
## Operaciones y conciliación bancaria (141)

`accounting_bank_accounts` vincula cada banco operativo con una hoja real del
mayor (activo, débito, posteable) y una sucursal/moneda. El mapeo es inmutable
en su cuenta y alcance. Caja usa el banco seleccionado para depósitos y retiros:
Dr Banco / Cr Caja y Dr Caja / Cr Banco; nunca toca ingresos ni gastos.

`accounting_operational_expenses` registra gasto o activo con impuestos y
retenciones en líneas separadas. El pago directo acredita Banco; el pendiente
acredita cuentas por pagar. `accounting_operational_expense_payments` cancela
la obligación contra Banco o Caja. Un `AUTHORIZED_EXPENSE` de Caja exige el
gasto pendiente y produce solo el asiento de pago, no otro gasto.

`accounting_payroll_payments` cancela el neto devengado de una nómina aprobada
contra Banco. Un período con adelantos queda bloqueado hasta modelar su
desembolso y compensación contables; cerrar el período no equivale a pagarlo.

`accounting_bank_reconciliations` registra fecha, saldo del extracto y estado;
sus líneas vinculan referencias y fechas bancarias a líneas del diario. El
reporte muestra saldo GL, movimientos registrados/conciliados y diferencia.
Solo se cierra con saldo igual y todas las líneas hasta esa fecha conciliadas.
Mientras está abierta se puede retirar una coincidencia errónea con auditoría.
Una conciliación cerrada bloquea esas correcciones y los asientos bancarios
retroactivos. Los hechos y pagos conservan origen → evento → diario.

## Capa fiscal dominicana (142)

La fiscalidad no vive en el plan de cuentas. `fiscal_tax_profiles` versiona el
perfil tributario sobre la identidad declarada (IR-1 persona, IR-2 empresa; el
perfil A1/B1 o A2/B2 lo elige la empresa). `fiscal_tax_codes` y
`fiscal_charge_tax_rules` versionan códigos y el tratamiento de cada concepto
cobrado: por defecto solo el interés (`FINANCIAL_INTEREST_EXEMPT_ITBIS`); mora
y cargos no se emiten sin regla. El ITBIS de un cargo es su cargo `TAX`.

`fiscal_documents`/`_lines` registran NCF y e-NCF emitidos (desde
`fiscal_ncf_sequences`, bajo bloqueo) y recibidos, con origen (`payment`,
`operational_expense`, `manual`) y `journal_entry_id`. Al COMMIT la base exige
totales = líneas, cobro sin capital = subtotal + ITBIS, gasto = base, ITBIS y
retenciones, y el asiento vigente del mismo origen. Un comprobante se anula
(608) o se modifica con nota; `fiscal_ncf_voids` registra números anulados sin
usar. Los e-CF quedan `NOT_SENT`: no hay firma ni transmisión.

`fiscal_report_exports` guarda cada TXT 606/607/608/609/IR2 con su SHA-256,
validación y versión; solo uno sin errores se marca `FILED` con acuse, y desde
entonces el período no admite comprobantes, anulaciones (608) ni ajustes
(IR-2). El orden de columnas sigue los formatos de envío de datos; pasar la
herramienta de pre-validación de la DGII antes de presentar.

IR-2: `fiscal_ir2_lines` y `fiscal_ir2_account_mappings` por ejercicio y perfil;
monto en libros desde el balance de comprobación, ajustes de
`fiscal_adjustments`, `fiscal_depreciation_entries` (libros − fiscal) y
`fiscal_nondeductible_rules`, y monto fiscal. Conciliaciones: 607 ↔ cobros y
asientos, 606 ↔ gastos, ITBIS ↔ cuentas de `fiscal_tax_account_mappings`,
IR-2 ↔ totales del mayor.

## Estados financieros (143)

Módulo `financial-reporting`. Cada estado se calcula al consultarlo desde
`accounting_journal_lines` de asientos `POSTING` (POSTED y sus reversos), en
una moneda (la base por defecto) y con filtros de sucursal, producto, oficial,
caja y banco a nivel de línea.

- Situación financiera al corte (y al corte comparativo): secciones por clase,
  líneas por mapeo, «sin línea de reporte» aparte; resultado de ejercicios
  anteriores y del ejercicio en curso sin cerrar dentro del patrimonio. Valida
  activo = pasivo + patrimonio (advertencia, no error, con filtro parcial).
- Resultados por período, comparativo (período anterior o mismo del año
  anterior) y acumulado del ejercicio; contraprueba contra el mayor.
- Cambios en el patrimonio: saldo inicial, movimientos por tipo de operación,
  resultado del período, saldo final = patrimonio del estado de situación.
- Flujo de efectivo directo: efectivo y equivalentes por cuenta (con su
  subárbol), rol o banco mapeado; contrapartidas por reglas con precedencia
  operación + cuenta > cuenta > rol > operación > clase; sin regla, «sin
  clasificar» (error); traslados de efectivo fuera del filtro aparte. Valida
  variación neta = efectivo final − inicial.
- Balance de comprobación, libro diario y mayor con dimensiones; auxiliar de
  cartera por préstamo contra la cuenta de control (conciliación operacional en
  `/accounting/reports/portfolio-reconciliation`).

Drill-down: línea → cuentas → líneas de diario con su asiento y la operación
original (recibo, desembolso, ajuste de cartera, castigo, gasto, nómina, asiento
manual…). Escala de presentación (centavos, unidades, miles) redondeando mitad
alejándose de cero; la diferencia entre total y suma de líneas se advierte.

## Cierre anual, adopción, conciliación, auditoría y retención (144)

Módulo `accounting-close`. Modelo de conjunto y políticas en
[CONTABILIDAD_MODELO.md](CONTABILIDAD_MODELO.md).

- Cierre anual: `accounting_year_end_settings` (resultado del ejercicio y
  resultados acumulados, hojas de patrimonio) y `accounting_fiscal_year_closes`
  (inmutable salvo `CLOSED` → `REVERSED`). Hechos `FISCAL_YEAR_CLOSE` (último
  día, por sucursal) y `FISCAL_YEAR_RESULT_TRANSFER` (primer día del siguiente),
  asientos `CLOSING`. La base rechaza hechos y asientos dentro de un ejercicio
  cerrado (`ACCOUNTING_FISCAL_YEAR_CLOSED`) y la reapertura de sus períodos
  salvo el del último día.
- Adopción: `accounting_adoptions` / `_lines`, estrategias
  `OPENING_BALANCE_DATE` y `HISTORICAL_REPLAY`, maker-checker en CHECK de la
  base, componentes `ADOPTION_*` para la posición de cartera, hechos sin asiento
  sustituidos con auditoría y aceptados por los bloqueadores de período.
- Soportes de asiento (`accounting_entry_supports`) y corridas de conciliación
  (`accounting_reconciliation_runs`) de solo añadir.
- Retención: `accounting_retention_classes` (global, inmutable, ≥ 10 años),
  `accounting_retention_policies` (por empresa, solo se amplía) y guardas de
  borrado sobre soportes y bitácora contable.
- Permisos nuevos (solo los concede el propietario): `accounting.period.reopen`,
  `accounting.year_close`, `accounting.adoption.prepare`,
  `accounting.adoption.approve`, `accounting.retention.manage`.
- API bajo `/api/accounting`: `year-end`, `year-end/settings`,
  `year-end/preview`, `year-end/closes[/:id/reverse]`, `adoptions`,
  `adoptions/integrity`, `adoptions/:id/{approve,replay,cancel}`,
  `reconciliation-dashboard/{runs,latest}`, `health`,
  `entries/:entryId/{audit,supports}`, `retention`.
- Interfaz: Contabilidad → Cierre (salud y conciliación, cierre anual,
  adopción, auditoría de asientos, conservación).
