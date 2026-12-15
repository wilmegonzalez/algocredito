# Máquinas de estado

Convención: «servicio» = comprobación en `src/modules/cash/*.service.ts`;
«base» = `CHECK` o disparador de PostgreSQL que rechaza la transición aunque
se intente por SQL directo con el rol de la aplicación. Cuando la base no
guarda la transición se dice explícitamente.

## CashSession (`cash_sessions.status`)

Estados admitidos (`CHECK cash_sessions_status_valid_054`):
`PENDING_FUNDING`, `OPEN`, `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`,
`REJECTED`, `REOPENED`, `CLOSED`, `CANCELLED`.

Unicidad: una jornada viva (`PENDING_FUNDING`/`OPEN`/`REOPENED`) por caja
(`cash_sessions_one_active_register_048`) y por responsable y moneda
(`cash_sessions_one_active_user_currency_048`).

```
                 registerDelivery(OPENING)            confirmDelivery(OPENING)
   (nuevo) ───────────────────────────────► PENDING_FUNDING ─────────────────────► OPEN
   (nuevo) ───── openSession (caja sin cajero, opening_amount = 0) ───────────────► OPEN

   OPEN | REOPENED ──── submit ───────────────────────────────────────────────────► SUBMITTED
   OPEN | REOPENED ──── submit (responsable = propietario) ───────────────────────► CLOSED
   SUBMITTED ─────────── review ──────────────────────────────────────────────────► UNDER_REVIEW
   SUBMITTED | UNDER_REVIEW ── decide(APPROVE) ───────────────────────────────────► APPROVED
   SUBMITTED | UNDER_REVIEW ── decide(REJECT) ────────────────────────────────────► REJECTED
   APPROVED ──────────── close ───────────────────────────────────────────────────► CLOSED
   SUBMITTED | UNDER_REVIEW | APPROVED ── close (propietario, directo) ───────────► CLOSED
   SUBMITTED | UNDER_REVIEW | APPROVED | REJECTED ── reopen ──────────────────────► REOPENED
```

Condiciones de cada transición:

| Transición | Servicio | Condiciones |
|---|---|---|
| → `PENDING_FUNDING` | `cash-fund-delivery.service.ts:registerDelivery` | caja con cajero asignado; custodia del oficial abierta con disponible; sin otra entrega pendiente |
| `PENDING_FUNDING` → `OPEN` | `confirmDelivery` → `activateSession` | confirmación del cajero con el mismo importe; fija `opening_amount` (única vez: `cash_session_guard_118`) |
| → `OPEN` | `cash.service.ts:openSession` | caja **sin** cajero; `openingAmount` 0 |
| `OPEN`/`REOPENED` → `SUBMITTED` | `submit` | declaración por método; billetes si hay cajero; crea revisión de cierre y expedientes |
| `OPEN`/`REOPENED` → `CLOSED` | `submit` | responsable es `OWNER`: cierre directo (`CLOSED_DIRECT`) |
| `SUBMITTED` → `UNDER_REVIEW` | `review` | no el responsable |
| → `APPROVED`/`REJECTED` | `decide` | no el responsable; diferencias pendientes solo con excepción autorizada |
| `APPROVED` → `CLOSED` | `close` | sin entrega ni traspaso pendiente; con cajero, efectivo devuelto (`CASH_SESSION_HANDOFF_PENDING`) |
| `SUBMITTED`/`UNDER_REVIEW`/`APPROVED` → `CLOSED` | `close` | propietario, directo |
| → `REOPENED` | `reopen` | permiso `cash.sessions.reopen`; sin entrega ni traspaso pendiente (`CASH_SESSION_HANDOFF_IN_PROGRESS`) ni devolución confirmada (`CASH_SESSION_HANDED_OFF`); fecha abierta en bóveda y en corte operativo |

Transiciones prohibidas:

- `CLOSED` → cualquiera (`CASH_SESSION_REOPEN_INVALID`; `CASH_SESSION_NOT_OPERABLE`
  para movimientos y reversos).
- `OPEN`/`REOPENED`/`PENDING_FUNDING` → `REOPENED`.
- Cualquier estado con devolución `CASHIER_TO_OFFICER` confirmada → `REOPENED`.
- Movimientos, cobros ligados y desembolsos sobre estados distintos de
  `OPEN`/`REOPENED`.
- `CANCELLED`: declarado en el `CHECK`, **ningún servicio lo produce**.
  Una jornada `PENDING_FUNDING` cuya entrega se cancela o rechaza sigue
  `PENDING_FUNDING` y la siguiente entrega `OPENING` la reutiliza.

Guardas de base: `cash_session_guard_118` (no `DELETE`; identidad y
`opening_amount` inmutables fuera de `PENDING_FUNDING`). **La base no valida
la secuencia de estados de la jornada**: la máquina vive en el servicio.
Ver INVARIANTS.md CASH-INV-002 y CASH-INV-003.

## VaultDay (`cash_vault_days.status`)

Estados (`CHECK cash_vault_days_status_115`): `OPEN`, `CLOSING`, `CLOSED`.

```
   (nuevo) ── openVaultDay (conteo de apertura) ──► OPEN
   OPEN ────── closeVaultDay (sin trabajo pendiente, conteo de cierre) ──► CLOSED
```

- `CLOSING` está admitido por el `CHECK` y el disparador como estado
  intermedio, pero el servicio cierra en una sola transacción y **no lo
  produce**.
- `CLOSED` es terminal: `cash_vault_day_guard_115` rechaza cualquier cambio
  de estado o de totales de cierre (`CASH_VAULT_DAY_ALREADY_CLOSED`) y el
  borrado; los conteos son inmutables (`cash_vault_day_count_guard_115`).
- Un día `CLOSED` cierra la fecha para toda la sucursal y moneda:
  `cash_assert_business_day_open_118` (`CASH_VAULT_DAY_CLOSED`).
- Unicidad: un día no `CLOSED` por bóveda; una fila por fecha.

Prohibido: abrir con otro día abierto; abrir si el último cierre declarado
no coincide con el libro (`CASH_VAULT_CARRY_FORWARD_UNRESOLVED`); cerrar con
jornadas, custodias, entregas, traspasos o expedientes vivos
(`CASH_VAULT_DAY_HAS_PENDING_WORK`); reabrir.

## CashTransfer (`cash_transfers.status`)

Estados (`CHECK cash_transfers_status_valid_060`): `REQUESTED`, `APPROVED`,
`DISPATCHED`, `RECEIVED`, `RECONCILED`, `REJECTED`, `CANCELLED`, `REVERSED`.
La secuencia la fija la base (`trigger cash_transfer_guard_060`) y el
servicio la aplica antes con códigos propios.

```
   (nuevo) ── requestTransfer ──► REQUESTED
   REQUESTED ── approve ─────────► APPROVED
   REQUESTED ── dispatch (tipo sin aprobación obligatoria) ──► DISPATCHED
   REQUESTED | APPROVED ── decision(REJECT) ──► REJECTED
   REQUESTED | APPROVED ── cancel (solicitante) ──► CANCELLED
   APPROVED ── dispatch ──► DISPATCHED
   DISPATCHED ── receive (importe confirmado = importe) ──► RECEIVED
   DISPATCHED ── receive (importe distinto) ──► REJECTED   (+ expediente TRANSIT)
   RECEIVED ── reconcile ──► RECONCILED
   RECEIVED | RECONCILED ── reverse ──► REVERSED   (+ traspaso inverso nuevo)
```

Sub-estado sin cambio de `status`: `REJECTED` con `dispatched_at` y sin
`reversed_at` = efectivo en tránsito de vuelta; `reverseTransfer` lo
devuelve al origen y marca `reversed_at` (`CASH_TRANSFER_RETURNED`).

Prohibido (base y servicio): `DISPATCHED` → `CANCELLED`
(`CASH_TRANSFER_NOT_CANCELLABLE`); `REQUESTED`/`APPROVED` → `RECEIVED`;
recibir lo no despachado (`CASH_TRANSFER_NOT_IN_TRANSIT`); despachar sin
aprobación cuando el tipo la exige (`CASH_TRANSFER_APPROVAL_REQUIRED`);
cualquier salida de `REJECTED`, `CANCELLED`, `REVERSED`
(`CASH_TRANSFER_ALREADY_CLOSED`); aprobar el propio traspaso; traspaso entre
dos cajeros (`cash_transfer_no_cashier_to_cashier_060`); segundo reverso del
mismo original (`cash_transfers_one_reversal_060`); cambiar tipo, importe,
extremos o fecha (`CASH_TRANSFER_IMMUTABLE`).

## FundDelivery (`cash_fund_deliveries.status`)

Estados (`CHECK cash_fund_deliveries_status_valid_054`):
`PENDING_CONFIRMATION`, `CONFIRMED`, `REJECTED`, `CANCELLED`. La forma de
cada estado la fija `CHECK cash_fund_deliveries_state_054` (quién confirmó,
cuándo, importe confirmado = importe, motivo de rechazo).

```
   (nuevo) ── registerDelivery | registerReturn ──► PENDING_CONFIRMATION
   PENDING_CONFIRMATION ── confirmDelivery (contraparte, mismo importe) ──► CONFIRMED
   PENDING_CONFIRMATION ── confirmDelivery (importe distinto) ───────────► REJECTED  (+ expediente HANDOFF)
   PENDING_CONFIRMATION ── cancelDelivery (quien la registró) ───────────► CANCELLED
```

`CONFIRMED`, `REJECTED` y `CANCELLED` son terminales:
`cash_fund_delivery_guard_113` rechaza toda salida
(`CASH_FUND_DELIVERY_ALREADY_CLOSED`) y cualquier transición desde
`PENDING_CONFIRMATION` distinta de las tres (`CASH_FUND_DELIVERY_INVALID_TRANSITION`);
importe, partes, tipo, dirección y fecha son inmutables; no se borra.

Prohibido en servicio: confirmar quien la registró
(`CASH_DELIVERY_CONFIRM_DENIED`); cancelar quien no la registró; dos
entregas pendientes para la misma caja (`CASH_DELIVERY_ALREADY_PENDING`);
`ADDITIONAL` sobre jornada no abierta (`CASH_SESSION_NOT_OPEN`); `RETURN`
sobre jornada `CLOSED`/`CANCELLED`/`PENDING_FUNDING`.

## OfficerCustody (`cash_officer_custodies.status`)

Estados (`CHECK cash_officer_custodies_status_valid_053`): `OPEN`,
`SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `REOPENED`, `CLOSED`,
`CANCELLED`. Unicidad: una activa (`OPEN`/`REOPENED`) por bóveda y por
oficial y moneda.

```
   (nuevo) ── openCustody ──► OPEN
   OPEN | REOPENED ── submitCustodyClosure ──► SUBMITTED
   SUBMITTED ── reviewCustody ──► UNDER_REVIEW
   SUBMITTED | UNDER_REVIEW ── decideCustody(APPROVE) ──► APPROVED
   SUBMITTED | UNDER_REVIEW ── decideCustody(REJECT) ───► REJECTED
   APPROVED ── closeCustody ──► CLOSED   (remanente vuelve a bóveda)
   SUBMITTED | UNDER_REVIEW | APPROVED ── closeCustody (propietario) ──► CLOSED
   SUBMITTED | UNDER_REVIEW | APPROVED | REJECTED ── reopenCustody ──► REOPENED
   CLOSED ── (terminal, ADR-007)
```

Prohibido en servicio: enviar desde estados que no sean `OPEN`/`REOPENED`
(`CASH_CUSTODY_NOT_OPERABLE`); revisar o aprobar el propio cuadre; cerrar sin
`APPROVED` (salvo propietario), con jornadas de cajero vivas o entregas
pendientes o traspasos sin completar; enviar también exige resolver estos pendientes; reabrir `OPEN`, `REOPENED`, `CANCELLED` o `CLOSED`
(`CASH_CUSTODY_REOPEN_INVALID`); reabrir sobre una fecha cerrada en bóveda
o en el corte operativo (`CASH_VAULT_DAY_NOT_OPEN`, `CASH_VAULT_DAY_CLOSED`,
`CASH_OPERATIONAL_DAY_CLOSED`). `CANCELLED` está declarado y **ningún
servicio lo produce**.

Guardas de base: `cash_officer_custody_guard_118` (no `DELETE`; identidad,
`allocated_amount`, porcentaje, saldo de apertura y fecha inmutables);
`cash_officer_custody_status_guard_119` (`CLOSED` terminal:
`CASH_CUSTODY_ALREADY_CLOSED` ante cualquier cambio de estado desde
`CLOSED`). La base no valida el resto de la secuencia de estados; el
servicio sí (VAULT-INV-010, ADR-007).

## CashDifference (`cash_reconciliation_differences.status`)

Estados (`CHECK cash_difference_status_valid_062`): `PENDING_EXPLANATION`,
`UNDER_REVIEW`, `JUSTIFIED`, `APPROVED`, `REJECTED`, `ESCALATED`, `CLOSED`,
y los históricos `PENDING`, `RESOLVED`, `APPROVED_EXCEPTION` (048), que
el servicio lee pero no escribe. Resueltos a efectos de cierres:
`CLOSED_DIFFERENCE_STATUSES = ['CLOSED', 'RESOLVED', 'ACCEPTED']`.

```
   (nuevo) ── openDifference (cuadre, arqueo, traspaso, entrega, conteo) ──► PENDING_EXPLANATION
   PENDING_EXPLANATION | PENDING ── explainDifference (responsable) ──► UNDER_REVIEW
   UNDER_REVIEW ── decideDifference(JUSTIFY) ──► JUSTIFIED
   UNDER_REVIEW | JUSTIFIED | ESCALATED ── decideDifference(APPROVED) ──► APPROVED
   UNDER_REVIEW | JUSTIFIED | ESCALATED ── decideDifference(REJECTED) ──► REJECTED
   UNDER_REVIEW | JUSTIFIED | ESCALATED ── decideDifference(ESCALATED) ──► ESCALATED
   UNDER_REVIEW | ESCALATED ── decide de jornada/custodia con allowDifferenceException ──► APPROVED
   APPROVED | REJECTED | JUSTIFIED ── closeDifference (registerCompensation = true) ──► CLOSED
   UNDER_REVIEW | ESCALATED ── closeDifference (propietario, directo) ──► (prepara APPROVED) ──► CLOSED
```

El cierre directo del propietario exige que la diferencia ya esté explicada
(`CASH_DIFFERENCE_OWNER_DIRECT_CLOSURE_NOT_ALLOWED` sobre `PENDING_EXPLANATION`).

Prohibido: explicar alguien distinto del responsable; decidir o cerrar el
responsable (`CASH_DIFFERENCE_SELF_REVIEW_DENIED`); cerrar sin compensatorio
(`CASH_DIFFERENCE_COMPENSATION_REQUIRED`); cerrar un `TRANSIT` con el
traspaso sin devolver (`CASH_DIFFERENCE_TRANSFER_PENDING`); cerrar sin la
aprobación adicional cuando la tolerancia la exige; salir de `CLOSED` o
`RESOLVED` (`cash_difference_guard_062`, `CASH_DIFFERENCE_ALREADY_CLOSED`);
borrar (`cash_difference_no_delete_062`); cambiar importe, tipo, origen,
responsable, esperado, declarado o fecha (`CASH_DIFFERENCE_IMMUTABLE`);
editar la historia (`cash_difference_events_immutable_062`).

## AccountingEvent (`accounting_events.status`, 120/121)

```
   (nuevo) ── recordAccountingEvent / recordAllocatedAccountingEvent ──► PENDING
   PENDING ── mapeo o roles resueltos, asiento insertado ──► POSTED
   PENDING ── falta cuenta de algún rol o mapeo ──► UNMAPPED (+ pendiente en la cola)
   PENDING ── importe 0 sin componentes (workout sin cambio, nómina sin bruto) ──► NO_GL_EFFECT
   PENDING | UNMAPPED ── reverseAccountingEvent (el hecho de negocio se deshizo) ──► CANCELED (+ pendiente CANCELED)
   UNMAPPED ── retryAccountingEvent (Resolver en Pendientes) ──► POSTED
   POSTED ── reverseAccountingEvent ──► REVERSED (+ evento de reverso POSTED, reversal_of_event_id)
```

`READY` está reservado y no se usa. `REVERSED`, `CANCELED` y `NO_GL_EFFECT`
son terminales. Guardas: `accounting_event_guard_121`
(`ACCOUNTING_EVENT_INVALID_TRANSITION`, `_IMMUTABLE`, `_CANNOT_BE_DELETED`),
`CHECK accounting_event_shape_121` (POSTED/REVERSED con asiento e importe > 0;
CANCELED sin asiento; NO_GL_EFFECT con importe 0 y sin asiento).

## AccountingPeriod (`accounting_periods.status`, 122/124)

```
   (mes nuevo) ── accounting_period_for_date_124 ──► OPEN
   OPEN | REOPENED ── accounting_period_close_124: fila bloqueada, bloqueadores de TODA la empresa vacíos ──► CLOSING ──► CLOSED
   OPEN | REOPENED ── accounting_period_close_124 con bloqueadores ──► (sin cambio; devuelve los bloqueadores)
   CLOSED ── accounting_period_reopen_124 (motivo obligatorio) ──► REOPENED
```

`CLOSED → OPEN` no existe. Desde la 124 las únicas entradas son las
funciones formales `accounting_period_close_124` y
`accounting_period_reopen_124` (SECURITY DEFINER); la transición técnica
`accounting_period_transition_124` es interna y solo admite ser llamada
desde ellas (pila de llamadas), y escribe el rastro en
`accounting_period_transitions`. Un `UPDATE` directo del estado, un testigo
manual (el GUC de la 122 ya no es autoridad) o un rastro insertado a mano
los rechaza `accounting_period_guard_124` /
`accounting_period_transition_guard_124` (`ACCOUNTING_PERIOD_WORKFLOW_REQUIRED`);
en producción el rol de la aplicación además no tiene UPDATE sobre los
períodos ni INSERT sobre el rastro. `CLOSING` solo existe dentro de la
transacción del cierre. Un hecho contable nuevo toma la fila del período de
su fecha y solo nace si está OPEN o REOPENED (`accounting_event_insert_guard_124`);
un asiento solo entra en OPEN o REOPENED y con su fecha dentro del período
(`accounting_entry_insert_guard_124`, `ACCOUNTING_PERIOD_CLOSED`,
`ACCOUNTING_ENTRY_PERIOD_MISMATCH`). El cierre nunca depende de la sucursal
del solicitante.
