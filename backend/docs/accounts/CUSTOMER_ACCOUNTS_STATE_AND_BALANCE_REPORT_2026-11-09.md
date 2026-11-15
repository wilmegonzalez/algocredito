# Cuentas de ahorro: estado vigente y reporte de saldos —2026-11-09

Continuación del desarrollo funcional sin repetir lo ya validado. Producto 1.5.2, schema 186 sin cambios. Sin
migración, sin cambios del Financial Core, de Billing/AlgoBack ni de AlgoCrédito Admin. Solo trabajo local; sin commit.

## 1. Inventario y clasificación

Fuente: este directorio de contratos por fase, `PROJECT_STATE`, código de `backend/src/modules/accounts` (142 rutas)
y la interfaz `frontend/src/app/features/accounts`. «Completa» significa GO técnico local ya certificado en su fase;
no se repitieron esas pruebas salvo como regresión.

| Capacidad | Estado | Evidencia / contrato |
| --- | --- | --- |
| Apertura con aprobación independiente, número AHO al activar, cupo comercial | Completa | 160, 3B, capacidad comercial |
| Administración: suspender, reactivar, restringir, retenciones | Completa | 160, 162 |
| Cierre | **Completa con brecha de UX, corregida aquí** | La base exige saldo 0.00, sin retenciones ni intereses pendientes (162/173); la ficha no explicaba cómo llegar a 0.00 |
| Depósitos y retiros en efectivo, aprobaciones, reversos compensatorios | Completa | 163, 164, 2C.1 (165–167) |
| Transferencias internas en la misma sucursal y su reverso | Completa | 169 |
| Intereses: condiciones con aprobación, devengo, acreditación, liquidación anticipada, reversos | Completa | 173, 3A-01 |
| Caja, CJ/EG, comprobantes MOV, contabilidad del pasivo | Completa | 158, 163, 164 |
| Subledger de doble partida, saldos derivados, historial, estados de cuenta EDC | Completa | 162, 168 |
| Pagos de préstamos desde cuentas; débitos automáticos, alertas y bandeja de excepciones | Completa | 170, 171, 172, excepciones |
| Conciliación subledger↔pasivo y de intereses | Completa | 2C.1, 173 |
| Elegibilidad y restricciones (declaración OWNER, plataforma, suspensión) | Completa | 174/175, 180, 181 |
| Auditoría, permisos, RLS, cartera asignada | Completa | 161, R-08 |
| **Reporte de cartera de cuentas** (saldos totales, exportación) | **Faltaba; implementado aquí** | §2 |
| Inactividad (`dormancy_days`) | **Implementada aquí tras la decisión del propietario** (antes: se guardaba sin efecto) | §6 |
| Cierre con saldo en una sola operación | **Implementado (§9, migración 187)** | GO técnico local |
| Reporte agregado de movimientos de todas las cuentas por período | No existe (sí por cuenta y estados EDC) | Propuesta (§4) |

## 2. Implementado en este corte

**Reporte de saldos de cuentas.** Dos lecturas del mismo conjunto filtrado que el listado (`/cuentas`):

- `GET /accounts/summary` (`accounts.view`): por moneda, cantidad de cuentas, cuentas activas, saldo contable y
  retenido. Salen de las funciones canónicas `customer_account_ledger_balance_162` y
  `customer_account_held_balance_162`, las mismas de cada fila. Nunca suma monedas distintas. El disponible no se suma:
  descuenta el mínimo de cada producto y solo tiene sentido por cuenta.
- `GET /accounts/export` (`accounts.view` y `reports.export`): CSV completo, no la página. Número, titular, producto,
  sucursal, estado y restricción en palabras, moneda, saldo contable, retenido, disponible (solo en cuentas abiertas)
  y fechas de activación y cierre. Más de 5 000 cuentas responde 422 `ACCOUNTS_EXPORT_TOO_LARGE`, sin recortar en
  silencio. Usa `toCsv` (neutraliza fórmulas, cifras como cifras).
- Titular solo con `clients.view` (política 12.1 de reportes con clientes identificables). Sin ese permiso la columna
  sale vacía y el archivo conserva su forma. No incluye documentos de identidad.
- La entrega se audita con `REPORT_EXPORTED` (`report: ACCOUNT_BALANCES`, filas, si llevó nombres) en la misma
  transacción; si la bitácora falla no hay archivo.
- Filtros, cartera asignada y búsqueda se comparten con el listado mediante `accountListCondition`, para que listado,
  totales y archivo hablen siempre del mismo conjunto; empresa y sucursal las limita además RLS.

Interfaz: tarjetas de totales por moneda bajo los filtros de `/cuentas` (no se repiten al paginar) y botón «Exportar
CSV» solo con `reports.export`. La lectura de errores de un archivo pasa a `shared/utils/blob-error.ts`, compartida con
la supervisión de funciones.

**Aviso de cierre.** Con una cuenta abierta con saldo, quien puede gestionarla ve cómo dejarla en 0.00 (liquidar
intereses, liberar retenciones, retirar) y que el cierre no devuelve fondos por sí mismo. Sin cambios de reglas.

Archivos: `accounts.rules.ts`, `accounts.service.ts`, `accounts.controller.ts`, `accounts.routes.ts`;
`accounts-api.service.ts`, `accounts.models.ts`, `pages/accounts.page.{ts,html,scss}`,
`pages/account-detail.page.html`, `shared/utils/blob-error.ts`, `security/pages/sod-supervision.page.ts`.

## 3. Pruebas

- PostgreSQL, rol runtime real sin BYPASSRLS (`security-sweep-local`, `postgres-customer-accounts-report.test.ts`):
  10/10. Totales iguales a las funciones canónicas; filtros iguales en totales, listado y archivo; paginación
  rechazada; CSV completo con etiquetas; sin nombres sin `clients.view`; 403 sin `reports.export` o sin
  `accounts.view`; cartera asignada; otra empresa aislada; bitácora fallida sin archivo (disparador solo de la base
  desechable); consultar no escribe en cuentas, movimientos ni retenciones. Saldos creados con `postMovement` real y
  tipos `TEST_*` sin contabilidad, como la suite del subledger. Función nueva: el RED previo es la ausencia de rutas.
- Unitarias backend: inventario de rutas 142 con las dos nuevas solo GET y sus permisos; matriz RBAC derivada del
  router (sin permisos, 403); arquitectura.
- Frontend: totales, sin repetir al paginar, exportación con el mismo filtro, botón solo con `reports.export`, 422
  explicado; aviso de cierre con y sin saldo y sin facultad.
- E2E con compilación de producción, API real y semilla integral 2H (`playwright.accounts-report.config.ts`):
  Chromium 2/2 y WebKit 2/2, escritorio 1440 y teléfono 390, sin desborde; la suma del CSV coincide al centavo con el
  total mostrado.
- Regresión: PostgreSQL completo 1598 PASS / 0 FAIL / 1 SKIP (la omitida es la prueba opcional de volumen de la
  supervisión SoD), P0 y Financial E2E incluidos; backend 1172 PASS / 0 FAIL / 241 SKIP (raíces PostgreSQL ejecutadas
  aparte y la revisión Dart), build y arquitectura 5/5; frontend `verify:full` 1747/1747 y build.

No probado: el tope de 5 000 filas con volumen real (solo la rama de error en la interfaz).

## 4. Pendiente de decisión o autorización (no implementado)

Cada uno cambia reglas de negocio, el Financial Core o contratos protegidos:

1. ~~**Comisiones**~~: mantenimiento mensual decidido e implementado (§10). Siguen fuera: comisiones por operación,
   cargos por inactividad, impuestos sobre comisiones y cobro con deuda.
2. **Transferencias entre sucursales**: necesitan cuentas interoficinas para que cada sucursal cuadre (D-018).
3. ~~**Inactividad**~~: decidida e implementada (§6). Quedan fuera, por decisión: bloquear débitos, frenar intereses,
   cobrar cargos, avisar por correo al titular y el traslado regulatorio de saldos abandonados.
4. ~~**Cierre con saldo en una operación**~~: decidido e implementado (§9).
5. **Débitos automáticos**: reintento manual, asignación a otra persona y cola de recuperación (migración y Financial
   Core, ya documentado en excepciones).
6. **Retenciones fiscales sobre intereses**: no hay motor fiscal; productos con retención exigible no se remuneran.
7. ~~**Depósitos no en efectivo**~~: decididos e implementados (migración 189) en
   [CUSTOMER_ACCOUNTS_NON_CASH_DEPOSITS_DESIGN](CUSTOMER_ACCOUNTS_NON_CASH_DEPOSITS_DESIGN.md). Siguen fuera: importación de
   extractos, imágenes del cheque, bancos de otra sucursal y depósitos no identificados.
8. **Condiciones de interés retroactivas** (3A): requieren un proceso formal.
9. **Otros tipos de producto, cuentas mancomunadas y otras monedas** (hoy solo DOP).
10. ~~**Reporte agregado de movimientos por período**~~: decidido e implementado (§8).

Operativos fuera de alcance: llave comercial de AlgoBack, autorización regulatoria real y validación productiva.

## 5. Dictamen

**GO técnico local** del reporte de saldos, del aviso de cierre, de la inactividad (§6), de la versión nueva de
producto (§7), del reporte de movimientos (§8) y del cierre con saldo en un paso (§9). **NO-GO productivo**, por los
mismos pendientes operativos de Cuentas. Solo §9 añade migración (187, local); sin versión de producto, commit, push ni
deploy.

## 6. Inactividad de cuentas (decisión del propietario, 2026-11-09)

**Decisión:** marcar y avisar, sin bloquear. Cuenta como actividad solo lo que hace el titular. Sale sola con la
próxima operación del titular. Avisos al personal 30 días antes y al quedar inactiva; sin correo al titular.

**Regla** (`backend/src/modules/accounts/account-dormancy.ts`, una sola definición para Cuentas y Notificaciones):

- Aplica a cuentas `ACTIVE` cuya versión de producto (la de la apertura, como los demás límites) tiene
  `dormancy_days` (30–3650). Sin ese dato, o en cuentas pendientes, suspendidas, rechazadas o cerradas: «sin seguimiento».
- Última actividad del titular = el más reciente entre la activación y los movimientos `CASH_DEPOSIT`,
  `CASH_WITHDRAWAL`, `TRANSFER_IN`, `TRANSFER_OUT`, `LOAN_PAYMENT` y `LOAN_PRINCIPAL_PAYMENT`, en fecha operativa de la
  empresa. No cuentan `INTEREST_CREDIT`, los cobros de débito automático (`customer_account_loan_payments.origin =
  'AUTO_DEBIT'`) ni las correcciones (`reversal_of`).
- Inactiva desde = última actividad + días. «Próxima a inactividad» los 30 días anteriores.
- Se calcula al leer, sin columna ni migración: la autoridad sigue siendo el subledger inmutable. La salida de la
  inactividad no se registra aparte: la operación que la produce ya queda auditada por su flujo.

**Qué cambia:**

- Listado, ficha, totales y CSV: estado, última actividad y fecha de inactividad; filtro «Inactividad» compartido por
  los tres (`activity=DORMANT|APPROACHING|ACTIVE|NOT_APPLICABLE`); totales con `dormantAccounts`; CSV con «Última
  actividad del titular» e «Inactividad». Ninguna capacidad ni operación cambia.
- Formulario de producto nuevo: «Días para considerarla inactiva». Productos existentes: con una versión nueva (§7),
  que solo afecta a las cuentas que se pidan con ella.
- Avisos: el planificador de notificaciones encola una alerta operativa (`OPERATIONAL_ALERT`, destinatarios
  configurables) con recurso `customer_account`, sin nombre del titular ni saldos. Clave `account-dormancy-soon:` o
  `account-dormant:` con la fecha de inactividad: un aviso por umbral. Al entregar se revalida; si el titular operó,
  se cierra sin entregar. Destinatarios con `accounts.view`, sucursal de la cuenta y cartera del titular. La retención
  protege estas claves como las de los demás recordatorios. Cota inferior: la búsqueda hacia atrás del planificador.

**Pruebas** (`postgres-customer-accounts-dormancy.test.ts`, rol runtime real): 7/7. Historia con fechas pasadas
escrita por el superusuario del clúster desechable con `session_replication_role = replica` (como la prueba de volumen
SoD); todo lo probado corre como runtime. Estados exactos con intereses, débito automático y corrección que no cuentan
y pago manual y transferencia recibida que sí; filtro en listado, totales y CSV; otra empresa aislada; planificador sin
duplicados; reactivación y aviso pendiente no entregado; bandeja sin `accounts.view` oculta y cartera asignada al
abrir; la cuenta inactiva conserva todas sus capacidades. Sin `SECURITY_SWEEP_ADMIN_URL` (por ejemplo en
`postgres-complete`) se omite. Unitarias: inventario de consultas programadas acotadas (ahora cuatro). Frontend:
formulario, marca, filtro, totales y aviso de la ficha. E2E Chromium y WebKit 3/3 (1440, 768, 390): filtro en el
servidor, totales vacíos, producto con 365 días creado desde el formulario y su regla en la ficha.

**Regresión:** PostgreSQL completo 1598 PASS / 0 FAIL / 2 SKIP (las dos que requieren el superusuario desechable:
esta suite y el volumen SoD), P0 y Financial E2E incluidos; backend 1172 PASS / 0 FAIL, build y arquitectura 5/5;
frontend `verify:full` 1750/1750.

**Límites:** con 30 días de plazo la cuenta queda «próxima» desde su última operación (el aviso previo es fijo en 30
días). Sin aviso por correo al titular. La marca no se guarda: un cambio de días en una versión nueva no altera las
cuentas abiertas antes.

## 7. Versión nueva de producto (2026-11-10)

El API publicaba versiones desde la fase 1 (`POST /accounts/products/:id/versions`, `accounts.products.manage`), pero la
interfaz solo creaba productos. Además, el formulario no mostraba saldo mínimo, monto mínimo de apertura, topes de
retiro ni el umbral de doble control: un producto creado desde la pantalla los dejaba vacíos.

**Qué cambia:**

- Cada tarjeta de producto ofrece «Nueva versión» (con permiso de productos, habilitación comercial y tipo
  configurable). El diálogo parte de la versión vigente con **todas** sus condiciones, sin tipo ni código (no cambian),
  y pide el motivo en blanco. Dice que las cuentas abiertas y las solicitudes pendientes conservan la versión con la
  que se pidieron (la versión se fija al solicitar: `customer_accounts.product_version_id`), muestra el historial con
  autor y motivo y no permite publicar si nada cambió. Cerrar con cambios pide confirmación.
- El formulario (nuevo y versión) añade «Monto mínimo de apertura» (referencia, no se exige al activar), «Saldo
  mínimo», «Doble control desde» (depósitos y retiros), «Máximo por retiro» y «Máximo diario de retiros», agrupados
  en Requisitos, Saldos y retiros, y Transferencias y préstamos. La tarjeta muestra los que tienen valor.
- Concurrencia: la pantalla envía `expectedVersion` (la versión de la que partió). Si otra persona publicó antes, el
  servidor responde 409 `ACCOUNT_PRODUCT_VERSION_STALE` sin escribir, bajo el bloqueo `FOR UPDATE` del producto que ya
  existía; la pantalla bloquea el envío y ofrece «Partir de la versión vigente». Sin `expectedVersion` el API se
  comporta como antes (integraciones existentes). La auditoría añade `previousVersion`; el detalle del producto, el
  nombre del autor de cada versión.

Sin migración, schema, cambios de saldos, reglas de captación ni Financial Core: las reglas de cada versión se aplicaban
ya por cuenta (retiros, depósitos, saldo mínimo de 162 e inactividad leen la versión de la cuenta).

**Pruebas** (`postgres-customer-accounts-product-versions.test.ts`, HTTP real y rol runtime): 7/7. Permiso, otra
empresa, `expectedVersion` inválido, campo desconocido, motivo corto y captación sin aprobación no escriben; v2 con
motivo, autor y auditoría; 409 sobre versión superada sin escritura y compatibilidad sin `expectedVersion`; dos
publicaciones simultáneas desde la misma versión: una 201 y otra 409; cuenta abierta y solicitud pendiente (aprobada
después de publicar) conservan saldo mínimo, disponible e inactividad de v1, y la cuenta nueva usa los de la vigente,
también en `customer_account_minimum_balance_162`. RED: sin la comprobación de versión fallan 4 (versión superada,
concurrencia y, por arrastre, conservación). Frontend: 5 unitarias (parte de la vigente y conserva lo no visible, sin
cambios no publica, 409 y recarga, confirmación al cerrar, sin permiso no se ofrece, límites como texto exacto). E2E
Chromium y WebKit 3/3 (1440, 768, 390): versión 2 publicada desde el diálogo con `expectedVersion: 1` y la tarjeta
actualizada.

**Regresión:** PostgreSQL completo 1605 PASS / 0 FAIL / 2 SKIP (las mismas dos que requieren el superusuario desechable), P0 y Financial E2E incluidos; backend 1172 PASS / 0 FAIL, build y arquitectura 5/5; frontend `verify:full` 1755/1755.

**Límites:** no se puede «volver» a una versión anterior salvo publicando otra con sus valores; las condiciones de
intereses siguen en su propio flujo con aprobación; cambiar el tipo o el código de un producto no es posible (identidad
inmutable desde 160).

## 8. Reporte de movimientos por período (2026-11-10)

Decisión del propietario: resumen y detalle; los reversos como evento propio.

**Qué hace:** pestaña «Movimientos» en `/cuentas` (`accounts.view`). Para un período de hasta 366 días que no termine
después de hoy (fecha de la empresa), y opcionalmente un producto:

- `GET /accounts/movements/summary`: por moneda, saldo contable de las cuentas del alcance al inicio y al final
  (funciones canónicas de 162), entradas, salidas, neto, cantidad de movimientos y de cuentas; y por tipo de
  movimiento (depósito, retiro, transferencias, pago de préstamo, débito automático, abono a capital, intereses y sus
  reversos), con cantidad, entradas, salidas y neto. Saldo inicial + neto = saldo final. Cuentas: activadas hasta el
  final del período y no cerradas antes de su inicio.
- `GET /accounts/movements/export` (`reports.export`): CSV con cada movimiento (fecha, registro, cuenta, titular solo
  con `clients.view`, producto, sucursal, concepto, entrada, salida, moneda, saldo posterior de esa cuenta, comprobante
  MOV, operación de caja, contraparte enmascarada, préstamo, y para un reverso el comprobante y la fecha que corrige).
  Completo o 422 `ACCOUNT_MOVEMENTS_EXPORT_TOO_LARGE` por encima de 10 000 movimientos; auditado en la misma
  transacción (`REPORT_EXPORTED`, `ACCOUNT_MOVEMENTS`). La nota libre del operador nunca sale.

**Reversos:** cada movimiento cuenta en su fecha operativa y un reverso es su propio movimiento en la fecha en que se
hizo, marcado «Corrección». Un reverso de este mes no cambia el mes en que se hizo el original. Mismo criterio que el
reporte de movimientos de Caja (REP-06). Tipo y concepto se clasifican con las reglas del estado de cuenta
(`movementKind`, `movementConcept`), sin otra clasificación.

**Alcance:** empresa por RLS; sucursal por la RLS de `customer_accounts` (el JOIN deja fuera las cuentas que no se
ven); cartera asignada con la misma condición del listado. Solo lectura: sin migración, schema, Financial Core,
Billing ni Admin. Rendimiento: el índice existente del subledger empieza por empresa y cuenta; con volúmenes muy
grandes un índice por fecha sería una migración aparte.

**Defecto corregido de paso:** en `/cuentas`, cambiar de filtro rápido podía dejar que la respuesta del filtro anterior
(listado o totales) llegara después y pisara la nueva; lo reprodujo el E2E en WebKit. Ahora una consulta nueva cancela
la anterior. Unitaria RED (sin cancelar falla) → GREEN.

**Pruebas** (`postgres-customer-accounts-movements-report.test.ts`, HTTP real y rol runtime): 5/5. Movimientos de hoy
con el motor real del subledger; período al revés, futuro, de más de 366 días, sin `to` o con un filtro desconocido;
permisos de consulta y de archivo; otra empresa aislada. Con historia de fechas pasadas (superusuario desechable, como
inactividad): totales y grupos exactos, el mes anterior conserva su depósito aunque su reverso caiga después, saldo
final de un período = saldo inicial del siguiente, filtro de producto, cartera asignada, CSV con saldo posterior por
cuenta, corrección enlazada, préstamo, titular solo con `clients.view`, nota excluida, bitácora; y 10 001 movimientos:
422 sin archivo ni bitácora. Sin `SECURITY_SWEEP_ADMIN_URL` esas dos partes se omiten. Frontend: 5 unitarias del
componente (fecha operativa, filtros en el servidor, consulta anterior descartada, vacío, error, exportación y 422) y 1
del listado. E2E Chromium y WebKit 3/3 (1440, 768, 390) sobre la semilla 2H: inicial + neto = final, saldo final igual
al saldo contable del listado, CSV con el mismo neto y período al revés explicado.

**Regresión:** PostgreSQL completo 1608 PASS / 0 FAIL / 4 SKIP (las dos de siempre y las dos partes de este reporte que requieren el superusuario desechable, ejecutadas aparte 5/5), P0 y Financial E2E incluidos; backend 1172 PASS / 0 FAIL, build y arquitectura 5/5; frontend `verify:full`
1761/1761.

**Límites:** sin saldo por día ni gráfico; una moneda por bloque (sin conversión); el archivo no se pagina (tope).

### 8.1 Reporte consolidado: detalle paginado y más filtros (2026-11-10)

**Reutilizado sin repetir:** el resumen, el archivo, el alcance (RLS de empresa y sucursal, cartera asignada), la
clasificación del estado de cuenta (`movementKind`, `movementConcept`, `referencesOf`), el saldo canónico de 162, el
formateador CSV que neutraliza fórmulas y la bitácora `REPORT_EXPORTED`. Sin migración, permiso ni regla financiera nueva.

**Añadido:**
- `GET /accounts/movements/detail` (`accounts.view`): cada movimiento paginado en PostgreSQL (25 por página, hasta 100),
  con la misma consulta que el archivo: fecha operativa y de registro, cuenta (enlace a la ficha), titular solo con
  `clients.view`, producto, sucursal, concepto, entrada o salida, saldo posterior de la cuenta, comprobante MOV, CJ/EG,
  contraparte enmascarada y préstamo. Solo lectura: no audita ni escribe.
- Filtros de cuenta, para el resumen, el detalle y el archivo: producto, sucursal (fuera del alcance, 403
  `BRANCH_ACCESS_DENIED`), número de cuenta exacto (sin distinguir mayúsculas) y moneda.
- Filtros de movimiento, solo para el detalle y el archivo: tipo del subledger y estado. Así el resumen sigue cumpliendo
  saldo inicial + neto = saldo final (mismo criterio que el estado de cuenta). El resumen los rechaza (400).
- Estado: **Original**, **Revertido** (original con su reverso ya registrado, que se muestra con su comprobante y fecha)
  o **Corrección** (el reverso, con el comprobante y la fecha que corrige). Un original revertido sigue contando en su
  fecha y su reverso en la suya; nada se cuenta dos veces.
- Comisiones (188) y sus devoluciones con tipo propio («Comisión de mantenimiento», «Devolución de comisión») en el
  resumen, el detalle y el archivo, también en el estado de cuenta; antes salían como «Comisión cobrada» y
  «Compensación».
- Entregas de un cierre (187): el retiro o la transferencia que vació la cuenta se marca «· cierre de cuenta», enlazado
  por el cierre completado, no por texto.
- Archivo: cuatro columnas nuevas al final (Estado, Revertido por, Revertido el, Cierre de cuenta), sin mover las
  anteriores; mismo tope de 10 000 con 422 y la bitácora guarda todos los filtros.
- Pantalla: filtros de sucursal (si hay más de una) y moneda (si los productos tienen más de una), cuenta, y bajo el
  resumen el detalle con tipo, estado y paginación; una página tardía no pisa la vigente.

**Saldo posterior con filtros:** se calcula sobre todos los movimientos de la cuenta en el período y después se aplican
tipo y estado: filtrar no cambia el saldo de una fila.

**Pruebas.** `postgres-customer-accounts-movements-report.test.ts` con rol runtime: 7/7. Nuevas: detalle paginado,
filtros de cuenta, moneda, producto, sucursal propia y ajena (403), validación (400), titular sin `clients.view`, otra
empresa, CSV con un nombre que empieza con `=` neutralizado, y huella de movimientos, cuentas, asientos, Caja y bitácora
idéntica antes y después de consultar (exportar solo añade su bitácora); en la historia, estados Revertido y Corrección
con sus enlaces, filtro por tipo con el saldo intacto, archivo filtrado y auditado, resumen que rechaza tipo y estado, y
cartera asignada; comisiones y devolución con tipos propios y saldo posterior. `postgres-customer-accounts-closing.test.ts`
12/12: las entregas en efectivo y por transferencia de un cierre salen marcadas; la transferencia recibida no.
Frontend: 3 unitarias nuevas del componente (8 en total). E2E Chromium y WebKit 3/3 (1440, 768, 390): el detalle cuenta
lo mismo que el archivo, el filtro de cuenta va al resumen y al detalle, el de tipo solo al detalle y el archivo
filtrado trae exactamente esas filas. PostgreSQL completo 1624 PASS / 0 FAIL / 7 SKIP (las siete requieren el superusuario desechable; las del reporte corrieron 7/7 en su arnés), P0 y Financial E2E incluidos; backend 1172 PASS / 0 FAIL, build y arquitectura 5/5; frontend `verify:full` 1779/1779.

**Riesgos y límites:** el saldo posterior obliga a leer todos los movimientos del período de las cuentas filtradas
antes de paginar; con el índice actual (empresa, cuenta) es razonable para el tope de 366 días, y un índice por fecha
sería una migración aparte. El filtro de cuenta es por número exacto (no busca por titular). «Estado» se interpreta como
estado de corrección del movimiento; el estado de la cuenta (activa, cerrada) no se filtra aquí: está en el listado.

## 9. Cierre con saldo en un paso (2026-11-10, migración 187)

**Decisión del propietario.** Se permite llegar a 0.00 al cerrar aunque el producto exija saldo mínimo (autorización
expresa sobre la guarda protegida, con migración nueva solo local); el saldo se entrega en efectivo o por transferencia
a otra cuenta del mismo titular; si alcanza el umbral de doble control, otra persona aprueba la entrega antes.

**Defecto previo.** Una cuenta cuyo producto exige saldo mínimo no se podía cerrar nunca: la guarda 162 rechaza todo
débito que deje el saldo por debajo del mínimo y el cierre exige 0.00.

**Flujo.** `POST /accounts/:id/closings` (permiso `accounts.manage` más el de retirar o transferir):
1. Liquida los intereses pendientes hasta ayer con la liquidación anticipada de 173, en su propia transacción y con
   clave derivada del cierre (un reintento no liquida dos veces; si lo siguiente falla, el interés acreditado es del
   titular).
2. En una transacción: comprueba que el saldo es el revisado (`expectedAmount`, si no 409 sin escribir), que no hay
   retenciones ni reservas, abre el cierre (`PROCESSING`), entrega todo el saldo con el retiro o la transferencia de
   siempre (titular presente, límites, Caja, EG, contabilidad, MOV, auditoría) y cierra la cuenta.
3. Con doble control, la entrega es la solicitud de siempre con su reserva por todo el saldo; el cierre queda `PENDING`.
   Otra persona la aprueba en su bandeja. Después «Entregar y cerrar» (el cajero, distinto de quien aprobó) o, para la
   transferencia, que ya se ejecutó al aprobarse, «Cerrar cuenta» (`POST /accounts/closings/:id/complete`). Si la
   solicitud se rechaza, se cancela o vence, el cierre se cancela (`.../cancel`) o se reemplaza al pedir otro. Si alguien
   entrega por la bandeja y cierra por la vía ordinaria, el cierre pendiente queda completado.
   Saldo en cero: solo cierra (`NONE`). Cuenta suspendida o con restricción de débitos: hay que reactivarla antes.

**Migración 187.** Tabla `customer_account_closings` (RLS de empresa y sucursal, sin DELETE para la aplicación, un cierre
abierto por cuenta, transiciones guardadas). `customer_account_minimum_balance_162` devuelve 0 solo mientras el cierre
de la cuenta está `PROCESSING` (nunca llega al COMMIT) o `PENDING` con su reserva vigente. Al COMMIT, un cierre
`COMPLETED` exige la cuenta `CLOSED` y uno `PENDING` exige que su reserva cubra exactamente todo el saldo, sin otras.
La guarda del subledger (169) no se modifica.

**Reutilización.** Sin cambiar su comportamiento se separaron en funciones exportadas el retiro directo
(`withdrawDirect`), la entrega de un retiro aprobado (`deliverApproved`), la transferencia directa
(`transferDirect`) y la liquidación de intereses (`settleInterestInTransaction`); las suites de retiros,
transferencias e intereses siguen verdes en PostgreSQL completo.

**Pruebas.** `postgres-customer-accounts-closing.test.ts` con rol runtime: 12/12 (mínimo, replay y conflicto de clave,
saldo cambiado/retención/sin permiso sin escritura, cuenta en cero y otra empresa, transferencia al mismo titular y a
otro, doble control en efectivo y en transferencia, solicitud rechazada con el mínimo de vuelta, cierre ordinario tras
la bandeja, guardas al COMMIT, dos cierres simultáneos con una sola entrega). `upgrade-186-187-customer-account-closings.test.sh`:
284 tablas anteriores idénticas, repetición, preflight, privilegios, RLS y restauración. Baselines 140–187, historia
153→187, instalación limpia y vacía, matriz, backup/restore runtime: PASS. Backend 1172 PASS / 0 FAIL; frontend
`verify:full` 1767/1767 (6 unitarias del componente); E2E Chromium y WebKit 3/3 (preparar y cancelar sin escribir).
PostgreSQL completo: 1620 PASS / 0 FAIL / 4 SKIP (las cuatro que requieren el superusuario desechable), P0 y Financial E2E incluidos.

La primera corrida completa dio 5 FAIL, todos de la parte nueva: el recorrido de cartera de la suite integral 2H no
daba a sus lecturas el permiso de gestionar que exige la preparación del cierre (y el de escrituras falló en cascada), y
el borrado de un cierre se rechaza por privilegio con runtime-privileges o por la guarda sin ellos. Corregidas las
pruebas (permiso de lectura, rutas de cierres en ambos recorridos, ambas formas de rechazo); repetición completa en verde.

No se demostró RED de la suite contra el comportamiento previo (sin la tabla 187 la suite no arranca). La liquidación de
intereses dentro del cierre usa el código de 173 sin un caso propio con intereses devengados.

**Límites.** Límites por retiro y diarios del producto se respetan: un saldo que los supera no se cierra en un paso.
Transferencias solo dentro de la misma sucursal y moneda. Sin aplicación a ninguna base persistente.

## 10. Comisión de mantenimiento mensual (2026-11-10, migración 188)

**Decisión del propietario.** Comisión de mantenimiento mensual por producto; si la cuenta no tiene disponible no se
cobra y queda anotado (nunca deuda); exenta de impuestos con respaldo declarado; cobro automático, con la tarifa
aprobada por otra persona; la exención por saldo compara el saldo contable al cierre del mes. Autorización expresa para
ampliar el Financial Core: cuenta de ingreso nueva (rol `CUSTOMER_ACCOUNT_FEE_INCOME`), hecho contable de comisión
(`ACCOUNT_FEE_CHARGE`), guardas del subledger para `FEE_DEBIT` y migración 188, solo local.

**Tarifa.** `POST /accounts/products/:id/fee-terms` (`accounts.fees.manage`): monto mensual, saldo de exención opcional,
exención fiscal declarada con su respaldo (obligatoria si se cobra) y vigencia desde el primer día de un mes no empezado.
Otra persona la aprueba o rechaza (`accounts.fees.approve`), sin excepción OWNER y con declaración vigente, también en la
base. Una tarifa decidida no cambia; 0.00 deja de cobrar desde su mes. Una pendiente por producto.

**Cobro.** Solo el proceso automático (cada 60 minutos, ejecutor técnico oculto `SYSTEM_FEES`, schema 188 comprobado
antes de escribir) registra cada mes cerrado desde el primer mes completo tras la activación, hasta 24 meses atrás, una
vez por cuenta y mes (`UNIQUE`), cada mes en su transacción: período contable abierto → reserva MOV → cuenta. Resultados:
- `WAIVED`: saldo contable al cierre del mes ≥ saldo de exención;
- `NOT_CHARGED_STATUS`: la cuenta no estaba activa;
- `NOT_CHARGED_FUNDS`: el disponible (contable − retenido − mínimo) no alcanza;
- `CHARGED`: movimiento `FEE_DEBIT`, hecho `ACCOUNT_FEE_CHARGE` con asiento débito pasivo de depósitos / crédito ingreso
  por comisiones, comprobante MOV con el tratamiento fiscal y auditoría. Sin Caja, CJ ni EG.

La base recalcula el saldo al cierre, la exención y la tarifa vigente del mes y rechaza cualquier registro distinto o de
otro actor. Cobros, devoluciones y comprobantes no se borran (la aplicación no tiene DELETE).

**Devolución.** `POST /accounts/fee-charges/:id/refunds` la pide una persona; otra la aprueba: asiento inverso del hecho,
crédito compensatorio `reversal_of` del débito y comprobante MOV, en una transacción; el cobro queda `REVERSED`.

**Interfaz.** Botón «Comisión» en cada producto (vigente, programada, por aprobar, historia y solicitud por mes), bandejas
«Comisiones por aprobar» y «Devoluciones de comisiones» en `/cuentas`, y sección «Comisiones de mantenimiento» en la
ficha (estado por mes, comprobantes, devolución). Se oculta si el producto no cobra ni hay historia.

**Pruebas.** `postgres-customer-accounts-fees.test.ts` con rol runtime: 5/5 (tarifa con otra persona, retroactiva y sin
respaldo rechazadas, replay; meses cerrados cobrada/exenta/sin fondos/no activa, asiento exacto, MOV, sin Caja, segunda
pasada sin efecto, devolución con aprobación ajena; guardas; tres procesos simultáneos cobran una sola vez; otra
empresa). `upgrade-187-188-customer-account-fees.test.sh`: 284 tablas anteriores idénticas, solo FEE_DEBIT pasa a
habilitado, repetición, preflight, privilegios del runtime sin borrado, RLS, cobro forjado rechazado y restauración.
Backend 1172 PASS / 0 FAIL; frontend `verify:full` 1776/1776 (9 unitarias nuevas); E2E Chromium y WebKit 3/3 (solicitar
la tarifa desde el producto, quien la pidió no decide). Batería de migraciones y PostgreSQL completo: historia 153→188, baselines 140–188, instalación limpia y vacía, matriz y backup/restore PASS; PostgreSQL completo 1623 PASS / 0 FAIL / 6 SKIP (las seis requieren el superusuario desechable; las dos de comisiones corrieron en su arnés), P0 y Financial E2E incluidos.

El analizador estático de repetición (`migration-integrity.test.ts`) exigía la guarda sin espacios; 188 ya estaba
probada (inmutable), así que se amplió el analizador para tolerar espacios, con un caso positivo y uno negativo nuevos.

La primera corrida completa dio 2 FAIL, ambos de pruebas: la suite 162 esperaba que un `FEE_DEBIT` suelto lo rechazara
la guarda contable, pero ahora lo rechaza antes la guarda propia de la comisión (`ACCOUNT_FEE_MOVEMENT_INVALID`); y el
arnés de numeración repetía SQL173 sobre una base 188, lo que devolvía el contrato 173 a su forma anterior (rechaza
`FEE_DEBIT` habilitado). Corregidas la expectativa y el arnés (repite también SQL188, que es repetible, y verifica 188);
repetición completa en verde.

**Límites.** Una cuenta cerrada no recibe cobros de meses anteriores pendientes: el cierre no los liquida. Un mes ya
registrado como no cobrado no se reintenta. Solo DOP, sin impuestos sobre la comisión (si son exigibles, el producto
no debe cobrar). Sin aplicación a ninguna base persistente.

## 11. Panel de cuentas de ahorro (2026-11-13)

Pestaña «Panel» de `/cuentas`; `GET /accounts/dashboard?from&to[&productId&branchId&currency]` (`accounts.view`, solo lectura, período de hasta 366 días que no termina después de hoy). Fecha de corte = `to`.

- **Saldo** a una fecha (inicial = cierre del día anterior a `from`; final = al corte) frente a **movimientos** del período en su fecha operativa; todo sale del subledger inmutable en una pasada por cuenta (`GROUPING SETS` por moneda, producto y sucursal), sin cargar movimientos en el navegador.
- **Depósitos** = efectivo, transferencia bancaria y cheque confirmados; **retiros** = efectivo. Los reversos se informan aparte y reducen la captación neta en su propia fecha. Las **transferencias internas** no son captación ni retiro (puente aparte). **Intereses**: acreditados netos de reverso; los devengados sin acreditar, aparte y a la fecha actual. **Comisiones**: cobradas menos devueltas. Puente: saldo inicial + captación neta + transferencias + pagos de préstamos + intereses + comisiones + otros = saldo final, sin residuo.
- **Estado actual** (no histórico): activas, suspendidas, inactivas y próximas (misma regla de `account-dormancy`), solicitudes de apertura, retiros y transferencias por decidir y depósitos bancarios en tránsito; nunca entran en saldos ni movimientos.
- **Alcance**: empresa y sucursal por RLS, sucursal pedida validada (403), cartera asignada con la misma condición del listado. Una moneda por bloque (hoy las cuentas son solo DOP por restricción de la base). Series: día (≤62 días), semana (≤183) o mes.
- **Enlaces**: movimientos con período, producto, sucursal, moneda y tipo; listado de cuentas por estado o inactividad.
- **Pruebas**: `postgres-customer-accounts-dashboard.test.ts` (saldo contra la función canónica 162, reversos posteriores, puente exacto, filtros, cartera, otra empresa, solo lectura y 40 000 movimientos) y `accounts-dashboard.spec.ts`; E2E `e2e/accounts-report/dashboard.e2e.ts`.
- **Límites**: sin cierre anual del subledger ni «cuentas activas a una fecha pasada»; las cuentas con varias monedas no existen aún.
