# Experiencia de cobro y selección de cuotas

Fecha: 2026-10-08. Mejora de la experiencia de cobro sin cambiar la semántica
financiera protegida: el reparto, la mora, el saldo, Caja y Contabilidad siguen
siendo los del core certificado. **Financial Core: PROTECTED; semántica
financiera modificada: NO.** Schema y migraciones sin cambios.

## A. Arquitectura existente (reutilizada)

| Pieza | Autoridad | Uso en el cobro |
| --- | --- | --- |
| Registro | `POST /payments` (`payment-registration.service`) | Reparte con `allocateInstallmentPayment`, persiste allocations, recibo, Caja y evento contable en una transacción |
| Previsualización | `POST /payments/preview` (`previewPayment`) | Mismo repartidor; devuelve allocation, `balanceBefore/After`, `installmentsSettled`, `overdueInstallmentsAfter`, `blockers` |
| Cuota exigible | `GET /payments/loans/:loanId/due-context` (`paymentDueContext`) | Cuotas vencidas o la próxima, con su mora del motor `late-fee` a la fecha operativa del tenant |
| Reparto | `allocateInstallmentPayment` | Cuota por cuota, de la más antigua a la más nueva: su mora, interés, cargos y capital |
| Amortización | `GET /loans/:id/amortization` (`readLoanAmortization`) | `lateFeeAccrued` (historia), `lateFeeOutstanding` (pendiente), `remainingAmount` (cuota sin mora); totales del backend |
| Abono a capital | `paymentType: PRINCIPAL` con `REDUCE_TERM`/`REDUCE_PAYMENT` | Sin cambios |

## B. Existing-first

- Reutilizado: repartidor, previsualización, contexto de cuota exigible, motor
  de mora, recibo, Caja, Contabilidad, `MoneyInput`, panel de previsualización,
  resumen de confirmación.
- Extendido: el contexto de cuota exigible añade por cuota
  `cumulativeSettlementAmount` (campo aditivo de lectura); el formulario añade
  las modalidades de importe; la tabla de amortización muestra una columna que
  el backend ya entregaba (`lateFeeOutstanding`).
- Corregido (UX): textos técnicos y etiquetas ambiguas (sección D).
- Creado: `payment-installment-selection.ts` (elige una cifra del servidor;
  no suma dinero) y pruebas.

No se creó otro tipo de pago, endpoint, repartidor ni cálculo de mora.

## C. Modalidades de importe del pago de cuotas

Son formas de elegir el monto del pago ordinario de cuotas, no tipos de pago:

| Modalidad | Importe | Observación |
| --- | --- | --- |
| Cuota más antigua (predeterminada) | `installments[0].cumulativeSettlementAmount` | Saldo de la cuota más su mora pendiente |
| Varias cuotas | `installments[N-1].cumulativeSettlementAmount` | Solo con tres o más cuotas exigibles |
| Todo lo vencido / Todo lo exigible | Acumulado de la última exigible (= `amount` del contexto) | «Ponerse al día» |
| Otro importe | Lo escribe quien cobra | Pago parcial permitido como siempre |
| Abonar a capital | Sin cambios | No hereda la selección de cuotas |

El acumulado lo suma el backend en centavos (`moneyToMinor`) en el orden en que
cobra el repartidor; completar las N más antiguas cuesta exactamente la suma de
sus `settlementAmount`. La pantalla solo elige una de esas cifras. Un importe
escrito a mano cuenta como «N cuotas» solo si coincide al centavo con el
acumulado; si no, es monto libre. Sin acumulado del servidor no se ofrecen
modalidades (fallo cerrado; la pantalla no lo suplanta).

La propuesta inicial pasa de «todo lo vencido» a la cuota más antigua: proponer
todo empujaba a cobrar más de lo que el cliente traía. Ponerse al día sigue a
un clic.

Revalidación: la previsualización informa `installmentsSettled`. Si es menor
que las cuotas que promete la modalidad (otro cobro, una condonación, un cambio
de fecha), el panel lo avisa y Confirmar se detiene con «El importe del
préstamo cambió. Revisa el nuevo monto antes de confirmar.», vuelve a pedir el
contexto y aplica el importe nuevo de la misma modalidad. Un 409/422 del
registro también vuelve a pedir el contexto. El backend sigue siendo la
autoridad: el cobro reparte lo recibido con el contrato vigente en ese momento.

## D. Cambios de UX

- «Pagar cuota pendiente» → «Pagar cuotas» («Cobra las cuotas pendientes en
  orden, empezando por la más antigua.»).
- Eliminados del flujo de importe: «Importe calculado por el servidor» y «El
  servidor calculará y confirmará el nuevo capital, interés y cronograma de
  forma segura.» (sustituido por «Al confirmar se recalculan el capital, el
  interés y las cuotas futuras.»).
- Desglose: «Cuotas pendientes (sin mora)», «Mora pendiente al {fecha}»,
  «Total para ponerse al día» / «Total de la cuota con su mora».
- Panel de previsualización: «Saldo antes (con mora)» / «Saldo después (con
  mora)» con explicación; aviso de importe desactualizado.
- Confirmación con varias cuotas exigibles: «Completa N de M cuotas exigibles»
  (y cuántas seguirán vencidas) según la previsualización.
- Ficha del préstamo: «Saldo pendiente» explica que no incluye mora; «Mora» →
  «Mora pendiente»; «Total para ponerse al día».
- Fecha del cobro: «La registra el servidor al confirmar» → «Se establecerá
  automáticamente al registrar el pago» (bajo el rótulo «Fecha del cobro»). La
  fecha la sigue poniendo el backend; el campo no es editable. La aserción de
  `payment-components.spec.ts` (protegida) se actualizó al texto nuevo con
  autorización explícita del usuario del 2026-10-08, limitada a ese cambio
  textual; ninguna otra expectativa, fixture ni el inventario cambiaron.

## E. Consistencia financiera

Capital, interés, mora, cargos, allocations y saldo salen del mismo repartidor
y motor de mora que antes. La prueba PostgreSQL demuestra que el acumulado es
exactamente lo que completa N cuotas (N con el importe, N−1 con un centavo
menos), que el cobro real deja la cuota PAID con allocations = importe y mora =
mora de la cuota, y que recibo y evento contable existen como en cualquier
cobro. Caja (CASH con denominaciones reales) y Contabilidad no se tocaron.

## F. Investigación de mora (77.03 vs 45.31)

Préstamo local revisado en solo lectura:

| Concepto | Fuente | Valor observado |
| --- | --- | --- |
| Mora causada | Σ `lateFeeAccrued` de todas las cuotas (historia, incluida la cobrada y la condonada) | 77.03 |
| Mora cobrada | allocations `late_fee_amount` | 36.25 (cuota #3, PAID) |
| Mora condonada | condonaciones | 0 |
| Mora pendiente | causada − cobrada − condonada, por cuota | 25.68 + 15.10 + 4.53 = 45.31 |

Causa: la columna «Mora causada» suma la historia, incluida la mora de la cuota
#3 ya cobrada; el formulario pide solo la pendiente. La cifra 77.03 además no
incluía la mora de la cuota #6 causada después. Ambas cifras salen del mismo
motor. **Diferencia de presentación, no defecto financiero.**

## G. Tabla de amortización

- «PENDIENTE» → «PENDIENTE DE CUOTA» (capital, interés y cargos; sin mora).
- Nueva columna «MORA PENDIENTE» (`lateFeeOutstanding`, ya calculado por el
  backend) con su total.
- «MORA CAUSADA» explica que incluye lo cobrado y lo condonado.
- Totales siguen viniendo del backend; ningún cálculo en Angular.

## H. RED → GREEN

- RED: `postgres-payment-installment-selection` 5/5 FAIL sin el campo
  acumulado; specs de modalidades fallaban sin el selector.
- Causa: el formulario solo conocía «todo lo exigible» y la cuota más antigua
  requería sumar su mora en pantalla.
- Implementación: campo aditivo `cumulativeSettlementAmount`, selector de
  modalidad y revalidación por previsualización.
- GREEN: ver sección J.

Clasificación: UX IMPROVEMENT (modalidades, textos, columna de mora);
investigación de mora: diferencia de presentación; ningún BUG financiero ni
PROTECTED CORE BLOCKER.

## I. Alcance y autorización

El contexto de cuota exigible conserva tenant (RLS), cartera asignada
(`assignedPortfolioOnly`) y permisos de la ruta. Prueba: otra empresa y un
cobrador sin la cartera reciben 404. Registro, auditoría y permisos del cobro
sin cambios.

## J. Pruebas

| Caso | Prueba |
| --- | --- |
| A Una cuota / B Varias / C Todo lo vencido | `payment-installment-selection.spec.ts`, `payment-installment-options.spec.ts`, PG acumulados |
| D Parcial / E Completa una / F Completa varias | PG preview (N, N−1 centavo, 500), spec de página (monto libre) |
| G Mora pendiente / H Condonada | PG (mora de la cuota en allocation; condonación iguala acumulado y saldo) |
| I Cambio de modalidad / J Cuotas ↔ capital | `payments-installment-selection.spec.ts` |
| K Preview desactualizado | spec de página (bloquea, recarga contexto, aplica importe nuevo) |
| L Concurrencia, P Cash, R Recibo, S Accounting | Suites existentes P0-2/P0-4 en el runner PostgreSQL; PG nuevo verifica recibo y evento contable del cobro |
| M Otra empresa / N Otra cartera | PG (404) |
| O Autorización | Suites existentes de autorización de pagos; la ruta no cambió |
| Q Transferencia | PG cobro real TRANSFER |
| T Mensajes | specs del formulario (sin «Importe calculado por el servidor») |
| Amortización | `amortization-late-fee-columns.spec.ts` |

Resultados en [TESTING](../../docs/TESTING.md#experiencia-de-cobro-2026-10-08).

## L. Pendientes

- Limpieza global de mensajes técnicos («servidor», «backend») en otras
  pantallas: tarea independiente. El flujo de cobro ya no muestra ninguno.
- Numeración consecutiva de préstamos: implementada aparte (DECISIONS,
  2026-10-08), sin relación con la experiencia de cobro.
- Decisiones de negocio: ninguna nueva.

## M. Validación final (2026-10-08)

Frontend 1195/1195 con la aserción protegida actualizada; specs de pagos y
préstamos 155/155; typechecks y build de producción PASS. Runner PostgreSQL
con todas las aserciones finales (recibo y evento contable incluidos): 725/726;
el único FAIL fue `postgres-weekly-late-fee-flow` (1162n frente a 1010n, la
mora semanal dependiente de la hora, conocida y sin relación con el cobro),
reejecutado después según TESTING. Backend 967 PASS/3 FAIL PDF paralelos, build
PASS. Sin cambios en la autoridad de la fecha, el registro, el recibo, Caja ni
Contabilidad.
