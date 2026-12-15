# Decisiones arquitectónicas vigentes

## Autoridad por membresía y restricciones individuales (237)

La unión de permisos se obtiene de las membresías de roles. La política de
horario y la restricción de cartera pertenecen a la membresía de la persona.
La autorización de tareas financieras combina estos datos con relaciones
vigentes y restricciones de quien inicia o confirma. Las proyecciones antiguas
del rol permanecen en los contratos de presentación y escritura compatible.
[Contrato y resultados](ROLE_MEMBERSHIP_237.md).


## Caja — cierre guiado (2026-12-13)

La devolución ordinaria pertenece al detalle de la jornada y reutiliza
entregas con doble conteo; la custodia original permanece abierta hasta terminar
los pendientes. Se preservan los traspasos generales para otros fines.
[ADR-016](../backend/docs/cash/adr/ADR-016-cierre-guiado-y-recepcion-de-efectivo.md),
pendiente de recertificación.


## Candidato 230 · Cierre de metas y mapeos

Se reutilizan los hechos, permisos y reservas de acceso de Cobranza, Ahorros,
Cartera y Contabilidad. Las metas nuevas leen las fuentes autorizadas en la
misma vista. Eficiencia usa la metodología 214. Los estados 36 y 37 aplican
una versión conjunta independiente a cada corte. Las correcciones se registran
prospectivamente en una nueva versión.

## Registros independientes para reportar titularidad, cobertura y recuperaciones

229 conserva evidencia de reporte en RLS con autorización institucional.
Los lectores usan versiones aprobadas. Una corrección de imputación se
representa con un reverso independiente y, cuando corresponde, una nueva
propuesta. La base canónica sigue siendo el saldo del mayor de Ahorros y el
capital aplicado al recibo original. La cobertura aplica una política por
moneda y un límite por persona. No se precarga una política de cobertura.

## R4 · Orígenes de las ampliaciones de reportes

El informe de altas usa el registro canónico de clientes. El auxiliar
histórico de Préstamos cruza la captura 216 con el mayor hasta la hora
registrada. Las tablas de reportes mantienen las mismas fuentes en el visor
y en las tres salidas. Se exponen por separado los indicadores que dependen
de evidencia de apertura, de toda una cohorte o de un vínculo atribuible.
[Implementación por reporte](REPORTS_R4_INSTITUTIONAL_CATALOG.md#cierre-funcional-de-los-12-reportes-revisados).

## R4.1-B · Resolución común de cortes y ampliación de lectores

Se centraliza la resolución del período efectivo en las consultas y
exportaciones de reportes genéricos y en el registro de entregas. El mes
se deriva de la fecha final efectiva. Se incorporan 15 lectores cuyas
consultas existentes aplican el ámbito de sucursal y se reutilizan sus
permisos de lectura y exportación. Los paquetes nativos, las consultas
institucionales y los canales protegidos conservan sus flujos autorizados.
[Alcance y pruebas](R41B_CERTIFICATION.md#remediación-del-2-de-diciembre-de-2026).

## R4.1-B · Entorno y alcance de certificación

La certificación pendiente se ejecutará en una VM Linux local autorizada y
separada con datos sintéticos. Se eligió esa opción para validar memoria
compartida, socket Unix, HTTP y navegadores dentro de un mismo entorno
reproducible. Los perfiles 220 y 227 parten del dump limpio 217 verificado.
El artefacto candidato 227 se generará fuera del historial para preservar
los baselines y verificadores existentes. La recertificación se registra
solo cuando todas las compuertas obligatorias aprueben sobre el consolidado.
[Dictamen, evidencia y pendientes](R41B_CERTIFICATION.md).

## R4.2-A.3 · Evidencia separada del asiento

La emisión y la evidencia del simulador se conservan por separado de la
aplicación contable. La conciliación usa las líneas del mayor con el
contrato 221. El candidato queda sujeto a prueba transaccional y solo
admite cuentas bancarias sintéticas habilitadas por el dueño de la base.
[Alcance, fórmulas y límites](R42A3_BANK_INTEREST_SETTLEMENT.md).

## R4.2-A.2.1 · Regla ejecutable y asientos del efectivo

Las reglas se aprueban por producto, modalidad, moneda y vigencia. El
pago fija bruto, retención y neto en el libro 226. La devolución usa el
asiento inverso del original y una entrada canónica de Caja nueva. La
retención remitida requiere regularización fiscal separada. El canal queda
deshabilitado sin una regla aprobada y vigente. [Alcance autorizado](R42A21_CASH_INTEREST_SETTLEMENT.md).

## R4.2-A.2 · Separación entre reserva y ejecución

Se agrega la guarda candidata en 225 a partir de la solicitud aprobada de
224. El runtime tiene solo lectura de reservas. La habilitación exige un
contrato contable y fiscal ejecutable, origen canónico de egreso y reverso,
y pruebas PostgreSQL y E2E de la transacción completa. Se conserva el
criterio fiscal vigente de capitalización. Transferencias quedan para R4.2-A.3.

## R4.1-A · Lectores complementarios y programación sobre 223

Se reutilizan lectores y el motor común de formatos. Caja y Ahorros usan
fechas de operación de sus libros. Préstamos conserva el instante de la
observación sin imputar un mayor de cierre. Provisiones consulta los movimientos
de sus cuentas clasificadas, sin recontabilizar ni asignar asientos manuales
a préstamos. Los estados de 221 se reconstruyen con los hechos de conciliación
registrados dentro del corte local.

La selección múltiple crea programaciones separadas en una sola transacción.
Cada una conserva su propio control de ejecución, archivo y revocación. El
contrato de creación individual de 223 se conserva. Se deja libre 224.

## R4 · Cadena candidata y certificación separada

Se incorporan copias íntegras del SQL 223 a la cadena que consume el generador
por historial, conservando el staging original. El manifiesto 217 y los
verificadores SQL históricos conservan sus bytes. Se amplía la programación
candidata a tres lectores con sucursal y cartera explícitas. La activación y la
recertificación exigen aprobar los controles obligatorios de R4.
[Dictamen](REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## R3.1-C · Autorización de la entrega programada

Se reutiliza `REPORT_EXPORT` con una entrega ligada a membresías y sucursal,
sin credenciales delegadas de sesión. Cada destinatario recibe su propia
proyección. Se conserva un catálogo explícito de reportes automatizables.
Los cambios de autorización se resuelven de forma restrictiva y requieren
crear otra programación con el acceso vigente. El candidato 223 queda
aislado de la base persistente y de los candidatos anteriores.
[Contrato y justificación](REPORTS_R31C_SCHEDULING.md).

## R3.1-A · Conciliación, fiscal y auditoría

Los reportes 42, 43 y 50 usan consultas y exportaciones de lectura sobre 217. El saldo conjunto del 42 se muestra al corte operativo vigente, con detalle de hechos filtrado por fecha. El registro fiscal interno y la supervisión C-07 usan sus canales y permisos nativos.
[Matriz y fuentes](REPORTS_R3_INSTITUTIONAL_MATRIX.md#r31-a--fuentes-verificadas-y-límites).

## R2.4-E · Consolidación del candidato 222

Adoptar el orden 218 → 219 → 220 → 221 → 222 en la integración desechable.
Reutilizar el historial íntegro para producir la línea base. Conservar
el destino predeterminado en 217 hasta contar con el artefacto 222
reconstruido, restaurado y certificado. Admin conserva su esquema 004
y el alcance de los nuevos esquemas requiere validar sus privilegios
con roles reales. [Dictamen pendiente](REPORTS_R24E_INTEGRATION.md).


## R2.3 · Observaciones prospectivas con fecha efectiva de captura

Reportes registra su histórico fuera del Financial Core. Una observación
diaria recoge capital y antigüedad con la fuente de PAR vigente y agrega
componentes de contabilización del préstamo. La última observación dentro
del rango representa cada período consultado. No se rellenan huecos con saldos
posteriores ni se denominan cierres contables a las capturas. La migración
216 se mantiene como candidato separado de 215. [Método y pendientes](REPORTS_R2_INSTITUTIONAL_MATRIX.md#observaciones-históricas-r23).

## R2.2-A · Vigencia de la clasificación de rentabilidad

La clasificación gerencial se registra fuera del motor financiero. Requiere versión inmutable, clasificación explícita por cuenta, aprobación independiente y vigencia posterior a la decisión. Una versión no se aplica a períodos que crucen su fecha efectiva. Se conserva 213 como destino vigente y se reserva 214 hasta integrar la secuencia con R2.2-B. [Criterios y alcance](REPORTS_R2_INSTITUTIONAL_MATRIX.md#gobierno-de-la-metodología-de-rentabilidad).

## Reportes R2.1 · Descarga con alcance dinámico y custodia

La cola conserva artefactos temporales y acotados bajo RLS. Una huella de la proyección autorizada vincula el conjunto, sus filtros y la selección de columnas al archivo. Se vuelve a obtener esa proyección dentro del alcance original al publicar y descargar. Si la proyección cambia, se descarta el archivo. El logotipo usa un espacio de almacenamiento separado de las evidencias accesibles por el puente y los avisos de estado llegan únicamente a la bandeja del solicitante. [Decisión y límites operativos](REPORTS_R2_INSTITUTIONAL_MATRIX.md#exportación-diferida).

## Delegación del Propietario y ejercicio de permisos explícitos

El Propietario efectivo de la empresa puede configurar y asignar roles con permisos explícitos que su sesión no puede ejercer. La API aplica esta autoridad únicamente en la administración de roles y membresías, a partir del rol principal autenticado. Los administradores delegados conservan el techo de sus permisos y las restricciones de concesión reservadas. Las rutas operativas de Cumplimiento siguen comprobando permiso explícito, designación, alcance y separación de funciones según cada procedimiento.

## K6.1 · Identidad de guardas, referencia de la orden y canal de sesión

La autorización empresarial utiliza el identificador canónico y la huella inmutable de la solicitud, junto con las comprobaciones de versión y de facultades bajo bloqueo. PostgreSQL valida la correspondencia al confirmar la transacción porque ciertos enlaces se completan después del movimiento. El endurecimiento se instala con 212. Las constancias de esquemas anteriores conservan su historial.

El canal operativo se toma del registro de sesión validado por el servidor. El canal no sustituye RBAC, RLS ni SoD. Las rutas empresariales exclusivas pueden rechazar el canal antes de recibir evidencias; las rutas compartidas comprueban el recurso subyacente. [Evidencia y límites](customers/K61_BUSINESS_AUTHORIZATION.md).

## Expediente empresarial K6 · lectura y alcance

La consulta de Ahorros comprueba el alcance antes de resolver el estado comercial. Una segunda transacción, de solo lectura y con snapshot consistente, revalida el alcance y carga el expediente. La resolución comercial y los flujos de escritura conservan sus contratos. No se considera satisfecha la frontera de privilegio del esquema 211 hasta sustituir el ajuste de sesión por una autoridad verificable. [Condiciones de cierre de K6](customers/K6_BUSINESS_CUSTOMERS_CONSOLIDATION.md).

## Facultades de empresas como constancias de la misma transacción (K5-B / 211)

Autorizado por el propietario (FC-K5-1 a FC-K5-3, apagado por omisión). Igual que K4-B, el servicio deja la constancia y
la base la exige al ejecutar: así SQL directo, otro servicio o un reintento no saltan firmantes ni límites. Se eligió
consumir la constancia desde el disparador del movimiento (un débito, una constancia) en lugar de comprobar en cada
servicio, porque cubre todos los caminos que debitan la cuenta. La lectura de instrumentos de 210 dentro de las guardas
se habilita con una marca de transacción que la guarda pone y restaura, para que un cajero o el motor de débitos sin
permisos de Cumplimiento no queden sin evaluación; se prefirió a funciones definidoras, que siguen sujetas a FORCE RLS.
La aprobación independiente del cierre reutiliza la solicitud aprobada de retiro o transferencia: 211 sustituye esas
guardas solo para admitirla cuando existe la solicitud `ACCOUNT_CLOSE`, sin cambiar la regla del producto para personas.
La suspensión de mandatos al revocar se hace en el servicio, bloqueando mandatos antes que el instrumento como el motor,
para no invertir el orden de bloqueos con un cobro en curso.

## Puertas de empresa como constancias de la misma transacción (K4-B / 209)

Autorizado por el propietario (FC-1 a FC-5, apagado por omisión). La evaluación de KYB, poderes y análisis vive en el
backend; la base no la repite, pero exige su constancia sin FAIL creada en la misma transacción (`pg_current_xact_id`),
así ni otro servicio ni SQL directo originan o desembolsan sin revalidar. Se conservan los nombres de los disparadores
de 201 y solo se sustituye su función, porque los verificadores históricos inmutables los exigen. Las firmas se
registran una a una con evidencia y el contrato pasa a firmado al cumplirse el modo de firma; se descartó la firma
única con varios nombres. El aval corporativo reutiliza `guarantors` con columnas nuevas en lugar de otra tabla. Mobile
queda fuera por un contrato de capacidad en el cuerpo (la huella de requisitos), nunca por cabeceras.

## Financiamiento empresarial sin tocar el producto (K4-A / 208)

La elegibilidad por tipo de cliente vive en una tabla de solo añadir y no en `loan_products`, para no alterar el
`product_snapshot` del Financial Core: sin fila, el producto es solo para personas. El análisis se ancla al cliente
porque no puede existir un préstamo de empresa bajo K1; `loan_id` queda reservado por CHECK para K4-B. La política
reutiliza el motor C1 (categoría `GOVERNANCE`) y su esquema vive en Cumplimiento para evitar un ciclo de módulos. Los
indicadores se calculan con centavos exactos y un único redondeo; el sistema no inventa mínimos. Las firmas se modelan
pero se rechazan en la base hasta que K4-B defina la evidencia jurídica aceptable.

## KYB sin expediente nuevo (K3 / 205–207)

**Correcciones de numeración y verificación:**
- La verificación 135 fallaba desde la 198 por políticas con `EXISTS` directo, y 198–204 no se pueden editar.
- La 205 traslada esas condiciones a funciones SQL de invocador, sin `SET`. El planificador las incorpora y el RLS
  de la tabla consultada sigue aplicándose.

**Screening y perfil:**
- La contraparte no cliente se verifica con el motor C3, anclada al cliente empresa. Así hereda alcance, RLS,
  revisión y bitácora, en lugar de crear sujetos de screening sin expediente.
- El perfil KYB es el perfil 160/198 de la empresa, servido desde Cumplimiento sin la licencia de cuentas: la
  debida diligencia no depende del plan.

**Matriz de riesgo:**
- La matriz KYB tiene factores definidos por la institución, porque la norma no fija ponderaciones.
- La diligencia reforzada con una PEP en la estructura extiende la regla que C2 ya aplica a personas PEP.

**Identidad entre sucursales:** se resuelve con `companyWideRead`, que devuelve solo su existencia: `FORCE RLS`
impide que una función de la base la consulte.

## Cumplimiento C4 (200)

El motor usa importes originales de una moneda, ventanas por día operativo,
configuración institucional y aprobación independiente. El alcance no comprende
umbrales preconfigurados, conversiones automáticas ni presentación de reportes
regulatorios. El solicitante puede simular un borrador y consultar su progreso.
[Condiciones y decisiones pendientes](compliance/COMPLIANCE_C4_MONITORING.md).

## Cumplimiento C3 (199)

Las publicaciones se importan por origen y archivo autorizado. Una huella
local identifica los bytes recibidos. Las fuentes sin derecho de reutilización
verificado siguen deshabilitadas. La tarea periódica y la revisión PEP de
alta gerencia reutilizan políticas versionadas de C1 con aprobación
independiente, evidencia y vigencia.
[Fuentes, autorización y cobertura](compliance/COMPLIANCE_C3_SCREENING.md).

## Cumplimiento C2 (198)

Una metodología de riesgo reutiliza la política versionada de C1 y requiere
aprobación independiente. Cada evaluación referencia la versión inmutable
del KYC y de la política. Los intervalos y puntos los aprueba la institución;
el expediente no interviene en transiciones financieras. La alta gerencia PEP
requiere una acreditación propia y KYB necesita un modelo de contraparte jurídica.
[Decisiones detalladas](compliance/COMPLIANCE_C2_DUE_DILIGENCE.md).

## Cumplimiento C1: barrera por designación, no por permiso —2026-11-25

La confidencialidad de casos y ROS (arts. 63 y 69.h) no puede depender de un permiso: el propietario tiene `*` y
concede roles. Por eso el acceso lo concede una designación confirmada por otra persona distinta de la designada,
verificada en backend y por PostgreSQL. Desde el esquema 213, quien propuso el nombramiento puede confirmarlo si la
persona designada es otra. El permiso de propuesta permite confirmar únicamente las propuestas propias para terceros.
El permiso de confirmación sigue habilitando las propuestas ajenas. Las comparaciones de cuentas no prueban
independencia entre personas.

- **Se descartó un permiso excluido del comodín:** el propietario seguiría pudiendo concedérselo con otra cuenta.
- **Identidad de sesión en la base:** las guardas comparan con `app.compliance_actor`. Frena SQL directo sin esa
  identidad, no al administrador del servidor (límite documentado).
- **Bitácora propia en dos cadenas:** la general y la confidencial. Una sola cadena dejaba al no oficial huecos de
  secuencia que delataban actividad confidencial.
- **Sin `audit()` general:** los eventos de Cumplimiento van solo a su bitácora de 10 años, para no duplicarlos ni
  someterlos a la depuración de 24 meses.
- **Prestamistas:** quedan `NOT_LISTED` y pendientes de confirmación. La institución declara su condición con
  fundamento y, si es determinada, con evidencia.
- **Fuera del plan comercial:** Cumplimiento no se condiciona al plan, porque incluye controles obligatorios.

[Detalle](compliance/COMPLIANCE_C1_FOUNDATION.md).

## Excepciones de conciliación sin migración —2026-11-23

Se reutilizan el detector 067, la revisión y la bitácora (147, de solo añadir) para el historial,
en lugar de una tabla nueva: sin migración no hay conflicto con la versión 195 de Caja en curso. Las
notas son eventos de bitácora sin cambio de estado. Los duplicados son una consulta de solo lectura:
convertirlos en hallazgos exigiría modificar el detector protegido. La concurrencia es optimista,
con un `expectedStatus` opcional, para no romper clientes que ya revisan sin él.

## Cierres bloqueados por arqueos: candado por sucursal y guarda en la base —2026-11-22

Petición del propietario: ningún cierre con un arqueo activo en su alcance, también ante SQL directo y
carreras. Se reutiliza el estado y el bloqueo del arqueo (061). La regla de alcance va en una función SQL
compartida por servicio y disparadores, para que no diverjan. Las carreras se resuelven con un candado
transaccional por empresa y sucursal: exclusivo para el arqueo, compartido para los cierres. Se descartó
bloquear filas de caja o bóveda desde el arqueo, que invertía el orden de bloqueos del cierre del día. El
día de bóveda lo bloquea cualquier arqueo de la sucursal en su moneda porque cierra todo el efectivo de
esa sucursal. Cancelar un arqueo ya no escribe `resolved_by`: el CHECK 061 lo reserva a los resueltos y
la bitácora ya guarda quién canceló.

## Extensión autorizada194 —2026-11-14

El propietario solicita completar distintos titulares/distintas sucursales. Se retira únicamente titular único entre sucursales; se aplican las reglas ya existentes entre titulares, misma institución/moneda y acceso a ambas cuentas. Sin nuevos límites, comisiones ni cuentas puente.193 es inmutable;194 es nueva y solo se ensaya en desechables.

## Depósitos por transferencia bancaria y cheque —2026-11-10

Decisión del propietario: aprobadas D1–D13 del [diseño](../backend/docs/accounts/CUSTOMER_ACCOUNTS_NON_CASH_DEPOSITS_DESIGN.md)
y autorizadas expresamente las fases 1–4 en una sola migración 189, solo local, con la extensión del Financial Core
necesaria (tipos de movimiento, operación contable con débito al banco receptor y ampliación de las guardas del pasivo).
Se acredita solo cuando otra persona confirma en el banco; nada pendiente es saldo ni disponible; cheques sin
disponibilidad anticipada; banco de la misma sucursal y moneda; fecha de la confirmación, no la fecha valor; reverso
posterior aprobado por otra persona con incidencia sin sobregiro. Se descartó acreditar al registrar (como los cobros
de préstamos por transferencia) porque dejaría fondos disponibles que el banco aún no tiene.

## Reporte consolidado: filtros de cuenta y de movimiento —2026-11-10

Los filtros que eligen cuentas (producto, sucursal, cuenta, moneda) valen para el resumen, el detalle y el archivo; los
que eligen movimientos (tipo, estado) solo para el detalle y el archivo, como en el estado de cuenta, porque un saldo
inicial y final con movimientos excluidos dejaría de cuadrar. El saldo posterior se calcula antes de filtrar. «Estado»
es el estado de corrección del movimiento (original, revertido, corrección), que es lo que distingue anulaciones y
reversos en el subledger; el estado de la cuenta ya se filtra en el listado. La entrega de un cierre se reconoce por el
cierre completado que la enlaza, no por el texto.

## Comisión de mantenimiento: cobro automático sin deuda —2026-11-10

Decisión del propietario: una comisión mensual por producto, exenta por saldo al cierre del mes, sin impuesto (exención
declarada con respaldo) y sin deuda: si no hay disponible ese mes no se cobra y queda anotado. Se cobra solo desde el
proceso automático, con un ejecutor técnico como en débitos e intereses, para que nadie cobre a mano ni dos veces; una
fila por cuenta y mes (`UNIQUE`) es la garantía, y la base recalcula saldo, exención y tarifa. Se descartó acumular la
comisión como deuda (exigiría un saldo deudor que el subledger no admite) y cobrar por operación (otro contrato con cada
flujo). El ingreso tiene rol propio (`CUSTOMER_ACCOUNT_FEE_INCOME`) para no mezclarlo con intereses ni cargos de
préstamos. La devolución reutiliza el asiento inverso canónico y la compensación `reversal_of` de 162.

## Cierre con saldo: el mínimo cede solo dentro del cierre —2026-11-10

Decisión del propietario: al cerrar se entrega todo, incluido el saldo mínimo, en efectivo o a otra cuenta del titular,
y con doble control otra persona aprueba antes. En vez de cambiar la guarda del subledger (169, protegida) se cambia
solo la función del mínimo: devuelve 0 mientras el cierre de esa cuenta está en curso en la transacción o pendiente con
su reserva por todo el saldo, y una comprobación diferida impide que ese estado sobreviva sin cerrar la cuenta. La
entrega reutiliza el retiro y la transferencia existentes (no un tercer flujo de dinero), y la aprobación es la de su
bandeja. Los intereses se liquidan en una transacción previa para no invertir el orden de bloqueos Caja → período →
cuenta. Los límites por operación y diarios del producto se respetan.

## Reporte de movimientos: reversos como evento propio —2026-11-10

Decisión del propietario: resumen y detalle, y cada reverso en la fecha en que se hizo, como corrección, para que un
período ya revisado no cambie (mismo criterio que REP-06 en Caja). Se lee el subledger directamente y se clasifica con
las reglas del estado de cuenta, sin otra tabla ni otra clasificación. El tope del archivo es 10 000 movimientos (más
que el de cuentas, 5 000, porque un mes de movimientos supera al número de cuentas) y el período, 366 días.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#8-reporte-de-movimientos-por-período-2026-11-10).

## Versión nueva de producto con versión esperada —2026-11-10

La pantalla publica versiones nuevas desde la vigente, con todas sus condiciones, en vez de un formulario vacío: así
nada que no se vea se borra. Para que dos personas no se pisen se añade `expectedVersion` opcional al API existente y se
compara bajo el bloqueo del producto que ya tenía; se descartó exigirlo (rompería integraciones que publican sin él) y
una clave de idempotencia (no detecta que otro publicó con datos distintos). El formulario expone los límites de saldo
y retiros que el API ya aceptaba. No cambia cómo cada cuenta usa su versión: se fija al solicitar.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#7-versión-nueva-de-producto-2026-11-10).

## Inactividad de cuentas: marcar y avisar —2026-11-09

Decisión del propietario: una cuenta sin actividad del titular durante los días de su producto se marca inactiva y se
avisa al personal (30 días antes y al cumplirse); no se bloquea, no se frenan intereses ni se cobra nada, y sale sola
con la próxima operación del titular. Intereses, débitos automáticos y correcciones no cuentan: no los inicia el
titular. Se calcula al leer, sin columna ni migración, para no crear otra fuente que se desincronice del subledger y
para que la salida no necesite un proceso. Los avisos reutilizan la alerta operativa y el planificador de recordatorios
(clave con fecha, revalidación al entregar, retención protegida) en vez de un evento nuevo, que exigiría migración.
Quedan fuera bloqueo, cargos, correo al titular y traslado de saldos abandonados.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#6-inactividad-de-cuentas-decisión-del-propietario-2026-11-09).

## Reporte de saldos de cuentas en el módulo de Cuentas —2026-11-09

No va al catálogo de Reportes: ese catálogo está construido sobre préstamos (sus filtros son de producto de préstamo,
cliente y cobrador) y es dependencia compartida revisada. El reporte reutiliza el filtro, la cartera asignada y los
saldos canónicos del listado de `/cuentas`, para que listado, totales y archivo nunca difieran. Se suma solo saldo
contable y retenido: el disponible resta el mínimo de cada producto y sumado no significa nada. Exportar pide
`reports.export` además de `accounts.view`; el titular sale solo con `clients.view` (política 12.1). Comisiones,
inactividad, cierre con saldo en un paso y transferencias entre sucursales quedan como propuestas: cambian reglas o
el Financial Core. [Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md).

## Supervisión SoD sin permiso nuevo ni bitácora —2026-11-09

El informe de la fase 3 se protege con `audit.view` más alcance de toda la empresa y el permiso de cada dominio, en vez
de un permiso nuevo: crearlo es una decisión de catálogo de roles y el alcance existente ya impide ver operaciones
ajenas. Se leen las columnas de actor que cada flujo escribe en su transacción, no `audit_logs`: la bitácora se purga a
los 24 meses y su metadata no es un contrato. «Misma persona» se presenta como permitida por la política vigente: el
informe no decide faltas ni bloquea; eso es la fase 2, pendiente de decisión por control.

## C-07: vulnerabilidad frente a decisión de negocio —2026-11-09

Solo se corrige sin autorización lo que contradice un control que el sistema ya declara (permiso, invariante o guarda).
Pagar un gasto exige `journal.post`, así que registrarlo ya pagado también. Exigir otra persona donde hoy basta una
cambia la política y se propone configurable por empresa (desactivado, aviso o exigir), con umbral y excepción
auditada, para no bloquear a entidades pequeñas. El ajuste formal de la propia gaveta (F2) se corrigió con autorización
expresa del propietario: nadie ajusta la caja de la que responde, salvo el propietario, igual que en la revisión de su
cierre. [Detalle](SOD_C07_AUDIT.md).

## Expediente del préstamo por pestañas —2026-11-07

Seis bloques largos apilados (11 198 px en un teléfono) escondían lo urgente. Se reutiliza la navegación de fichas de
Clientes en lugar de paneles plegables: identidad, estado, siguiente paso y cifras quedan siempre arriba. Se elimina la
segunda franja de cifras, que repetía conceptos con otra base y un porcentaje calculado en el navegador. Sin desembolsar se
enseñan campos que el préstamo ya guarda, no un saldo en cero. [Detalle](../frontend/docs/LOAN_FILE_REDESIGN.md).

## Tarjetas de préstamos como contenedor —2026-11-07

Tasa, cuotas y frecuencia van siempre en una fila: dos columnas dejaban un dato huérfano. En una tarjeta estrecha se oculta su icono decorativo con una consulta de contenedor, porque el ancho depende de la tarjeta y no de la
ventana: a 1280 px hay tres tarjetas estrechas y a 768 dos más anchas. Se descartó agrandar el mínimo de la tarjeta, que reducía las tarjetas por fila en escritorio.

## Visor de recibos en `srcdoc`, sin relajar la CSP —2026-11-07

Añadir `blob:` a `frame-src` habría arreglado el visor relajando la política de toda la aplicación. El recibo ya llega como HTML compuesto y escapado por el backend, así que va en `srcdoc`, que `frame-src` no alcanza,
con sandbox vacío. Se descartan `about:blank` con `document.write`, que exigiría `allow-same-origin`, y un shadow DOM, que mezclaría estilos con la aplicación.

## Efectivo solo por quien responde por la caja (D-6) —2026-11-06

Decisión y autorización expresa del propietario. Registrar efectivo en la caja de otro dejaba al cajero respondiendo en su arqueo por dinero que no recibió ni entregó.
Se aplica a cobro, movimiento, devolución y desembolso, porque es el mismo riesgo; una versión solo para cobros dejaba abierta la misma vía. No se tocan las correcciones,
que exigen su propio permiso y dejan rastro: ajuste formal, reversos y anulación. Los cobros que no son efectivo conservan su regla: no entran en la custodia física.
Es coherente con ADR-015: el responsable existente custodia la gaveta, y `OWNER` opera la suya. Sin migración ni cambios de importes, reparto o asientos.

## Borradores sensibles sin persistencia entre sesiones (R-03) —2026-11-06

Por autorización del propietario, borradores y listas de expedientes recientes/favoritos
se conservan solo en memoria de la pestaña durante la sesión activa. Se prioriza evitar
copias personales en equipos compartidos frente a recuperación tras recargar. Cancelar
logout conserva trabajo; confirmarlo invalida antes de esperar HTTP. No se añade cifrado
ni otro sistema de borradores. [Contrato y límites](../frontend/docs/BROWSER_DATA_PRIVACY.md).


## Nonce DPoP desactualizado: firmar de nuevo, sin renovar —2026-11-06

Autorización del propietario para cerrar R-03 sin cambiar contratos de autenticación. El servidor
ya entrega el nonce vigente al rechazar, así que el cliente reintenta una vez con él, conforme al
flujo de nonce de RFC 9449. Se descartó compartir el nonce por otro canal o relajar su comprobación.
Se reenvían también escrituras porque el rechazo ocurre antes de ejecutar el controlador. Para
invalidar otras pestañas se anuncia el alcance por el canal en memoria y cada una lo compara; el
marcador en disco sigue sin contener identidad.

## Validaciones de empresa sin resultado parcial (C-11) —2026-11-06

`preflight`, `transitions` y `health` responden 403 a un usuario limitado en lugar de filtrarse por sucursal: cerrar se decide para la empresa entera y una versión parcial
diría «se puede cerrar» sin serlo. Se mantiene `accounting.view` como permiso de lectura, junto con el alcance, igual que las rutas hermanas; sin permiso nuevo. La conciliación de caja sí
conserva su vista por sucursal, porque compara saldos de cada una. La lista de períodos sigue visible: hace falta su estado para asentar.

## Cierres contables: estado para todos, actor y motivo para toda la empresa (C-12) —2026-11-06

La lista de períodos no puede responder 403 como `transitions`, porque el estado hace falta para asentar: se recorta a una lista cerrada. La misma regla de C-11, sin permiso nuevo. El alcance se aplica también a la
bitácora, aunque `audit.view` existe para ver actores, porque el requisito pide además alcance institucional y los eventos dan lo mismo que la lista. Los asientos del cierre anual siguen visibles por sus importes; el motivo se
recorta al leer, sin cambiar la descripción guardada ni el motor de reversos. Corrige solo presentación: no hay cálculos, asientos ni SQL de libros nuevos.

## Contabilidad institucional, sin alcance de cartera —2026-11-06

Decisión del propietario: la contabilidad registra toda la institución y su acceso depende de funciones contables, no de la cartera comercial.
La corrida de conciliación pasa a `accounting.period.manage` por ser la capacidad existente más cercana, sin permiso nuevo. Por decisión del
propietario, cerrar o reabrir un período, también en blando, exige acceso a todas las sucursales, como el cierre diario y el anual. Sustituye el
criterio de 124 solo en quién actúa: el cierre sigue evaluando toda la empresa. El blando se incluye porque detiene operaciones de todas.

## Cartera en operaciones de Cuentas: manda la cuenta debitada —2026-11-05

Autorización del propietario para R-08. Se aplica en la ruta, antes de los servicios, para no tocar el dinero; las bandejas
filtran su consulta. Exigir las dos cuentas bloquearía transferencias legítimas entre carteras y aceptar cualquiera dejaría
decidir sobre dinero ajeno a quien solo tiene el destino. Por eso decide la cuenta de la que sale el dinero, y los casos
entre carteras quedan para quien no está limitado. La apertura se limita por la misma razón, aunque no mueve dinero.

## Límite de contraseñas por cuenta en memoria —2026-11-05

Un bloqueo persistente exigiría migración y el riesgo es de fuerza bruta distribuida: se elige un contador por proceso,
coherente con el limitador existente. Umbral 30, superior a los 20 por dirección, para que bloquear a otro exija varias
direcciones. Cuenta también identificadores inexistentes, para no delatar cuáles existen.

## Menús propios por delegación sobre el control nativo —2026-11-05

Se sustituye el criterio del corte anterior de conservar los popups nativos: el propietario pide uniformidad
entre sistemas. Migrar299 selects a un componente nuevo arriesgaba `ngValue`, validaciones y eventos en84
archivos, así que un servicio raíz intercepta el gesto de apertura y el select sigue siendo la fuente de verdad.
Angular CDK aporta posición y popover: el panel se inserta dentro del modal para seguir accesible con
`aria-modal` y sin depender de z-index. `data-native-picker` excluye un control si hiciera falta.

## Contratos: diseño3 en vez de corregir el renderizador común —2026-11-04

La descarga reconstruye el PDF desde el snapshot y exige su SHA-256, así que corregir
`createModernPdf` dejaría sin abrir los contratos con diseño2 y alteraría otros documentos.
Se añade `pdfLayoutVersion: 3` solo para contratos nuevos. El cuerpo es texto libre: nada va
en columnas por contener dos puntos, las medidas salen de las métricas de Helvetica, un salto
de la plantilla se une solo si la línea parece partida a mano (≥50 caracteres, sin puntuación
final, siguiente no es lista) y las firmas son columnas. El snapshot no cambia de contenido.

## Comunicaciones a clientes desde la auditoría —2026-11-03

El correo nace de `audit_logs`, que cada operación escribe en su transacción: ninguna operación
financiera ejecuta nada nuevo y no se toca el Financial Core. Se eligió sobre insertar en el puente de
auditoría, donde un fallo abortaría el cobro. `client_communications` (186) es cola e historial, con
`dedup_key` única; sustituye al `notification_outbox` provisional porque hacía falta conservar estados
como `NO_RECIPIENT` más allá de su retención y sin correo completo. Reutiliza SMTP, cifrado y PDF.
Permisos existentes: `organization.manage` para el servidor, `notifications.manage` para avisos e
historial, `clients.edit` para la preferencia. Solo SMTP: un proveedor por API abriría otro camino de
salida y no hay contrato. Valores decididos con el propietario: PDF más resumen, apagado por defecto y
aviso al anular solo si el comprobante salió. Activar nunca envía el pasado.

## Numeración de socios y evaluación explícita —2026-11-02

La afiliación no crea otro cliente ni una cuenta. Su número nuevo se asigna mediante
`MEMBERS`, dentro del motor comercial existente; sucursal y registrador no separan
el contador. Prefijo/fecha/reinicio son configuración institucional para emisiones
futuras, sin renumerar ni reutilizar referencias históricas. Se conservan valores
manuales anteriores; nuevas referencias manuales por API requieren administración.

La bandeja KYC es una proyección del perfil versionado, no un nuevo flujo de
aprobación. No se asigna riesgo/PEP/fondos automáticamente ni se simula una consulta
a listas externas. El usuario documenta su evaluación y otra persona la revisa.
OWNER conserva permiso operativo, sin aprobar su propia preparación ni adquirir
privilegios de plataforma. No se añaden membresías PENDING ni reglas AML/legales
nuevas. Ver informe del módulo para el contrato y pruebas.

La política de autorrevisión KYC permanece cerrada. El catálogo v1 clasifica
aprobar y devolver un perfil como revisión independiente obligatoria. Un
procedimiento sin clasificación tampoco puede habilitarse. Una futura excepción
requiere aprobación formal por autoridad independiente del Owner y nuevas guardas
coordinadas en API y PostgreSQL. AML, desembolsos, operaciones financieras
sensibles y procedimientos de revisión independiente obligatoria quedan fuera.
Los roles de AlgoCrédito Admin y las autorizaciones firmadas para ahorro
carecen de alcance para aprobar una excepción KYC. La designación y su
alcance deben constar por separado.
[Alcance y validación](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md#autorrevisión-kyc--2026-11-19).

## 2026-11-01 — Un expediente y un preflight para cliente/socio/cuenta

No se introduce una categoría obligatoria «cliente de ahorro» ni otro registro
para socios. Se reutilizan cliente, afiliación y titularidad existentes; el alta
no crea ninguna de las otras relaciones. Ambos puntos de apertura consumen el
mismo preflight y sus comandos canónicos. La subsanación usa el panel/expediente
existente y vuelve por el router con un borrador sin autoridad, nunca un tenant
aportado por la UI. No se inventan estados PENDING/EXPIRED de afiliación ni reglas
nuevas de admisión/vencimiento. La serie y el asignador de cuentas no cambian.
[Decisión aplicada y evidencia](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).

## 2026-11-01 — Solicitud de ahorro en revisión: solo lectura, sin migración

A petición del propietario, una solicitud inicial enviada no se edita ni se reenvía
mientras AlgoCrédito la revisa. Se reutilizan la máquina de declaraciones174, el
estado de elegibilidad180 y la proyección181; no se crea otro estado ni tabla. El
servidor decide (`request.canEdit` y409) y la UI solo lo refleja. Se excluye la
renovación (concesión anterior, RENEWAL_REVIEW) porque el contrato174 permite
actualizarla y sus pruebas lo exigen. Retirar = suspensión voluntaria existente.
Fechas presentadas en la zona de la empresa sin tocar lo almacenado.

## 2026-11-03 — Excepciones de débitos automáticos: seguimiento sin otra vía de cobro

La bandeja de excepciones es una lectura de 171/172 con observaciones en la
auditoría append-only; no hay migración. La recuperación de una cuota es el cobro
canónico de Pagos (revalida mandato, fondos, préstamo, intención e idempotencia):
no se crea un reintento manual ni se cambia una ejecución a SUCCEEDED, porque
exigiría estado nuevo y tocar el motor protegido. Confirmar el resultado reutiliza
«Marcar atendida» de la alerta 172, que ahora registra el estado de la cuota.
«Reconocer» sigue siendo la forma de tomar un caso; la asignación a otra persona
queda pendiente de una migración autorizada. 55P03/40P01 se explican como fallas
técnicas transitorias, sin mostrar códigos. [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_EXCEPTIONS.md).

## 2026-11-01 — Un contrato de descarga, adaptadores de lectura confinada

La compatibilidad solicitada no convierte el almacenamiento en una ruta pública
ni permite lectura directa desde Admin. Linux conserva procfs y macOS usa openat
con el Python3 del sistema en modo aislado/sin site; no se usa lstat+readFile como
sustituto de descriptores fijados. Se mantienen revisión humana, MFA, reautenticación,
permisos, integridad y auditoría. El helper macOS es exclusivamente del custodio
público, acotado en tiempo/salida y sin entorno heredado. Ningún fallo habilita un
fallback por rutas. No hay migración ni nueva autoridad financiera.

## Panel Admin: proyecto independiente —2026-10-31

El frontend, backend y schema propios del panel se mantienen exclusivamente en
`/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
No editar ni reconstruir Admin en este checkout público. Aquí permanecen el
API público, workers, Financial Core, historial principal, puente SQL y custodio
documental. Las utilidades compartidas necesarias se copiaron al proyecto Admin.
Las pruebas cruzadas se componen en temporales desde ambos checkouts; no hay
imports runtime ni fuentes enlazadas entre proyectos. [Guía Admin](../../algocredito-admin/README.md).


## Suspensión de elegibilidad de ahorro: se mantiene la política vigente —2026-10-31

Decisión del propietario tras evaluar la alternativa. Suspender, revocar o vencer la elegibilidad
detiene aperturas, depósitos, transferencias, pagos de préstamos desde cuentas, débitos
automáticos y devengo/acreditación de intereses (diferidos, sin saltar períodos); conserva
retiros y devoluciones legítimos, saldos, contratos e historia. No se adopta mantener pagos e
intereses durante la suspensión: exigiría redefinir guardas protegidas (170/171/174) en una181.
Se reconsidera solo con una nueva autorización del Financial Core.
[Contrato](SAVINGS_PLATFORM_ELIGIBILITY.md).

## Verificar después de reponer privilegios; 180 permanece inmutable —2026-10-31

Instrucción expresa del propietario: 180 certificada no se edita ni se reconstruye. La falla de
restauración era de orden, no de esquema: una base restaurada con `--no-privileges` devuelve
EXECUTE a PUBLIC hasta que `runtime-privileges.sql` lo retira. Se elige reponer los privilegios
oficiales antes de la verificación final del migrador (reduce la exposición) y comprobar después
los privilegios efectivos con un SQL de solo lectura compartido por `migrate.sh` y `restore.sh`.
No se crea181: no hay defecto de esquema. Una verify certificada nunca se relaja para adaptarse a
un orden de despliegue.

## Elegibilidad de ahorro como decisión de plataforma —2026-10-31

Solicitud expresa del propietario: la captación deja de depender solo de la declaración de la
empresa. Se añade una condición a la admisión existente (`account_class_authorized_161`) en vez
de un motor paralelo: todas las guardas financieras la heredan sin cambiar su semántica. La
decisión vive en una tabla append-only con su propia secuencia y se escribe solo mediante un
contrato definer invocado por el puente Admin; no es un booleano del tenant. Se reutiliza la
máquina de solicitudes Admin (segregación, reautenticación, caducidad, recibo y auditoría) y no se
crea otra vía de aprobación. Ligar la concesión al id de la declaración obliga a revisar cada
renovación; la base firmada queda ligada a la cadena de la plataforma. Para empresas existentes
se eligió la transición menos disruptiva que no concede a nadie nuevo: continúan solo quienes ya
operaban con base vigente y cuentas vivas, y quedan en la cola de revisión; las alternativas más
estrictas no se activan hasta que el propietario decida. La migración exige mantenimiento para
clasificar sin aperturas concurrentes. [Contrato](SAVINGS_PLATFORM_ELIGIBILITY.md).

## Autoridad de plataforma por privilegio y recuperación sin vía rápida —2026-10-31

Se elige restringir columnas en `runtime-privileges.sql` en lugar de una migración nueva: el
reconciliador canónico se reaplica en cada migrate/restore, no cambia la semántica de la guarda
176 y deja las transiciones de plataforma sin privilegio para el runtime. La decisión de
instituciones por la API interna HMAC se retira (410) en vez de endurecerla: un secreto
compartido con el proceso público y el integrador no es una autoridad humana. La detección del
enfriamiento usa una acción de auditoría nueva y no una columna de `users`, para no tocar el
schema. La recuperación excepcional reutiliza la máquina de solicitudes y su segregación; no se
crea un botón genérico ni una vía de urgencia. El reemplazo de correo por la plataforma y el
doble control de alta de administradores quedan fuera: exigen migración Admin y autorización.

## Revisión jurídica por socket del custodio existente —2026-10-31

Se termina la arquitectura iniciada: Unix Domain Socket en el proceso público, sin
servicio ni TCP nuevo. HMAC dedicado y nonce durable reutilizan primitivas/repositorio
existentes; loopback o pertenencia al grupo nunca sustituyen la firma. El runtime Admin
sigue sin lectura directa del almacenamiento ni CONNECT a principal; el puente conserva
solo sus privilegios179. Se reutiliza audit Admin append-only para constancias e
invalidaciones, sin otra tabla/modelo ni migración. La aprobación conserva la autoridad
oficial y el recibo transaccional; la intención incluye la constancia para que una nueva
revisión válida pueda sustituir un intento fallido sin editarlo. Verificación fallida
invalida revisiones previas de ese vínculo y obliga a descargar/revisar de nuevo.
Actualizar público primero; capacidad solo por handshake autenticado. Fallo del canal
bloquea aprobaciones sin derribar SaaS. [Informe](ADMIN_INSTITUTION_EVIDENCE_REVIEW.md).

## Recuperación pública de contraseña: completar lo existente —2026-10-31

Solicitud del propietario de habilitar la recuperación por correo. Se reutilizan tokens178,
política centralizada, `auth_version`, auditoría y el SMTP de plataforma; sin migración ni
proveedor externo. Se añade `/verify` para informar vencido/usado/inválido antes de pedir la
contraseña (sin consumir), porque la pantalla no podía distinguir esos estados ni mostrar la
política real. Distinguir vencido/usado solo informa a quien posee el token; cuenta desactivada
o sin empresas se presenta como inválida. El correo no usa el outbox de notificaciones: es por
empresa y exigiría guardar el enlace en claro; se envía tras el COMMIT y su resultado queda en
`delivery_status`. Reintento único y solo antes de que el servidor pudiera aceptar el mensaje,
para no duplicar correos ni insistir con credenciales o certificados rechazados. Tope adicional
por IP (10/h) contra abuso automatizado del correo; no sustituye un antispam global.
El interceptor trataba las rutas como protegidas y la pantalla nunca enviaba la petición: se
declaran públicas. Activación productiva y variables del instalador quedan pendientes.
[Contrato](../backend/docs/PASSWORD_RECOVERY.md).

## Passkeys y presentación del Admin —2026-10-31

Por solicitud del propietario, se añade acceso con llave al panel reutilizando
SimpleWebAuthn y las sesiones/auditoría propias. Se conserva la separación de bases:
no se adapta el repositorio WebAuthn público para acceder a identidades administrativas.
Una nueva migración exclusivamente Admin añade credenciales, desafíos y provenance;
ninguna migración publicada se edita. Registro inicial y alternativa mantienen
contraseña+TOTP; una llave con verificación del dispositivo permite login y reauth.
La experiencia común usa etiquetas españolas sin traducir valores del contrato HTTP.
La red, TLS y el RP se configuran antes de inscribir llaves; cambiar RP no traslada
credenciales. [Contrato y continuación](ADMIN_PANEL.md).

## Validadores: actualización de seguridad sin cambios económicos —2026-10-30

La autorización GHSA-mrhx-c7xc-m3w5 permite adaptar validadores financieros para conservar
contratos. Se usa Zod oficial con helpers pequeños de compatibilidad, sin monkeypatches,
forks ni motor de validación paralelo. Un PATCH omitido no aplica defaults de creación;
undefined explícito sigue excluido por los merges existentes y null/vacíos conservan sus
reglas. `prefault` mantiene únicamente los defaults que antes se parseaban. Identificadores,
fechas y rango entero conservan aceptación/rechazo previos; no se aprovecha la actualización
para endurecer, ampliar o reinterpretar reglas. La comparación contra fuentes anteriores
y las suites financieras recertifican la equivalencia. [Contrato](../backend/docs/ZOD4_SECURITY_COMPATIBILITY.md).



## AlgoCrédito Admin: despliegue y paquete independientes — 2026-10-29

**Instalación guiada y conservación del upgrade (30/10).** `install` puede completar
API y acceso privado en una sola ejecución, con datos/validación de VPN explícitos.
Si la red se difiere, el resultado es API local con pendiente visible. `configure-network`
retoma/cambia esa fase sin migrar ni provisionar; puede crear certificado privado solo
por solicitud y sin sobrescribir claves. Reutiliza render/check/apply, con respaldo y
recuperación de entorno/vhost/filtro. El filtro tiene unidad de persistencia propia,
sin editar la política global. `update` conserva configuración, TLS, redes y credenciales
y rechaza opciones de red; respaldo incluye los archivos registrados y falla si faltan.
No se instalan VPN ni confianza TLS en clientes, ni se presume validada infraestructura
productiva desde pruebas locales. [Flujo del operador](../deployment/admin/README.md).

**Paquete y layout.** El panel se distribuye en un paquete propio
(`package-admin.sh` → `<slug>-admin-<versión>.tar.gz`) con su manifiesto. Por petición
del propietario del30/10, el nombre descargable y carpeta extraída usan solo versión;
`releaseId` conserva la huella dentro del manifiesto y del layout instalado. Se instala en un
layout paralelo `/opt/<slug>-admin` con `current`/`previous`, usuario Linux, unidad y
`/etc` propios. Se reutilizan:
- el `backend/dist` compilado;
- las convenciones de releases (huella por contenido, enlace atómico, tar reproducible,
  confirmación explícita);
- los SQL oficiales de privilegios y aislamiento.

El paquete público no se reemplaza ni se modifica. Así Admin se actualiza o revierte sin
reinstalar el público mientras el schema principal exigido (`requiredPrincipalSchema`) no
cambie. La base principal la sigue migrando solo `update.sh` del público.

**Primer arranque en producción.** En producción, el proceso Admin cargaba la validación
compartida y quedaba bloqueado por la exigencia `CLOUD ⇒ SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK`.
Cumplirla obligaría a darle las credenciales de AlgoBack. Se elige acotar esa exigencia al
API público:
- una marca interna de módulo, fijada únicamente por `src/admin/bootstrap-env`, acredita
  el entrypoint; `APP_PROCESS_ROLE=admin` en el entorno por sí solo no concede la excepción;
- el API público se niega a arrancar con cualquier `APP_PROCESS_ROLE`, para que la marca no
  sirva de atajo.

No cambia Billing, AlgoBack ni la conducta del API público, y el panel sigue sin facturar.
En producción el correo de plataforma es SMTP real o `disabled` (el código rechaza `spool`).
Sin entrega configurada se bloquean emisión y finalización de recuperaciones. El MVP inicial bloqueaba archivos/aprobación con503; el canal jurídico acotado
posterior, descrito arriba, completa ese flujo sin flag de desbloqueo. Metadata y controles jurídicos vigentes permanecen. El proceso Admin
rechaza credenciales AlgoBack, secretos públicos y conexiones de migración/regulación.
El directorio privado público es InaccessiblePaths de systemd. WebAuthn queda posterior.

**Salud y red.**
- La salud de una actualización exige HTTP 200 por loopback **y** que el proceso principal
  del servicio se ejecute desde el release activo; así un proceso anterior no valida un
  release roto.
- La sonda local actúa como el Nginx de confianza (`X-Real-IP`) en lugar de autorizar loopback.
- La tabla nftables propia solo añade descartes (443 privado por CIDR; 4310 y 5432 solo
  por loopback), sin cambiar la política ni las tablas del host.

[Guía](../deployment/admin/README.md).

## AlgoCrédito Admin: base independiente antes de primera publicación — 2026-10-29

El propietario confirma que178 solo se aplicó a desarrollo y producción todavía no tiene
Admin. Se sustituye la decisión preliminar de base compartida por `algocredito_admin`
independiente; se conservan frontend/backend privados existentes y todos sus controles.
178 permanece inmutable y registrada: ninguna edición, borrado o recálculo retroactivo de
checksums. Nueva179 principal y ledger1 administrativo separan storage y actualización.
Una instalación nueva usa directamente baseline179+Admin1; un upgrade sin panel previo
recorre178→179 durante mantenimiento sin poner en servicio el modelo anterior.

Tres principales de mínimo privilegio, dos dueños/migradores distintos y revocación de
CONNECT a PUBLIC; el puente es una integración explícita del proceso Admin, solo en
principal y sin datos financieros/hashes/TOTP públicos. No FDW, libros paralelos ni nueva
infraestructura. La decisión institucional179 conserva las guardas176/177; su autoridad
procede de la sesión/roles verificados y bloqueados en Admin. Se reutiliza internal-platform
sin modificar Billing/AlgoBack ni lógica financiera.

Se elige intención durable + efecto/recibo atómicos + confirmación recuperable entre bases;
no fingir atomicidad distribuida. Una cancelación reserva la clave solo si no produjo efecto.
Una toma de control conserva segregación mediante interlocks mínimos en principal. Importar
178 exige copia cotejada, MFA original, corte de sesiones y preservación de historia/secuencias.
No se habilita automáticamente producción ni se aplica a desarrollo persistente.
[Contrato y transición posterior](ADMIN_PANEL.md).

## Una empresa, una operadora jurídica estable — 2026-10-28

Decisión explícita del propietario: un tenant tiene una sola responsable financiera.
El suscriptor puede ser otra persona; no adquiere facultades financieras por pagar.
La identidad se fija antes del primer hecho, sin libros o dimensiones monetarias
multiinstitución. La historia, aun cerrada o sin saldo, impide cambiar de entidad;
una entidad distinta necesita otro tenant o una transición formal no implementada.
Se autorizó exclusivamente atribución, fijación, documentos y prevención de mezclas.

El nombre de la misma entidad puede versionarse con evidencia/auditoría; cambiar
representante requiere revisión independiente. Revocar representación conserva
la identidad y permite resolver obligaciones por los mecanismos autorizados.
Las aprobaciones176 deben aceptar/revisar el nuevo alcance global177 antes de
asumirlo: nunca ampliar sus poderes por un upgrade. Configurar Ahorro sigue siendo
opcional para Préstamos. Billing/AlgoBack y acreedores históricos permanecen intactos.

Esta decisión sustituye el diagnóstico del25/10 que proponía segregación
multiinstitución en Caja/Mayor: esa arquitectura ya no es necesaria bajo unicidad
jurídica verificable. No basta cambiar encabezados: guardas de hechos, historia,
representación, fiscalidad y snapshots deben coincidir.
[Contrato propietario](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).

## Identidad de facturación no es identidad institucional — 2026-10-25

La identidad del suscriptor (tipo de persona, identificación fiscal) pertenece a la
facturación y queda bloqueada al vincular AlgoBack; la habilitación de captación no la
modifica ni la reemplaza, ni recomienda hacerlo. Mientras la institución operadora sea la
misma fila de la empresa, una persona física no habilita ahorro y la interfaz lo explica
sin enlaces engañosos. Registrar una institución distinta del suscriptor exige un modelo
propio con evidencia de representación y revisión independiente, nunca un RNC tecleado en
el formulario. Implementado después con autorización en 176 (decisión siguiente).
[Propuesta](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md#identidad-institucional-frente-a-identidad-de-facturación--2026-10-25).

## Corte histórico: institución operadora distinta del suscriptor — 2026-10-25

Autorización expresa del propietario. Quien paga AlgoCrédito no tiene que ser la institución
jurídica que ofrece las cuentas. Se elige una vinculación revisada (no un segundo perfil
editable): el propietario registra la institución que representa con su documento y una
persona de la plataforma, ajena a la empresa, la aprueba; el RNC tecleado nunca prueba
representación. La identidad de facturación no se toca para no romper Billing ni AlgoBack.
Una sola institución viva por empresa. La empresa apta sigue operando directamente sin
registrar nada. Comprobantes y estados de cuenta se emiten hoy con la identidad de la
empresa en servicios del Financial Core. En ese corte se detuvo y pidió autorización.
La autorización puntual posterior ya se recibió; en ese corte el diagnóstico mantenía el
bloqueo por coherencia de fondos, no por falta de permiso para cambiar un encabezado.
En ese corte la habilitación representada se bloqueaba en el servicio (borrador y
suspensión permitidos) y la base ya acepta la declaración para no requerir otra migración.
[Contrato 176](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATING_INSTITUTION_176.md).

## Cuentas: configuración separada de operación — 2026-10-25

Decisión expresa del propietario: agrupar productos, habilitación institucional,
débitos y nombres bajo Configuración de cuentas. Reutilizar navegación de workspace
y componentes existentes; mantener marcadores anteriores mediante redirección
compatible y conservar bandejas/detalles operativos. No supone nuevos permisos
financieros, otra apertura ni cambios del catálogo o tratamiento fiscal.
[Contrato de UX](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md).

## 3D — declaración responsable institucional con evidencia versionada

Decisión expresa del propietario: OWNER puede declarar las facultades de su
institución sin depender exclusivamente de una firma de plataforma. No equivale
a permiso gubernamental ni verificación de AlgoCrédito. Solo categorías operativas
admisibles; productos reservados, licencia comercial, cupos y segregación intactos.
Conservar firmas históricas y su verificación; prohibiciones explícitas prevalecen.
Los borradores nunca sustituyen una decisión efectiva. Actualizar/suspender crea
otra revisión con términos, identidad y documentos históricos inmutables.

Captación cooperativa requiere socio vigente. No hay exención fiscal automática:
remuneración con retención no soportada permanece bloqueada, sin alterar fórmulas
ni devengos debidos. Autorización humana adicional permite separar devolución
legítima de fondos existentes de nuevas aperturas tras suspensión/vencimiento,
conservando prohibiciones explícitas y todos los controles de retiro/Caja.
[Contrato propietario](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md).

## 3C.2 — separación explícita y supervisión fuera del API — 2026-10-24

Separar credenciales de propietario, runtime, respaldo e importador; no corregir
ownership automáticamente durante el arranque. La transferencia es una operación
administrativa acotada y transaccional, con escritores aislados, backup completo y
recuperación probada. No cambiar roles/conexiones persistentes sin autorización.

La supervisión externa no recibe token humano ni bypass de métricas: HTTP público
para readiness y señal privada agregada de solo lectura para workers/conciliación.
Timer de sistema independiente, no un job dependiente del propio API. Una muestra
incompleta o antigua no certifica salud. Avisos locales no equivalen a entrega remota.

Recuperación se prueba con servicios monetarios, pendientes y replays, no solo con
un pg_restore vacío o saldos agregados. pg_dump requiere preparar roles globales por
separado. No exigir50,000/staging extenso para esta fase; sí roles, recuperación,
checksums, migración y smoke del host. Admisión sigue desactivada hasta medir el host.
[Decisión y procedimiento](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATIONAL_READINESS_PHASE_3C2.md).

## 3C.1 — proteger la adquisición, conservar la transacción — 2026-10-24

La admisión se realiza antes de pedir un PoolClient y se libera con ese cliente,
no al cerrar HTTP. Solo la espera es cancelable; se preservan transacción,
idempotencia, intención y respuesta síncrona. Límites por instancia y tenant de
contexto interno, sin cola monetaria durable ni nuevos privilegios. Configuración
opt-in apagada hasta aprobar capacidad/política por despliegue. Rechazar rápido no
se presenta como servir más operaciones. No aumentar pools por número de usuarios.

Las pruebas de carga clasifican errores de transporte,503 y negativas de negocio,
y separan percentiles de éxito/error. Presupuesto total incluye réplicas, importador,
workers y administración. PgBouncer no se introduce sin demostrar afinidad/locks de
sesión y parámetros de arranque existentes. [Diseño y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CAPACITY_PHASE_3C1.md).

## 3C: telemetría segura y límites de la certificación operativa — 2026-10-23

La salud de workers registra códigos técnicos acotados y duración; nunca texto de
errores SQL con valores privados. Incidencias atendidas por empresa se reportan
sin cambiar el flujo financiero y no cuentan como una pasada completamente sana.
La autenticación existente protege las métricas; una sonda externa HTTP no obtiene
privilegios de negocio ni sustituye la vigilancia independiente de workers.

El objetivo500×100 simultáneas se valida con capacidad monetaria representativa;
un microbenchmark MOV o una suite funcional no lo certifican. No retirar bloqueos
financieros ni ampliar conexiones sin presupuesto global y evidencia. Separar la
configuración propuesta de roles del cambio persistente, que exige autorización.
[Contrato y pendientes](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PRODUCTION_HARDENING_PHASE_3C.md).

## Cuentas incluido y cupo independiente — 2026-10-23

Por decisión expresa del propietario, Cuentas se incluye en los derechos vigentes de todos los planes. Usa limits.clients canónico como límite independiente de cuentas, sin feature ni licencia adicional. Pendientes reservan; rechazadas/cerradas liberan sin borrar historia. Se conserva on-premises ilimitado y la autorización regulatoria independiente.

[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_COMMERCIAL_CAPACITY.md).

## 3A-01: coordinar MOV antes de las cuentas — 2026-10-23

Autorización expresa para corregir exclusivamente adquisición de bloqueos. El
retiro retenía el siguiente MOV y esperaba la cuenta; la transferencia retenía
la cuenta y esperaba ese MOV (40P01 reproducido con barreras y servicios reales).
Se reutiliza `formatBarrier(ACCOUNT_VOUCHER,true)` antes de cuentas en el helper
compartido de transferencias y en `lockForPayment`; se preservan el préstamo
primero y el orden UUID de cuentas. Caja e intereses ya reservan MOV antes de
la cuenta y toman la barrera compartida existente.

Elegida esta coordinación sobre asignar MOV anticipadamente: no consumir números
por solicitudes, rechazos o nada debido, ni duplicar el motor de numeración.
Compromiso: las transferencias y pagos desde cuentas se serializan por tenant/MOV
frente a sus demás emisores mientras dura la transacción. No se bloquean otros
tenants mediante un mutex global. No se añaden reintentos: se elimina la inversión
identificada, conservando errores de negocio, intención e idempotencia.
Sin cambios SQL, contratos API, importes, allocations, contabilidad ni reversos.
[Mapa y recertificación](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md).

## Continuidad obligatoria entre agentes de IA — 2026-10-20

Por instrucción expresa del propietario, Codex, Claude y cualquier otro agente
trabajan sobre un contexto común del proyecto. Los resultados no pueden quedar
únicamente en un chat: cambios, decisiones, pruebas, pendientes y límites de
autorización se mantienen en su documento dueño, preservando trabajo paralelo.
Se reutiliza la capa documental existente, sin registros separados por agente ni
duplicación del estado. El protocolo canónico está en
[AI_CONTEXT](AI_CONTEXT.md#continuidad-y-trabajo-conjunto-entre-agentes), enlazado
desde AGENTS.md y CLAUDE.md. No amplía el alcance autorizado de ninguna tarea.

## Lenguaje visual compartido desde Suscripciones

Los patrones de presentación comunes viven en shared/styles/experience y se
emiten desde styles.scss. Las pantallas usan los componentes y clases existentes;
los tokens visuales no autorizan acciones ni resuelven estados. Se conservan
layouts propios, tablas compactas y controles nativos. Los mínimos accesibles en
móvil y alto contraste prevalecen sobre densidad local. Evitar copiar hojas de
Suscripciones por módulo. [Contrato visual](../frontend/docs/VISUAL_FOUNDATION.md).

## Onboarding Cloud: guía persistente, configuración existente

Decisión: usar un documento nullable versionado en organizations (schema154,
autorizado localmente) para el progreso, con organización y permisos de la sesión.
Reutilizar Empresa, Sucursales, Usuarios/Roles y readiness; no replicar formularios,
provisioning o validaciones. Empresas anteriores no se inscriben automáticamente.
Motivo: reanudación entre sesiones y dispositivos sin usar auditoría como almacén
ni confundir un recorrido opcional con certificación operativa. Completar la guía
no concede privilegios, suscripciones o escritura del negocio.
[Diseño](../backend/docs/onboarding/design.md).

Formato ligero ADR: decisión, motivo y consecuencia estable.

## D-001 Monorepo modular

Backend, frontend, DB y deployment coexisten para versionar contratos,
migraciones y releases juntos. Móvil es cliente independiente del contrato;
no redefine reglas backend.

## D-002 Backend y PostgreSQL son autoridad

Angular no calcula reglas financieras ni autoriza transiciones. PostgreSQL
protege restricciones, locks, RLS e integridad; backend coordina casos de uso.

## D-003 Identidad y legalidad

`PERSON` requiere `CEDULA`; `COMPANY` requiere `RNC`. Identidad legal se
preserva/bloquea donde ciclo de vida ya lo exige.

## D-004 Pagos y calendario

Waterfall fijo: mora, interés, cargos, capital. `MONTHLY` conserva fecha ya
ajustada. Pagos, asignaciones y recibos son hechos/snapshots históricos; void
crea efecto compensatorio, no borra original.

## D-005 Una función operativa efectiva

Rol concede acciones; función define actividad operativa. Usuario tiene una
función efectiva, con vigencias no solapadas. Cajero conserva identidad humana
por tenant; maker-checker impide autoaprobación.

## D-006 Tenancy defendido en profundidad

Tenant se resuelve en backend. RLS/FORCE RLS y claves tenant-scoped son parte
del modelo; modo local no los elimina.

## D-007 Migraciones y baseline canónico

**Ampliación obligatoria del propietario, 2026-10-31:** la validación satisfactoria
local congela todo baseline/upgrade y sus componentes, no solamente el SQL ni
las versiones publicadas. No depende de commit ni despliegue. Principal y Admin
mantienen secuencias e historiales independientes; toda corrección posterior
requiere el siguiente upgrade. Se prohíben la reescritura de historia, el
rebaseline retroactivo, el reinicio del ledger y el recálculo de huellas para
ocultar modificaciones. Los catálogos acumulativos incorporan versiones nuevas
sin alterar las referencias históricas. Motivo: una prueba local aprobada ya
establece un contrato reproducible de instalación y actualización.

El [control obligatorio de cambios](DATABASE_HISTORY_IMMUTABILITY.md) reutiliza
las comprobaciones oficiales existentes; no introduce otro ledger, hashes
paralelos ni cambios en migraciones. Los agentes actúan solo localmente y nunca
migran ni modifican producción.

Toda versión de schema es inmutable desde que se crea y queda lista para
aplicar, aunque todavía no se haya publicado. Esto incluye su migration,
preflight y verify: ningún cambio posterior edita una versión existente,
incluidas versiones antiguas como 100 o 144. Toda corrección, ajuste o retirada
se implementa en una versión nueva (`NNN+1`) y se aplica en el próximo upgrade.
Fresh install restaura baseline más reciente; upgrades preservan historia.
Cambio schema exige migration, verify, manifest/checksum,
`EXPECTED_SCHEMA_VERSION` y matriz relevante.
`schemaSha256` se calcula desde el backup distribuido, omitiendo únicamente
las líneas aleatorias `\\restrict`/`\\unrestrict` de `pg_restore` 17. El SHA-256
del archivo completo se conserva sin normalización. Los baselines sustituidos
se archivan con nombre `algocredito_baseline_vNNN_before_*`, nunca como full.

Una base v1 original sin `schema_migrations` se reconoce por firma estructural
de PostgreSQL 17, sin mirar datos. Solo entonces se aplica 002 para crear
ledger real; cualquier otro esquema sin ledger se rechaza. Inventario de
migraciones exige versiones numéricas únicas y continuas antes de escribir;
preflight se descubre por versión y se ejecuta en modo solo lectura, sin lista
cerrada en el script. Diagnósticos históricos 037, 038 y 041 usan tablas
temporales no persistentes. Antes de v82 la columna checksum no existe; a
partir de v82 se sellan archivos ejecutados y los ya aplicados sin huella
quedan marcados como observados.
Una migración publicada que no cumple una regla introducida después (por
ejemplo, la reejecución de la 141) no se reescribe: queda exenta en la prueba
por su SHA-256 exacto, no por nombre, y cualquier corrección va en una
migración nueva. Así una base que ya la registró nunca la rechaza por huella.
Verificaciones históricas hasta v136 solo se ejecutan sobre el esquema final:
algunas fueron escritas para versiones posteriores o quedaron obsoletas.
Desde v137 cada nueva verificación corre inmediatamente después de su SQL,
además de verificar la versión final antes de otorgar privilegios.

## D-008 Contabilidad operativa y conciliación bancaria

Caja, banco, gasto y nómina se asientan en el mayor común mediante hechos con
origen único; el movimiento físico no crea un segundo asiento de gasto.
Cada banco operativo se vincula a una hoja contable de activo real e inmutable.
Conciliaciones cerradas impiden asientos bancarios retroactivos hasta su fecha.
El pago automático de nóminas con adelantos se rechaza mientras no exista un
hecho contable de desembolso y compensación de esos adelantos.

El salario base de un empleado corresponde a su frecuencia de pago. Al
calcular una nómina se convierte, en centavos, a la frecuencia del período
(mensual 12, quincenal 24, catorcenal 26, semanal 52 períodos anuales).
Los días trabajados prorratean el resultado; topes mensuales y escalas se
ajustan al período. Los conceptos fijos conservan su importe por ejecución.
Una nómina aprobada o cerrada nunca se recalcula automáticamente.

## D-008 PostgreSQL decide integridad

No sustituir constraints, exclusiones, locks o RLS por validación Angular. Una
regla financiera/operativa crítica se cambia solo con defecto reproducible,
migración y pruebas reales.

## D-009 AlgoBack es autoridad comercial del catálogo

Nombre, precios, límites y módulos de cada plan los publica AlgoBack y se
aceptan sin compararlos con valores locales; AlgoCrédito solo valida
compatibilidad técnica (forma, códigos, módulos conocidos, coherencia de
precios). El catálogo de venta nunca concede módulos ni límites: eso lo hace el
entitlement confirmado. Contratar o cambiar de plan confirma el catálogo con
AlgoBack en el momento.

El catálogo opcional `internal_full` usa esa misma ruta y forma; la política
técnica distingue códigos legibles de códigos seleccionables por clientes.
Los cuatro comerciales conservan precios positivos y selección ordinaria.

## D-010 Un paquete de release compilado una vez, sin etiquetas de Git

Las pruebas y el build se hacen una sola vez en el equipo del desarrollador
(`package-release.sh`) y el servidor recibe un único `.tar.gz` con backend
compilado y sus dependencias de producción ya instaladas, frontend compilado,
migraciones con baseline y scripts. El servidor no compila, no ejecuta
`npm ci` ni scripts de ciclo de vida, y no necesita Chromium ni usuario de
build: menos piezas, misma huella en todos los servidores y una instalación
que se puede hacer a mano. Por eso el empaquetado rechaza dependencias con
código nativo o específicas de sistema operativo.
La identidad del paquete es su contenido: `SHA256SUMS` enumera cada archivo y
`RELEASE.json` declara el hash. La firma de publicación es opcional para no
obligar a operadores pequeños a administrar claves; si el paquete incluye
`RELEASE.sig`, el servidor la verifica con una clave confiada antes de usarlo.
Sin firma, la huella detecta alteraciones accidentales, por lo que el paquete
debe transferirse desde un origen confiable (por ejemplo, SSH). El checkout
debe estar limpio; el commit es informativo y las etiquetas no intervienen. El
servidor vuelve a comprobar el contenido instalado antes de activarlo o hacer
rollback.
En el servidor un release es una carpeta completa `/opt/<slug>/releases/<id>`;
`current` y `previous` son enlaces y activar es un rename atómico. Aplicación
(backend, frontend y esquema) se actualiza junta con `update.sh`; la
plataforma solo la cambia `install.sh`. La base no es un release: se respalda,
se migra antes de activar y no tiene rollback. El layout por componente
anterior se adopta una vez, copiándolo, y sus rutas pasan a enlazar `current`.

## D-011 Compatibilidad aplicación ↔ esquema declarada en el paquete

`RELEASE.json` declara `minimumSchemaVersion`/`maximumSchemaVersion` (por
defecto la migración más alta del paquete). `update.sh` rechaza un paquete más
antiguo que la base y migra antes de activar; si falla tras migrar no vuelve
atrás (la versión anterior no conoce el esquema) y exige corregir hacia
delante. `rollback.sh` compara ese rango con `schema_migrations` antes de mover
`current` y nunca migra.

## D-012 Plan de cuentas jerárquico sobre perfil versionado

La contabilidad de cada empresa parte de una configuración (`accounting_settings`)
y de una plantilla de catálogo global, versionada por perfil y edición e
inmutable: un cambio es una edición nueva. `RD_LENDING_SME` es el catálogo
estándar de AlgoCrédito para prestamistas y financieras no sujetas al catálogo
regulatorio de la Superintendencia de Bancos; no se presenta como obligación
legal. `CUSTOM` y `RD_SB_SUPERVISED` existen en el modelo sin plantilla. El
catálogo existente se convirtió en árbol en la misma tabla (sin fuente
paralela): `account_type` es la clase, `normal_balance` la naturaleza (no se
deduce de la clase: contracuentas) y `allows_posting` el posteo. Una sola
función de base de datos siembra desde la plantilla, para la migración y para
el alta; lo personalizado por la empresa no se borra ni se renombra.

## D-013 Diario general sobre el mayor existente

El diario de partida doble es `accounting_journal_entries`/`_lines`: no hay un
segundo libro ni saldos editables; todo saldo sale de líneas asentadas. El
diario solo contiene asientos POSTED/REVERSED: un asiento manual o de apertura
nace como documento en borrador fuera del diario y lo asienta otra persona por
una función de la base (maker-checker, cuadre, período y guardas de siempre).
La numeración es una secuencia global, única y creciente por empresa (puede
tener huecos): una por empresa volvería a serializar los asientos que la 136
dejó concurrentes. El cierre blando admite solo ajustes manuales y de
apertura; un período cerrado, ninguno.

## D-014 La cartera es el subledger; el mayor la refleja por posiciones

Préstamos, cuotas y pagos deciden lo que el cliente debe; Contabilidad no
duplica el motor financiero. El motor contable compara lo que la política de la
empresa manda reconocer con la posición del préstamo, derivada de los
componentes de sus hechos vivos, y asienta la diferencia (devengo, cargos,
amortización, realización, provisión). La base verifica cada ajuste contra la
posición y su efecto al COMMIT, y nunca deja una posición negativa. La política
es de la empresa y versionada: base devengada por defecto, sin suspensión ni
tramos de provisión regulatorios impuestos. Las comisiones que forman parte del
rendimiento se difieren y se reconocen por interés efectivo, de modo que el
costo amortizado completo no exige cambiar el modelo. Una reestructuración no
inventa ingreso: lo capitalizado no reconocido queda por realizar. El castigo
usa primero la provisión y exige dos personas; lo cobrado después es
recuperación.

## D-017 Estados financieros derivados y presentación por mapeo

Los estados se calculan al consultarlos desde las líneas asentadas: no hay
saldos ni estados guardados que puedan divergir del diario. La estructura de
presentación es de la empresa (líneas con clave propia y mapeo por nodo del
árbol), sembrada desde su propio plan, para que el catálogo evolucione sin
tocar reportes. Mientras no existan asientos de cierre, el resultado no
trasladado se presenta en patrimonio como resultado de ejercicios anteriores
y del ejercicio. El flujo de efectivo usa método directo: la variación de
efectivo de cada asiento se reparte entre sus contrapartidas, clasificadas por
reglas de cuenta, rol semántico, clase o tipo de operación, no por numeración.
Una moneda por estado, sin conversión.

## D-018 Cierre anual, adopción y conservación contable

El cierre anual es un par de hechos contables del propio registro de cierre:
cierre de resultados por sucursal el último día (así el balance de cada
sucursal sigue cuadrando) y traslado a resultados acumulados el primer día del
siguiente; revertirlo es reversar ambos con enlace. La base, no la pantalla,
rechaza hechos y asientos dentro de un ejercicio cerrado.
Una empresa con historia adopta la contabilidad por una estrategia explícita:
saldos de apertura a una fecha de corte (lo derivado se recalcula al aprobar y,
si cambió, se rechaza) o reconstrucción desde hechos canónicos por lotes
reanudables, siempre con integridad comprobada y doble firma. Los hechos sin
asiento previos al corte se anulan con auditoría y cuentan como cubiertos; su
operación ya no se anula (fallo cerrado) porque su efecto vive en la apertura.
La conservación mínima de 10 años se protege en la base con guardas de borrado
y un catálogo global inmutable; la depuración de lo vencido es un procedimiento
de operación, no una acción de la aplicación. La salud contable es de la
empresa (`/accounting/health`); la de plataforma es una función de base que
recorre empresas con su contexto de RLS, sin tocar el contrato M2M existente.

## D-016 Fiscalidad dominicana como capa sobre el mayor

Contabilidad financiera y fiscalidad se relacionan por mapeos, no por identidad:
el plan de cuentas no es un catálogo fiscal. Los formatos de envío (606, 607,
608, 609) se originan en comprobantes fiscales ligados a su hecho de negocio y
a su asiento, y se concilian con el mayor en vez de inferirse de saldos. El
IR-2 parte del mayor mapeado a anexos y líneas configurables por ejercicio y
suma ajustes fiscales (no deducibles, depreciación fiscal, exentos) que viven
fuera del mayor. Perfil, códigos y tratamientos son de la empresa y
versionados; solo el interés de préstamos trae un valor de partida (exento de
ITBIS). Los tipos e-CF quedan modelados y marcados sin transmitir: firma y envío
a la DGII requieren infraestructura que aún no existe. AlgoCrédito exporta,
valida y deja huella; la presentación la hace la empresa y la registra.

## D-015 Primer cobro web con AlgoBack

Solo el propietario pide el primer cargo inmediato mediante acción explícita.
Backend comprueba suscripción activa, tarjeta recurrente, ausencia de cobro
aprobado y fecha automática todavía futura en RD. El comando usa operación
durable: reintentos conservan su Idempotency-Key; un primer cargo aprobado o
pendiente impide crear otro. Renovaciones y e-CF quedan en AlgoBack.

## D-019 Prevalidación de métodos de pago para contratar con AlgoBack

Según la respuesta oficial de AlgoBack del 2026-10-02, antes de contratar la
interfaz crea una payment-session nueva con `proposito: elegir_tarjeta` y el
navegador consulta directamente `GET /pago-externo/metodos-pago`. Ese GET solo
devuelve tarjetas activas y no permite determinar por sí solo vigencia o
aptitud. Por la regla comercial aprobada de selección automática, la UX exige
verificación explícita de #13 e ID coincidente con aptitud fresca de #21. Una
lista no vacía o el flag predeterminada ya no habilitan por sí solos. Al entrar
se consulta automáticamente; errores y metadata insuficiente mantienen la
selección bloqueada con reintento. Antes de crear o cambiar una suscripción, el backend hace
la consulta firmada `GET /api/w/clientes/:tenant_id/metodo-pago` y solo envía
`POST /api/w/suscripciones` cuando `apta_para_cobro` es verdadero. AlgoBack
selecciona la predeterminada o, si no hay, la tarjeta activa más reciente, y
calcula el vencimiento en hora de República Dominicana. No se persiste la
respuesta ni se confía en flags del navegador. La consulta y creación son dos
llamadas separadas, no una operación atómica. El alta de tarjeta conserva el
propósito `agregar_tarjeta`.

Un rechazo previo a #2 no retira la prueba de registro: el link PENDING vacío
es preparación local, no contratación. Un ID remoto o cualquier operación de
alta mantienen el requisito de entitlement confirmado, incluso si el resultado
es incierto. Billing proyecta tarjeta/ciclo/fecha/importes desde #4 y no conserva
una ausencia de tarjeta que contradiga una confirmación remota nueva.
Un comando de estado solo deja de estar pendiente cuando #4 devuelve el estado
solicitado (cancelar admite cancelada_pendiente o cancelada). Un GET antiguo
no abre la posibilidad de otro comando incompatible.

La respuesta oficial añade `DELETE /pago-externo/metodos-pago/:id`, autorizado
solo por una sesión nueva `eliminar_tarjeta`. El navegador usa el ID real y
refresca la lista tras éxito. AlgoBack es autoridad de restricciones y errores;
no se simula una eliminación local. La misma sesión puede listar métodos y
marcar la predeterminada según el contrato. Los métodos del tenant son
distintos de `tarjeta_recurrente` en suscripción; este último viene de
`GET /api/w/suscripciones/:id`.

La verificación server-side, la vinculación por ID de la tarjeta de renovación,
sus dependencias y la sustitución atómica requieren un contrato verificable
del proveedor. #21 actual no informa verificación; #4 solo expone una máscara
y #17 cambia predeterminada. No se infiere una sustitución ni se certifican
esas garantías mediante simuladores. La eliminación conserva la sesión
eliminar_tarjeta y el DELETE remoto; un rechazo de uso bloquea en UI solo el
ID rechazado. No se representa ese bloqueo visual como enforcement backend.

## D-020 Plan interno FULL solo como suscripción remota

`INTERNAL_FULL` / `internal_full` procede del catálogo AlgoBack existente,
cuesta cero y concede los módulos/cupos mediante el entitlement confirmado
ordinario. No es seleccionable por clientes, no se publica en tiendas y no
admite suscripciones locales. Billing centraliza su presentación sin controles
comerciales. La API M2M existente puede vincular una suscripción remota con
identidad del tenant comprobada, actor firmado, motivo y auditoría; no asigna
planes en AlgoBack. El administrador remoto debe gestionar asignaciones,
cambios y revocaciones, que la reconciliación confirma en AlgoCrédito.
No se altera ningún permiso ni invariante financiera por tener acceso FULL.

## D-021 Entitlements canónicos y contrato técnico compartido

La selección de autoridad y vigencia conserva el resolver de suscripción
existente; `getEffectiveEntitlements` expone su resultado canónico para todos los
consumidores de autorización. Features son inclusión; escribir exige además
vigencia, RBAC y reglas de negocio. Cupo `null` significa ilimitado, nunca
desconocido. Código incompatible o proyección ausente no concede derechos.

La sesión y detalle incluyen `entitlements` como extensión aditiva. Los campos
anteriores y predicados públicos se conservan durante la migración. El catálogo
tipado de claves/fronteras reside en backend y genera su vista frontend, con
verificación de drift. Angular consume flags/cupos backend; no decide vigencia
por precio ni nombre. Reportes/móvil siguen siendo núcleo, y multisucursal es
capacidad derivada del cupo existente, sin nuevos paywalls.

## D-022 Ownership de headers y health operacional

Nginx emite una sola copia de las políticas comunes públicas (HSTS, DENY,
nosniff, referrer y permissions). Backend conserva Helmet para acceso directo
de loopback y define la CSP específica del documento API; el proxy oculta su
copia original para transmitir ese mismo valor una sola vez. La CSP del
frontend nunca se agrega a documentos API. Errores sin upstream reciben una
CSP restrictiva. API/interno no se comprimen; estáticos sí.

La verificación HTTP operacional requiere 2xx y JSON `status:"ok"`: status,
verify y gate usan el helper one-shot; update mantiene su espera de systemd y
presupuesto configurables. HTTP 200, HTML o JSON de arranque no constituyen
readiness. Sólo una restauración real puede sellar `restoreTestedAt`, y una
fixture local no certifica el backup productivo ni altera su archivo de estado.

## D-023 Códigos consecutivos de empleados

Las altas nuevas usan `EMP-00001`, consecutivo permanente por empresa. Se
genera dentro de la transacción de creación, serializando por empresa con
advisory lock y conservando el UNIQUE existente. Las bajas no liberan números;
una transacción revertida no consume uno. Códigos anteriores y snapshots
permanecen intactos; no se reescribe historia laboral por cambiar el formato.
El mecanismo usa los expedientes existentes, sin nueva migración.


## D-024 Integridad del core y dependencias financieras posteriores

P0-1 (2026-10-04) fortalece los motores existentes sin cambiar schema 145.
Un recálculo no cambia el método pactado ni elimina cargos pendientes. Un
payoff por capital no los condona: se rechaza y se usa el cobro normal del
saldo. La mora no reduce el calendario ni puede cerrar deuda todavía viva.

La aprobación de un workout se refiere a los términos/saldo solicitados.
Si cambiaron, su aplicación cancela y audita esa solicitud; una nueva deberá
aprobarse con valores actuales. Un reverso de cobro no puede sobrescribir
un workout, cambio de tasa o castigo posterior. Se bloquea cuando no existe
un flujo compensatorio seguro, preservando original e historia.

El orden de nuevos cobros refleja aplicación serializada por préstamo,
no hora de inicio de una transacción que esperó. No se reescribe historia
anterior ni se supone que una clave sin huella demuestra igualdad de contenido.
Evidencia: [P0-1](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## D-025 Reconciliación y replay operativo de Caja

P0-2 (2026-10-04) conserva el dominio y schema 145. Desactivar un método
no elimina los cobros ya confirmados del esperado. Una clave de movimiento,
transferencia o declaración no acepta términos diferentes silenciosamente;
se rechazan con 409 usando el hecho persistido o la huella del snapshot.
Repetir un comando autorizado ya confirmado no crea dinero ni otro cierre.

Un reverso manual o de cobro verifica disponibilidad de las mismas denominaciones
antes de compensar; no se inventa un flujo comercial para devolver otras.
El detalle de transferencia respeta participación/view-all y sucursal,
igual que el listado. No se alteran waterfall P0-1, tolerancias, políticas
de cierre tardío, accounting ni RBAC.
[ADR-014](../backend/docs/cash/adr/ADR-014-replay-y-reconciliacion-operativa.md)
y [evidencia P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## D-026 Referencias legibles para períodos de nómina

Los períodos nuevos usan `NOM-AAAAMM-NN`, donde AAAAMM corresponde al mes de
inicio del período y NN es consecutivo por empresa/mes (`01`, `02`, ...).
La reserva usa un advisory lock dentro de la transacción de creación; períodos
anulados conservan su número y no se reutiliza. Al superar 99, el consecutivo
crece sin truncarse. Referencias históricas, recibos, snapshots y asientos no
se reescriben. Es un cambio de identificación, no de cálculo ni de contabilización.

## D-027 Bonos puntuales y base configurable por deducción

Un bono puntual se registra como ingreso manual configurado (`EARNING` /
`MANUAL`) y se asigna a empleados durante el cálculo de un período. No se
convierte en salario recurrente. Cada deducción porcentual o progresiva puede
declarar los códigos de ingreso que forman su base. `NULL` conserva la fórmula
histórica; una lista explícita limita la base a esos ingresos; `[]` significa
base cero. Así un mismo bono puede formar parte de una deducción y no de otra.
El sistema no codifica una regla fiscal/laboral sobre qué bono tributa; la
empresa define las bases con su asesoría. El cálculo guarda en cada línea una
foto de la base realmente usada. Schema 153 incorpora la configuración y ese
snapshot sin reescribir las migraciones anteriores.

## 2026-10-04 — Libros por moneda y replay contable semántico (P0-3)

Mayor y Diario legacy no suman monedas heterogéneas: consulta explícita por
moneda, o moneda base del backend al omitirla. Devolver moneda efectiva
evita interpretar USD como DOP. Exportación mixta exige filtro, manteniendo
formulario/endpoint existentes; no se inventa conversión FX ni se convierte
el total nominal mixto en una cifra financiera válida.

La clave de creación manual se vincula al contenido normalizado del documento
persistido actual y actor. Se reutilizan advisory lock, row lock, documento y
líneas; contenido incompatible devuelve 409. No se añade un fingerprint o
historial paralelo de payload ni migración por comodidad. El preparador
conserva edición de DRAFT y otro usuario conserva aprobación.

Los tres defectos multimoneda P0, lectura concurrente del Mayor P0 y replay P1 se reprodujeron en PG antes de
corregir; el core de posting/productores/schema145 se conserva.
[Detalles y evidencia](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

## 2026-10-04 — Reparto persistido y aceptación física P0-4

El abono parcial a capital conserva su allocation usando installment NULL
existente. Se reutilizan snapshot/reverso/calendario y controles monetarios
BigInt; no se cambia el motor de cuotas. La igualdad de totales persistidos
se comprueba antes de emitir recibo y registrar contabilidad del nuevo pago.
El cierre de una gaveta vacía acepta conteo CASH0 sin una línea ficticia de
billetes, manteniendo controles para importes no cero y diferencias.

Una consulta nominal de conciliación no puede sustituir evidencia física:
la guarda SQL actual impide cerrar cuando inventario0/control100 aunque Caja
haya aceptado cobro/cierre nominal. La aceptación queda FAIL y P0-4 BLOCKED.
No se inventa una regularización, billetes o regla para el propietario, ni
se cambia una migración publicada. El contrato de ese circuito y su historia
requieren resolución compatible y cobertura antes de retirar el bloqueo.
[Informe y evidencia](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md).

La corrección de allocation conserva compatibilidad de la lectura de
amortización: movimiento principal sin cuota sigue visible una vez, también
VOIDED después del reverso. Se ajusta únicamente su filtro de consulta; no
se cambia calendario, saldo ni UI. Regresión real reprodujo la omisión
antes del ajuste y comprueba ambas lecturas después.

## 2026-10-04 — Custodia del responsable sin excepción nominal (P0-4.1)

Se aplica la opción B existente: OWNER puede operar su gaveta; el custodio
es `cash_sessions.responsible_user_id`, no el usuario que se nombre cajero
posteriormente. ADR-015 sustituye solo la excepción antigua de ADR-002 punto5
porque F04-03 demostró incompatibilidad con la reconciliación física.
Recibido/cambio se declaran y escriben en el libro existente; si faltan,
422 CASH_DENOMINATION_REQUIRED antes del payment. Desglose incorrecto aborta
toda la transacción. Conteo no sustituye inventario, ni ajustes contables
ni billetes implícitos. El reverso compensa notas originales disponibles
incluso después del cierre, conservando snapshot. Accounting sigue estricto.
Schema145 sin migración, sin reparación histórica ni cambio bancario.
[ADR-015](../backend/docs/cash/adr/ADR-015-custodia-fisica-de-la-jornada.md).

## 2026-10-04 — Financial Core Protected, protección documental

Se declara **FINANCIAL CORE PROTECTED** sobre el estado financiero certificado
P0-1/P0-2/P0-3/P0-4.1, producto 1.3.12/schema145. Por ajuste explícito del
usuario, es un SOFT PROTECTED BASELINE: inventario y reglas para personas y
agentes, sin hashes obligatorios, bloqueo de CI/release o inmutabilidad técnica
del source. No cambia comportamiento financiero ni certificación productiva.

Prompts genéricos no autorizan editar el core o reducir su evidencia. Solo una
autorización humana específica para un defecto/requisito permite un cambio
mínimo, seguido de reproducción, regresiones P0-1/P0-2/P0-3/P0-4, PostgreSQL
completo y actualización de auditorías antes de declarar protegido nuevamente.
Política única y procedimiento: [Financial Core Protected Baseline](FINANCIAL_CORE_PROTECTED_BASELINE.md).
Paths/dominios/clasificación: [inventario documental](FINANCIAL_CORE_SCOPE.json).

## 2026-10-05 — Financial Core Protected por semántica

Se corrige el alcance de la protección: protege la semántica financiera
certificada, no congela archivos compartidos completos ni bloquea por path.
Cambios separados de plataforma y autenticación pueden editar un archivo
compartido cuando preservan contratos, datos, comportamiento e invariantes
financieras. Una migration legítima no financiera puede actualizar
`EXPECTED_SCHEMA_VERSION` y el manifiesto global `database/algocredito_baseline.json`;
se mantiene la integridad de migrations y la regresión financiera global. Las
migrations financieras históricas listas/aplicadas siguen inmutables.
`BLOCKED BY PROTECTED FINANCIAL CORE` aplica solo si el cambio altera
semántica certificada y falta autorización específica. Política:
[Financial Core Protected Baseline](FINANCIAL_CORE_PROTECTED_BASELINE.md).

## 2026-10-05 — Passkeys con UV sobre identidad y sesiones existentes

WebAuthn se verifica mediante SimpleWebAuthn fijado en lockfiles, sin parser ni
criptografía productiva propios. RP/origins derivan exclusivamente de WEB_URL
confiable. Credential discoverable con UV obligatorio permite login sin otra
contraseña/TOTP y satisface MFA; no se atribuye certificación AAL3 ni proveedor
de sincronización a partir de metadata. Password+TOTP permanece disponible.

Credenciales pertenecen a users globales; no contienen roles ni tenant. Las
memberships siguen decidiendo empresas accesibles. Primera passkey exige
password+TOTP reciente; recovery o fecha MFA sin procedencia no autoriza
bootstrap. Después puede usarse passkey+UV para step-up. Máximo4 activas bajo
lock del usuario, challenge de un uso ligado a DPoP/sesión y prueba SELECT
consumida dentro de la transacción de sesión existente. Revocar preserva
historia e invalida todas las sesiones/pruebas vía auth_version global.

BE/BS normativos se conservan; contador synced no impone monotonicidad inválida,
pero mantiene verificación criptográfica estricta, máximo observado y auditoría
de anomalías. Device-bound usa la política de contador de la biblioteca.
Schema146 es aditivo exclusivamente de autenticación y no cambia semántica
financiera. Contrato/pruebas: [Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).


## 2026-10-05 — Separar rechazos de factores, sesión y quotas

Un TOTP/passkey inválido durante una operación autenticada no invalida la
sesión principal. Clasificar por ruta y código existente; no refrescar ni
repetir intentos de factores.429/5xx/red tampoco revocan el vínculo DPoP al
renovar/restaurar.401 terminal conserva logout y revocación existentes.

Se reutiliza el limiter20/15min con key por operación estática e identidad
server-side, sin aumentar cuotas ni aceptar identificadores del body como
key. Nginx local exige confianza loopback, no trust proxy indiscriminado.
Username real visible y autocomplete estándar separan password/OTP; no
campos falsos ni autocomplete=off. UV/rk required, TTLs y schema146 se
conservan. La certificación integral espera AutoFill Safari real; YubiKey5
NFC con PIN confirmado también necesita hardware real. [Evidencia](../backend/docs/MFA_PASSKEY_SESSION_AUDIT_1_3_16.md).

## 2026-10-06 — Segregación en la revisión de préstamos

La revisión `POST /loans/:id/review` aplica la regla ya vigente en clientes y
workouts: el creador no propietario no aprueba ni rechaza su solicitud (403
`LOAN_SELF_REVIEW_FORBIDDEN`). OWNER queda fuera porque su autoaprobación es
política explícita (`ownerAutoApproveLoans`). Es un control de autorización
dentro del flujo existente, sin segundo motor, schema ni cambio de semántica
financiera. Anulaciones, condonaciones, reversos de caja, nómina, desembolso y
cambio de tasa siguen en un paso hasta decisión de negocio.
[Matriz](../backend/docs/APPROVALS_SOD_AUDIT_1_3_16.md).

La excepción del propietario en la revisión manual es la de clientes y
workouts, independiente de `ownerAutoApproveLoans`, que solo decide si su
solicitud nace aprobada cuando se exige una aprobación. Cambiarla es decisión
de negocio pendiente.

## 2026-10-06 — Reautenticación según la política canónica de cada operación

El reverso de desembolso aplica la reautenticación que declaran catálogo,
prueba y manual operativo. Se hace en un middleware de ruta posterior al
permiso que reutiliza la verificación de MFA para acciones sensibles en su
propia transacción (el fallo de TOTP cuenta para el bloqueo) y retira las
credenciales del cuerpo: el servicio financiero y su contrato no cambian y las
suites P0 que lo invocan siguen intactas. El permiso canónico es
`financial.disbursements.reverse`; el catálogo se alinea sin ampliar acceso.
La reapertura de fecha operativa conserva permiso, motivo y auditoría, como su
módulo, el manual y la reapertura de período (D-018); el catálogo que pedía
reautenticación estaba obsoleto. `REAUTHENTICATION_FAILED` de operaciones que
reautentican en la petición es credencial rechazada, no sesión caducada.

## 2026-10-06 — Garantías: scope de recurso y consistencia de metadata

Se corrigen defectos demostrados en la implementación existente, sin otro
modelo ni cambio financiero: tenant-only no autoriza validar o acceder a
archivos fuera de cartera/sucursal. Si persona/bien ya está vinculado, el scope
proviene del préstamo visible; si no tiene vínculos, del cliente visible.
Validación y cambios globales requieren acceso a todos los préstamos activos
afectados. Se conserva privacidad de archivados de `customers`.

Las versiones de documentos se asignan bajo lock del destino. Al crear vínculo
de garante se bloquea persona antes del préstamo y se copia validación vigente,
evita el snapshot desactualizado VALIDATED tras rechazo concurrente y conserva
el orden de locks de validación global. `estimatedValue` conserva cero/rango,
pero rechaza más de dos decimales mediante helper actual. Payload de persona y
vínculo se separan sin relajar DTO estricto. Codeudor, reuse entre prestatarios,
moneda/tasación y liberación requieren definición de negocio. No se cambian
readiness, Loans ni semántica financiera protegida.
[Auditoría](../backend/docs/GUARANTORS_COLLATERAL_AUDIT_1_3_16.md).

## 2026-10-07 — Collections consume autoridades; DEFAULTED no equivale a mora

En mora es un filtro operacional backend sobre cuotas activas vencidas con saldo
persistido y fecha del tenant, sin declarar DEFAULTED ni recalcular deuda.
Se conserva el lifecycle certificado. La etiqueta formal evita presentar ese
estado como sustituto de atraso. Lista y count comparten predicado y scope.

Historia aging/assignment se lee con asignación actual y sucursal actualmente
autorizada, manteniendo snapshots/eventos originales; haber sido gestor no concede
acceso permanente. CSV cartera reutiliza controles canónicos de exportación y
timeline exige permiso específico para gestiones/promesas/acuerdos.

OPEN vencida puede aparecer como promesa vencida sin mutar su estado. Pago real no
se asocia arbitrariamente a una promesa: matching, cumplimiento parcial/resolución,
waiver maker-checker y DEFAULTED/rehabilitación requieren decisiones de negocio.
No se crea scoring ni workflow nuevo en esta auditoría.
[Evidencia y límites](../backend/docs/COLLECTIONS_OPERATIONS_AUDIT_1_3_16.md).

## 2026-10-07 — Idempotencia semántica del desembolso (DIS-01)

Autorización explícita del usuario, limitada a DIS-01. La clave de un
desembolso identifica una operación: el replay compara la solicitud validada
(con defaults) contra los hechos ya persistidos —actor, método, motivo, caja si
el reintento la nombra y billetes agregados—, igual que Caja compara sus
movimientos y Pagos su huella con notas y actor. No se añadió columna: los
hechos persistidos bastan y sirven también para la historia, sin inventar
huellas; un efectivo anterior a los billetes obligatorios no se compara por
billetes. Diferencia → 409 `IDEMPOTENCY_CONFLICT` (código existente), sin
efectos ni auditoría de éxito. Lock consultivo, `UNIQUE` y `request_hash`
se conservan. [Detalle](../backend/docs/DISBURSEMENT_OPERATIONS_AUDIT_1_3_16.md).

## 2026-10-07 — Totales por moneda y deuda viva en reportes

Los totales de los reportes detallados se calculan por moneda sobre el
resultado completo: con una moneda se conserva el `Total` de siempre; con
varias, la misma consulta sin página agrega por moneda (sin conversión). La
deuda que reportan vencidos, aging, proyección, capital pendiente y el panel
es la de préstamos vivos, como ya hacían bandeja, agenda, exportaciones y
análisis de cartera. Es lectura y presentación: no cambia autoridades
financieras. La población del total de DISBURSEMENTS (reversados e internos) y
del neto de CASH_MOVEMENTS queda pendiente de decisión de negocio (resueltos
después: DIS-03 opción C, REP-06 histórico; REP-07 resultó defecto técnico).
[Detalle](../backend/docs/REPORTING_AUDIT_1_3_16.md).

## 2026-10-07 — Reporte de desembolsos: opción C (DIS-03)

Decisión aprobada por el usuario. Una fila histórica de desembolso permanece
visible sea externa, interna de reestructuración o reversada, sujeta a filtros
y autorización. Los resúmenes monetarios de desembolsos se separan por moneda,
distinguen externo de interno y exponen bruto externo, reversos externos y
neto externo (bruto − reversos). External net excludes internal workout
disbursements: lo interno se informa aparte. Sin conversión FX. La
clasificación sale de `loan_disbursements.origin` y del estado REVERSED que
fija el servicio de reverso; no se añadió columna ni se tocó el core.
[Detalle](../backend/docs/REPORTING_AUDIT_1_3_16.md).

## 2026-10-07 — Movimientos de caja: reporte histórico (REP-06)

Decisión aprobada por el usuario. CASH MOVEMENT REPORTING IS HISTORICAL:
reversals do not erase prior-period cash history; a reversal affects the
reporting period in which its compensating cash event actually occurred; net
cash movement is calculated from effective signed Cash events within the
filtered period and scope. Caja deja el original REVERSED/VOIDED sin fila
compensatoria (salvo el reverso de desembolso, que ya es su propio movimiento),
así que el reporte deriva el evento de reverso de esos hechos: fecha de la
jornada para el reverso genérico y la anulación con jornada abierta, fecha del
ajuste PAYMENT_REVERSAL para la anulación posterior al cierre. Sin columna,
migración ni cambio de Caja; neto por moneda, sin FX.
[Detalle](../backend/docs/REPORTING_AUDIT_1_3_16.md).

## 2026-10-08 — Bitácora de auditoría: retención, solo añadir y cartera

Decisiones aprobadas por el usuario (opciones de diseño, no obligaciones
legales verificadas). Retención de la bitácora no contable: 24 meses; la
auditoría contable, fiscal y de castigos conserva sus 10 años. La consulta
alcanza el período conservado. `audit_logs` es de solo añadir para el rol
runtime: los dos borrados legítimos (purga por retención y supresión de la
auditoría de un cliente anonimizado o eliminado) pasan por funciones SECURITY
DEFINER del dueño del esquema, sin plazo como parámetro y atadas a la empresa
de la transacción o a la lápida del cliente; no se crearon credenciales ni un
segundo sistema. El dueño y los superusuarios conservan sus privilegios (no es
WORM). `audit.view` no amplía la cartera: con alcance de cartera asignada, los
eventos ligados por estructura a préstamos, clientes o cobros se limitan a esa
cartera; los administrativos, de seguridad y de sistema conservan su sección.
Sin permiso RBAC nuevo. [Detalle](../backend/docs/AUDIT_TRAIL_TRACEABILITY_AUDIT_1_3_16.md).

## 2026-10-08 — Reconciliación de privilegios sin ownership runtime

La autoridad migrate/restore comprueba separación del dueño y runtime antes
de cambiar ACL; incluye membresía NOINHERIT que permita SET ROLE. El dueño conjunto de la función/período conserva el derecho
UPDATE necesario para FOR SHARE; el runtime no lo recibe ni hereda al dueño.
Una base con roles mezclados requiere reparación administrativa explícita,
no ownership automático, GRANT ALL ni retirada del bloqueo contable.
Append-only de auditoría y funciones acotadas permanecen vigentes. No cambia
schema ni semántica financiera.
[Reproducción y evidencia](../backend/docs/PAYMENT_REGISTRATION_PERMISSION_REGRESSION.md).

## 2026-10-08 — Modalidades de importe en el pago de cuotas

Pagar cuotas ofrece cuota más antigua (predeterminada), varias cuotas, todo lo
vencido y otro importe; Abonar a capital no cambia. Son formas de elegir el
monto del cobro ordinario: el contexto de cuota exigible añade por cuota el
importe acumulado (`cumulativeSettlementAmount`, campo aditivo de lectura)
calculado en centavos en el orden del repartidor existente, y la
previsualización confirma cuántas cuotas completa. Se propone la cuota más
antigua y no todo lo vencido para no empujar a cobrar más de lo que el cliente
trae. No hay tipo de pago, endpoint, repartidor ni cálculo de mora nuevos.

La diferencia entre la «Mora causada» de la amortización y la mora del
formulario es de presentación: la primera es historia (incluida la cobrada y
condonada) y la segunda lo pendiente. Se nombra cada concepto y se muestra la
mora pendiente que el backend ya calculaba.

La fecha del cobro dice «Se establecerá automáticamente al registrar el pago»
(autorización explícita limitada a la aserción de texto de la prueba
protegida). Queda como tarea independiente la limpieza de mensajes técnicos en
otras pantallas. [Detalle](../backend/docs/PAYMENT_UX_AUDIT.md).

## 2026-10-08 — Número comercial consecutivo de préstamos

Decisión funcional aprobada por el usuario. Los préstamos nuevos reciben
`PRE-AAAA-NNNNNN` (mínimo seis cifras) en la misma columna `loan_number` que
ya era su referencia comercial; el UUID sigue siendo la identidad y ninguna
relación usa el número. La serie es por empresa y año (no por sucursal: una
transferencia no renumera), con el año de `organizations.timezone` en el
instante de la transacción de alta, el mismo que toma `created_at`. Se asigna
donde ya se asignaba: al crear el préstamo, y también al préstamo resultante de
un refinanciamiento o reestructuración, que es un préstamo nuevo.

Concurrencia: se reutiliza el mecanismo del código de empleado (D-023), sin
migración ni tabla de contadores: candado consultivo por empresa/año dentro de
la transacción del alta, siguiente número sobre los existentes del año y el
UNIQUE `(tenant_id, loan_number)` como última defensa. Un alta revertida no
consume número; cancelados y rechazados lo conservan; puede haber huecos y no
se promete lo contrario. Los números históricos aleatorios (diez caracteres
hexadecimales) se conservan sin backfill y se siguen buscando; el consecutivo
solo reconoce de seis a nueve cifras para que un histórico con solo dígitos
no desplace la serie (hasta 999 999 999 por empresa y año; después 409
`LOAN_NUMBER_EXHAUSTED`). El número es predecible y no autoriza nada: tenant,
RLS de sucursal, cartera y RBAC siguen decidiendo el acceso.

## 2026-10-08 — Correcciones y reversos: existing-first

Cada dominio conserva su mecanismo de corrección (anulación con snapshot de
cobro, reverso de desembolso con reautenticación, reverso de movimiento de
Caja, ajuste posterior al cierre, reverso de asiento, reaperturas con permiso
propio); no se unifican en un motor común. Lo que el catálogo de transiciones
declara sin operación (cancelar solicitudes, ciclo de promesas) y los reversos
inexistentes (workout, condonación, cambio de tasa, devolución) quedan como
decisiones de negocio. La moneda viaja en la auditoría de los hechos con
importe y la bitácora la usa (REV-01).
[Detalle](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md).

## 2026-10-08 — Segregación en la reaprobación y lecturas de empresa

Autorización limitada del usuario para controles alrededor de la reaprobación
de préstamos y del reverso de asientos manuales. Quien cambió condiciones
materiales en el ciclo vigente no las aprueba: la evidencia es la auditoría de
ediciones (`LOAN_UPDATED.sensitiveChanged`, revisión resultante) frente a la
última aprobación completa; no se creó otra tabla ni otro motor de
aprobaciones y la excepción del propietario es la ya vigente. Las
comprobaciones de integridad que son de la empresa (serie de números de
préstamo, ediciones de un préstamo trasladado) leen todas sus sucursales con
`companyWideRead`, que solo abre el filtro de sucursal dentro de la empresa y
devuelve un dato acotado. El doble control del reverso de asientos manuales
necesita estado y persistencia nuevos (migración): queda diseñado y pendiente
de autorización; el reverso actual no cambia. Una clave de condonación usada
para otra operación responde `IDEMPOTENCY_CONFLICT`.
[Detalle](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md#g-endurecimiento-de-controles-2026-10-08).

## 2026-10-08 — Maker-checker del reverso manual y evidencia duradera de SoD

Autorización específica del usuario. El reverso de un asiento manual pasa a
ser una solicitud que otra persona aprueba o rechaza, en una entidad propia
(`accounting_manual_reversal_requests`, 148) sin tocar los estados del asiento
ni el motor contable: aprobar invoca el reverso canónico en la misma
transacción; si no procede, nada queda aprobado. Se reutilizan los permisos
existentes (`accounting.journal.post` para pedir y decidir) y la separación es
por identidad, sin excepción de OWNER, por decisión de seguridad. La ruta
anterior conserva path y permiso, pero ya no ejecuta.

La segregación de la reaprobación de préstamos deja de depender de la
bitácora: `loan_term_edits` registra quién produjo cada revisión de términos
y si fue material, en la misma transacción, y vive con el préstamo. Lo
histórico se rellena solo con lo auditado que exista; donde falte constancia
solo aprueba el propietario. Ficha y bandejas leen el mismo motivo que aplica
la revisión. [Detalle](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md#h-remediación-final-de-segregación-2026-10-08-schema-148).

## 2026-10-09 — Baselines por huella semántica (DEPLOY-02, opción 3)

Decisión del usuario. El SHA-256 completo de un baseline no es
reproducible, porque las migraciones siembran marcas de tiempo y UUID
aleatorios y `pg_dump` sella su hora. Por eso:
- la equivalencia de un baseline reconstruido se decide con
  `schemaSha256` + `dataSha256` (datos normalizados), versionados en el
  manifiesto y en un registro;
- el SHA-256 sigue sellando el artefacto concreto que viaja en el paquete;
- un `.backup` presente nunca se reemplaza, y si no coincide falla como
  antes;
- los privilegios no viajan en el baseline, así que un esquema igual implica
  privilegios iguales tras `runtime-privileges.sql`.

No se versionan binarios.

[Detalle](../database/README.md#baselines-reproducibles-desde-un-checkout-limpio-deploy-02).

## 2026-10-09 — Vigencia push y poda con una sola autoridad (13.4)

Autorización limitada del usuario.

**Vigencia push.** Una entrega push vale 7 días desde su creación. Al
vencer termina SKIPPED con `DELIVERY_EXPIRED`, el estado terminal que ya
existía, sin estado nuevo ni migración de datos. Ningún tipo de aviso
depende solo del push: todos están en la bandeja, y el correo de seguridad
tiene su propio canal.

**Una sola autoridad de poda.** Se corrige la función de base en lugar de
mantener dos reglas, una en TypeScript y otra en SQL. `pruneInbox` la llama,
y la migración 151 solo toca esa función y su EXECUTE.

**Atraso.** Se resume en el mantenimiento diario con una advertencia
agregada, no con avisos, para no crear recursión ni tormentas.

**Baseline.** Su distribución desde un clon limpio queda pendiente de
decisión:
- versionar el archivo;
- almacenamiento externo;
- empaquetar comparando `schemaSha256`.

[Detalle](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#push-delivery-expiration--legacy-pruning-hardening-auditoría-134-2026-10-09).

## 2026-10-09 — Bandeja desacoplada del outbox y poda sin perder push (13.3)

Autorización explícita y limitada del usuario.

**Bandeja y outbox (migración 150).** La bandeja es autónoma: título, texto,
recurso, metadata permitida, fecha, destinatario y empresa viven en el aviso.
Por eso su enlace al evento del outbox pasa a opcional, con ON DELETE SET
NULL, en lugar de borrar avisos o retener eventos para siempre.
- Se prefirió frente a una retención por antigüedad de la bandeja, que habría
  borrado avisos visibles.
- Se prefirió frente a un archivo aparte, que habría sido una tabla nueva.
- Se conserva la unicidad `(outbox_id, recipient_user_id)`: los avisos nuevos
  siempre nacen con su evento.

**Poda.** La corrección va en la aplicación (`pruneInbox`), con la misma
regla que `prune_notifications_075`, para no ampliar la migración autorizada.
La función de base queda intacta y sin uso.

**Entregas push.** Se protege toda entrega no terminal, aunque la bandeja
supere los 100 avisos. Hacer caducar entregas que no llegan a enviarse es una
decisión de negocio pendiente.

[Detalle](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#notification-retention-referential-decoupling--push-delivery-safety-auditoría-133-2026-10-09).

## 2026-10-08 — Integridad de la retención de notificaciones (13.2)

La retención no rompe la integridad referencial para cumplir un plazo.
- Un evento con avisos en la bandeja (FK RESTRICT) se conserva y se informa
  como bloqueado, con su antigüedad.
- No se borran avisos ni se cambia la FK. Cumplir los 90 días para usuarios
  de bajo volumen exige decidir entre retención por antigüedad de la bandeja
  o desacoplar el evento con una migración. Es decisión de negocio y no se
  implementó.

La deduplicación de recordatorios sigue en la clave única del outbox, sin
tabla nueva:
- la retención protege por la fecha que lleva la clave, no por la creación
  ni por la anticipación vigente;
- un horizonte configurable (`NOTIFICATION_REMINDER_DEDUP_DAYS`) acota a la
  vez lo que se conserva y lo que el planificador mira hacia atrás.

Se prefirió acotar el planificador y advertirlo a impedir el arranque con una
configuración mayor. Lo purgado no se recupera; subir el horizonte tiene un
procedimiento con espera.

[Detalle](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#notification-retention-integrity--safe-cleanup-auditoría-132-2026-10-08).

## 2026-10-08 — Ciclo de vida de notificaciones (13.1)

Políticas aprobadas por el usuario, todas sobre la arquitectura existente:
- **Retención:** 90 días para lo procesado y lo enviado, 180 para los fallos
  definitivos. La configuración va por entorno. El modo por defecto es la
  simulación; borrar es una decisión operativa explícita.
- **Recordatorios:** se revalidan antes de entregarse.
- **Bandeja:** oculta, sin borrar, el contenido de los avisos operativos que
  ya no se pueden ver.
- **Correo de seguridad:** usa el mismo outbox como intención transaccional,
  y el worker lo envía después del COMMIT.

No se creó otro outbox, cola, tabla, estado ni servicio de correo: el correo
reutiliza `notification_outbox` (`aggregate_type = 'security_email'`) y sus
estados e intentos.

[Detalle](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#notification-lifecycle--reliability-remediation-auditoría-131-2026-10-08).

## 2026-10-08 — Notificaciones: alcance al entregar y metadata mínima

La configuración (propietario, ADMIN, gestor, rol o usuario) dice a quién se
dirige un aviso. Quién lo recibe lo decide la misma regla que abrirlo:
permiso del recurso, sucursal y cartera asignada, evaluadas al entregar. Un
aviso no puede ser otro camino hacia datos que la pantalla no mostraría.

La metadata de la auditoría no viaja con el aviso; solo una lista mínima para
el texto y la navegación.

No se añadieron canales, tablas ni permisos. Quedan como decisiones de
negocio:
- retención del outbox y de las entregas;
- revalidar los recordatorios antes de entregarlos;
- qué pasa con los avisos ya entregados tras una reasignación.

[Detalle](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

## 2026-10-08 — Políticas de autorización aprobadas (12.1)

Decisiones del usuario, aplicadas sin permisos ni roles nuevos:
- Los reportes con clientes identificables exigen `reports.view` y
  `clients.view`. Se aplica a los tres reportes de clientes y a los datos con
  nombre del resumen y de los filtros. Las filas con nombre de los reportes de
  préstamos y cobros quedan pendientes, para no bloquear los reportes de
  cartera.
- Se auditan la nómina por período y las exportaciones de clientes con datos
  completos. No hay auditoría universal de descargas.
- RRHH es de empresa, con permisos específicos.
- `portfolio.assigned` se mantiene en la conciliación.
- Las denegaciones no se auditan de forma universal; queda una propuesta
  acotada.

[Detalle](../backend/docs/RBAC_AUTHORIZATION_SECURITY_AUDIT.md#x-remediación-de-políticas-auditoría-121-2026-10-08).

## 2026-10-08 — Alcance de los hallazgos de conciliación (RBAC)

`portfolio.assigned` significa «Limitar acceso a la cartera asignada», y
bitácora, aprobaciones, cobranza y exportaciones ya lo aplicaban. Los
hallazgos de conciliación aplican ahora esa misma política y las sucursales
autorizadas, en la pantalla, la revisión y la exportación.
- Los hallazgos sin préstamo, cobro ni cliente siguen visibles.
- La conciliación de empresa, por OWNER y ADMIN, no cambia.

No se crearon permisos ni roles.

Quedan como decisiones de negocio:
- si `reports.view` debe exigir `clients.view` para los reportes de clientes
  (matriz propuesta en el informe);
- si cada descarga debe auditarse;
- si nómina y empleados deben limitarse por sucursal;
- si los intentos fuera de alcance deben auditarse.

[Detalle](../backend/docs/RBAC_AUTHORIZATION_SECURITY_AUDIT.md).

## 2026-10-08 — Intercambio de datos: auditoría sin importaciones nuevas

AlgoCrédito no importa datos tabulares, y la auditoría no creó esa capacidad:
una importación de clientes, cartera, pagos o asientos necesita un contrato
propio y aprobado (identificadores, moneda, fechas, idempotencia, vista
previa, doble control) y debe pasar por las autoridades existentes. Las
exportaciones se corrigieron dentro de sus mecanismos actuales:

- `sensitive.export` y la privacidad de archivados valen para todo archivo,
  no solo para el catálogo CSV;
- los conjuntos monetarios declaran su moneda y los desembolsos su importe
  real;
- los libros contables se exportan completos;
- el escritor XLSX omite caracteres que XML no admite.

Sin permisos, tablas ni migraciones nuevas. Quedan como decisiones de negocio:

- si `reports.view` basta para el reporte de clientes;
- la cartera en el catálogo de inconsistencias;
- auditar cada descarga.

[Detalle](../backend/docs/IMPORT_EXPORT_BULK_DATA_AUDIT.md).

## 2026-10-08 — Corte diario: autorización OCL-01/02/03

El usuario autorizó expresamente OCL-01 y, por separado, OCL-02/OCL-03.
Se conserva el workflow diario: cerrar una fila CLOSED devuelve conflicto;
solo una reapertura explícita admite otro snapshot. Migration149 comparte
una barrera transaccional tenant/date con pagos/desembolsos y guardas físicas;
el cierre/reapertura toman exclusivo antes de leer. No se inventan fondos ni
se modifica historia. Totales se agrupan por moneda, sin conversión: el campo
escalar antiguo es null en multimoneda. No se añadieron tolerancias ni motor.

OCL-04 fue RED y requirió autorización adicional; no se amplió la autorización
OCL-01/02/03 implícitamente. El usuario la dio mediante la solicitud específica
«OCL-04 ENTERPRISE-WIDE CLOSING REMEDIATION», ejecutada el2026-10-08.
[Informe canónico](../backend/docs/OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md).

## 2026-10-08 — OCL-04: cierre operativo empresarial

Identidad tenant/date preservada. Se reutiliza el patrón empresarial de
Accounting: permiso efectivo propio y canViewAll del contexto backend antes
de runWithBranchContext ALL + withTenant. El helper companyWideRead acotado
no se usa como autorización ni como envoltorio de una transacción de cierre.
Snapshot y todos sus subqueries de pendientes son empresariales. También
consulta/historial son empresariales con reconciliation.view; limitar scope
devuelve403 sin exponer snapshots globales. Lectura ALL no concede cierre.

No excepciones por OWNER/ADMIN/CUSTOM ni nuevos permisos. Capabilities backend
orientan las acciones Angular; mutaciones vuelven a validar server-side.
Reopen conserva permiso, motivo, barrera, historia y auditoría, sin reabrir
Caja/períodos/ejercicio. Sin migration,149→149; sin cambios de cálculo/dinero.
C14 original GREEN, focal20/20, runtime no propietario4/4, PostgreSQL788/788;
P0-1/P0-2/P0-3/P0-4 PASS. Gate backend conserva3 FAIL PDF separados.

## Audit14 — corte de lectura del Dashboard

Inicio reutiliza las autoridades financieras existentes. Para que tarjetas y
serie mensual de una respuesta no mezclen momentos, se eligió un opt-in de
snapshot `REPEATABLE READ READ ONLY` en la transacción/repository canónicos,
antes de set_config. El default `BEGIN` y las escrituras financieras no cambian.
La moneda/fecha se leen de operationalContext; Dashboard no inicializa versiones
de políticas al consultar. No se promete atomicidad entre endpoints ni realtime.
[RED/GREEN y límites](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md).

## 2026-10-10 — Audit14.1: capital amortizado en préstamos recientes

El usuario aprobó que el progreso de Inicio represente principal amortizado
confirmado / capital original. Se reutiliza `loanSnapshot(..., false)` para
ambas magnitudes; Dashboard solo proyecta el cociente en centavos BigInt.
No cobro bruto/calendario, cuota, plazo ni cierre administrativo como 100%.
Abonos a nivel préstamo cuentan; VOIDED deja de contar. El origen de workout
conserva su porcentaje, el nuevo préstamo usa su capital contractual y sus
propios pagos. `disbursed_at` determina disponibilidad conforme a lifecycle.
DTO aditivo, estados explícitos, sin clamp; truncación de cuatro decimales
porcentuales evita redondear una amortización parcial a 100. Sin motor financiero,
permiso, migration ni cambio a Financial Core. [Evidencia y límites](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md#u-loan-capital-repayment-progress--functional-policy-finalization).

## 2026-10-10 — Audit15.1: continuidad del mayor y reloj de prueba semanal

Autorización humana limitada a H15-01: corregir la lectura del mayor paginado,
sin posting, balances persistidos, períodos, cierres ni migraciones. Se reutiliza
`accountEntryLines` con opción interna; sus otros consumidores no cambian.
PostgreSQL calcula apertura y ventana sobre el universo autorizado antes de
LIMIT/OFFSET y enriquece únicamente la página. Orden, moneda, dimensiones,
signo contable, API y exportación existentes permanecen. No traer el libro
entero a Node ni crear snapshots, índices, cache o un segundo ledger.

H15-03 autoriza solo la prueba: controlar Date JS y expresiones de reloj SQL
en fixtures desechables, manteniendo timezone empresarial e intervalos7 días.
Los esperados exactos por cuota contemplan nuevas cuotas vencidas y redondeo
del devengo acumulado; no cambiar mora para satisfacer una fórmula lineal.
No alterar defaults/triggers SQL ni introducir un reloj productivo.

H15-02, archivo de rondas de cierre, permanece fuera del alcance y pendiente
independiente. La autorización no implica cerrar toda Audit15 ni producción.
[Informe y recertificación](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#w-audit-151--remediation-report).


## 2026-10-10 — Audit15.2: evidencia histórica de cada cierre

El usuario autoriza H15-02 exclusivamente: conservar cada snapshot confirmado,
identidad de ronda, reapertura vinculada y consulta/auditoría. Una migración
aditiva es indispensable porque la proyección tenant/date es mutable y audit
no archiva las fotos anteriores. Dos tablas pequeñas separan contenido
inmutable y metadata de reapertura; no sustituyen la autoridad vigente ni crean
un segundo motor. Trigger en misma TX evita cerrar sin conservar evidencia.

La foto sobreviviente previa se copia exacta como LEGACY/0, ordinal original
desconocido. No reconstruir ni recalcular rondas perdidas. Runtime solo lee
historia; captura privilegiada acotada al tenant/fila vigente y ACL reaplicada
tras restore. API default no cambia y opt-in histórico exige permiso empresarial.
Una reapertura no modifica la ronda; recierre crea otra. Historia no es otra
operación monetaria ni se agrega a los reportes vigentes.

H15-01/H15-03 y fórmulas/productores permanecen protegidos. Autoriza conservar
evidencia, no reparar datos, backfills adicionales, deploy ni cambiar cálculos.
[Informe y recertificación](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#x-audit152--historical-closing-rounds--immutable-snapshot-preservation).

## DEPLOY-03 — Compatibilidad histórica demostrada (Audit16.3)

El soporte de actualización se declara por evidencia para un destino concreto,
no por la mera existencia de SQL o de un backup. La autoridad complementaria es
`database/algocredito_baseline_compatibility.json`: mantiene separadas la
reproducibilidad, la disponibilidad/integridad del original y la ruta probada.
La identidad del destino y el inventario de SQL publicados deben coincidir con
la evidencia. Una nueva versión requiere ejecutar las pruebas y revisar
explícitamente el catálogo; el verificador nunca lo actualiza.

`migrate.sh` rechaza rutas NOT VERIFIED antes de restore, bootstrap, adopción de
checksums o permisos runtime. `--diagnose` sigue siendo una consulta, no una
certificación de soporte. Un original válido no convierte una ruta no probada
en soportada. Un regenerado solo es válido si el mecanismo canónico compara
esquema y datos; no se cambian fingerprints para aceptar discrepancias.
Esta validación de compatibilidad no congela código del Financial Core.

Los límites vigentes y su evidencia están en el addendum Audit16.3 del informe
canónico `backend/docs/PRODUCTION_READINESS_AUDIT.md`. Billing E2E DEFERRED y
NO-GO de producción permanecen separados.

## DEPLOY-04 — Diagnóstico de componentes y release autorizado (Audit16.4)

Un componente oficial construido sobre gitDirty conserva esa procedencia y
puede servir de diagnóstico, pero no es un release instalable certificado.
El release final exige un commit limpio revisado y autorizado: no se simula
mediante commits temporales, modificación de HEAD, staging oculto o bypass del
empaquetador. Un build con npm ci y checksums no demuestra por sí solo la
procedencia del conjunto final ni reproducibilidad completa.

Los checksums prueban integridad contra una referencia; autenticidad exige
fuente confiable o firma opcional validada si existe. La reproducibilidad debe
comparar manifiestos, dependencias, contenido y bytes; metadata temporal variable
se declara, no se normalizan huellas para ocultar diferencias. Un original
histórico ignorado por Git no se presupone disponible en un checkout limpio.
La autorización de un commit no autoriza push/tag/deploy ni versión nueva.

## DEPLOY-05 — Eventos de trigger y órdenes destructivas en la política SQL

El evento `CREATE TRIGGER ... BEFORE TRUNCATE ON` no ejecuta un truncado: el
validador reconoce únicamente ese encabezado y preserva todos los demás tokens.
TRUNCATE debe detectarse como palabra SQL, no como fragmento de un identificador.
Nunca excluir toda una línea/declaración ni una migración por contener un trigger;
un TRUNCATE/DROP real adyacente debe continuar rechazado. No marcar mantenimiento
para ocultar un falso positivo ni editar la SQL publicada. Compatibilidad de
DDL no amplía automáticamente el rango de schema permitido para rollback de
un paquete; sus guardas siguen siendo autoridad. Evidencia en hotfix migration152.


## Seguimiento de cobranza — resolución explícita diferida

El usuario decidió definir cierre explícito del seguimiento en una fase posterior
(2026-10-12). La próxima fecha existente puede mostrarse, pero no determina por
sí misma un estado pendiente/resuelto. No inferir cierre por nueva gestión, pago
o fecha; no crear workflow ni schema hasta definir y autorizar ese contrato.
Promesas/acuerdos operativos siguen separados de pagos y workouts financieros.


## Confirmación de tarjetas y etapas 3DS

La respuesta success=true de una etapa method no confirma una tarjeta. El
consumidor conserva URLs proporcionadas por AlgoBack y origen HTTPS exacto;
no fabrica challenge ni interpreta iframe/load o mensajes como aprobación.
La aprobación remota debe identificar el método y este debe existir en la
lista autorizada antes de confirmar registro; no se elige cualquier ID nuevo
que pueda proceder de otra operación. Ante POST incierto no hay replay
automático: termina la sesión y se consulta la lista con una nueva. La validación
local simulada no certifica el nuevo contrato ni Safari/pasarela reales.


## Registro aprobado vs sincronización de tarjeta

Una verificación confirmada por AlgoBack se conserva aunque una lectura o
actualización posterior falle. El registro final exige el método identificado
en la lista autorizada; demora/fallo posterior produce confirmación pendiente,
no rechazo bancario. Recuperación renueva la sesión efímera de consulta y solo
reintenta lecturas limitadas; no repite alta, continuar ni cargos. Los IDs
permanecen en memoria del flujo y no se deducen de métodos ajenos.

## Consentimiento y condiciones previas de contratación web

Por la revisión crítica solicitada, la contratación inicial utiliza un resumen
del backend y confirmación explícita: precio base del período y fechas/método
conocidos. Se congela plan/ciclo y se contrastan las expectativas al ejecutar.
Impuestos, total DOP y renovación no determinados se declaran desconocidos;
no se calculan políticas comerciales o calendarios nuevos ni se promete un
importe final. Abrir/cancelar el resumen no ordena una suscripción/cargo.

Cambios web de una suscripción vinculada quedan bloqueados en UI y backend
hasta tener condiciones previas verificables del proveedor. No se deriva un
prorrateo de la respuesta posterior #10 ni se impone proximo_ciclo. Se conserva
el adaptador y sus mecanismos de idempotencia/reconciliación existentes.

La restricción inicial sobre la fecha tras prueba vencida queda sustituida
para nuevas altas pagadas por el contrato confirmado de cobro inmediato descrito abajo. Fechas históricas
reales no se reparan ni renovaciones se reprograman. Activa, tarjeta verificada,
autorización y pago/liquidación no son equivalentes. Datos incoherentes se
presentan o dejan en reconciliación, sin inventar pagos ni alterar acceso de
suscripciones existentes.

## Contratación pagada: alta, cobro inicial y autorización de acceso

El usuario confirmó el contrato operativo de AlgoBack: #2 solo crea, #7 cobra
con Idempotency-Key y #4/#8 confirman suscripción/pagos. Para nuevas altas
comerciales mensuales/anuales se omite fecha_primer_cobro: el cobro es inmediato
tras consentimiento explícito; trialEndsAt no es calendario de facturación.

La operación inicial y su clave se persisten junto al vínculo confirmado del
alta. Se correlacionan las dos operaciones durables existentes, sin tabla,
flag de activación o motor de cobros paralelo. #2 activa no habilita funciones:
se requieren #7 APPROVED y el mismo paymentId completado en #8 bajo tenant y
vínculo correctos; #4 conserva el estado/fecha efectivos. El gate de acceso
aplica también a snapshots en caché/refrescados.

Un resultado declinado confirmado solicita #5 cancelar, sin cargo alternativo;
se verifica #4 y se informa si la cancelación sigue pendiente. Resultado perdido
o incoherente mantiene acceso protegido; consulta/reload no repite el comando.
Recuperación explícita reutiliza la operación y clave originales, nunca una nueva.
Cambio de estado durante incertidumbre se bloquea. YA_SUSCRITO se consulta y
queda en revisión, sin cobro automático ni recuperación monetaria habilitada.

La recuperación posterior extiende el gate a todos los vínculos comerciales,
incluidos históricos/importados: ACTIVE por sí solo no acredita pago. Para
altas nuevas se exige la correlación inicial; para contratos previos, una
operación APPROVED vinculada y su pago completado #8. No se cobran, cancelan ni
regularizan automáticamente. Solo el plan interno confirmado vigente conserva
la exención, aunque la proyección del vínculo todavía indique otro plan.

Se conserva catálogo comercial autorizado, precio completo anual y condiciones
confirmadas antes de #2. No se reconstruye un total DOP/FX o una cotización que
el proveedor no ofrece. La política documentada USD + ITBIS18% y conversión por
el proveedor se muestra con su límite: importe final no cotizado previamente.
No se implementa cambio/prorrateo de plan sin condiciones verificables.


## Recuperación de cancelaciones y administración de tarjetas SaaS

Una cancelación perdida no se repite al consultar. Se conserva su operación y
clave. #4 confirma identidad y estado; la intención debe acreditarse mediante
el evento de solicitud o el fingerprint inmutable de un payload web conocido.
Un payload histórico desconocido permanece pendiente. El estado terminal
RECONCILIATION_REQUIRED es inmutable: se añade ALGOBACK_STATE_RECONCILED al
sistema de auditoría canónico; el original no se borra ni se reescribe. Solo
esa evidencia excluye la operación de la guarda de comandos pendientes.

La proyección confirmada de cancelación se aplica antes de consultar pagos:
un fallo de #8 no restaura acceso. Cancelar sigue requiriendo subscription.manage
pero permanece como ruta de recuperación en modo consulta. Reactivar sin pago
o cambiar estado con un cobro incierto continúa bloqueado. cancelada es final;
cancelada_pendiente solo conserva acceso cuando estado, pago y fecha lo permiten.

Abrir una cuenta vinculada consulta billing/#21 sin crear sesiones de tarjetas.
#21 no es una lista completa ni prueba de verificación o vinculación por ID.
#13 exige actualmente una sesión #12 elegir_tarjeta; la prueba inicial legítima
conserva esa consulta automática para contratar. Estados terminales no reciben
sesiones ni habilitan Agregar. La máscara de #4 se presenta como referencia
histórica, separada del método seleccionado y de la lista no consultada.

No se emite un token de eliminación para un contrato vinculado: faltan el ID
del método comprometido y obligaciones pendientes verificables. Esto impide
hacer cumplir una excepción por tarjeta independiente; no se inventa. Marcar
predeterminada no sustituye la tarjeta de la suscripción. Nueva alta después de
cancelar necesita contrato remoto y definición de conservación del vínculo
histórico; no se desvincula ni crea otra automáticamente. Precio congelado de
#4 puede diferir del catálogo vigente y se presenta sin alterar el importe.


## Cancelación confirmada seguida de expiración — reconciliación SaaS

El reconciliador no equipara expirada con cancelada. Si la resolución perdió
el lock mientras #4 ya confirmó cancelada y luego solo observa expirada, puede
reutilizar la evidencia auditada posterior a la solicitud. Se exige intención
cancelar demostrada, #4 ALGOBACK_SUBSCRIPTION_SYNCED y entitlement confirmado
con la misma correlación, tenant, vínculo y externalSubscriptionId. El snapshot
debe registrar cancelada; ambas observaciones deben ser posteriores al inicio
de la operación. Expiración sola, confirmación anterior a la solicitud,
cancelada_pendiente u otro tenant no acreditan cancelación final.

Se conserva el estado remoto actual y la operación terminal original; la
resolución se anexa al audit canónico con referencia al comprobante. Resolver
el comando no concede acceso pagado, sesiones de tarjetas ni nueva contratación.
Esas acciones siguen sujetas a estado, pago y contrato del proveedor.


Un recibo final #5 aceptado también confirma su propio comando SUCCEEDED.
Si la primera consulta #4 ya devuelve expirada, la proyección puede cerrar
STATE_CANCELAR_PENDING conservando expirada. Se exige recibo auditado cancelada,
misma correlación/tenant/vínculo, operación con intento y resultado SUCCEEDED,
fecha posterior al inicio y ausencia de un STATE_CHANGE más reciente. Los IDs
registrados deben coincidir cuando existen. No reutilizar un recibo anterior
para otra solicitud ni aceptar cancelada_pendiente como final. Esta regla no
resuelve un comando RECONCILIATION_REQUIRED cuya respuesta fue rechazada: sigue
necesitando su prueba canónica. No se habilitan contratación ni tarjetas por ello.


## Presentación de recuperación SaaS con evidencia insuficiente

La consulta exitosa y la resolución son hechos distintos. Se informa resultado
COMPLETED/PENDING/BLOCKED usando el lector de prueba existente; falta de evidencia
no se resuelve con un flag, un estado EXPIRADA o una tarjeta apta. El mismo lector
mantiene PENDING si la prueba existe pero el lock impide finalizar todavía.
Actualizar estado no promete resolver excepciones históricas. El importe #4 se
muestra como informado sin inferir periodicidad/precio anual ni modificar precios
temporales. Una recuperación administrativa externa requiere diseño/autorización
específicos; no se implementa un bypass del reconciliador.


## Diagnóstico de evidencia faltante y validación real de billing

Un bloqueo de reconciliación identifica solicitud no acreditada, cancelación
final posterior no acreditada u otro estado sin confirmación. El diagnóstico
comparte la misma prueba del reconciliador y no la relaja para recuperar acceso.
PENDING de pago significa sin pago confirmado; no prueba un cargo en curso.
El desarrollo local no exige conectarse al proveedor. La validación real será
posterior al despliegue manual del propietario, con etapas de lectura y cargos
solo autorizados expresamente. Los contratos terminales desconocidos permanecen
bloqueados; pruebas con simulador no se presentan como validación productiva.


## Recuperación administrativa SaaS — 2026-10-14

La excepción histórica de cancelación incierta se resuelve
mediante revisión administrativa explícita, separada de evidencia automática #4.
Dos actores distintos certificados por la plataforma firmante revisan documento,
identidades y tiempo; un SHA-256 solo acredita integridad. Conservar operación
original y registrar ADMINISTRATIVE_REVIEW. No inferir cancelación de EXPIRADA,
ni habilitar acceso o contratación terminal sin pago/contrato verificable.

Procedimiento y límites: `backend/docs/ALGOBACK_BILLING_FINAL.md`.


## API W actualizada — 2026-10-14

El contrato suministrado13-10-2026 reemplaza el supuesto de ID nuevo por alta:
#2 puede reutilizar el ID. Pago histórico no activa una nueva generación.
Se selecciona estrategia antes del alta; nunca se hace fallback #7 desde #2
atómico incierto. El UUID inmutable del #2 es su clave, distinta de #7.
La disponibilidad del contrato actualizado se habilita solo tras confirmación
remota. El tiempo de recuperación escala revisión, sin liberar obligaciones.
Se protegen capacidades de borrado amplias y prorrateos sin confirmación de pago.

La última proyección confirmada puede retirar autorización, pero no ampliar
derechos sin el snapshot correspondiente. Un fallo posterior de lectura no
revierte una cancelación ya observada. El pago histórico se conserva separado
del estado vigente de servicio. La recomendación visual usa el catálogo backend.

La recuperación histórica dispone de un cliente operativo para el endpoint
firmado existente. No genera personas/credenciales ni fechas de confirmación.
La preparación no contacta al servidor y cada envío se autoriza explícitamente;
un resultado incierto conserva archivo, cuerpo y clave para revisión/reenvío
idempotente. La identidad de dos personas reales sigue delegada a la autoridad
administrativa firmante; dos UUID arbitrarios no constituyen esa revisión.

La recuperación administrativa no es requisito universal para volver a comprar:
el contrato actualizado admite #2 después de EXPIRADA. Una petición legacy de
cancelación finalizada con HTTP200/response-invalid puede dejar de bloquear un
contrato actualmente expirado e impagado mediante prueba estricta #4/#8/#4,
identidad/generación y ausencia de operaciones/pagos incompatibles. Se audita
TERMINAL_UNPAID_CONTRACT, conservando el resultado original desconocido y sin
afirmar ejecución de la cancelación. No se cambia su fecha ni se activa acceso;
la compra nueva mantiene consentimiento, idempotencia y pago confirmado.
Condiciones: backend/docs/integrations/billing-terminal-unpaid-recovery.md.

Contrato, límites y pruebas: `backend/docs/integrations/algoback-api-w-updated-contract.md`.

## Referencias numéricas de recibos nuevos (2026-10-16)

Los recibos nuevos usan `REC-AAAA-NNNNNN`, consecutivo por empresa y año local
de emisión, siguiendo el formato de los préstamos. La serie incluye anulados
y excluye los códigos históricos de diez caracteres (incluso solo dígitos).
No se renumeran documentos ni snapshots emitidos.

Se consulta MAX con lectura empresarial acotada, conservando RLS de tenant y
restaurando el alcance de sucursal. No se toma un cerrojo consultivo por empresa:
el UNIQUE existente `(tenant_id, receipt_number)` arbitra dos INSERT simultáneos.
Solo ante colisión en esa restricción se revierte el INSERT a un savepoint y se
reconsulta el siguiente número (hasta32 intentos). Los demás errores conservan
su comportamiento; la transacción externa sigue siendo atómica. Se adquiere
la guarda compartida existente del día antes del savepoint para conservarla
al reintentar: un cierre pendiente no se adelanta a un cobro ya en vuelo.
Bajo contención
persistente se devuelve503/RECEIPT_NUMBER_BUSY, sin confirmar un pago parcial.

El reintento idempotente conserva pago y recibo. La unicidad no es global entre
empresas; no es numeración fiscal ni una credencial. No requiere migración,
cambio de versión ni cambios de cálculo financiero. Esta decisión sustituye
la propuesta Base32 rechazada por el usuario y el contador con cerrojo retirado
por interferir con el caso C19 de cobros simultáneos entre sucursales.


## Numeraciones comerciales centralizadas por empresa (2026-10-16)

Se extiende el mecanismo existente de numeración comercial (MAX, UNIQUE y
savepoint) con dos tablas de metadatos aisladas por tenant en schema155.
La configuración futura sustituye prefijos fijos exclusivamente en cuatro
helpers de referencia, sin cambiar identificadores internos, importes ni
historia. Reservas append-only impiden reutilización al cambiar formatos.
No se utilizan organizaciones.onboarding_state, auditoría como contador,
secuencias globales entre empresas ni estado del navegador para numerar.

El formato se valida en backend, con una sola variable SEQ y límite real32.
Año/mes en el patrón son obligatorios cuando se reinicia. El administrador puede elegir un próximo consecutivo libre (extensión156),
incluso inferior al máximo, sin reutilizar números emitidos. La intención se
persiste por generación/período y no crea reservas ficticias ni modifica historia. Se reutiliza organization.manage
para la configuración y los permisos originales de cada alta para emitir.
Caja/contabilidad e identidades fiscales conservan sus controles originales;
Mora no recibe una secuencia artificial. [Contrato e inventario](../backend/docs/numbering/design.md).


## Contratos en numeraciones comerciales (2026-10-16)

A petición explícita del usuario, contratos utiliza el mismo motor por tenant y
sus permisos de configuración existentes. La referencia por defecto es
CON-{YYYY}-{SEQ:6}; no se convierten ni renumeran los identificadores aleatorios
históricos. Se reserva antes de generar el snapshot/PDF dentro de la transacción
original. La versión documental por préstamo y las reglas financieras/de firma
no cambian. Schema157 amplía únicamente metadatos para CONTRACTS y su límite real50;
otros módulos conservan32. No se altera la tabla loan_contracts.
La página usa el lenguaje compartido de Suscripciones, settings-card e IconComponent,
con controles existentes, selector discreto y ayuda plegable, sin dependencias nuevas.


## Identidad de cajeros y series CJ/EG de la empresa (2026-10-17)

Autorización explícita del usuario sobre el Financial Core, limitada a identidad
de cajeros, generación CJ/EG, integración con Numeraciones y presentación en
recibos. Las secuencias por cajero producían números repetidos entre cajeros y
mezclaban identidad con consecutivo. Se adopta una serie global CJ y otra EG por
empresa mediante el motor comercial existente (reserva append-only, barrera de
formato, savepoint y UNIQUE), sin tabla fuente: la autoridad es la reserva. La
historia se congela en un registro inmutable que actúa como piso y colisión; no se
renombran ni corrigen códigos ni se confía en ampliar dígitos. La apertura de
jornada sigue consumiendo CJ. El código de cajero pasa a ser identidad
administrativa (CAJ0001… para nuevos, existentes intactos, editable con motivo y
auditoría). Los recibos nuevos separan cajero, código, sucursal, caja y operación
de ingreso; los anteriores se reimprimen idénticos. Se reutilizan
`cash.cashiers.manage` y `organization.manage`; no se crean roles ni cuentas de
ingresos/egresos futuras. [Contrato](../backend/docs/numbering/design.md).

## Sellar identificadores en sus tablas originales (2026-10-17)

Tras demostrar que las reservas inmutables no impedían renombrar los originales,
el usuario autorizó un upgrade posterior159. Se conservan155/158 y todas las
migraciones listas. Guardas BEFORE INSERT/UPDATE invoker, con search_path fijo y
RLS, protegen únicamente códigos y su procedencia técnica. xid8 generado en la
base distingue la asignación inicial de reescrituras posteriores y funciona con
savepoints; una marca sellada distingue el provisional de jornada. No se confía en
xmin, GUC elegidos por cliente ni timestamps editables. Sin defaults/backfill,
los registros históricos conservan sus campos de negocio. Las transiciones y
cálculos existentes permanecen en sus servicios/guardas originales. No se crea
otro motor ni ledger de numeración.159 requiere ventana de mantenimiento; su
baseline procede de historia canónica y se admite solo mediante rutas ejecutadas.

## Cuentas de Clientes fase1 sin dinero (2026-10-18)

Autorización expresa del propietario (arquitectura rev.3, sección12). Módulo
general con tres llaves obligatorias: técnica (tipo disponible en catálogo
inmutable), comercial y legal. La llave comercial solo se abre en ON_PREMISES o
en el simulador de desarrollo: el contrato AlgoBack no publica un módulo
`accounts` y añadirlo a `plans`/catálogo cambiaría Billing; no se inventan
respuestas ni licencias. La autorización legal por clase la registra solo la
plataforma mediante una función SECURITY DEFINER acotada al tenant de la sesión
y llamada por el canal interno firmado; el tenant nunca se autoriza. Las cuentas
no tienen columnas de saldo: la API declara 0.00 y `NOT_IMPLEMENTED`. El número
se asigna al activar con el motor de numeraciones (series AHO/SAF/CTE/DPF/INT
independientes de CJ/EG/PRE/REC), sin consumo en rechazo ni rollback. Quien
solicita no decide, tampoco OWNER, cuando el producto exige aprobación (siempre
en captación). Los permisos nuevos son solo del propietario.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_ARCHITECTURE.md#13-implementación-local-de-la-fase-1-2026-10-18).

## Seguridad de Cuentas de Clientes fase1.5 (2026-10-18)

Autorización expresa del propietario limitada a identidad, conflictos, separación
de funciones, consulta propia, autorizaciones firmadas, gestión ON_PREMISES,
privilegios, auditoría y la migración161. Se eligió firma asimétrica Ed25519 sobre
JSON canónico porque un secreto compartido (como el HMAC del plano interno)
instalado en el servidor del cliente permitiría autoautorizarse. PostgreSQL no
verifica Ed25519 sin extensiones: la base valida forma, tenant, instalación,
identidad legal, clase, cadena de secuencia y vigencia, y el backend verifica la
firma en cada decisión; ninguna fila por sí sola es autoridad. El almacén de claves
públicas viaja en el código del release (cubierto por SHA256SUMS y su firma) y está
vacío hasta que la plataforma publique su clave: el origen firmado no habilita sin
ella. La decisión posterior3D añade un origen institucional OWNER separado, sin
convertir registros sin firma160 ni alterar el verificador161. CLOUD y ON_PREMISES importan el mismo documento con un rol de
base dedicado; no se inventan integraciones externas. Los conflictos reutilizan
`employees.user_id` y el documento normalizado de `clients`; no se crea otra
identidad de persona. La separación aplica también a OWNER. Las filas sin firma de
160 se conservan como evidencia y no se convierten. No cambia Billing, precios,
contratos de AlgoBack ni el Financial Core.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PHASE_1_5_SECURITY.md#11-implementación-migración-161--2026-10-18).

## Subledger de Cuentas de Clientes, fase2A (2026-10-18)

Autorización expresa limitada al subledger financiero del módulo accounts y sus
contratos internos; préstamos, pagos, allocations, mora, cierres y el mayor no
cambian. Se usa la siguiente migración disponible (162); la migración comercial
que el diseño de la fase1.5 numeraba 162 sigue sin crear y tomará la próxima
libre. El saldo se deriva de movimientos con `SUM` indexado en lugar de una
proyección mantenida, para no tener una segunda fuente que reconciliar; un
agregado verificable podrá añadirse sin cambiar la autoridad. La serialización
es el bloqueo de la fila de la cuenta en la guarda de la base (no en el
servicio), así una escritura directa o concurrente recibe la misma regla. Los
tipos reales se crean RESERVED y con contabilidad obligatoria para que ninguna
operación monetaria sea posible sin su integración atómica con Caja y
Contabilidad; las pruebas usan tipos sintéticos solo en bases desechables, sin
asientos ficticios. La conciliación con el mayor se declara NOT_CONFIGURED hasta
que exista el rol de pasivo de depósitos. Las retenciones administrativas pueden
superar el disponible (embargos) y se muestran como disponible negativo; la
liberación exige otra persona.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LEDGER_PHASE_2A.md).

## Depósitos en efectivo a cuentas, fase2B (2026-10-19)

Autorización expresa de la propuesta completa (ampliaciones protegidas de Caja y
Contabilidad). Un depósito es un hecho compuesto que confirma Caja, Contabilidad,
subledger, comprobante y auditoría en una transacción; la base lo exige al COMMIT
con disparadores diferidos en lugar de confiar en el orden del servicio. Caja
sigue decidiendo jornada, custodia, billetes, límites y CJ en su propio servicio;
Contabilidad asienta por roles con líneas explícitas (débito caja de gaveta,
crédito pasivo de depósitos) para que nunca quede UNMAPPED ni se convierta en
ingreso. El origen del hecho es el movimiento de Caja (`cash_movement`), ya
admitido por las guardas 124 de cuentas controladas; así no se tocan ni la lista
de orígenes ni esas guardas. Las restricciones protegidas se vuelven a crear con
el mismo nombre y solo valores nuevos, porque las verificaciones históricas las
buscan por nombre. El tipo DEPOSIT de Caja (remesa a banco) no se reutiliza. El
generador de baseline verifica cada versión ≥137 tras su SQL, como `migrate.sh`
(D-007): una verificación describe su versión y una migración posterior
autorizada puede cambiar lo que afirmó (162 dejó CASH_DEPOSIT RESERVED). Solo el
titular deposita; el doble control de producto se rechaza (fallo cerrado) hasta
tener su flujo. [Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_DEPOSITS_PHASE_2B.md).

## Retiros en efectivo de cuentas, fase2C (2026-10-19)

Autorización expresa («Autorizo ampliación») de las restricciones protegidas de
Caja y Contabilidad necesarias para el retiro, con el mismo patrón de 163: mismo
nombre, solo valores nuevos. El retiro reutiliza el depósito en sentido inverso
(origen `cash_movement`, asiento explícito por roles, sin tocar
`accounting_line_guard_124`), la serie EG global y la serie MOV común. La
aprobación la decide el umbral `dual_control_threshold` del producto existente;
la solicitud reserva fondos con la reserva operativa de 162 en lugar de un
mecanismo propio, y una sola tabla de estados (solicitud y retiro directo)
evita una segunda fuente de verdad. Quien aprueba no solicitó ni entrega. Los
comprobantes de retiro van en tabla propia para no alterar la 163. El riesgo de
asientos manuales sobre el pasivo se presentó con su cambio exacto y el
propietario lo difirió: la conciliación sigue siendo el control. Al vencer o
revocarse la autorización regulatoria, los retiros fallan cerrados (decisión del
propietario); la devolución por cierre será un flujo explícito. La base local
pasó a 163 con autorización y un respaldo completo sin BYPASSRLS (volcados por
empresa con RLS bajo un único snapshot, restaurados y comparados fila a fila).
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_WITHDRAWALS_PHASE_2C.md).

## D-2C1 — pasivo y compensación autorizada, 2026-10-19

El pasivo de depósitos se protege por la historia del rol contable, sin códigos fijos ni excepción OWNER. Procedencia se comprueba como grafo financiero completo diferido, no por etiquetas del cliente. Reversos son compensaciones con efectivo real, aprobación independiente, MOV y CJ/EG nuevos; no se reescribe historia. Depósito solicitado no recibe efectivo ni crea dinero. Incidentes sin efectivo/fondos permanecen en regularización sin contabilización artificial. Esquema165/166 inmutable;167 verifica baselines consolidados sin exigir filas históricas ausentes. [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRITY_PHASE_2C1.md).

## D-2D — Estados de cuenta derivados y reimpresión demostrable, 2026-10-20

Autorización del propietario («AUTORIZO implementar completamente la Fase 2D»),
limitada a documentos, consultas, APIs, interfaz y estructuras nuevas. El estado
de cuenta lee el subledger por fecha operativa con la función canónica de saldo
(162); no hay segundo subledger, mayor ni saldo guardado, ni se reconstruye desde
Caja. El documento emitido guarda su snapshot (no el PDF): la plantilla es una
función pura versionada, así la reimpresión se reconstruye y se demuestra
idéntica por SHA-256 sin duplicar binarios en PostgreSQL; si la huella no
coincide no se entrega. La base recalcula las cifras al emitir y bloquea la
cuenta FOR SHARE para que el documento sea coherente. Serie EDC propia en
Numeraciones. Emitir exige la llave comercial; consultar y reimprimir no, para no
perder acceso a la historia; la autorización regulatoria no aplica a documentos.
Retenciones y disponible no se reconstruyen a fechas pasadas. Logotipo no
incrustado (sin canal de imágenes ni recursos externos).
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATEMENTS_PHASE_2D.md).

## D-2E — Transferencias internas: un hecho, dos movimientos, 2026-10-20

Autorización del propietario («AUTORIZO implementar la Fase 2E» y «extender
únicamente los contratos y componentes financieros estrictamente necesarios para
transferencias internas y sus reversos»). Una transferencia es una sola operación
con **un** hecho contable de pasivo a pasivo y **dos** movimientos que lo
comparten: así hay un único asiento equilibrado, sin hechos ficticios ni doble
contabilización, y el pasivo total no cambia. El índice 162 (un movimiento por
hecho) se sustituyó por una garantía igual para todo tipo no transferencia y, para
`TRANSFER_*`, un débito y un crédito como máximo por hecho más una guarda que
exige el par de la misma operación. El origen contable es la transferencia
(`customer_account_transfer`, nunca Caja); las guardas protegidas solo se
ampliaron con ese origen y operación. Fase inicial dentro de la misma sucursal:
entre sucursales exigiría cuentas interoficinas para que el balance por sucursal
siga cuadrando (D-018). La aprobación ejecuta en la misma transacción (no hay
entrega física que separar), con quien solicita fuera de la decisión. El reverso
usa el asiento inverso canónico y compensaciones `reversal_of`; si el destino ya
usó los fondos queda como incidencia, nunca un sobregiro. La política de
transferencias es parte versionada del producto (habilitar exige versión nueva).
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md).

## D-2F — Pagos de préstamos desde cuentas: el cobro canónico con otra fuente, 2026-10-21

Autorización del propietario («AUTORIZO IMPLEMENTAR LA FASE 2F» y «AUTORIZO modificar
exclusivamente los componentes protegidos imprescindibles para integrar pagos y
abonos a capital desde cuentas»), sin cambios de amortización, interés, mora,
imputación ni del cobro en efectivo. Para no crear un segundo motor, el cuerpo de
`postPayments` se extrajo tal cual a `registerPayment(client, input)` y acepta una
fuente de fondos opcional: con ella, el contexto de Caja es un débito a cuenta (sin
jornada ni billetes), el mismo hecho de componentes se controla contra el pasivo de
depósitos de la sucursal de la cuenta (operación `LOAN_PAYMENT_ACCOUNT`) y la fuente
debita la cuenta con ese hecho. Así el reparto, el REC y la contabilidad son los
mismos y un hecho respalda un pago y un movimiento, sin hechos puente. El vínculo
pago↔cuenta vive solo en `customer_account_loan_payments`: préstamos y pagos siguen
sin conocer Cuentas y cobran sin su licencia. El reverso reutiliza la anulación
canónica del cobro (que compensa el débito en su transacción) en lugar de una ruta
paralela. La autorización presencial queda como constancia (método, referencia única
por cuenta, documento enmascarado); firma digital, pagos mixtos y débitos
automáticos quedan para una fase propia.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md).

## D-2G — Débitos automáticos: el cobro de 2F iniciado por un mandato, 2026-10-21

Autorización del propietario («AUTORIZO implementar la Fase 2G: DÉBITOS AUTOMÁTICOS
DE CUOTAS DESDE CUENTAS DE CLIENTES» y «AUTORIZO exclusivamente las extensiones
mínimas necesarias para integrar el scheduler de débitos con los contratos
financieros existentes»). Un débito automático no es otra forma de cobrar: es una
operación de 2F con origen `AUTO_DEBIT` que ejecuta el cobro canónico; así reparto,
REC, contabilidad, MOV y anulación son los de siempre y no hay segundo motor. El
importe no se guarda: el motor de préstamos lo decide en cada intento con el
préstamo bloqueado, para que un pago manual previo, un abono o la mora vigente
cambien lo que se debita (o lo anulen). Todo o nada, sin pagos parciales ni
sobregiro. La obligación es `(mandato, fecha de vencimiento)` y es única: los
reintentos son intentos de esa fila, el claim es `FOR UPDATE SKIP LOCKED` y la
clave de la operación deriva del intento, de modo que dos workers, un reinicio o un
reintento del job no cobran dos veces. El consentimiento es documental y presencial
(formulario firmado en el expediente del préstamo o archivado, con referencia única)
porque no existe firma digital; no se inventan evidencias. El actor es un ejecutor
técnico sin credencial con membresía inactiva y rol de sistema sin permisos, porque
auditoría y pagos exigen un miembro como actor y no debe suplantarse a una persona;
la base ata el origen automático a ese ejecutor. Sin calendario de feriados en el
sistema, solo se tratan fines de semana. La configuración es de la empresa (sin
fila, deshabilitado), con reintentos acotados.

Corrección autorizada el 2026-10-22: el worker escribía la identidad del ejecutor
antes de saber si la base tenía 171, y un backend con código nuevo sobre 170 bloqueó
el preflight 171. Se eligió una guarda en el worker (ledger oficial y estructura, en
cada pasada) en lugar de una migración 172: 171 ya estaba publicada, su preflight es
correcto y una 172 no evita que el migrador ejecute antes la 171 pendiente.
`EXPECTED_SCHEMA_VERSION` describe lo que el código espera, no lo aplicado.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_PHASE_2G.md).

## D-2H01 — Intención confirmada del cobro: concurrencia optimista sin migración, 2026-10-22

Autorización del propietario («AUTORIZO corregir 2H-01 … 2H-02» y las modificaciones mínimas
del Financial Core para ello). Un pago manual debe aplicarse a lo que se autorizó, no a lo que
el estado del préstamo diga al registrarlo. Se eligió concurrencia optimista sobre la
intención: la previsualización (servidor, función canónica de reparto) entrega una huella y el
cobro la recalcula tras los bloqueos canónicos; si difiere, 409 sin escribir. Se descartó
bloquear el pago manual mientras haya un mandato activo (prohibido por la autorización y
excesivo) y recalcular en silencio. La huella resume el reparto y el estado que lo decide, no
un número de versión del préstamo: no hace falta columna nueva ni toca préstamos/pagos. Las
solicitudes con aprobación no necesitan migración porque su huella idempotente ya ata el
contenido; incluir allí la intención permite verificarla al aprobar recalculando la vigente.
El débito automático queda fuera: su importe lo decide el motor en cada intento. `POST
/payments` la admite opcional para no romper la aplicación móvil ni la sincronización; la web
la envía siempre. [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md#11-intención-confirmada-del-cobro-cierre-2h-2026-10-22).

## D-2H03 — Alertas de débitos automáticos: tabla propia, barrido fuera del cobro, 2026-10-22

Autorización del propietario («AUTORIZO corregir el hallazgo 2H-03 … No crear
funcionalidades financieras nuevas»). No se reutilizó `operational_alerts`: su huella es
global (una fila por causa), su consulta exige solo `organization.view` y no conoce
sucursal ni cartera, así que mostraría préstamos y titulares a quien no puede verlos y no
guarda quién reconoció o atendió cada caso. Se creó `customer_account_autodebit_alerts`
(172) con una fila por ejecución y tipo, RLS de empresa y de sucursal, guarda que valida
la condición real contra la ejecución e historia de solo añadir escrita por la base. Se
reutilizan el outbox de notificaciones (evento `OPERATIONAL_ALERT`, recurso propio con
permiso de Cuentas, sucursal y cartera al entregar), los permisos existentes
(`accounts.view` para consultar, `accounts.autodebit.manage` para decidir) y la guarda de
conflictos de 170. El barrido no vive en la transacción del cobro para no tocar el motor
de 171 ni arriesgar un cobro por un fallo de alertas: corre al terminar cada pasada del
worker y en el monitor de alertas, que es un ciclo independiente y por eso observa el
atraso de un worker detenido o atascado; la caída del proceso entero queda fuera de su
alcance y requiere vigilancia externa. El margen de atraso es configurable por empresa
(columna nueva en la configuración, por defecto 60 minutos); los límites de reintentos no
cambian. [Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#16-cierre-de-2h-03-alertas-operativas-de-débitos-automáticos-2026-10-22).

## D-3A — Intereses de ahorro: la base calcula, devengo y acreditación separados, 2026-10-23

Autorización del propietario («AUTORIZO implementar la Fase 3A: CÁLCULO, DEVENGO Y ACREDITACIÓN
DE INTERESES EN CUENTAS DE AHORRO» y, del Financial Core, solo las extensiones para devengo,
acreditaciones, tipos contables, guardas SQL, conciliación, reversos y comprobantes). La tasa no
vive en la versión del producto (fijada al abrir la cuenta) sino en condiciones con vigencia y
aprobación, porque cambia en el tiempo para todas las cuentas y nunca hacia atrás. El cálculo es
una función de PostgreSQL sobre el subledger y la guarda de cada devengo lo recalcula: así un
importe no puede llegar del servidor ni del navegador por otro camino. Devengo (gasto contra
intereses por pagar) y acreditación (por pagar contra el pasivo de depósitos) son hechos
distintos para que el gasto se reconozca en su mes aunque se acredite después y para que lo
devengado nunca sea disponible. Un redondeo por tramo mensual (no diario) evita acumular errores
de centavo. Se reutilizan el subledger (`postMovement`), los hechos contables explícitos por rol,
el asiento inverso canónico, la serie MOV y el patrón del worker de 2G (ejecutor técnico, guarda
de schema antes de escribir); no hay segundo motor ni libro. La reserva del MOV va antes del
bloqueo de la cuenta, como en los retiros, porque el orden inverso se interbloqueaba con un retiro
(reproducido). No hay motor fiscal: remunerar exige declarar sin retención con su respaldo; si la
retención es exigible el producto no debe remunerarse hasta tener ese contrato. El interbloqueo
retiro ↔ transferencia encontrado (3A-01) queda fuera de esta autorización.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_SAVINGS_INTEREST_PHASE_3A.md).

## 2026-10-31 — Seguimiento de revisión separado de concesión de ahorro

Se añade principal181 para proyectar observaciones públicas/versiones sin tocar
180 ni Admin003. No se comparte la base Admin con el runtime público. Se amplía
el custodio Unix existente a declaraciones propias; no se crea una vinculación
institucional ni otro sistema de documentos. Se conserva una revisión viva por
empresa/tipo: la anterior se cierra explícitamente mediante sus facultades antes
de abrir la revisión de una declaración subsanada. Intenciones/recibos existentes
resuelven confirmaciones perdidas; solo la decisión financiera180 otorga ahorro.

## 2026-11-01 — Identidad declarada protegida también sin vínculo comercial

Corrección expresa del propietario: una identidad de suscripción ya declarada
no se sustituye desde Empresa y políticas, tampoco en trial/local sin AlgoBack.
La UI y el PATCH del backend la protegen; no se cambia Billing ni la identidad
almacenada. Tenants históricos sin declaración pueden completar la inicial.
Cuentas presenta el tipo de documento de la operadora, separado del suscriptor,
y explica dentro de cada paso los requisitos que impiden continuar. Sin SQL ni
cambio de semántica financiera.


## 2026-11-01 — Compleción controlada de identidad histórica ausente

Para el defecto concreto de Empresa Demo, con autorización expresa y confirmación
de que toda su historia es sintética, se añade una nueva revisión de la misma
operadora DIRECT/COMPANY cuya identificación histórica era nula. No es sustitución
de entidad ni edición de facturación. Recibo de mantenimiento append-only,
autoridad migradora y evidencia preservan la primera versión y los documentos
históricos. Ningún runtime puede concederse esta facultad.182 y183 son nuevas
versiones secuenciales, congeladas tras su construcción/restauración satisfactoria;
183 conserva182 y trata el nombre comercial histórico. No hay nuevo schema Admin.
[Contrato y límites](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md#completar-una-identidad-histórica-ausente--2026-11-01).


## 2026-11-01 — Autoridad explícita del Superadmin sobre elegibilidad

A petición del propietario se permite que un SUPERADMIN administrativo real y
vigente ocupe las etapas de solicitante/aprobador/ejecutor de ahorro. Nueva184,
sin editar180: flag explícito solo en nuevas decisiones, con los mismos recibos,
RLS, auditoría y comprobaciones jurídicas; no afecta dinero ni autoridad del
suscriptor público. Otros actores conservan independencia. [Contrato Admin](../../algocredito-admin/docs/DECISIONS.md).

## 2026-11-11 — Evidencia persistente para conciliación asistida

El propietario autorizó alternativaA: extractos y vínculos persistentes, nueva
migración secuencial y adaptación puntual de confirmación189, solo local/desechable.
Una sugerencia no acredita; otra persona confirma cada depósito sin excepción OWNER.
Se reutilizan banco, RLS, permisos y motor189; una fila se consume una sola vez y no
se libera al revertir. CSV inicial explícito con ID bancario estable, sin adivinar
formatos bancarios ni confirmar cheques automáticamente. [Contrato y alcance](../backend/docs/accounts/BANK_STATEMENT_ASSISTANCE.md).

## 2026-11-12 — Un adicional manual de débito, autorización expresa

SoloFAILED recuperable (fondos insuficientes o55P03/40P01 comprobado), una vez por
ejecución sin reiniciar contadores, conservando ventana/intervalo. Ambos permisos
existentes, motivo y autoridad/SoD vigente. El propietario autorizó guardas y nueva191;
no reasignaciones, segundo motor ni bypass de mandato/cuota pagada. El intento adicional
fallido terminaFAILED sin nuevo presupuesto automático. [Contrato](../backend/docs/accounts/AUTODEBIT_MANUAL_RETRY_PROPOSAL.md).

## 2026-11-14 — Transferencias entre sucursales sin cuentas puente

Autorización expresa del propietario. El modelo contable ya registra cada línea con su sucursal y no inventa cuentas puente (ACC-INV-023), así que una
transferencia entre sucursales es `Dr` pasivo @origen / `Cr` pasivo @destino y cada sucursal muestra su posición. Se descartó añadir cuentas
interoficinas (cambia el catálogo contable y su certificación). El acceso lo decide la RLS de sucursal existente (ambas cuentas visibles), sin permiso
nuevo. Inicialmente solo el mismo titular entre sucursales, aunque la misma sucursal admite otros titulares. Cambio mínimo: migración 193 reemplaza solo
dos guardas de 169. [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md#12-transferencias-entre-sucursales-2026-11-14).


## Eliminación de tarjeta con renovación cancelada —2026-11-16

Petición explícita del propietario: bajo el contrato AlgoBack actualizado, permitir la
acción y #12/#22 en `cancelada_pendiente` sin esperar al corte pagado, manteniendo las
obligaciones pendientes, autoridad final del proveedor y errores. No modifica precio,
acceso ni historia. La capacidad de borrado auditada bloquea reactivar la renovación
hasta su expiración, como ya bloquea nuevas altas. No se implementa el protocolo v1
propuesto ni se presume atomicidad del proveedor. [Evidencia y alcance](../backend/docs/integrations/payment-method-detachment-contract-2026-11-15.md).

## Cuentas de clientes exclusivo Enterprise — 2026-11-16

Por decisión del propietario, los planes comerciales inferiores no incluyen Cuentas de
clientes; Enterprise no tiene cupo comercial numérico de cuentas de ahorro. El límite de
clientes/socios y los controles operativos por producto siguen siendo independientes.
Se autoriza conservar consulta, documentos y salida de fondos al perder Enterprise, sin
eliminar historia ni fondos. La salida tras vencimiento total se limita a recursos
existentes y finalidades cerradas, sin habilitar actividad nueva ni omitir controles: [estado verificable](../backend/docs/accounts/ENTERPRISE_LICENSING_2026-11-16.md).
