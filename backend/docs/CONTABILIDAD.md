# Integración contable (upgrade `063`)

Cada operación financiera confirmada en AlgoCredito —fondeo de bóveda,
entregas al oficial y al cajero, pagos, desembolsos, entradas y salidas de
efectivo, transferencias, devoluciones, sobrantes, faltantes, depósitos y
retiros bancarios, y cierres— genera un evento contable dentro de la misma
transacción PostgreSQL que la confirma.

El motor es genérico y desacoplado: Caja, Pagos y Préstamos solo declaran
*"ocurrió esta operación, en esta sucursal, por este monto, referenciando
este registro"*. Ninguno de esos módulos conoce cuentas ni asientos. Toda la
resolución de qué cuenta debitar y cuál acreditar vive en el catálogo y el
mapeo, configurables por tenant. Esto permite que AlgoCredito tenga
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

El upgrade `063` sembró catálogo, mapeo por cada moneda en uso y el período
del mes en curso para todos los tenants existentes con propietario. Un tenant
nuevo recibe la misma semilla al registrarse
(`accounting.repository.ts::seedDefaultAccounting`, llamada desde
`registration.service.ts` y `bootstrap.service.ts`). Todo nace activo, nada
es obligatorio: el tenant puede editar cuentas, remapear operaciones o
desactivar filas sin que Caja deje de funcionar.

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
