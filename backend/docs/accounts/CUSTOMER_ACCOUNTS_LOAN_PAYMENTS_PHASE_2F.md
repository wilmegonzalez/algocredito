# Cuentas de Clientes — fase 2F: pagos de préstamos desde cuentas

Contrato de la migración **170** (`customer_accounts_loan_payments`). Autorización
expresa del propietario (2026-10-21): «AUTORIZO IMPLEMENTAR LA FASE 2F: PAGOS DE
PRÉSTAMOS DESDE CUENTAS DE CLIENTES» y «AUTORIZO modificar exclusivamente los
componentes protegidos imprescindibles para integrar pagos y abonos a capital
desde cuentas», con estas condiciones: sin cambios de amortización, fórmulas de
interés, mora, prioridades de imputación ni del cobro en efectivo; un solo motor
de cobros; sin refactor general; los archivos protegidos tocados se documentan
(§8). Fuera de alcance por instrucción: pagos mixtos, débitos automáticos,
autoservicio, app móvil, intereses de ahorro, comisiones, Billing/AlgoBack,
precios, versión del producto y producción. Aplicar170 a la base persistente
quedó fuera del alcance inicial; posteriormente se autorizó y ejecutó el upgrade
local. Estado vigente y evidencia en [PROJECT_STATE](../../../docs/PROJECT_STATE.md).

El titular acude a la institución, se identifica y autoriza en persona que el saldo
de **su** cuenta pague cuotas («Pagar cuotas») o abone a capital («Abonar a
capital») de un préstamo en el que figura como prestatario. Lo registra quien
cobra, desde la pantalla de Pagos, eligiendo la fuente «Cuenta del cliente».

## 1. Modelo: el cobro canónico con otra fuente de fondos

No hay un segundo motor. El cuerpo de `postPayments` se extrajo, sin cambios de
reglas, a `registerPayment(client, input)` en
`payment-registration.service.ts`; el handler HTTP de siempre lo invoca y el pago
desde cuenta también, en la **misma transacción y el mismo `PoolClient`**. El
reparto (mora → interés → cargos → capital, cuota más antigua), el recálculo del
abono a capital, el recibo REC, su snapshot, la idempotencia del pago y la
contabilidad de componentes son los del cobro de siempre.

`registerPayment` acepta una fuente opcional (`PaymentFundingSource`):

- contexto de Caja `ACCOUNT_DEBIT_CASH_CONTEXT`: sin jornada, sin billetes, sin CJ
  ni EG (`cash_link_status = 'ACCOUNT_DEBIT'`, canal presencial);
- el mismo `recordAllocatedAccountingEvent` con operación `LOAN_PAYMENT_ACCOUNT` y
  rol de control `CUSTOMER_DEPOSITS_LIABILITY` en la sucursal de la cuenta: el
  débito va al pasivo de depósitos y los créditos a los componentes canónicos
  (capital a cartera, interés y mora a sus cuentas). Nunca ingreso genérico ni
  UNMAPPED: si el hecho no queda POSTED, el pago falla
  (`ACCOUNT_LOAN_PAYMENT_ACCOUNTING_NOT_POSTED`);
- `settle(...)`: con el hecho ya asentado, la fuente debita la cuenta
  (`LOAN_PAYMENT` o `LOAN_PRINCIPAL_PAYMENT`) con **ese mismo hecho**, número MOV
  de la serie común y referencias `ACCOUNT_VOUCHER`/`LOAN_RECEIPT`/`LOAN_NUMBER`;
- el snapshot del recibo añade `accountDebit` (cuenta enmascarada y MOV); los
  recibos anteriores no cambian.

Un pago sin fuente se comporta exactamente como antes; el método
`CUSTOMER_ACCOUNT` solo es válido con fuente de cuenta (y viceversa).

## 2. Validaciones (servicio y base)

Cuenta del **mismo cliente** que el prestatario (identificadores internos), titular
aprobado, vigente e identificado; préstamo vivo y visible para quien cobra (cartera
y sucursal); cuenta ACTIVA, sin restricción de débitos, de la misma moneda; producto
con `loan_payments_enabled`; autorización regulatoria vigente de la clase; pasivo de
depósitos configurado; llave comercial de Cuentas; declaración de conflictos vigente
y sin conflicto con la cuenta (sin excepción OWNER); permisos
`accounts.loan-payments.create` **y** `payments.create`. Autorización presencial
obligatoria: identidad verificada (constancia de los últimos 4 dígitos del
documento), método (`SIGNED_FORM` o `IN_PERSON_CONFIRMATION`) y referencia única por
cuenta (`ACCOUNT_LOAN_PAYMENT_AUTHORIZATION_REUSED`). Sin sobregiro: el disponible
(contable − retenido − mínimo) se decide bajo el bloqueo de la cuenta.

La base repite las reglas en `customer_account_loan_payment_guard_170` (transiciones,
titularidad vía `customer_account_transfer_holder_169`, política, actor, reserva) y
en las guardas diferidas al COMMIT (§4).

## 3. Aprobación, reservas y vencimiento

`loan_payment_approval_threshold` del producto (versionado, `account_product_loan_payment_policy_170`).
Bajo el umbral, el pago se ejecuta en la operación. Desde el umbral nace una
solicitud PENDING con reserva operativa (8 h) y sin pago, débito ni asiento; la
aprueba otra persona (`accounts.loan-payments.approve` + `payments.create`) y la
aprobación ejecuta el cobro con el aprobador como actor, consumiendo la reserva una
vez. Nadie aprueba ni rechaza lo suyo, tampoco OWNER (`ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL`,
también en la base); quien solicitó cancela; rechazo, cancelación y vencimiento
(`customer_account_loan_payments_expire_170`, también desde el worker) liberan o
vencen la reserva con evidencia. Estados: PENDING, PROCESSING, APPROVED, REJECTED,
CANCELLED, EXPIRED, EXECUTED, REVERSED; terminales inmutables.

## 4. Atomicidad y concurrencia

Una transacción: operación de cuenta, pago CONFIRMED, allocations, recibo REC, hecho
y asiento, débito del subledger, comprobante MOV y auditoría. Bloqueos en el orden de
la plataforma: clave idempotente → préstamo `FOR UPDATE` → período contable
(compartido) → cuenta `FOR UPDATE` (evita el interbloqueo que producía el bloqueo
compartido de la clave foránea). Guardas diferidas
`customer_account_loan_payment_complete_170` y `customer_account_loan_payment_links_170`
(sobre la operación, `payments` con método `CUSTOMER_ACCOUNT`, movimientos, hechos y
reservas) exigen al COMMIT que ninguna pieza exista sin las demás. Misma clave =
misma operación (replay); otro contenido = 409. 10,000 disponibles y dos pagos de
7,000 simultáneos: uno pasa, el otro `ACCOUNT_INSUFFICIENT_FUNDS`.

## 5. Reversos

No hay ruta propia: la anulación canónica del cobro (`POST /payments/:id/void`,
`payment-void.service.ts`) revierte préstamo, allocations y hecho contable como
siempre y, para `CUSTOMER_ACCOUNT`, en la misma transacción llama
`reverseLoanPaymentFunding`: crédito compensatorio (`reversal_of`) con el hecho
inverso, comprobante MOV de anulación y estado REVERSED. Nunca queda el préstamo
restaurado con el débito vigente, ni al revés. El original no se modifica.

## 6. API

| Método | Ruta | Permiso |
|---|---|---|
| GET | `/accounts/loan-payments/context?loanId=` | `accounts.loan-payments.create` |
| POST | `/accounts/:accountId/loan-payments` | `accounts.loan-payments.create` (+ `payments.create` en servicio) |
| GET | `/accounts/:accountId/loan-payments` | `accounts.view` |
| GET | `/accounts/loan-payments/pending` | `accounts.loan-payments.approve` |
| GET | `/accounts/loan-payments/:id`, `/voucher`, `/reversal-voucher` | `accounts.view` |
| POST | `/accounts/loan-payments/:id/approve` · `/reject` | `accounts.loan-payments.approve` |
| POST | `/accounts/loan-payments/:id/cancel` | `accounts.loan-payments.create` (solo quien solicitó) |

Cuerpo de creación (estricto): `loanId`, `amount` (texto exacto, 2 decimales),
`paymentType`, `principalStrategy` (solo abono), `notes`, `idempotencyKey`,
`expectedIntent` (obligatorio desde el cierre 2H, ver §11),
`authorization { identityVerified: true, method, reference, notes }`. Sin método,
Caja ni billetes. `POST /payments` no acepta campos de cuenta; desde el cierre 2H
admite `expectedIntent` opcional (§11).
Permisos nuevos solo del propietario por defecto.

## 7. Interfaz, comprobantes y estados de cuenta

Pagos → Registrar pago: selector **FUENTE DE PAGO** («Efectivo / método actual» o
«Cuenta del cliente»), solo si el servidor devuelve cuentas del prestatario y quien
cobra tiene el permiso; si Cuentas no responde o está apagado, el formulario es el
de siempre. Con cuenta: se ocultan método y Caja; cuentas con número, producto,
sucursal, disponible del servidor y motivo de no elegibilidad; autorización del
titular; reparto con la misma previsualización; aviso de aprobación desde el umbral.
«Pagar cuotas» y «Abonar a capital» conservan nombre. Al ejecutar se abre el recibo
REC (imprimible y PDF) con el bloque «Cuenta debitada» y el MOV; el comprobante MOV
se consulta e imprime en el detalle de la cuenta («Pagos de préstamos») y las
solicitudes se deciden en la bandeja de `/cuentas`. Estados de cuenta: «Pago de
préstamo», «Abono a capital» y su reverso, con MOV, REC, número de préstamo y saldo
posterior. La UI no calcula dinero.

## 8. Componentes protegidos modificados (alcance autorizado)

Código: `payments/payment-registration.service.ts` (extracción de `registerPayment`
y fuente de fondos; mismo cuerpo), `payments/payment-void.service.ts` (llamada a
`reverseLoanPaymentFunding` tras el reverso contable),
`accounting/accounting-ledger.service.ts` (operación y rol de control de
`CUSTOMER_ACCOUNT`), `accounting/accounting.repository.ts` y `accounting.schemas.ts`
(+ `LOAN_PAYMENT_ACCOUNT`), `receipts/receipt-document.ts` (`accountDebit` y etiqueta
del método). Base, solo en la migración nueva 170 (SQL ≤ 169 intacto):

| Componente | Cambio |
|---|---|
| `payment_method` | + `CUSTOMER_ACCOUNT` |
| `payments_cash_link_status_valid_048` | + `ACCOUNT_DEBIT`; nuevo `payments_account_debit_170` |
| `accounting_event_operation_valid_140`, `accounting_entry_operation_valid_140` | + `LOAN_PAYMENT_ACCOUNT` |
| `accounting_event_control_role_valid_120` | + `CUSTOMER_DEPOSITS_LIABILITY`; nuevo `accounting_event_account_payment_170` |
| `account_movement_types` | familia `LOAN`; `LOAN_PAYMENT`/`LOAN_PRINCIPAL_PAYMENT` RESERVED → ENABLED |
| `accounting_line_guard_124` | el pasivo controlado admite el cobro desde cuenta (origen `payment`, operación propia) |
| `account_liability_entry_valid_165` | + procedencia del cobro desde cuenta y su reverso |
| `account_voucher_number_unique_169` | la serie MOV incluye los comprobantes de pagos de préstamos |

No cambian amortización, interés, mora, imputación, cobro en efectivo, desembolsos,
cierres ni Caja. Ningún préstamo, cuota, pago ni allocation guarda una cuenta: el
vínculo vive solo en `customer_account_loan_payments`.

## 9. Riesgos y límites

- Pagos mixtos (parte cuenta, parte efectivo), débitos automáticos y autoservicio:
  no implementados; requieren contrato propio.
- Primer alcance: la cuenta debe ser del mismo cliente prestatario; codeudores y
  terceros autorizados quedan fuera.
- La autorización presencial se registra como constancia (método, referencia,
  documento enmascarado); no se digitaliza la firma.
- Llave comercial AlgoBack del módulo y autorización regulatoria real siguen
  pendientes (heredado de 2A–2E); NO READY FOR PRODUCTION.
- El bloqueo por upgrade local170 pendiente quedó resuelto por autorización
  posterior. No implica validación productiva; consultar PROJECT_STATE y su evidencia.

## 10. Validación

Suite `postgres-customer-accounts-loan-payments.test.ts` (22 + raíz, los 35
escenarios pedidos) y `account-loan-payment.test.ts` (5). Resultados, comandos y
evidencia en [TESTING](../../../docs/TESTING.md) y en el
[informe](../../../deployment/reports/accounts-phase2f-loan-payments-2026-10-21.md).

## 11. Intención confirmada del cobro (cierre 2H, 2026-10-22)

Autorización del propietario: «AUTORIZO corregir 2H-01 … y 2H-02 …» y «Autorizo las
modificaciones mínimas necesarias del Financial Core y de los contratos financieros
relacionados para resolver específicamente estos problemas». No cambian reparto,
amortización, intereses, mora ni contabilidad.

**Causa raíz (2H-01).** El cobro canónico recibe préstamo, modalidad e importe y reparte
con el estado que encuentra al bloquear el préstamo. Si entre la revisión del cajero y el
registro otro cobro cambia el préstamo (el débito automático de la misma cuota, otro
cajero, una anulación o el cambio de día que hace crecer la mora), el mismo importe se
reparte de otra forma —por ejemplo, como adelanto de la cuota siguiente— aunque lo
autorizado era otra cosa. Nada en la solicitud identificaba lo que se había confirmado.

**Contrato.** `payments/payment-intent.ts` calcula, con la función canónica
`allocateInstallmentPayment`, una huella SHA-256 de lo que decide el reparto: préstamo,
modalidad, importe, fecha operativa, saldo exigible con mora viva y el reparto línea por
línea (cuota, importe, capital, interés, cargos, mora, estado resultante y remanente); en
un abono a capital, el estado de las cuotas pendientes sobre el que se reprograma. La
previsualización (`POST /payments/preview`) la devuelve como `intentToken` con
`intentTargets` (cuotas que recibe el cobro y cómo quedan). El navegador solo la reenvía.

**Comprobación.** `registerPayment` recalcula la huella con el préstamo y sus cuotas ya
bloqueados (`FOR UPDATE`) y antes de cualquier escritura. Si difiere, devuelve
`PAYMENT_INTENT_STALE` (HTTP 409, `details.current` con fecha operativa, saldo y lo que
haría ahora el mismo importe) y nada se escribe: sin débito, pago, allocations,
contabilidad, REC, MOV, Caja ni reservas. No se reaplica a otra cuota, no se confirma una
nueva distribución y no hay reintento automático. Todo cobro presencial desde cuenta la
exige (`PAYMENT_INTENT_REQUIRED` 422 si una fuente de cuenta no automática llega sin ella,
y `expectedIntent` es obligatorio en el esquema). El débito automático no la usa: su
importe lo decide el motor en cada intento con los bloqueos del worker.

**Solicitudes con aprobación.** La huella forma parte de la huella de la solicitud
(`loanPaymentFingerprint`), y la solicitud verifica la intención con el préstamo
bloqueado al crearse. Al aprobar, con préstamo, período y cuenta bloqueados, se recalcula la
intención vigente y solo se aprueba si reproduce la huella guardada de la solicitud; si no,
409 y la solicitud sigue PENDIENTE con su reserva para que se rechace (libera la reserva) y
se registre otra con el titular. No hizo falta migración: la huella de la solicitud ya ata
su contenido. Solicitudes anteriores a este cambio no la contienen y no se pueden aprobar
(vencen en el mismo día operativo o se rechazan).

**Pagos parciales y anticipos.** Un importe parcial o un anticipo de cuotas futuras es
válido si es lo que se previsualizó y confirmó: su reparto forma parte de la huella. Lo
que no ocurre es que un importe confirmado para la cuota 1 termine en la cuota 2 sin una
nueva confirmación.

**Compatibilidad.** `POST /payments` (efectivo y otros medios) acepta `expectedIntent`
opcional: con él aplica la misma comprobación; sin él (aplicación móvil instalada,
sincronización) el cobro es el de siempre. La pantalla de Pagos lo envía en ambos caminos y
no confirma sin un resumen vigente del mismo préstamo, modalidad e importe. Préstamos,
cuotas, pagos y allocations no guardan cuentas ni intenciones. El replay idempotente no
cambia: misma clave y mismo contenido devuelven la misma operación; la misma clave con otra
intención es otro contenido (409 de idempotencia).

**Aviso de mandato (2H-02).** `GET /payments/loans/:loanId/due-context` añade `autoDebit`
(`active`, `pendingExecution`, `lastChargedOn`) desde `accounts/account-autodebit-notice.ts`,
con el alcance de quien consulta y sin número de cuenta ni saldo. Pagos muestra «Este
préstamo tiene un débito automático activo. Comprueba los pagos recientes antes de
continuar.»; no bloquea el pago manual.

Evidencia y pruebas: [informe 2H](CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#15-cierre-de-2h-01-y-2h-02-2026-10-22).

