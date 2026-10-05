# Tabla de amortización

## Fuente de verdad

El módulo `loans` conserva términos y cuotas. `payments` conserva cobros,
asignaciones y reversos. La vista de amortización es un modelo de lectura: no
recalcula ni modifica cronogramas.

Endpoints:

- `GET /api/loans/:id/amortization`
- `GET /api/loans/:id/amortization.pdf`

Ambos requieren `loans.view`, resuelven el tenant desde la sesión, aplican RLS
y respetan la limitación de cartera asignada.

## Vistas

- `ORIGINAL`: usa el snapshot financiero más antiguo cuando existe. Si todavía
  no hay movimientos, coincide con las cuotas activas.
- `CURRENT`: presenta exclusivamente el cronograma activo después de ajustes
  autorizados.
- `EXECUTION`: añade pagos confirmados, componentes pagados, reversos, último
  pago y saldo por cuota.

Los abonos a capital no se presentan como cuotas regulares. Aparecen como
movimientos del préstamo y generan una entrada en el historial de versiones.
Las reestructuraciones y refinanciamientos enlazan el préstamo original y el
resultante sin sobrescribir términos.

## Componentes monetarios

PostgreSQL conserva importes en `numeric(14,2)`. La migración 031 agrega a cada
asignación de pago:

- capital;
- interés ordinario;
- mora;
- cargos;
- otros conceptos.

Una restricción garantiza que la suma de componentes sea igual al monto
asignado. Node.js convierte `numeric` a centavos antes de sumar y solo convierte
a `number` en el borde JSON.

La mora se devenga fuera de la cuota, con la política inmutable del producto
(`product_snapshot`), la fecha operativa del backend y la zona horaria de la
empresa. No se almacena: se deriva en `src/modules/loans/late-fee.ts` y todos
los caminos —cobro, previsualización, cuota exigible, ficha, banco de mora,
cobranza y análisis de cartera— salen de ese mismo motor (el análisis de
cartera lo replica en SQL término a término y una prueba PostgreSQL exige que
coincidan al centavo).

- Días de atraso: `fecha operativa − vencimiento`; el día del vencimiento no
  devenga; la gracia del producto se descuenta de los días.
- Modo `DAILY`: Σ (saldo de la cuota ese día × tasa anual) / base de días
  (`ACTUAL_365` o 360), en centavos enteros y redondeado **una sola vez** por
  cuota. Un pago entrado el día `p` deja de contar como saldo desde `p + 1`; el
  propio día `p` corre sobre el saldo anterior, que es la mora que ese cobro
  liquidó. Modo `FLAT`: porcentaje único sobre el saldo vencido.
- Pendiente por cuota = devengado − cobrado − condonado, nunca negativo. El
  préstamo suma cuotas ya redondeadas; nunca se redondea la suma.
- El cobro aplica, cuota a cuota de la más antigua a la más nueva: mora, luego
  interés, luego cargos, y el resto a capital. La mora cobrada queda en
  `payment_allocations.late_fee_amount` y **no** forma parte de `paid_amount`
  ni de `total_payable`: el saldo del préstamo es lo pagadero menos lo pagado al
  calendario (`loan-balance.sql.ts`), sin descontar la mora cobrada.

## Estados de presentación

Los códigos internos no cambian. La respuesta de lectura distingue:

- `PENDING`;
- `UPCOMING`;
- `DUE_TODAY`;
- `PAID`;
- `PARTIAL`;
- `OVERDUE`;
- `RESTRUCTURED`;
- `REVERSED`;
- `CANCELED`.

Una cuota vencida con pago parcial conserva `OVERDUE` como estado principal y
`isPartial=true`, evitando ocultar cualquiera de las dos condiciones.

## Compatibilidad histórica

La migración reconstruye los componentes históricos con la prioridad que ya
usaba el registro de pagos: interés, cargos incluidos en la cuota y capital.
Los pagos anulados permanecen visibles como movimientos, pero no se suman como
cobrados. El upgrade 032 corrige la reconstrucción inicial para garantizar que
una asignación anulada tampoco consuma interés o cargos al clasificar pagos
confirmados posteriores.

Cronogramas anteriores a la captura de snapshots no pueden reconstruirse con
datos inexistentes. En esos préstamos, la vista original se identifica
honestamente como coincidente con el cronograma vigente.


## Endurecimiento P0-1 (2026-10-04)

En EXECUTION, `paidAmount` y `remainingAmount` expresan pagos/saldo del
calendario; la mora cobrada va en `paidLateFee`, sin reducir la cuota.
Movimientos conservan el efectivo completo y sus componentes originales.
El cálculo diario usa el historial de abonos al calendario para conservar la
base de cada día. La mora causada histórica no cae por debajo de lo cobrado
más lo condonado cuando el saldo se cierra; la exigible permanece en cero.

El origen sustituido conserva su cuadro e historial, con fecha de corte
operativa del workout aplicado para el devengo presentado. Un cerrado no
anuncia mora exigible nueva. Los snapshots de ejecución se ordenan por la
aplicación real de nuevos cobros bajo el lock, no por inicio de transacción.

Recálculos de abono a capital o tasa trasladan cargos pendientes y mantienen
método del préstamo. No se agrega cálculo nuevo de liquidación por días.
Pruebas y límites: [LOAN_CORE_P0_AUDIT.md](LOAN_CORE_P0_AUDIT.md).
