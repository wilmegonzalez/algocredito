# Cuentas de Clientes — fase 2E: transferencias internas entre cuentas

Estado: **IMPLEMENTADO LOCALMENTE (schema 169) — GO técnico local; no READY FOR
PRODUCTION.** Autorización del propietario (2026-10-20): «AUTORIZO implementar la
Fase 2E: TRANSFERENCIAS INTERNAS ENTRE CUENTAS DE CLIENTES» y «AUTORIZO implementar
la Fase 2E en accounts y extender únicamente los contratos y componentes
financieros estrictamente necesarios para transferencias internas y sus reversos».
Entrada de implementación: HEAD `f12e869`, producto1.4.5, schema168.
El upgrade persistente local posterior fue autorizado y aplicado; estado vigente
y evidencia en [PROJECT_STATE](../../../docs/PROJECT_STATE.md). Producción NO VERIFICADA.

Fuera de alcance (no implementado): transferencias interbancarias, entre empresas
o en otra moneda, intereses, comisiones, pagos de préstamos desde cuentas, débitos
automáticos, transferencias entre sucursales y autoservicio del titular.

## 1. Modelo: una operación, un hecho, dos movimientos

Una transferencia de la cuenta **A** (origen) a la cuenta **B** (destino), misma
empresa, sucursal y moneda (DOP), es una sola operación lógica:

| Pieza | Contenido |
|---|---|
| `customer_account_transfers` | La operación: origen/destino, titulares, importe, concepto, estado, reserva, aprobación, piezas de la ejecución |
| Hecho contable | `CUSTOMER_ACCOUNT_TRANSFER`, origen `customer_account_transfer` (la propia transferencia), un asiento de **dos líneas** |
| Asiento | Débito `CUSTOMER_DEPOSITS_LIABILITY` (sucursal de A) / crédito `CUSTOMER_DEPOSITS_LIABILITY` (sucursal de B). Nunca ingreso, gasto, caja ni UNMAPPED; sin códigos fijos de cuenta (rol) |
| Subledger | Débito `TRANSFER_OUT` en A y crédito `TRANSFER_IN` en B, **ambos con el mismo hecho contable** |
| Comprobante | MOV (serie común `ACCOUNT_VOUCHER`), snapshot inmutable; el número es la referencia de la transferencia en ambos movimientos |

El pasivo total de depósitos no cambia (se debita y acredita la misma cuenta de
rol en la misma sucursal); el saldo de cada cuenta sigue derivándose del
subledger. No hay Caja, CJ, EG ni REC. Estados: `PENDING`, `APPROVED`,
`REJECTED`, `CANCELLED`, `EXPIRED`, `EXECUTED` y `PROCESSING` (solo existe dentro
de la transacción de una ejecución directa; la base rechaza el COMMIT si queda).

### 1.1 Por qué se compartió el hecho contable (revisión del subledger)

El índice `customer_account_movements_accounting_event_162` garantizaba un
movimiento por hecho. Un hecho único con dos movimientos es la representación
correcta (un solo asiento equilibrado, sin hechos ficticios ni doble
contabilización). Se sustituyó por una garantía **igual o superior**:

1. `customer_account_movements_accounting_event_169`: único `(tenant, hecho)` para
   todo tipo que no sea `TRANSFER_*` (misma garantía de 162 para depósitos y retiros).
2. `customer_account_movements_transfer_event_169`: único `(tenant, hecho,
   dirección)` para `TRANSFER_*`: como máximo un débito y un crédito por hecho.
3. Guarda `customer_account_movement_shared_event_169`: un hecho solo se comparte
   entre el par de la misma transferencia (o del mismo reverso): tipos opuestos,
   direcciones opuestas, cuentas distintas, mismo origen; un `TRANSFER_*` solo
   nace con un hecho `CUSTOMER_ACCOUNT_TRANSFER` y su origen propio.
4. Completitud diferida: cada movimiento `TRANSFER_*`, hecho y reserva de
   transferencia existe solo si su operación está ejecutada (o solicitada, para
   la reserva); la operación ejecutada tiene exactamente su débito, su crédito,
   su hecho, un asiento de dos líneas de pasivo, su reserva consumida y su
   comprobante.

## 2. Validaciones (servicio y base)

Origen y destino activos, distintos, misma moneda y sucursal; productos con
`transfers_enabled` (política versionada del producto, nueva en 169); origen sin
restricción de débitos y destino sin restricción de créditos; dispone de los
fondos el titular principal vigente, aprobado e identificado del origen; el
destino tiene titular vigente e identificado; autorización regulatoria vigente
de ambas clases; llave comercial; declaración de conflictos vigente del actor y
sin conflicto con ninguna de las dos cuentas (sin excepción OWNER); disponible
suficiente (contable − retenido − mínimo) bajo el bloqueo de la cuenta; topes del
producto de origen por operación y diario (este último también en la base al
ejecutar). El saldo del navegador nunca es autoridad.

## 3. Aprobación, reservas y vencimiento

Si el importe alcanza `transfer_approval_threshold` del producto de origen, la
transferencia nace `PENDING` con una **reserva operativa** en el origen
(sin débito, crédito ni asiento). Otra persona (permiso
`accounts.transfers.approve`, nunca quien solicitó, tampoco OWNER) la aprueba:
la aprobación revalida todo y **ejecuta** la transferencia en la misma
transacción, consumiendo la reserva exactamente una vez (`PENDING → APPROVED →
EXECUTED`, ambos en la historia). Rechazar (otra persona) o cancelar (solo quien
solicitó) liberan la reserva; el vencimiento (8 h o fin del día de la empresa)
la vence vía `customer_account_transfers_expire_169`, llamada por la API y por el
worker existente de vencimientos de Cuentas. Bajo el umbral, quien tenga
`accounts.transfers.execute` ejecuta directamente.

## 4. Atomicidad y concurrencia

Todo ocurre en una transacción y un `PoolClient`. Orden de bloqueos: solicitud →
período contable (compartido) → **ambas cuentas por UUID ascendente** → reserva.
Así A→B y B→A simultáneas no se interbloquean. Idempotencia: la clave de la
solicitud (cerrojo consultivo + `UNIQUE(tenant, idempotency_key)`); el segundo
clic que esperó el cerrojo recibe la misma transferencia como `replayed`; otro
contenido con la misma clave es 409 `IDEMPOTENCY_CONFLICT`. Probado: 10,000
disponibles y dos de 7,000 a la vez (una pasa), cruzadas simultáneas, doble clic
y reintento tras timeout.

## 5. Reversos

`POST /accounts/transfers/:id/reversals` (permiso `accounts.reversals.request`)
con motivo y evidencia. Si el destino aún tiene los fondos, se reservan allí y
otra persona decide (`accounts.reversals.approve`): la aprobación ejecuta el
asiento inverso canónico (`reverseAccountingEvent`, mismas dimensiones), un
débito compensatorio `TRANSFER_IN` en el destino (consume su reserva) y un
crédito compensatorio `TRANSFER_OUT` en el origen, ambos con el hecho inverso,
`reversal_of` a cada original y un comprobante MOV nuevo. Un solo reverso vivo o
ejecutado por transferencia. Si el destino ya usó los fondos, está restringido o
no operable (u origen cerrado), la solicitud nace `REVIEW_REQUIRED` (incidencia
pendiente de regularización autorizada): sin reserva, sin dinero, sin sobregiro;
solo se cancela. Nunca se reescribe el original ni un período cerrado.

## 6. API

| Ruta | Permiso |
|---|---|
| `GET /accounts/:id/transfers/context`, `GET /accounts/:id/transfers/destination?accountNumber=` | `accounts.transfers.create` |
| `POST /accounts/:id/transfers` `{holderClientId,destinationAccountId,amount,concept,idempotencyKey}` | `accounts.transfers.create` (+ `.execute` para ejecución directa) |
| `GET /accounts/:id/transfers`, `GET /accounts/transfers/:id`, `GET /accounts/transfers/:id/voucher` | `accounts.view` |
| `GET /accounts/transfers/pending`, `POST /accounts/transfers/:id/approve`, `POST …/reject` | `accounts.transfers.approve` |
| `POST /accounts/transfers/:id/cancel` | `accounts.transfers.create` (solo quien solicitó) |
| `POST /accounts/transfers/:id/reversals` | `accounts.reversals.request` |
| `GET /accounts/transfer-reversals/pending` | `accounts.reversals.approve` o `.request` |
| `GET /accounts/transfer-reversals/:id`, `…/voucher` | `accounts.view` |
| `POST /accounts/transfer-reversals/:id/approve`, `…/reject` / `…/cancel` | `accounts.reversals.approve` / `accounts.reversals.request` |

Permisos nuevos `accounts.transfers.create|execute|approve`, solo del propietario
por defecto. El destino se busca por número exacto dentro del alcance de sucursal;
el nombre del beneficiario viaja enmascarado y nunca su documento ni saldos.
`monetaryOperations` pasa a `CASH_DEPOSITS_WITHDRAWALS_AND_TRANSFERS`.

Con el alcance por cartera, una transferencia puede ser visible mientras
el expediente de la contraparte queda fuera del alcance del actor. Los
campos de identificador, nombre y apellido de ese titular devuelven
`null`. Las guardas de ambas cuentas y del permiso de cada transición
se siguen aplicando.

## 7. Interfaz, comprobantes y estados de cuenta

Detalle de cuenta → «Transferencias internas»: buscar destino, importe, concepto,
disponible y política del servidor, resumen, confirmar o solicitar aprobación,
comprobante (imprimir/reimprimir), solicitudes en curso con aprobar/rechazar/
cancelar según capacidades, historial (enviada/recibida, contraparte, estado,
reverso) y solicitud de reverso. `/cuentas` → Solicitudes: «Transferencias por
aprobar» y «Reversos de transferencias» (aprobar/rechazar/cancelar e incidencias).
Productos: casilla «Admitir transferencias internas» y sus límites. Estados de
cuenta: «Transferencia enviada/recibida», «Reverso de transferencia enviada/
recibida», con la contraparte enmascarada (`••••1234`); los estados V1 ya
emitidos se reimprimen idénticos (las filas sin contraparte no cambian).

## 8. Componentes protegidos modificados (alcance autorizado)

Todos en la migración nueva 169 (SQL ≤ 168 intacto), con su texto vigente y un
único cambio señalado «169»:

| Componente | Cambio |
|---|---|
| `accounting_event_operation_valid_140`, `accounting_entry_operation_valid_140` | + `CUSTOMER_ACCOUNT_TRANSFER` (mismos nombres, valores previos) |
| `accounting_event_source_valid_140`, `accounting_entry_source_valid_140` | + `customer_account_transfer` |
| `accounting_source_exists_124` | + rama `customer_account_transfer` |
| `accounting_line_guard_124` | el pasivo controlado admite además la transferencia (origen y operación propios) |
| `account_liability_entry_valid_165` | + procedencia de transferencia y de su reverso (par de movimientos) |
| `customer_account_movement_guard_162` | el débito compensatorio de un reverso de transferencia exige disponible (consume su reserva), como el de un reverso de depósito |
| `account_reversal_reserve_link_165` | + caso `customer_account_transfer_reversal` / `TRANSFER_IN` / débito |
| `customer_account_movements_accounting_event_162` | sustituido (§1.1) |
| `account_movement_types` | `TRANSFER_IN`/`TRANSFER_OUT` RESERVED → ENABLED |
| Guarda adicional `zz_account_voucher_number_unique_169` en las cuatro tablas MOV | un número MOV no se repite entre depósitos, retiros, reversos y transferencias |

No cambian préstamos, desembolsos, cuotas, abonos, amortización, interés, mora,
allocations, REC ni su contabilidad; depósitos, retiros, sus reversos, Caja,
cierres y conciliación bancaria conservan su comportamiento. Ningún préstamo
referencia cuentas.

## 9. Riesgos y límites

1. El bloqueo por upgrade local pendiente quedó resuelto mediante autorización
   posterior. No bajar `EXPECTED_SCHEMA_VERSION` para ocultar incompatibilidades;
   consultar estado vigente y evidencia en PROJECT_STATE. Producción no validada.
2. Solo misma sucursal: entre sucursales requeriría cuentas interoficinas para que
   el balance por sucursal siga cuadrando (D-018); queda para otra fase.
3. La fecha operativa es la de la empresa (sin barrera de cierre diario 149, que
   rige Caja/pagos); el período contable debe estar abierto.
4. Llave comercial AlgoBack (`accounts`) sin contrato del proveedor; autorización
   regulatoria real pendiente.
5. Un estado de cuenta emitido en V1 conserva su forma; la contraparte solo aparece
   en documentos nuevos con transferencias.

## 10. Validación

Resultados y comandos en `docs/TESTING.md` (sección 169) y
`deployment/reports/accounts-phase2e-transfers-2026-10-20.md`.

## 12. Transferencias entre sucursales (2026-11-14, migración 193)

Autorizado por el propietario como cambio puntual de las guardas protegidas de 169; el resto del contrato 2E no cambia.

- **Reglas**: misma empresa y moneda; **entre sucursales, solo cuentas del mismo titular** (la misma sucursal conserva las reglas de 2E, que permiten otros titulares de la empresa); cuentas activas, restricciones, producto con transferencias, límites, umbral con reserva y aprobación de otra persona, idempotencia y reverso como siempre. Sin transferencias entre empresas, a terceros, conversión de moneda ni comisiones nuevas.
- **Contabilidad** (sin cuentas puente, como los traspasos de bóveda, ACC-INV-023): `Dr` pasivo de depósitos en la sucursal de la cuenta de origen y `Cr` en la de destino; el balance de una sucursal sola muestra su posición entre sucursales y el de la empresa cuadra. El reverso es el asiento inverso canónico, con las mismas sucursales.
- **Qué cambia en la base (193)**: `customer_account_transfer_guard_169` deja de exigir que el destino sea de la sucursal de la transferencia (que sigue siendo la de origen) y exige el mismo titular si las sucursales difieren (`ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH`); `customer_account_transfer_complete_169` exige el débito en la sucursal de origen y el crédito en la de la cuenta de destino. Sin tablas ni columnas nuevas: la sucursal de destino es la de su cuenta.
- **Autorización entre sucursales**: sin permiso nuevo. Quien registra y quien decide deben ver ambas cuentas (RLS de sucursal); la búsqueda del destino por número no revela cuentas fuera de ese alcance (404 con indicación de elegir «Todas las sucursales») y muestra el titular enmascarado. Un aprobador sin acceso a la otra sucursal no ve la solicitud. Cartera asignada: el mismo titular implica la misma cartera.
- **API**: la transferencia añade `destinationBranchId`/`destinationBranchName`; la búsqueda de destino, `branchId` y `sameBranch` (motivo `BRANCH_HOLDER` en lugar de `BRANCH`); los comprobantes nuevos incluyen `branchName` de origen y destino (los emitidos no cambian).
- **Reportes y Panel**: TRANSFER_IN/OUT nunca son captación ni retiro; con todas las sucursales se compensan y filtrando una sucursal el puente muestra su posición de transferencias.
- **Pruebas**: `postgres-customer-accounts-transfers.test.ts` (20, 20b–20d), `upgrade-192-193-branch-transfers.test.sh`, `e2e/accounts-report/branch-transfer.e2e.ts`.
- **Límites**: el titular único es una restricción inicial; no hay cuentas interoficinas; los cierres por sucursal muestran la posición entre sucursales.


## 13. Distintos titulares entre sucursales (2026-11-14, migración194)

Extensión expresamente solicitada por el propietario: se completa la combinación
que faltaba, sin reconstruir los dos escenarios anteriores. Las transferencias
entre distintos titulares conservan las mismas reglas dentro y entre sucursales.

-194 solo sustituye customer_account_transfer_guard_169 para retirar la condición
  de titular único entre sucursales. Conserva el resto del cuerpo193. La función
  de completitud/contabilización193 permanece idéntica; no hay tablas/columnas nuevas.
- Servicio y búsqueda exacta dejan de rechazar esa misma combinación. Se mantienen
  titular vigente/identificado de cada cuenta, misma empresa/moneda, productos,
  estado, restricciones, saldo disponible, reservas, límites y aprobación independiente.
- El número se busca dentro del alcance existente. Se muestra nombre enmascarado,
  cuenta, moneda y sucursal, con «otro titular» y «Otra sucursal» cuando corresponde.
  No hay listado ni registro de beneficiarios nuevo. Antes del efecto se revalidan
  titulares/estados mediante el motor y guardas existentes, también al aprobar.
- Se conserva RLS sobre ambas sucursales, cartera del origen y comprobantes desde
  cada cuenta según permisos; no se amplía el alcance por buscar otro titular.
- Se reutilizan bloqueo ordenado, idempotencia, reserva y reverso. Un solo evento,
  dos movimientos: débito del pasivo en sucursal de origen/crédito en destino,
  sin cuentas puente ni fondos externos. Panel/reportes no lo suman a captación/retiro.
- Fuente/baseline194;193 y anteriores inmutables.194 no aplicada a bases persistentes.
  Admin no se modifica: su certificación194 será necesaria para liberación conjunta.

[Evidencia, pruebas y límites](../../../deployment/reports/holder-branch-transfers-194-2026-11-14.md).
