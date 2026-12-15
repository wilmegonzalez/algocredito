# Flujo de caja: la jornada del cajero

Todas las operaciones de este flujo pasan por
`cash-guards.ts:assertCashModuleEnabled` (módulo de Caja activo para la
empresa) y, cuando escriben dinero con fecha, por
`cash-guards.ts:assertBusinessDayOpen` (día de bóveda de la sucursal no
cerrado y fecha operativa no cerrada). La base repite la segunda
comprobación al insertar (`trigger cash_movement_business_day_118`,
`cash_fund_delivery_business_day_118`).

## 1. Apertura

Hay dos modalidades y las decide la asignación de la caja, no el cliente:

### Caja con cajero asignado: apertura por entrega

1. El oficial registra una entrega `OPENING` desde su custodia abierta
   (`cash-fund-delivery.service.ts:registerDelivery`,
   `POST /cash/fund-deliveries`). La custodia se bloquea `FOR UPDATE`
   (`activeCustodyForOfficerForUpdate`); el disponible se calcula con
   `custodyAvailableCash` y debe cubrir el importe; los billetes declarados
   deben sumar el importe y existir en el libro del oficial
   (`assertOfficerHasDenominations`). Se crea la jornada en
   `PENDING_FUNDING` con `opening_amount = 0`.
2. El cajero confirma con su propio conteo
   (`confirmDelivery`, `POST /cash/fund-deliveries/:id/confirm`). Si el
   monto confirmado coincide: la entrega pasa a `CONFIRMED`, la jornada a
   `OPEN` con `opening_amount` igual a la entrega (única ventana en que ese
   campo cambia: `trigger cash_session_guard_118`), salen billetes del
   oficial (`FUND_DELIVERY` OUT) y entran en la caja (`FUND_DELIVERY` IN), y
   se asienta `CASHIER_FUNDING` (Dr 1105 / Cr 1108 por defecto). Si no
   coincide: la entrega pasa a `REJECTED`, se abre un expediente
   `FUND_DELIVERY` con `custody_kind = 'HANDOFF'` y no se mueve nada.
3. Mientras hay una entrega pendiente no cabe otra para la misma caja
   (`CASH_DELIVERY_ALREADY_PENDING`). Cancelar (`cancelDelivery`) solo
   puede quien la registró y solo en `PENDING_CONFIRMATION`.

Intentar `POST /cash/sessions` sobre una caja con cajero responde
`CASH_REGISTER_REQUIRES_FUND_DELIVERY`.

### Caja sin cajero asignado: apertura directa

`cash.service.ts:openSession` crea la jornada `OPEN` con `opening_amount =
0`. Un `openingAmount` distinto de 0 se rechaza
(`CASH_OPENING_AMOUNT_NOT_ALLOWED`): el fondo entra después como
`ADDITIONAL_FUND` con sus billetes (ADR-002). El propietario puede abrir a
nombre de otro responsable solo con permiso
(`CASH_RESPONSIBLE_ASSIGNMENT_DENIED`).

## 2. Movimientos de caja

`cash.service.ts:addMovement` (`POST /cash/sessions/:id/movements`):

- Solo sobre jornadas `OPEN` o `REOPENED` (`CASH_SESSION_NOT_OPERABLE`) y
  solo por el responsable o un revisor autorizado (`assertOperator`).
- `FORMAL_ADJUSTMENT` exige `cash.reconciliation.approve-exception`.
- `ADDITIONAL_FUND` en caja con cajero: prohibido por esta vía
  (`CASH_ADDITIONAL_FUND_REQUIRES_DELIVERY`); va por entrega `ADDITIONAL`.
  En caja sin cajero: solo el oficial (`CASH_ADDITIONAL_FUND_REQUIRES_OFFICER`).
- Billetes obligatorios cuando la caja tiene cajero o el tipo es
  `ADDITIONAL_FUND` (`CASH_DENOMINATION_REQUIRED`); deben sumar el importe
  (`CASH_DENOMINATION_SUM_MISMATCH`) y, en salidas, existir en inventario
  (`CASH_DENOMINATION_INSUFFICIENT_INVENTORY`).
- Idempotencia real: se busca la clave antes
  (`repository.movementByIdempotencyKey`), el `INSERT ... ON CONFLICT` devuelve
  `(xmax = 0) AS inserted` y, si no insertó, se devuelve el movimiento previo
  con `idempotentReplay: true` sin reevaluar límites, sin nueva auditoría y
  sin reinsertar billetes. El número de secuencia del cajero se asigna
  **después** de saber que la fila es nueva (`setMovementSequenceCode`).
- Contabilidad por tipo y sentido: `DEPOSIT` saliente → `BANK_DEPOSIT`;
  `WITHDRAWAL` entrante → `BANK_WITHDRAWAL`; el resto → `CASH_INFLOW` /
  `CASH_OUTFLOW`. Origen `cash_movement`.

## 3. Cobros

`payment-registration.service.ts` resuelve el contexto de caja con
`cash-payment-link.service.ts:resolvePaymentCashContext`:

- Con `cashSessionId`: la jornada debe existir, ser de la misma sucursal y
  moneda, y del mismo responsable (`CASH_SESSION_RESPONSIBLE_MISMATCH`).
  Si está `OPEN`/`REOPENED` el cobro queda `SESSION_LINKED`; si ya fue
  enviada o cerrada, solo con la política `POST_CLOSURE_ADJUSTMENT` queda
  `LATE_ADJUSTMENT`, y si no, `CASH_SESSION_CLOSED`.
- Sin jornada: el propietario opera `DIRECT_OWNER`; quien tenga
  `cash.reconciliation.bypass`, `DIRECT_BYPASS`; el resto, si la empresa
  exige jornada, `CASH_SESSION_REQUIRED`.
- Cobro `CASH` en una caja con cajero asignado: obligatorio declarar
  billetes recibidos (`CASH_DENOMINATION_REQUIRED`) y, si hay cambio, los
  entregados; se anotan `PAYMENT_RECEIVED` (IN) y `PAYMENT_CHANGE` (OUT).
  En cajas sin cajero (propietario o `bypass`) no se exigen billetes en
  cada cobro; el fondo sí los exigió al entrar.
- Contabilidad según método (`paymentOperationType`): `CASH` →
  `LOAN_PAYMENT` (Dr 1105 / Cr 1200), bancario → `LOAN_PAYMENT_BANK`
  (Dr 1120 / Cr 1200), `CARD` → `LOAN_PAYMENT_CARD` (sin mapeo por defecto:
  queda en la cola `UNMAPPED`). Origen `payment`.

### Anulación

`payment-void.service.ts` (`POST /payments/:id/void`): solo el último cobro
confirmado del préstamo (`PAYMENT_HAS_LATER_DEPENDENCIES`; la comparación
usa `created_at::text` para no perder microsegundos). Marca `VOIDED`,
reversa el asiento (`reverseAccountingEvent` buscando el tipo por método y,
para cobros anteriores a 118, el tipo histórico `LOAN_PAYMENT`) y, si la
jornada sigue `OPEN`/`REOPENED`, devuelve los billetes con líneas
`PAYMENT_VOID` en sentido contrario. Si la jornada ya no está abierta, la
anulación queda como ajuste posterior (`cash_post_closure_adjustments`,
tipo `PAYMENT_REVERSAL`). Nada se borra.

## 4. Desembolso en efectivo

`loan-lifecycle.service.ts` (`POST /loans/:id/disburse`, método `CASH`) llama a
`cash-disbursement.service.ts:disburseCash` dentro de la misma transacción:

- Jornada `OPEN`/`REOPENED` del responsable (`CASH_DISBURSEMENT_SESSION_REQUIRED`,
  `CASH_DISBURSEMENT_NOT_RESPONSIBLE`), misma sucursal y moneda del préstamo.
- Sin arqueo abierto sobre la caja (`assertNoOpenAudit`), fondos suficientes
  (`assertFundsAvailable`), dentro de límites (`limitsService.assertWithinLimits`).
- Billetes obligatorios, que sumen el capital y existan en inventario.
- Crea un `cash_movements` `LOAN_DISBURSEMENT` `OUTFLOW` con
  `source_type = 'loan_disbursement'`, `source_id = desembolso`,
  `idempotency_key = desembolso`. El desembolso guarda `cash_movement_id`,
  `cash_session_id`, `cash_register_id`; la base exige esa pareja completa y
  coherente al cerrar la transacción (`trigger loan_disbursement_cash_complete_116`,
  `CHECK loan_disbursements_cash_link_116`).
- Contabilidad `LOAN_DISBURSEMENT_CASH` (Dr 1200 / Cr 1105); método no
  efectivo → `LOAN_DISBURSEMENT` (Dr 1200 / Cr 1120).

### Reverso del desembolso

`financial-operations.service.ts` (`POST /disbursements/:id/reverse`):
sin cobros confirmados posteriores; desactiva las cuotas; el desembolso
pasa a `REVERSED`; `reverseCashDisbursement` exige la jornada de origen
todavía `OPEN`/`REOPENED` (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`) y
crea un movimiento `LOAN_DISBURSEMENT` `INFLOW` con origen
`loan_disbursement_reversal` más las líneas `LOAN_DISBURSEMENT_REVERSAL`
(IN) por cada billete que salió; el asiento se reversa. El movimiento
original nunca pasa a `REVERSED`.

El reverso genérico (`POST /cash/movements/:id/reverse`) **no** alcanza a
estos movimientos: `CASH_MOVEMENT_SOURCE_BOUND` en servicio y `trigger
cash_movement_source_reversal_118` en la base.

## 5. Reverso genérico de un movimiento

`cash.service.ts:reverseMovement`: solo el responsable u operador
autorizado; movimiento `POSTED` (`CASH_MOVEMENT_ALREADY_REVERSED`); sin
`source_type` ni tipo `LOAN_DISBURSEMENT` (`CASH_MOVEMENT_SOURCE_BOUND`);
jornada `OPEN`/`REOPENED` (`CASH_SESSION_NOT_OPERABLE`). Marca el original
`REVERSED` (única transición que admite `trigger cash_movement_guard_113`),
anota billetes `CASH_MOVEMENT_REVERSAL` y reversa el asiento del movimiento.

## 6. Cuadre y cierre

### Envío del cuadre

`cash.service.ts:submit` (`POST /cash/sessions/:id/submit`): jornada
`OPEN`/`REOPENED`; declara por método; en `CASH` los billetes declarados
son obligatorios cuando la caja tiene cajero y deben sumar lo declarado.
El esperado lo calcula el servidor (`sessionSummary`): `opening_amount` +
cobros CONFIRMED por método + movimientos POSTED (`INFLOW` − `OUTFLOW`) +
entregas/devoluciones CONFIRMED distintas de `OPENING` + traspasos
recibidos/despachados. Se crea la revisión de cierre con su `snapshot`
inmutable (`trigger cash_session_closure_guard_113`), y por cada método
con diferencia un expediente `CASHIER_CLOSURE` (`custody_kind = 'CASHIER'`)
con las líneas de billetes esperadas vs declaradas. La jornada pasa a
`SUBMITTED`; si el responsable es el propietario, directamente a `CLOSED`
(revisión `CLOSED_DIRECT`, sin autoaprobación).

### Revisión y decisión

`review` (`SUBMITTED` → `UNDER_REVIEW`) y `decide` (`SUBMITTED`/`UNDER_REVIEW`
→ `APPROVED` | `REJECTED`): nunca por el propio responsable
(`CASH_SELF_REVIEW_DENIED`, `CASH_SELF_APPROVAL_DENIED`); con diferencias
pendientes solo aprobando como excepción con
`cash.reconciliation.approve-exception` (`CASH_DIFFERENCES_PENDING`,
`CASH_EXCEPTION_DENIED`), lo que deja los expedientes en `APPROVED`
(`resolveDifferencesAsException`), no cerrados.

### Devolución del efectivo al oficial

Con la jornada en cualquier estado salvo `CLOSED`, `CANCELLED` o
`PENDING_FUNDING` (normalmente ya enviada), el cajero declara la devolución (`registerReturn`, `POST /cash/fund-deliveries/returns`)
y el oficial la confirma contando. En el cierre aprobado, el detalle de jornada
expone el paso pendiente y usa ese mismo endpoint sin permiso general de
traspasos. Se conserva la custodia de la entrega inicial confirmada; para
jornadas sin ese origen histórico, se consulta la custodia operable de la
sucursal y moneda. Si hay una entrega o traspaso vivo se resuelve primero.
El autor de una devolución pendiente puede cancelarla con el permiso de
operar caja y motivo auditado; las entregas del oficial conservan su permiso
de fondeo. No se cancela una entrega confirmada. Al confirmarse: billetes salen de la
caja (`FUND_DELIVERY` OUT) y entran al oficial (`FUND_RETURN` IN); asiento
`CASHIER_FUND_RETURN` (Dr 1108 / Cr 1105).

### Cierre definitivo

`close` (`POST /cash/sessions/:id/close`): sin entregas pendientes
(`CASH_SESSION_DELIVERY_PENDING`); en cajas con cajero, el efectivo
esperado más la diferencia firmada aún sin compensatorio (faltante
negativo, sobrante positivo) debe ser cero, es decir, todo devuelto (`CASH_SESSION_HANDOFF_PENDING`); estado
`APPROVED` (`CASH_SESSION_NOT_APPROVED`), salvo el propietario que cierra
directo desde `SUBMITTED`/`UNDER_REVIEW`/`APPROVED`. Deja un checkpoint
contable `CASHIER_CLOSURE` (sin líneas).

### Recuperación de una custodia original terminada

Desde el detalle de una jornada aprobada, un usuario con permiso para
solicitar traspasos extraordinarios puede iniciar la recuperación. El
contrato de `POST /cash/transfers` admite `recoverySessionId` para
`CASHIER_TO_OFFICER` con justificación extraordinaria. El servidor vincula
la jornada a la entrega inicial confirmada, exige que su custodia original
sea terminal y bloquea solicitudes simultáneas bajo el bloqueo de la jornada.
El importe debe coincidir con todo el efectivo pendiente del cuadre.

Una persona distinta del solicitante, del cajero y del receptor aprueba.
El cajero habilitado despacha los billetes reales y el oficial habilitado
los recuenta en una custodia abierta de la misma sucursal y moneda. Cada
movimiento debe quedar contabilizado. Si las cantidades difieren, el intento
queda en auditoría y el efectivo sigue en tránsito. Solo la recepción exacta
y la conciliación permiten el cierre definitivo. El checkpoint de cierre
de la jornada se registra en la fecha operativa vigente. La constancia del
traspaso, la jornada y las dos custodias usa la retención contable vigente.
La custodia terminal, el libro histórico y los períodos cerrados se preservan.

### Compensación de una diferencia de cajero

Se cierra el expediente (`cash-differences.service.ts:closeDifference`)
con `custody_kind = 'CASHIER'`: se registra un `FORMAL_ADJUSTMENT` en la
**misma jornada** (origen `cash_reconciliation_difference`, clave de
idempotencia el id del expediente), con billetes `DIFFERENCE_COMPENSATION`
deducidos de las líneas del conteo o declarados, y el asiento
`CASHIER_SHORTAGE` (Dr 5900 / Cr 1105) o `CASHIER_OVERAGE` (Dr 1105 /
Cr 4900). La bóveda no se toca (ADR-003, H1). Tras ello el esperado de la
jornada coincide con lo físico y el cierre ya no ve la diferencia como
pendiente.

## 7. Reapertura

`reopen` (`POST /cash/sessions/:id/reopen`): permiso
`cash.sessions.reopen`; solo desde `SUBMITTED`, `UNDER_REVIEW`, `APPROVED` o
`REJECTED` (`CASH_SESSION_REOPEN_INVALID` para `OPEN`, `REOPENED`, `CLOSED`,
`CANCELLED`, `PENDING_FUNDING`); nunca si ya hay una devolución
`CASHIER_TO_OFFICER` confirmada o un traspaso de devolución recibido/conciliado (`CASH_SESSION_HANDED_OFF`: el efectivo ya
no está en la gaveta); la fecha de la jornada debe seguir abierta en bóveda
y en el corte operativo (`assertBusinessDayOpen`). La revisión de cierre
vigente pasa a `SUPERSEDED` si estaba `SUBMITTED`/`UNDER_REVIEW`/`REJECTED`.
