# Metas mensuales de cobro

## Alcance

El módulo `collection-goals` define objetivos mensuales por tenant y calcula
su progreso desde PostgreSQL. Angular presenta el resultado; no suma pagos,
componentes ni saldos.

Cada meta conserva:

- mes, moneda, métrica y objetivo;
- alcance y responsable;
- primer y último día exactos del mes calendario;
- corte inicial inmutable de cartera al crear la meta;
- responsable, destino, producto, ubicación y rango de mora del corte inicial;
- progreso diario y resultado final;
- creador, cambios, cancelación y cierre auditados.

Las metas financieras nunca mezclan monedas. Las metas de cantidad también
conservan la moneda para delimitar la cartera contractual considerada.

## Métricas

| Código | Fuente |
|---|---|
| `TOTAL_COLLECTED` | `payments.amount` confirmado |
| `PRINCIPAL_RECOVERED` | `payment_allocations.principal_amount` confirmado |
| `INTEREST_COLLECTED` | `payment_allocations.interest_amount` confirmado |
| `LATE_FEE_RECOVERED` | `payment_allocations.late_fee_amount` confirmado |
| `PAYMENT_COUNT` | pagos confirmados distintos |
| `LOANS_REGULARIZED` | préstamo vencido en el corte inicial que ya no tiene monto vencido |
| `CLIENTS_CONTACTED` | clientes distintos con gestión en la fecha operativa |
| `PROMISES_KEPT` | promesas resueltas como cumplidas en el período |
| `OVERDUE_PORTFOLIO_RECOVERED` | reducción no negativa del monto vencido del corte |
| `AGING_BALANCE_REDUCTION` | reducción del capital en los rangos seleccionados |

Los pagos anulados no cuentan. Un reverso posterior a un cierre se muestra
como ajuste y no reescribe el resultado final. El detalle y los agregados
usan pagos distintos, por lo que una relación con varias cuotas no duplica
el cobro.

## Cálculo retroactivo, corte y reasignaciones

Crear una meta materializa la cartera existente para conservar saldo,
antigüedad, responsable y criterios del corte inicial. Ese corte no limita
una meta de toda la organización: el resultado incluye todos los pagos
confirmados del tenant, moneda y período, incluso si el préstamo ya fue pagado
o no estaba abierto al crear la meta.

La pertenencia temporal se decide exclusivamente con:

```text
goal.starts_on <= payment.operational_date <= goal.ends_on
```

No se compara `payment.created_at` con `goal.created_at`. Por ello una meta
creada el día 30 incluye los cobros válidos de los días 1 al 29.

La atribución aplica este orden:

1. usuario indicado explícitamente como quien recibió el cobro;
2. responsable histórico de cartera vigente en la fecha operativa del pago;
3. usuario registrador únicamente cuando la operación confirma que también
   recibió el dinero;
4. `Sin asignar` si no existe evidencia suficiente.

El modelo separa `collected_by`, `recorded_by` y `responsible_user_id`. La
reasignación actual de un préstamo no traslada un cobro histórico. Prestaflow
no posee todavía sesiones de caja; cuando existan podrán agregarse como una
fuente opcional anterior al responsable histórico.

Omitir `collectorIsRecorder` no equivale a confirmarlo: el backend usa
`false` por defecto. Si tampoco llega un cobrador explícito, solo atribuye el
cobro cuando existe un responsable histórico verificable; de lo contrario lo
conserva como `Sin asignar`.

Alcances soportados:

- organización;
- una o varias sucursales;
- equipo;
- cobrador o usuario;
- segmento guardado;
- producto;
- provincia, municipio o sector.

El alcance `BRANCH` utiliza `collection_goal_branch_scopes`, valida sucursales
activas del mismo tenant y atribuye cobros por la sucursal histórica donde se
recibieron. El corte inicial conserva también sucursal de origen y
administradora del préstamo; una transferencia posterior no reescribe el
resultado histórico.

## Fechas, cierre y registros tardíos

- La fecha operativa procede del backend y de la zona horaria del tenant.
- Cada meta abarca el mes calendario completo; las fechas parciales son
  rechazadas por Node.js y por el constraint PostgreSQL de la migración `038`.
- Un pago cuenta por `operational_date`, no por la hora del navegador.
- Antes del cierre, un pago registrado tarde pero con fecha operativa dentro
  del período forma parte del resultado.
- Al cerrar, se guarda un corte técnico UTC. Un pago añadido después con fecha
  operativa antigua queda en `latePostedAmount`.
- Un reverso posterior queda en `postCloseReversedAmount` y sus componentes.
- Un pago creado durante el mes con fecha operativa fuera del período queda en
  `outsidePeriodAmount`.
- El cierre de métricas de saldo necesita el snapshot de antigüedad del último
  día efectivo. Si falta, el backend rechaza el cierre para no inventar un
  saldo histórico.

## Fórmulas de progreso

- `porcentaje = resultado / objetivo × 100`.
- `restante = max(objetivo - resultado, 0)`.
- Los días transcurridos incluyen el día operativo actual cuando pertenece al
  período.
- Los días restantes son los días posteriores al día operativo hasta el
  cierre; el día actual no se vuelve a contar.
- `promedio alcanzado = resultado / días transcurridos`.
- `promedio requerido = restante / días restantes`.
- `proyección = promedio alcanzado × días totales del mes`.

Todas usan la fecha operativa del backend. Si el objetivo ya se superó,
restante y promedio requerido son cero; el porcentaje puede superar 100 %.
Después del período, días restantes y promedio requerido son cero.

## Detalle auditable y filtros

El detalle abre inicialmente el período completo de la meta. Angular mantiene
dos estados distintos: controles que el usuario está preparando y filtros ya
aplicados. Solo `Aplicar filtros`, Enter en el formulario, limpiar o cambiar
de página ejecutan una consulta. Los parámetros opcionales vacíos se omiten
en Angular y se normalizan defensivamente en Node.js.

El filtro visible `Estado del pago` se aplica exclusivamente a
`payments.status`. La consulta lo expone como `payment_status` y el CTE de la
meta selecciona únicamente las columnas necesarias, sin propagar un `status`
genérico. Esto evita que PostgreSQL resuelva esa referencia contra más de una
fuente. Fechas invertidas, UUID, estados, canales, tipos de pago y
límites inválidos devuelven HTTP 400; una consulta válida sin coincidencias
devuelve HTTP 200 con una lista vacía.

El valor matemático del porcentaje nunca se recorta. Angular limita únicamente
el ancho visual de la barra a 100 %, conserva el texto real y muestra el monto
excedido cuando el resultado supera el objetivo.

## Estados y permisos

- `DRAFT`: editable, con vista previa retroactiva y corte inicial regenerable.
- `ACTIVE`: configuración y corte inicial inmutables; progreso recalculable.
- `CLOSED`: resultado final inmutable.
- `CANCELED`: conserva el último progreso y la razón.

`collection-goals.view` permite consultar únicamente metas autorizadas.
`collection-goals.manage` permite crear, modificar, activar, cerrar y cancelar;
es un permiso que solo el owner puede conceder. El cobrador predeterminado
recibe solo consulta y su middleware de cartera asignada limita lo visible.

## Persistencia

La migración `035` crea:

- `collection_goals`;
- `collection_goal_portfolio_snapshots`;
- `collection_goal_progress_snapshots`.

Las tres tablas tienen RLS habilitado y forzado. Los snapshots de cartera y
progreso poseen restricciones únicas tenant-scoped. El worker actualiza cortes
activos cada hora; el cierre se ejecuta explícitamente y de forma
transaccional.

La migración `037` separa registrador, cobrador y responsable histórico y
clasifica datos heredados sin inventar responsables. La `038` exige meses
calendario completos y mantiene compatibilidad controlada con importaciones
anteriores. La regularización manual requiere permiso, motivo y auditoría.

Prestaflow solo soporta actualmente reversión total de un pago. Una reversión
parcial deberá implementarse primero como operación compensatoria con importe
propio en el dominio de pagos; el módulo de metas no simula esa capacidad.

## Incentivos futuros

Este módulo no paga comisiones ni incentivos. Expone datos auditables para un
motor futuro: cumplimiento, responsable histórico, cartera inicial,
regularización, promesas, componentes cobrados, reversos y ajustes tardíos.
Ese motor deberá definir su propia aprobación y liquidación sin modificar
pagos ni resultados cerrados.

## Verificación

```bash
cd outputs/algocredito-database

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_035_monthly_collection_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_037_collection_goal_attribution.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_037_collection_goal_attribution.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_038_strict_monthly_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f test_collection_goals.sql
```
