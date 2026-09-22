# Auditoría financiera 018

## Defectos y causas raíz

1. **Estado de préstamo inconsistente.** PostgreSQL y la mayoría del código
   usan `CANCELED`, pero el filtro de préstamos aceptaba `CANCELLED`. El valor
   enviado por la API no existía en el enum `loan_status` y podía producir un
   error SQL.
2. **Pagos anulados incluidos en saldos.** Los listados de clientes,
   préstamos, dashboard y el alta de pagos sumaban `payments.amount` sin
   filtrar siempre `status = 'CONFIRMED'`. Al existir `VOIDED`, un pago anulado
   podía seguir reduciendo la deuda mostrada.
3. **Anulación incompleta.** El enum `payment_status` ya admitía `VOIDED`, pero
   no existían endpoint, permiso, motivo, autor, fecha ni un estado financiero
   previo que permitiera revertir cuotas o un cronograma recalculado de forma
   segura.
4. **Riesgo de concurrencia.** El saldo anterior se obtenía junto con el
   préstamo antes de establecer una secuencia inequívoca de bloqueo y suma.
   Dos cobros simultáneos podían decidir utilizando el mismo saldo. Ahora se
   bloquea primero la fila del préstamo y después se suman pagos confirmados
   dentro de la misma transacción.
5. **Punto flotante en distribución monetaria.** La asignación entre interés,
   capital y cuotas utilizaba `Number` y tolerancias (`epsilon`). Esto podía
   producir diferencias de un centavo. PostgreSQL ya utilizaba `numeric(14,2)`,
   pero Node convertía demasiado pronto a punto flotante.
6. **Fuente de fecha duplicada.** El backend calculaba vencimiento con la zona
   horaria empresarial, mientras Angular volvía a calcularlo con el reloj del
   dispositivo. Esto podía mostrar o bloquear una cuota distinta cerca de
   medianoche.
7. **Liquidación mediante capital mal clasificada.** Un abono por todo el
   capital podía cerrar correctamente el préstamo, pero quedar etiquetado como
   abono anticipado porque el saldo todavía contenía intereses futuros.

## Cambios mínimos implementados

- Se normalizó el único estado a `CANCELED`.
- Toda suma que modifica o presenta saldos financieros filtra exclusivamente
  pagos `CONFIRMED`.
- Los importes de distribución se procesan como centavos `bigint` en Node y
  como `numeric(14,2)` en PostgreSQL. La conversión a `number` ocurre solamente
  en el borde JSON. Las fórmulas de tasa continúan usando `number`, pero cada
  importe monetario generado se redondea a centavos antes de persistirse.
- La fecha operativa y `isOverdue` se calculan en PostgreSQL/Node con la zona
  horaria de la empresa. Angular solo presenta la decisión recibida.
- Cada pago nuevo guarda antes de mutar el préstamo un snapshot del préstamo y
  de todas sus cuotas.
- `POST /api/payments/:id/void` solo permite anular el último pago confirmado.
  Restaura el snapshot, conserva pago, asignaciones y recibo, marca el pago
  `VOIDED`, registra motivo/autor/fecha y escribe auditoría, todo en una misma
  transacción.
- Los pagos históricos anteriores a 018 permanecen visibles, pero no se
  revierten automáticamente si no tienen snapshot: se rechaza la operación en
  vez de reconstruir o inventar un estado anterior.
- La clave idempotente sigue protegida por índice único y bloqueo asesor por
  empresa. La fila del préstamo serializa decisiones concurrentes.

## Reglas financieras preservadas

- El pago de cuota se aplica desde la cuota pendiente más antigua, primero a
  interés y luego a capital.
- Un pago parcial deja la cuota en `PARTIAL`.
- Un pago regular puede cubrir varias cuotas, incluidas cuotas futuras.
- Un abono a capital no se distribuye como cuota y puede reducir plazo o monto.
- No se permite abono a capital si existe una cuota parcial o realmente
  vencida.
- Una cuota vence solo cuando
  `operationalDate > dueDate && outstandingAmount > 0`; el día de vencimiento
  todavía no está vencida.
- Cubrir todo el capital mediante abono se clasifica como `PAYOFF` y elimina
  intereses futuros conforme al comportamiento existente.

## Pruebas

- `npm test`: políticas de pago, centavos, pagos parciales, abonos, liquidación,
  fechas ISO, medianoche, año bisiesto, idempotencia, rollback y arquitectura.
- `npm run test:postgres`: integración con PostgreSQL real para concurrencia,
  duplicados, restauración de snapshots, rollback y RLS. Requiere acceso de
  Node al servidor PostgreSQL.
- `test_financial_integrity.sql`: comprobación PostgreSQL directa de enums,
  sumas `CONFIRMED`, idempotencia, zona horaria y aislamiento por tenant.

La migración requerida es
`algocredito_upgrade_018_financial_integrity_and_payment_voids.sql`.
