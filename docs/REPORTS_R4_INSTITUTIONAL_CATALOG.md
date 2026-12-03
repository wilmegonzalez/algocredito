# R4 · Catálogo de los 50 reportes institucionales

[Cierre integrado, inventario 218–230 y validaciones aplazadas](REPORTS_R4_INTEGRATION_230.md).

## Resultado vigente · Candidato 230

Las 50 posiciones institucionales incluyen pantalla y 150 combinaciones
PDF, XLSX y CSV. Hay 73 lectores en el visor común. Se conservan los
52 lectores programables del candidato 229 y se añade la vista de metas con
autorización por sucursal y fuente.

| Reporte | Cierre funcional |
| --- | --- |
| 3 · Rendimiento de sucursales | `/reportes/branch-performance` conserva los indicadores vigentes y enlaza a `/reportes/branch-institutional-goals`. La vista de metas está disponible también desde Sucursales y el Centro de Reportes. Incluye período y corte, moneda, objetivo, responsable, resultado, desviación favorable, cumplimiento, ponderación y el período anterior comparable. |
| 36 · Situación financiera | `/contabilidad?tab=ESTADOS&estado=BALANCE_SHEET`. Cada columna utiliza el mapeo aprobado aplicable a su corte. El detalle por cuenta y los archivos usan esa misma versión. Cuadra activo, pasivo y patrimonio contra el diario asentado. |
| 37 · Resultados | `/contabilidad?tab=ESTADOS&estado=INCOME_STATEMENT`. Cada corte usa la versión aplicable a la columna de período, comparativo o acumulado. El detalle y los archivos concilian el resultado con el mayor excluyendo el cierre anual. |

Las metas se proponen con `collection-goals.manage` y `branches.reports.view`.
Los mapeos se proponen con `accounting.mappings.manage` y `accounting.view`.
Otra persona con `accounting.period.manage` revisa. La gestión exige alcance
institucional. La consulta y la programación de metas respetan sucursal y
permiso de lectura de la fuente de cada indicador.

| Indicador | Fuente y cálculo |
| --- | --- |
| Colocación | Desembolsos externos y reversos en su fecha, por sucursal y moneda. |
| Recuperación | Recibos netos de anulaciones por sucursal de cobro y moneda. Permite importe total o capital de las asignaciones originales. |
| Captación | Movimientos asentados de productos de captación. Créditos menos débitos del período. |
| Crecimiento de cartera | Variación del capital observado entre el día anterior al inicio y el corte. La variante porcentual divide entre el capital inicial positivo. |
| Incorporación | Clientes visibles registrados por sucursal de origen y fecha local. |
| Rentabilidad | Ingresos menos gastos del mayor por sucursal y moneda. La variante margen divide el resultado entre ingresos positivos. |
| Morosidad | Capital con atraso superior al umbral configurado de 30, 60 o 90 días, dividido entre el capital de cartera al corte. |
| Eficiencia | Gasto operativo dividido entre ingreso bruto conforme a la metodología aprobada 214 aplicable al día del asiento. Se acumulan los importes antes de dividir. |

Para objetivos positivos, el cumplimiento al aumentar es resultado ÷ meta,
y al disminuir es meta ÷ resultado. Una meta cero se evalúa según el sentido.
Una desviación positiva siempre representa mejora. El aporte ponderado es
el cumplimiento multiplicado por el peso porcentual. El comparativo busca la
última meta con igual sucursal, moneda, indicador y fórmula. Cuando faltan
cortes observados o cobertura, una clasificación o un denominador requerido,
se deja el resultado vacío. La cobertura es verificable con datos sintéticos.

Mapeos de presentación permite preparar una versión conjunta para los dos
estados, crear líneas y revisar importes antes y después por cuenta o línea.
La migración conserva el mapeo de origen como antecedente. La nueva versión
debe cubrir todas las cuentas que admiten asientos, una vez por cuenta y
según su naturaleza. La aprobación tiene vigencia futura y detecta si cambió
la versión base. Cada corte posterior consume la versión aplicable.
El mayor conserva sus asientos y la trazabilidad de la fuente.

Aprobaron 94 pruebas focalizadas de backend, los chequeos de frontend y
el contrato estático de Admin004. Las 150 combinaciones describen la
disponibilidad del catálogo. La aplicación de 230, la concurrencia real de aprobación, el par vivo de
Admin004 y las pruebas de navegador continúan aplazados. La base persistente
sigue en 217.

## Antecedente · Candidato 229

La última columna de cada ficha recoge el alcance vigente. El catálogo
conserva 50 posiciones institucionales con consulta y 150 combinaciones
PDF, XLSX y CSV. Las vistas complementarias del visor suman 72 lectores.
El programador admite 52 lectores con ámbito por sucursal, incluidas las
imputaciones entre préstamos. Aplica los permisos vigentes al programar,
generar y descargar. La cobertura asegurada necesita el perímetro completo
de la institución para calcular el límite de una persona. Los canales
confidenciales de Cumplimiento conservan su entrega restringida.

| Reporte | Ruta y permisos | Fuente y lectura |
| --- | --- | --- |
| 28 · Concentración individual y por grupo | `/reportes/savings-concentration`, `/reportes/savings-group-concentration`. Permisos de Reportes, Ahorros y Clientes. Grupos añade Cumplimiento de Clientes y ámbito de todas las sucursales. | Saldo positivo del mayor de Ahorros 162 antes de repartirlo. La versión vigente 229 distribuye cada cuenta entre participantes. Sin versión vigente se usa el titular principal registrado al corte. Los grupos aprobados 218 agregan las participaciones sin duplicarlas. |
| 28 · Cobertura asegurada | `/reportes/savings-insured-coverage`. Añade `accounting.view` y todas las sucursales. | Acumula por persona y moneda los saldos atribuidos. Asegurado = mínimo entre el límite vigente y el saldo elegible × porcentaje, redondeado hacia abajo al centavo. El resto del saldo es no asegurado. La ausencia de política deja ambos importes vacíos. |
| 14, 19, 20 y 22 · Recuperaciones verificadas | `/reportes/cross-loan-recovery`. Permisos de Reportes, Cobranza, Pagos y Préstamos. Disponible desde Cobranza y el Centro de Reportes. | Imputaciones 229 de capital por recibo y cuota de otro préstamo del mismo prestatario y moneda. Vínculo por modificación aplicada, castigo acreditado o sustitución respaldada por evidencia. Cobranza, metas y cohortes muestran un subtotal separado. El importe ya forma parte del recibo y no se suma a sus cobros. |
| 38 · Flujo de efectivo | `/contabilidad?tab=ESTADOS&estado=CASH_FLOW` y Centro de Reportes. Permisos de Contabilidad y exportación. | Compara el período anterior o el mismo período del año anterior. El método directo y el cuadre con el mayor se calculan por período. Pantalla, detalle por cuenta y archivos comparten las columnas. |

Los repartos usan puntos básicos enteros que suman 10 000. Cada participación
recibe primero su parte entera de centavos. El residuo se asigna en orden
descendente de fracción, con desempate por identificador. El reparto se
calcula antes de aplicar visibilidad. Un participante oculto conserva su parte
y el denominador publicado corresponde al saldo atribuido visible en la
misma moneda.

Se proponen participaciones con `accounts.manage`, políticas con
`accounting.settings.manage` e imputaciones y reversos con
`collection-goals.manage`, además de los permisos de lectura del ámbito.
La gestión requiere todas las sucursales. Revisa otra persona con
`accounting.period.manage`. Se custodia el archivo con SHA-256 y quedan
registrados propuesta, decisión y descarga. La fecha de vigencia puede
ser anterior a la aprobación cuando lo respalda el expediente. La cobertura es una evaluación interna de la
política cargada. Los ejemplos sintéticos no representan una cobertura
legal ni contractual.

La imputación permite dividir un recibo entre varias obligaciones de origen
y una obligación entre varios recibos. La aprobación se serializa por
institución y valida el capital del recibo confirmado, el saldo de capital
de la obligación y los vínculos vigentes. La corrección revierte la
imputación y permite proponer otra. Un recibo anulado deja de aportar al
subtotal vigente. Metas y cohortes publican únicamente evidencia conocida en
el corte guardado. La vista de detalle conserva también las decisiones
posteriores. Recibos, asignaciones operativas y asientos conservan sus
fuentes originales.

**Validación disponible.** Aprobaron 90 pruebas focalizadas de backend y
exportaciones sintéticas. También aprobaron los chequeos de tipos,
arquitectura y plantillas de frontend y el contrato estático de Admin004
para 184–229. La cobertura de 150 formatos
corresponde a su disponibilidad en el catálogo. La aplicación de 229,
la concurrencia real y la generación poblada de extremo a extremo quedan
sin verificar. La base persistente continúa en 217.

## Cierre funcional de los 12 reportes revisados

Las 50 fichas y las salidas PDF, XLSX y CSV se mantienen. Esta revisión cambia
las lecturas indicadas abajo y amplía a 50 lectores programables del visor
común, incluidas vistas complementarias. Los recuentos y dictámenes de otras
fases son históricos. La validación de este cierre es focal.

| N.º | Implementación actual | Dependencia de datos o alcance |
| --- | --- | --- |
| 1 | El resumen compara captaciones, cartera, bóveda, gavetas y oficiales. Cada fila indica su corte o período. | Cartera requiere cortes observados. Caja histórica y resultados contables respetan su ámbito de consulta. |
| 2 | El resultado del período se publica desde el primer día cubierto. ROA y ROE exigen una apertura acreditada y un denominador positivo. | Margen y eficiencia usan metodología 214 aprobada y cuentas clasificadas. |
| 3 | Sucursales enlaza a desempeño, captaciones y altas de clientes. Las altas incluyen apertura, período, cierre y crecimiento por sucursal vigente. | Las metas disponibles se leen del módulo de Cobranza. Otras metas requieren una fuente aprobada. |
| 4 | `/reportes/client-registration-history` incorpora una comparación por sucursal y totales institucionales del ámbito visible. Usa `clients.created_at` en zona local. | Son altas y acumulados del universo visible actual. La sucursal es la vigente. El cálculo deja vacía la tasa si no hay apertura positiva. |
| 13 | El puente de provisiones separa el movimiento asentado, la parte ligada a hechos y la parte sin vínculo. | Los saldos de apertura y cierre requieren cobertura contable de la cuenta y moneda. |
| 19 | La cohorte muestra qué porcentaje del capital tiene evidencia completa. La efectividad queda vacía ante evidencia incompleta o denominador nulo. | Requiere observaciones 220 y metodología aprobada. Las revisiones 222 aparecen al existir y estar aprobadas. |
| 20 | El reporte de gestiones agrupa por mes operativo, autor, sucursal registrada y tipo. Las otras vistas conservan atribución de recibos y metas. | Atribuir un cobro a una gestión concreta requiere un vínculo de origen. |
| 22 | Añade la variación de capital por transición y moneda a los dos cortes observados. | Variación de capital y recuperaciones son métricas distintas. La imputación entre préstamos exige evidencia 222. |
| 27 | Añade al detalle por mes y moneda los brutos de efectivo y banco simulado, retenciones, importe neto y restituciones. Mantiene reservas al corte. | Efectivo y simulador usan los hechos 226/227. Los meses sin eventos conservan importes externos vacíos. |
| 28 | Además de la participación individual, muestra el saldo positivo visible y el peso del mayor titular y los cinco mayores por moneda. | Clasificación por titular principal. Cotitularidad, grupos y cobertura asegurada requieren una metodología propia. |
| 35 | Se excluyen asientos, importaciones, vínculos y cierres registrados después del corte local. Aplica a extractos 221 y fuentes 141/190. | Un extracto necesita su archivo y registro de importación. Los cortes heredados usan las fechas conservadas por sus fuentes. |
| 42 | Préstamos compara la observación preservada con el mayor reconstruido hasta el sello de captura, por sucursal y moneda. Selecciona el rol contable vigente a esa hora. | Requiere captura 216 y cuenta de control. El mayor se reconstruye por los sellos disponibles en sus asientos. |

## R4.1-B · Estado del candidato 227

**NO GO · 2 de diciembre de 2026.** Se revisaron las 50 fichas, con 38
implementadas para el alcance declarado y 12 parciales. Las 150 salidas
PDF, XLSX y CSV están declaradas. Queda pendiente su cotejo poblado de
extremo a extremo sobre 227. Las columnas de evidencia previa conservan
el corte histórico citado. La columna R4.1-B indica el estado de validación
de cada reporte en el consolidado. Algunas posiciones con varias vistas,
como Diario y Mayor, requieren cotejar cada vista sin aumentar el conteo
institucional de 50 reportes. [Dictamen y resultados](R41B_CERTIFICATION.md).

| N.º | Dependencia técnica, institucional o externa que queda abierta |
| --- | --- |
| 1 | Comparativo integral con un corte acreditado entre fuentes y un perímetro gerencial aprobado. |
| 2 | Apertura verificable y reglas 214 aprobadas por propósito, cuentas y vigencia. La parametrización admite datos sintéticos para validar el cálculo. |
| 3 | Metas comparables por actividad y sucursal. El histórico de cartera y el lector de captaciones se validan por separado. |
| 4 | Serie institucional de clientes y criterio de población. La serie de prestatarios observados ya se deduplica. |
| 13 | Cotejo de provisión con el mayor por cuenta y moneda, más evidencia de apertura y ajustes sin vínculo al préstamo. |
| 19 | Aplicación y conciliación de 220/222, metodología aprobada y observaciones que cubran el inicio y cierre del período. |
| 20 | Metas comparables por gestor y evidencia que relacione la gestión con su recibo. |
| 22 | Reconciliación de los cortes y recuperaciones 220/222. La imputación entre préstamos exige vínculo verificable. |
| 27 | Los candidatos 225–227 ya aportan reservas, liquidaciones, retenciones y restituciones. Queda probar el ciclo y cotejar pantalla y tres formatos con devengo, mayor, Caja y el banco sintético. La activación real exige políticas aprobadas y una integración bancaria futura. |
| 28 | Criterios aprobados para cotitulares, grupos y cobertura de depósitos, además del cotejo de denominadores visibles por moneda. |
| 35 | Cotejo PostgreSQL del extracto 221 y el mayor, con cruces agrupados, límites, concurrencia, aprobaciones y reversos. |
| 42 | Verificación cruzada por sucursal, moneda, corte y canal 226/227. Falta una observación simultánea del mayor y el auxiliar de Préstamos. |

**Clasificación externa.** El registro 43 y las exportaciones 47–48 son
internos. El 45 conserva las advertencias de cobertura de fuentes. La
aprobación de clasificaciones para estados financieros, cuando corresponda,
y el alcance C4/C5/C6 de los reportes 46–48 se verifican con sus propias
guardas y fixtures. [Matriz R2](REPORTS_R2_INSTITUTIONAL_MATRIX.md) ·
[Matriz R3](REPORTS_R3_INSTITUTIONAL_MATRIX.md).

## R4.2-A.3 · Reporte 27

El candidato 227 incorpora el importe bruto, el neto, las retenciones y
restituciones de la transferencia simulada. Comparte lector entre pantalla,
PDF, Excel y CSV. El cotejo poblado con banco de prueba y mayor sigue
pendiente. [Fuente y reglas](R42A3_BANK_INTEREST_SETTLEMENT.md).

## R4.2-A.2.1 · Reporte 27

El lector candidato 226 incorpora pagos brutos, retenciones, efectivo neto y
restituciones, por moneda. La reserva vigente se presenta dentro del pendiente
y deja de contar al pagar. Pantalla, PDF, Excel y CSV comparten el lector.
El reporte queda pendiente de validación poblada desde el devengo hasta la
restitución. [Fuente, fórmulas y alcance](R42A21_CASH_INTEREST_SETTLEMENT.md).

## R4.2-A.2 · Reporte 27

El reporte sigue parcial. El candidato 225 agrega la lectura del importe
reservado al corte, por moneda, desde el mismo lector de pantalla, PDF,
Excel y CSV. La reserva se presenta dentro del pendiente, sin descontarla
del pasivo. Los egresos, retenciones y reversos externos aún carecen de fuente
operativa. [Contrato y límites](R42A2_EXTERNAL_INTEREST_RESERVATIONS.md).

## R4.2-A.1 · Reporte 27

El visor y las exportaciones PDF, Excel y CSV incorporan el pendiente de
acreditar por moneda al corte. La preparación administrativa del candidato
224 se consulta en Ahorros. Las propuestas y constancias no acreditan
reservas efectivas ni pagos externos. El reporte sigue parcial.
[Fundamentos y dependencias](R42A1_EXTERNAL_INTEREST_PREPARATION.md).

## R4.2-B · Revisión individual de los doce reportes parciales

Se integra la corrección de mora del checkout que conserva la fuente 217 en
el worktree R4.1-A. Los candidatos 218–223 conservan sus bytes. El reporte
27 mejora su proyección de devengos internos. El pago externo queda fuera
de alcance. La certificación conjunta permanece pendiente.

| Reporte | Resultado incorporado | Condición pendiente |
| --- | --- | --- |
| 1 · Resumen ejecutivo | Comparativos de cartera observada, captaciones y bóveda por las fechas solicitadas y moneda. Si una sucursal de la selección carece de apertura de captaciones, se omite el agregado inicial de esa moneda. Los cobros y resultados conservan períodos explícitos. | La institución debe aprobar el perímetro gerencial. Falta comprobar cortes con datos poblados y acreditar simultaneidad entre fuentes cuando se requiera un cierre único. |
| 2 · Rentabilidad | Inicio de cobertura y fecha de apertura en pantalla y archivos, con las fórmulas aprobadas vigentes. | Apertura acreditada y metodología 214 aprobada para las cuentas y período solicitados. |
| 3 · Desempeño por sucursal | Las metas de cobranza existentes indican alcance, sucursales configuradas, usuario y cálculo registrado. | Definiciones y metas de otras actividades por sucursal. |
| 4 · Crecimiento | Conteo de prestatarios únicos por corte en el universo autorizado. La deduplicación institucional se realiza sobre IDs observados. | Serie para la población institucional de clientes y regla de inclusión aprobada. |
| 13 · Provisiones | Separación de importe neto y líneas sin hecho enlazado, manteniendo el saldo de las cuentas del rol. | Evidencia apropiada de apertura y de ajustes fuera de los orígenes del préstamo. Cotejo poblado por cuenta y moneda. |
| 19 · Efectividad | Instantes del corte inicial/final y versión de metodología visible para las cohortes 220. | Metodología institucional aprobada y cortes registrados para el período. Validación conjunta con 222. |
| 20 · Productividad | Metas existentes con el usuario explícito cuando procede. Se mantiene separado del autor de la gestión y del responsable del recibo. | Vínculo demostrable entre una gestión y un cobro, y metas comparables por gestor. |
| 22 · Migración y recuperación | Unión completa por préstamo y moneda. Concilia el capital de ambos cortes para préstamos en uno o dos cortes. | Evidencia para atribuir recuperaciones, especialmente entre préstamos. La observación de una transición no documenta por sí sola un cobro. |
| 27 · Intereses | Devengo neto de reversos de devengo y acreditación neta de reversos de acreditación, por mes y moneda. | Pago externo excluido de R4.2-B. |
| 28 · Concentración | Los titulares visibles determinan el denominador por moneda. La política de archivo se aplica antes de agrupar. | Criterio aprobado para cotitularidad, grupos y cobertura de depósitos. |
| 35 · Conciliación bancaria | Señal de cobertura del extracto integral. Un esquema sin 221 muestra dependencia en lugar de contadores integrales en cero. | Validación PostgreSQL poblada de los cruces y conciliación integral 221 en el consolidado. |
| 42 · Auxiliares | Intereses pendientes por sucursal y fecha operativa, contra el rol de intereses por pagar. Conserva las filas sin sucursal y las diferencias. | PostgreSQL poblado con devengo, acreditación, reversos y varias sucursales. Falta la observación simultánea del mayor de Préstamos para sus cortes históricos. |

Los estados parciales de las tablas históricas se conservan hasta que exista
la evidencia indicada. [Resultados y límites de pruebas](TESTING.md#r42-b--integración-y-verificación).

## R4.1-A · Estado de los 50 reportes

Se conservan las 50 posiciones y su contrato de PDF, XLSX y CSV. Las **150
combinaciones declaradas** incluyen las salidas de los módulos confidenciales
bajo su custodia. La conciliación poblada de las 150 combinaciones y el
cierre de las 12 posiciones parciales quedan abiertos. Las 38 posiciones
funcionales conservan su alcance previo y sus dependencias institucionales o
regulatorias. El visor común registra 67 lectores porque algunas posiciones
tienen varias vistas. No se crean migraciones ni se activa 218–223.

### Las doce brechas de R4.1-A

| N.º | Implementación y evidencia de origen | Condición pendiente |
| --- | --- | --- |
| 1 | El resumen muestra cartera al día operativo, cobros del rango, captaciones desde submayor y existencia de bóveda al día operativo. Añade el resultado contable actual y comparativo con apertura comprobable y `accounting.view` + `accounting.export` en contexto institucional. Los filtros propios de crédito excluyen los agregados que no pueden respetarlos. | Comparativo consolidado de toda la operación a un corte común y perímetro gerencial aprobado. |
| 2 | Se conserva la comparación del mayor, con apertura de adopción y metodología 214 versionada. | La institución debe acreditar la apertura y aprobar la clasificación completa para publicar margen y eficiencia. |
| 3 | La ficha de Sucursales abre desempeño y el histórico de captaciones. Los conteos vigentes y observaciones de cartera conservan semántica y moneda. | Metas por actividad y sucursal, y definición de los indicadores comparables. |
| 4 | `/reportes/savings-balance-history` compara créditos menos débitos de productos de captación hasta cada fecha. Apertura ausente o no positiva deja la tasa en blanco. En Ahorros, Sucursales y Centro. | Serie de clientes con población y deduplicación aprobadas. |
| 13 | `/reportes/provision-allowance-balance` presenta créditos menos débitos de cuentas del rol de provisión. Diferencia movimiento asentado de saldos acreditados por adopción, por cuenta y moneda. Disponible en Préstamos y Centro. | Evidencia institucional de apertura o ajuste sin atribución a préstamo y cotejo poblado contra el mayor. |
| 19 | Se reutilizan las cohortes de 220, las revisiones aprobadas de 222 y sus cortes observados. | Aplicación comprobada de candidatos, metodología institucional aprobada y ambos cortes capturados para el período elegido. |
| 20 | `/reportes/collection-actions-activity` agrupa gestiones por autor registrado, sucursal de registro y tipo. Cuenta préstamos distintos dentro de cada grupo. Conserva autor del recibo separado. En Cobranza y Centro. | Metas comparables por gestor y evidencia para ligar una gestión con un cobro. Los conteos distintos por fila no se suman como personas únicas. |
| 22 | Se conservan los dos cortes exactos, migración de mora, recuperación 220/222 y recuperaciones por castigo separadas. | Observaciones de ambos cortes y vínculo verificable para imputar entre préstamos. |
| 27 | Se conservan devengo, acreditación y reversos documentados. | No existe un hecho canónico de pago externo de intereses. Requiere definición institucional y, si se pide implementar ese hecho, autorización específica del Financial Core. |
| 28 | Concentración vigente por titular principal y moneda, con participación sobre saldo positivo autorizado. | Metodología aprobada para cotitulares, grupos y cobertura. |
| 35 | El informe temporal 221 registra propuestas y decisiones por fecha local y vincula las filas mediante el ID de propuesta. Mantiene importes de extractos y mayor separados de la cronología. En Contabilidad y Centro. | PostgreSQL poblado para validar cruces, límites, idempotencia, decisiones y reversos. El estado de registros heredados 141 y 190 conserva su contrato; no se presenta como una reconstrucción de conocimiento histórico. |
| 42 | `/contabilidad?tab=CONTROL` muestra depósitos por sucursal y moneda, con suma de movimientos hasta la fecha y control del mayor por sucursal de línea. Caja suma cantidades por valor facial y Bóveda flujos con reverso según fecha local. Préstamos muestra la observación 216 y su hora. | Prueba cruzada con asientos de varias sucursales, mismo instante de observación para auxiliar de cartera y mayor, y detalle histórico y por sucursal de intereses por acreditar. |

Las vistas nuevas usan PDF, XLSX y CSV por el mismo motor. Captaciones exige
`reports.view` y `accounts.view` y excluye cartera asignada. Gestiones exige
`reports.view` y `collections.view` y aplica el ámbito de cartera vigente.
Provisiones requiere `reports.view` y `accounting.view` con alcance
institucional. Exportar desde el visor exige `reports.export`; provisiones
también exige `accounting.export`. El reporte 42 mantiene la autorización
contable y el permiso de lectura de cada auxiliar.

El registro de los 50 alcances, con rutas, formatos, fuentes, fórmulas, permisos
y pruebas previas, figura en las dos tablas siguientes. Los resultados de R4
posteriores a las tablas se conservan como evidencia de aquel ciclo.
[Pruebas de R4.1-A](TESTING.md#r41-a--pruebas-focales).

Dictamen del 1 de diciembre de 2026 (hora de Santo Domingo).
**Integración candidata 217–223. NO GO para certificación y actualización
de la base persistente.** El catálogo contiene 50 alcances institucionales.
Hay 38 con implementación en el alcance declarado y 12 parciales. Esa
clasificación conserva la evidencia de las matrices de origen y las mejoras
de R3.1. La certificación conjunta de los 50 sigue pendiente.

## Cierre por tipo de evidencia

| Condición | Reportes y dependencia |
| --- | --- |
| Parciales | 1–4, 13, 19, 20, 22, 27, 28, 35 y 42. |
| Aprobación y evidencia institucional | 1–4, 13, 19, 20, 22, 27 y 28 requieren precalificar fuentes, observaciones, mapeos, atribución o políticas. Usar la condición de cierre de cada fila en la matriz R2. |
| Conciliación técnica | 35 exige validar los cruces 221 con el mayor y su trazabilidad. 42 dispone de corte operativo vigente, con Ahorros institucional por moneda. Un corte conjunto histórico y el desglose de Ahorros requieren evidencia compatible en ambos libros. |
| Clasificación y cobertura externas | Los indicadores de R2 tienen alcance gerencial. El 43 es registro interno y conserva los canales fiscales existentes. El 45 depende de cobertura acreditada por fuente. 47 y 48 tienen exportación interna de la versión vigente sellada y aprobada. Cualquier habilitación oficial requiere las aprobaciones y evidencias correspondientes. |

## Alcances 1–35

Rutas relativas a `/reportes/` para el visor común salvo ruta indicada.
`R` requiere `reports.view`. La exportación general añade `reports.export`
y conserva las reglas del lector. `3F` indica PDF, XLSX y CSV. Los resultados
PG y E2E de esta tabla son evidencia precedente del alcance especificado.
Las columnas R2.4-E y R4.1-B distinguen la evidencia de esos candidatos.
La última columna refleja el cierre vigente. [Matriz R2](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

| N.º | Reporte y módulo | Ruta | Estado, permisos y formatos | Fuentes, fórmulas y dependencias | Evidencia previa | Alcance R2.4-E | R4.1-B | Resultado vigente |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Resumen ejecutivo institucional · Gerencia | `operational-summary` | Parcial · R · 3F | Indicadores existentes de operaciones, cartera y mora. Falta vista institucional comparativa que reúna Ahorros, Caja y rentabilidad con cortes compatibles. R4.1-A agrega captaciones y bóveda al corte operativo, y resultado contable del rango y su comparativo cuando hay cobertura y permisos. Cada fila indica su fecha o período. R4.2-B agrega comparativos por las dos fechas seleccionadas. Usa cortes exactos de cartera, saldos de captaciones y existencias de bóveda en el ámbito habilitado. | PG | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Disponible con comparativos. Asientos, captaciones, cartera y efectivo tienen cortes identificados. |
| 2 | Rentabilidad · Gerencia | `institutional-profitability` | Parcial · R + `accounting.view` + alcance institucional, descarga `accounting.export` · 3F | ROA y ROE en moneda base con comparativo y apertura verificable. El 214 instalado incorpora margen y eficiencia con clasificación versionada, propósito, vigencia prospectiva y aprobación independiente. Una empresa necesita una versión aprobada completa para publicar las razones. R4.2-B muestra el inicio de cobertura contable y la fecha de apertura evaluada junto a los indicadores disponibles. | Unit, PG 214, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Cuatro indicadores. Usa apertura de adopción acreditada y metodologías aprobadas por tramo. |
| 3 | Desempeño por sucursal · Gerencia | `branch-performance`, `portfolio-history-comparison`, `branch-institutional-goals` | Implementado · R + `branches.reports.view`, permisos de cada fuente · 3F | Sucursales, cartera observada, mayor, captaciones y registros de Cobranza. Fórmulas y cobertura en la sección del candidato 230. | PG, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Metas de las ocho áreas con aprobación, fórmulas versionadas, resultados y comparativos en los tres formatos (230). |
| 4 | Crecimiento institucional · Gerencia | `portfolio-history-comparison`, `portfolio-observation-series`, `collections-monthly`, `savings-balance-history` | Parcial · R, cortes añade `branches.reports.view` + `loans.view` · 3F | Variación del capital pendiente registrado entre dos fechas exactas y crecimiento sobre capital inicial positivo. Se presentan prestatarios distintos por sucursal y moneda, sin sumar personas entre grupos. El 216 agrega comparaciones observadas de capital por moneda. Los cobros son un flujo separado. Faltan series comunes de captaciones y clientes. R4.1-A incorpora `savings-balance-history`. Saldo de captaciones entre dos fechas, por sucursal y moneda, a partir de movimientos confirmados. La variación porcentual requiere apertura positiva. R4.2-B muestra prestatarios únicos observados por fecha dentro del universo autorizado, deduplicados también entre sucursales y monedas. | PG, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Altas y acumulados por sucursal en cada corte. Indica clientes visibles con sucursal histórica sin acreditar. |
| 5 | Maestro y segmentación · Clientes | `clients` | Disponible · R + `clients.view` · 3F | Tipo de persona de `clients.party_type`, cartera visible y filtro natural/empresa. La cartera se agrupa por moneda. Se conservan enmascarado y restricciones de archivo. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 6 | Cartera consolidada de préstamos · Préstamos | `portfolio` | Disponible · R · 3F | Cartera vigente con saldos derivados del calendario y pagos confirmados. Filtros de sucursal, producto, responsable y estado aplicados según la consulta de R1. | PG | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 7 | Cartera por antigüedad de mora · Préstamos | `aging-balance` | Disponible · R · 3F | Saldo agregado por rango de atraso a la fecha operativa vigente. El enlace al histórico 216 agrega capital de préstamos con atraso al momento de la observación. | PG | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 8 | PAR30, PAR60 y PAR90 · Préstamos | `portfolio-at-risk`, `portfolio-observation-series` | Disponible · R + `loans.view` · 3F | Capital pendiente total de los préstamos con capital impago más antiguo que el umbral, dividido entre el capital bruto expuesto de cartera activa. Por moneda, con exclusión de castigos aplicados. El 216 conserva el dato de cada observación y lo muestra por mes, trimestre o año. | PG, E2E, PG 216 | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 9 | Desembolsos · Préstamos | `disbursements` | Disponible · R · 3F | Importe y moneda del hecho de desembolso. El neto externo descuenta sus reversos y excluye reestructuraciones internas. | PG | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 10 | Solicitudes y evaluaciones crediticias · Préstamos | `credit-applications-assessments` | Disponible · R + `loans.view` · 3F | Fecha de alta, estado y condiciones actuales de la solicitud de `loans`. Versiones, fecha y revisión de términos de `loan_credit_assessments` con sus guardas de expediente, sucursal y cartera. El detalle documental se consulta desde el enlace al préstamo. Cada versión ocupa una fila. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 11 | Vencimientos y cuotas proyectadas · Préstamos | `installments`, `collection-projection` | Disponible · R · 3F | Cronograma y pendientes por fecha de vencimiento. Conserva las dos vistas existentes y la condición de cuotas pendientes. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 12 | Reestructurados y refinanciados · Préstamos | `loan-workouts` | Disponible · R + `workouts.view` · 3F | Solicitud, tipo, estado, crédito de origen y resultado de `loan_workouts`. | PG | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 13 | Provisiones y deterioro · Préstamos | `loan-loss-provisions`, `portfolio-ledger-observations`, `provision-allowance-balance` | Parcial · R + `accounting.view`; el histórico añade `loans.view`; descarga `accounting.export` · 3F | Movimientos de provisión asentados y reversos en su fecha. Se vincula la versión de política y su base de exposición cuando el ajuste original las conserva. El 216 congela movimientos netos de provisión y aplicación a castigos. Falta reconciliar saldos de apertura y ajustes externos para acreditar el saldo total de provisión. R4.1-A añade `provision-allowance-balance`. Puente por cuenta y moneda del rol CREDIT_LOSS_ALLOWANCE, con saldos acreditados solo desde adopción contable completa. R4.2-B separa el importe acreedor neto y la cantidad de líneas del mayor sin un hecho vinculado. Conserva la conciliación por cuenta y moneda. | PG, E2E, PG 216 | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Puente de provisiones con apertura de adopción, movimiento neto y saldo de cierre. |
| 14 | Cartera castigada y recuperaciones · Préstamos | `loan-charge-off-recoveries`, `portfolio-ledger-observations`, `cross-loan-recovery` | Disponible · R + `accounting.view`; el histórico añade `loans.view`; descarga `accounting.export` · 3F | Componentes asentados de castigo y recuperación, enlazados al préstamo, asiento original o reverso. El 216 conserva capital castigado y recuperaciones netas acumuladas, por moneda. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Castigos, recuperaciones contables y recuperaciones verificadas entre préstamos en el detalle 229. |
| 15 | Exposición y concentración crediticia · Grupos económicos, Créditos y Centro de Reportes | `economic-group-exposure`, `credit-concentration` | Disponible para gestión · R + `loans.view` + `clients.view` + `clients.compliance.view` + `branches.view-all` en el reporte nuevo · 3F | Capital pendiente vigente por préstamo y versión aprobada del grupo. Desglose por grupo, deudor, sector, producto, moneda o sucursal. La proporción usa capital autorizado de la misma moneda. El informe anterior por deudor conserva sus propios permisos. | PG 218, E2E Chromium y WebKit | Completo para gestión en 218 · validación conjunta bloqueada | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 16 | Garantías y cobertura · Créditos, Cliente 360° y Centro de Reportes | `credit-guarantees`, `collateral-coverage` | Disponible para gestión · R + `guarantees.view` + `loans.view`. Cobertura añade `clients.view` y `branches.view-all` · 3F | Vínculos y validación desde el inventario existente. La cobertura usa principal vigente, tasación aprobada, cuota de propiedad, gravámenes y distribución por vínculo. | PG 219, E2E Chromium y WebKit | Completo para gestión en 219 · validación conjunta bloqueada | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 17 | Cartera vencida por cliente · Cobranza | `delinquent-clients` | Disponible · R + `clients.view` · 3F | Vencido por cliente y moneda sobre cuotas activas vencidas con pendiente, dentro de cartera visible. | PG | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 18 | Cobros y distribución de pagos · Cobranza | `collections-period`, `payments-received` | Disponible · R, alias de Pagos también `payments.view` · 3F | El total proviene del cobro confirmado. Capital, interés, cargos y mora suman las asignaciones registradas de cada componente. Un componente histórico ausente queda en blanco. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 19 | Efectividad de cobranza · Cobranza | `collection-cohort-effectiveness`, `collection-cohort-reconciliation`, `collection-approved-revisions`, `collection-goal-attainment`, `recorded-collection-attribution`, `cross-loan-recovery` | Parcial · R + `collections.view` + `payments.view` para cohortes y atribución. Metas exige `collection-goals.view` y alcance institucional · 3F | Capital exigible de cuotas capturadas a la apertura, recuperado al cierre y separado del anticipo y reverso. Requiere metodología aprobada y ambos cortes observados. La conciliación muestra hechos posteriores y el desembolso acreditado. El candidato 222 agrega evidencia prospectiva de las cuotas originadas y un recálculo con aprobación independiente. La recertificación oficial sigue pendiente. R4.2-B muestra los instantes de captura de apertura y cierre de la cohorte con la versión aplicada. | PG 220, Chromium y WebKit | Parcial en 220/222 · acredita cortes observados · validación conjunta bloqueada | Parcial · cotejo 227 pendiente | Cohortes y metas con subtotal de capital imputado entre préstamos conocido al corte. El resultado calculado y los cobros originales se consultan por separado. |
| 20 | Productividad por gestor · Cobranza | `portfolio-by-collector`, `recorded-collection-attribution`, `collection-cohort-effectiveness`, `collection-actions-activity`, `cross-loan-recovery` | Parcial · R, atribución añade `collections.view` + `payments.view` · 3F | La nueva vista usa el responsable registrado en el recibo y conserva una categoría sin atribución. El acceso sigue la cartera autorizada hoy. Efectividad por gestor al abrir la cohorte. El responsable histórico del recibo permanece en su propio informe, incluidos los recibos sin responsable registrado. R4.1-A añade `collection-actions-activity`. Gestiones y préstamos distintos por autor, sucursal registrada y tipo, separados de recibos y metas. R4.2-B muestra usuario, alcance y fecha de cálculo de las metas existentes, por separado de gestiones, recibos y montos. | PG para vista vigente, E2E | Parcial en 220 · falta contexto comparable de gestiones y metas · validación conjunta bloqueada | Parcial · cotejo 227 pendiente | Gestiones, recibos, metas y subtotal de imputaciones vigentes. El detalle 229 conserva reversos y vínculos sin trasladar cobranzas entre gestores. |
| 21 | Promesas y acuerdos de pago · Cobranza | `payment-promises`, `payment-agreements` | Disponible · R, acuerdos añade `collections.view` · 3F | Promesas por fecha y estado. Acuerdos desde `payment_agreements`, con estado vigente, fecha local de registro y de término. Permisos del préstamo y enlace al expediente. Los términos firmados permanecen en el expediente. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 22 | Recuperación y migración de mora · Cobranza | `portfolio-arrears-migration`, `collection-cohort-effectiveness`, `loan-charge-off-recoveries`, `cross-loan-recovery` | Parcial · R + `loans.view` para visor común · 3F para la migración | Compara dos cortes exactos por préstamo y moneda. Separa saldos y conteos por transición de atraso. El contrato histórico previo conserva recuperación por componente. 220 cuantifica recuperación de vencido inicial. Las recuperaciones posteriores al castigo se consultan en el mayor con permisos de Contabilidad y quedan fuera de la tasa de cartera ordinaria. R4.2-B incluye los préstamos observados en un solo corte. El aporte de un préstamo ausente al agregado de ese corte es cero y la transición se etiqueta «Sin observación». | PG, E2E | Parcial en 220/222 · conserva cuotas con vínculo verificable · validación conjunta bloqueada | Parcial · cotejo 227 pendiente | Migración de mora por cortes, hechos asentados y detalle 229 de recuperaciones entre préstamos con asignación parcial, aprobación y reversos. |
| 23 | Cobros automáticos y mandatos · Cobranza | `auto-debit-mandates` | Disponible · R + `accounts.view` + `loans.view` · 3F | Mandatos personales y empresariales por fecha de registro, vigencia y límite. Ejecuciones por fecha de obligación, estado, importe registrado e intentos. Fuentes canónicas del motor, sin documentos ni referencias de consentimiento. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 24 | Cartera consolidada de ahorros · Ahorros | `account-balances` | Disponible · R + `accounts.view` · 3F | Listado canónico, saldo contable y retenido de funciones 162. Totales separados por moneda. Titular requiere `clients.view`. | E2E, PG de movimientos y autorización general | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 25 | Movimientos de cuentas · Ahorros | `account-movements` | Disponible · R + `accounts.view` · 3F | Misma consulta que el visor de Ahorros y la exportación nativa. Saldo previo al periodo más entradas menos salidas acumuladas. Reverso en su propia fecha. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 26 | Estado de cuenta individual · Ahorros | Centro → Ahorros → Estados de cuenta emitidos y ficha `/cuentas/:id` | Disponible · `accounts.view` y alcance de cuenta, datos añade R y `reports.export` · PDF oficial y datos en XLSX/CSV | Ambas descargas complementarias leen los movimientos, la moneda y las referencias del snapshot emitido, verificando también el PDF original. Se registra descarga de datos. Desde el Centro se elige la cuenta en Ahorros, y desde su ficha se selecciona el estado emitido. | PG, Unit | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 27 | Intereses devengados, capitalizados y pagados · Ahorros | `savings-interest-activity` y ficha `/cuentas/:id` | Parcial · R + `accounts.view` + `accounting.view` en el visor común · 3F | Devengos asentados y reversos por fecha del asiento 173. Capitalización neta igual a acreditaciones menos sus reversos ejecutados. Los candidatos 225–227 añaden reservas activas incluidas en el pendiente, hechos de efectivo y transferencia simulada, retención, neto y restituciones. Se agrupan por moneda y fecha operativa. El pendiente al corte usa devengo neto menos acreditación neta y liquidación externa neta de restituciones. Lectura compartida entre pantalla y los tres formatos. Falta cotejo poblado sobre 227. | E2E y PG de movimientos existentes | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Devengo, acreditación, efectivo, transferencia simulada, retenciones y restituciones. |
| 28 | Concentración de captaciones · Ahorros | `savings-concentration`, `savings-group-concentration`, `savings-insured-coverage` | Implementado · R + `accounts.view` y `clients.view`. Grupos añade permiso de Cumplimiento de Clientes; cobertura añade `accounting.view`. Ambas requieren acceso institucional · 3F | Saldo de Ahorros 162, cotitularidad y políticas 229 y grupos 218. La nota del candidato 229 define el reparto, los límites y el denominador. | PG, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente | Parcial · cotejo 227 pendiente | Cortes y cotitularidad con centavos reconciliados por moneda. Grupos 218 y cobertura interna 229 con política vigente, límites y exclusiones. |
| 29 | Cuentas inactivas, restringidas y cerradas · Ahorros | `account-balances` | Disponible · R + `accounts.view` · 3F | El selector del mismo informe admite inactivas por regla de actividad, restringidas por restricción persistida y cerradas por estado. Corte vigente. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 30 | Apertura y cancelación · Ahorros | `account-lifecycle` | Disponible · R + `accounts.view` · 3F | Eventos persistidos de solicitud, aprobación, rechazo y cierre. Fecha local de cada evento y cuenta visible. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 31 | Movimientos diarios · Caja | `cash-movements` | Disponible · R + `cash.view`, Caja habilitada · 3F | Historial de eventos por fecha operativa. Los reversos figuran como eventos separados. | PG | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 32 | Aperturas, cierres y cuadre · Caja | `cash-session-reconciliation` | Disponible · R + `cash.view` + `cash.sessions.review`, Caja habilitada · 3F | Una fila por jornada. La última revisión del cuadre aporta importes esperados, declarados y diferencia persistida. El estado distingue la revisión de un cierre definitivo. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 33 | Arqueos y diferencias · Caja | `cash-audits` | Disponible · R + `cash.view` + `cash.audits.resolve`, Caja habilitada · 3F | Arqueos supervisados con esperado, declarado y diferencia guardados. Se excluyen observaciones, evidencias y datos de participantes innecesarios. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 34 | Movimientos y existencias · Bóveda | `vault-movements` | Disponible · R + `cash.view`, Caja habilitada · 3F | Movimientos filtrados por fecha. Existencia monetaria **vigente** por moneda desde entradas menos salidas `POSTED`, según fórmula de Bóveda. El inventario de denominaciones permanece en Caja. | E2E | Completo en el alcance previo · regresión 222 pendiente | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 35 | Conciliación de pagos y bancos · Contabilidad | `payment-reconciliation`, `bank-reconciliation` | Parcial · R + `reconciliation.view` para pagos. Bancos exige `accounting.view` y exportación `accounting.export`, sin cartera asignada · 3F | Cortes y enlaces al mayor del 141, y créditos importados del 190. Candidato 221 en staging con importación, cruce al mayor, propuesta automática exacta, cruce manual agrupado, doble control, reverso e indicadores. R2.4-D.2 verificó el contenido de los tres formatos con datos sintéticos. PostgreSQL, E2E, P0 HTTP y recertificación bloqueados por el entorno. R4.1-A muestra la cronología de propuestas, aprobaciones, rechazos y reversos 221. El estado 221 lee solo decisiones registradas hasta el día final seleccionado. R4.2-B muestra la cobertura de 221 cuando falta el candidato y conserva el control de mayor y evidencia heredada. | Evidencia R2.1, R2.4-D unitarios | Parcial en 221 · recertificación de cruces y formatos bloqueada | Parcial · cotejo 227 pendiente | Conciliación de pagos y bancaria. Registros al corte por fecha operativa y fecha de conocimiento. |

## Alcances 36–50

3F significa PDF, XLSX y CSV. U indica prueba unitaria o evidencia sin
PostgreSQL. P requiere validar el contrato y sus datos sintéticos en 217
o en 223, según dependencia. AML, investigaciones, ROS y RTE conservan
su canal restringido. [Matriz R3](REPORTS_R3_INSTITUTIONAL_MATRIX.md).

| N.º | Reporte y módulo | Ruta | Estado, permisos y formatos | Fuentes, fórmulas y dependencias | Evidencia | R4.1-B | Resultado vigente |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 36 | Estado de situación financiera · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=BALANCE_SHEET` | Funcional · `accounting.view`; 3F con `accounting.export` | Líneas de asientos asentados al corte. Activo − pasivo − patrimonio, con resultado del ejercicio aún sin cerrar y validaciones de clasificación. Comparativo por período anterior o año anterior. | U + P | Alcance implementado · cotejo 227 pendiente | Mapeo conjunto con aprobación independiente, vigencias, vista previa y cuadre por corte (230). |
| 37 | Estado de resultados · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=INCOME_STATEMENT` | Funcional · mismos permisos y 3F | Ingresos − gastos según naturaleza y mapeos, excluyendo el cierre cuando corresponde. Rango, comparación y acumulado del ejercicio. Las asignaciones sin mapear quedan visibles como validaciones. | U + P | Alcance implementado · cotejo 227 pendiente | Mapeo conjunto con aprobación independiente y clasificación por columna, incluido detalle y formatos (230). |
| 38 | Estado de flujo de efectivo · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=CASH_FLOW` | Funcional · mismos permisos y 3F | Método directo del 143. Entradas y salidas de equivalentes de efectivo, reparto por contrapartidas, precedencia de clasificación, eliminación de traslados internos y diferencia contra el efectivo del mayor. Se conserva el aviso de clasificación pendiente. Comparativo en una columna por período con los mismos filtros y reglas de clasificación. | U + P | Alcance implementado · cotejo 227 pendiente | Método directo, comparativo y cuadre del mayor por período. Detalle y tres formatos con los mismos importes. |
| 39 | Balance de comprobación · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=TRIAL_BALANCE` | Funcional · mismos permisos y 3F | Por cuenta y moneda. Saldo inicial más débitos menos créditos en la convención del mayor, con validación de cuadre del universo autorizado. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 40 | Libro diario y mayor general · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=JOURNAL` y `/contabilidad?tab=ESTADOS&estado=GENERAL_LEDGER` | Funcional · mismos permisos y 3F en las dos vistas | Diario por rango y líneas asentadas. Mayor por cuenta con saldo de apertura y acumulado. Mantienen la visibilidad de cierres y enlaces al origen. La descarga completa el filtro hasta 100.000 líneas y responde 422 si lo supera, independientemente del formato. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 41 | Estado de cambios en el patrimonio · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=EQUITY_CHANGES` | Funcional · mismos permisos y 3F | Saldos iniciales, movimientos del rango y saldos finales por cuenta patrimonial. El visor conserva la prueba de movimiento detectada por el 143. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 42 | Conciliación de auxiliares · Contabilidad / Control contable | `/contabilidad?tab=CONTROL` | Parcial · 3F · `accounting.view`; exporta `accounting.export`; cada auxiliar exige la lectura de su módulo | Préstamos, Caja, Bóveda y Ahorros contra sus cuentas de mayor en el corte operativo vigente. Incluye totales por auxiliar y moneda, pendientes, reversos y partidas sin enlace. El filtro de depósitos por sucursal exige alcance institucional para resolver asientos cruzados. R4.1-A incorpora depósitos por sucursal y cortes históricos de depósitos, gavetas, oficiales y bóveda. La observación 216 de Préstamos muestra su hora y deja el mayor simultáneo en blanco. R4.2-B incorpora el saldo histórico del interés pendiente de acreditar por sucursal, con devengos, acreditaciones, compensaciones y mayor del rol por pagar. Los candidatos 226 y 227 restan el bruto liquidado y suman restituciones al corte, por sucursal y moneda. | U + P | Parcial · cotejo 227 pendiente | Controles por auxiliar y moneda. Los cortes nuevos preservan Préstamos y mayor juntos; se identifica la reconstrucción de cortes previos. |
| 43 | Reporte fiscal y comprobantes · Contabilidad / Gestión fiscal | `/contabilidad?tab=FISCAL&fiscal=registro` | Funcional como registro interno · 3F · `accounting.view` y `fiscal.view`; exporta `fiscal.reports.export` | Comprobantes NCF/e-CF, notas, anulaciones, impuestos y referencias al asiento. Totales por moneda, sentido, estado y tipo. Anulaciones de números institucionales con contexto de todas las sucursales. El TXT fiscal y el IR-2 conservan sus rutas de origen. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 44 | Debida diligencia · Cumplimiento / KYC y KYB | `/cumplimiento/expedientes/:clienteId`, `/cumplimiento/kyb` | Implementado por expediente · PDF, Excel y CSV · `clients.compliance.view` + `reports.export`; documentos con `clients.documents.view` | Perfil y revisiones C2/K3, historial de evaluaciones, beneficiarios y contrapartes visibles, registro mercantil y poderes vigentes o vencidos. Metadatos documentales según permiso; sin archivos de identidad adjuntos. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 45 | Screening, sanciones y PEP · Cumplimiento / Screening | `/cumplimiento/screening` | Implementado por página de cliente · PDF, Excel y CSV · `compliance.screening.view` + `clients.compliance.view` + `reports.export` | C3 preserva cobertura actual y por verificación, coincidencias revisadas o pendientes, observaciones PEP y sus decisiones. Se advierte sobre cobertura incompleta. La exportación de fuentes conserva su acceso independiente. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 46 | AML e investigaciones · Cumplimiento / Monitoreo e Investigaciones | `/cumplimiento/monitoreo`, `/cumplimiento/investigaciones` | Implementado por página y expediente · PDF, Excel y CSV · `reports.export` más las puertas C4 o C5 de consulta y designación vigente | Reglas, ejecuciones, hallazgos, decisiones, alertas, asignaciones y seguimiento de casos. Fuente C4/C5 y exclusiones vigentes en consulta y entrega. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 47 | ROS · Cumplimiento / Reportes regulatorios | `/cumplimiento/reportes-regulatorios` | Implementado como derivado interno · PDF, Excel y CSV más JSON nativo · `compliance.reports.view` y `compliance.reports.export` explícitos, designación y RLS C6 | Revisión vigente expedida o con constancia, snapshot sellado, aprobación independiente y comprobante de huella en bitácora confidencial. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 48 | RTE · Cumplimiento / Reportes regulatorios | `/cumplimiento/reportes-regulatorios` | Implementado como derivado interno · PDF, Excel y CSV más JSON nativo · mismas puertas C6 de ROS | Base sellada C6 con hechos registrados de efectivo, ventanas, conversiones y reversos. Se conserva el alcance de orígenes cubiertos del procedimiento vigente. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 49 | Programa anual · Cumplimiento / Gobierno | `/cumplimiento/programa-anual?vista=informe` | Funcional para informe de gestión · `compliance.view`, acceso institucional C7 y 3F con `reports.export` | Última revisión de cada ítem del año, agrupada por tipo y estado. Vencidos son los ítems no completados con vencimiento anterior al día local, excluyendo programa y obligación. Conteo de versiones de políticas cuya vigencia inicia en el año. El índice JSON de evidencia conserva `compliance.program.manage`. [C7](compliance/COMPLIANCE_C7_PROGRAM.md) | U de denegación, filas y auditoría + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |
| 50 | Auditoría y control interno · Administración / Auditoría | `/auditoria` y `/auditoria/segregacion` | Funcional para bitácora y controles C-07 existentes · 3F · `audit.view`, permisos de sección y dominio; bitácora y PDF/Excel de SoD con `reports.export` | Bitácora y supervisión de pasos documentados con filtros nativos. Supervisión exige alcance de empresa y controles autorizados. Las vistas son de lectura y no copian evidencia de Cumplimiento. | U + P | Alcance implementado · cotejo 227 pendiente | Implementación disponible en el alcance indicado. |

## Integración candidata

| Esquema | Función | Evidencia de esta revisión |
| --- | --- | --- |
| 218 | Grupos económicos y exposición | SQL de R2.4-E integrado con su preflight y verify. |
| 219 | Tasaciones y cobertura efectiva | SQL de R2.4-E integrado con su preflight y verify. |
| 220 | Metodología y observaciones de cobranza | SQL de R2.4-E integrado. Repetición de nueve resultados del control 220 pendiente. |
| 221 | Conciliación de extractos con el mayor | SQL de R2.4-E integrado. Resultado de cruces en la composición pendiente. |
| 222 | Historial prospectivo de obligaciones | SQL de R2.4-E integrado. La imputación requiere el vínculo persistido. |
| 223 | Programación y distribución de reportes | Se incorpora el SQL de R3.1-C al origen del generador y se conserva el staging. El ensayo aislado previo de R3.1-C acredita sus estructuras sobre 217, sin aplicación oficial sobre 222. |
| 224 | Preparación y política de liquidación | Contrato con aprobación independiente. Prueba focal sin base aprobada, prueba PostgreSQL pendiente. |
| 225 | Reserva y guarda común | Fuente de reservas del reporte 27. Comprobación efectiva de carrera contra capitalización pendiente. |
| 226 | Liquidación en efectivo y reversos | Fuentes del pago, retención y restitución. Conciliación operativa con Caja y el mayor pendiente. |
| 227 | Transferencia, reverso y evidencia simulados | Pruebas focales aprobadas. Conciliación con 221, baseline y certificación efectiva pendientes. |

En R4 se compararon 486 archivos SQL históricos de preflight, upgrade y verify
hasta 217 y los 18 SQL de los candidatos 218–223 con sus fuentes. Coincidieron por
contenido. El análisis estático conserva el rechazo de SQL destructivo y
verifica las guardas de política del mismo objeto sin modificar los
candidatos. El manifiesto y el valor predeterminado de esquema son 217.
R3.1-B confirmó 50 pruebas focales en su fase y no introdujo migración.

**Admin004.** El rango candidato 184–227 conserva el aislamiento sobre
programación, liquidaciones y el simulador. La provisión conserva ejecución
de calendario para el runtime principal. TypeScript y seis verificaciones
estáticas de contrato y preflight aprobaron. El par real y la separación
efectiva de privilegios en PostgreSQL quedan pendientes.

## Programación en 223

### Alcance del consolidado después de la remediación R4.1-B

El catálogo actual habilita 49 lectores, 15 más que los 34 de R4.1-A.
Se incorporan Resumen, Desempeño por sucursal, cortes históricos de
cartera, migración de mora e históricos de provisiones y recuperaciones,
cohortes y conciliación de cobranza, movimientos y supervisión de Caja,
Bóveda y conciliación bancaria. El lote conserva un archivo por sucursal,
destinatario y formato, con los permisos del lector y su ámbito actual.
Las fuentes que necesitan contexto institucional completo, los visores
nativos que no usan esta cola y los canales confidenciales conservan su
acceso dedicado. El número de lectores programables incluye vistas
complementarias de un mismo reporte institucional.

El inicio implícito usa el primer día del mes del corte en pantalla,
PDF, XLSX, CSV y programación. Se aprobaron las pruebas focalizadas de
fechas, formatos y permisos sobre el código actualizado. El cotejo
poblado y las pruebas de entrega y revocación siguen pendientes.
[Evidencia](R41B_CERTIFICATION.md#remediación-del-2-de-diciembre-de-2026).

### Evolución previa a R4.1-A

La lista candidata pasa de 11 a 14 entradas. Se añaden balance por
antigüedad, proyección de cobros y clientes en mora, con la consulta nativa
de sucursal y cartera. El catálogo, los listados y la paginación de la bandeja
filtran por permisos del reporte antes de mostrar metadatos. La expansión
restante requiere demostrar que cada lector admite alcance de destinatario, filtros e identidad, y conserva el
enmascaramiento al descargar. Una programación sigue vinculada a una sola
sucursal. El soporte de varias sucursales en una entrega queda pendiente de
contrato y validación. El sistema excluye ROS, RTE e investigaciones de
programación, búsqueda de destinatarios y distribución automática.
[Contrato de programación](REPORTS_R31C_SCHEDULING.md).

## Validación de R4

| Control obligatorio | Resultado efectivo |
| --- | --- |
| Infraestructura | HTTP TCP local respondió 200. Socket Unix rechazado con EPERM. `initdb` desechable rechazó `shmget`. Los binarios de Playwright para Chromium y WebKit se cerraron durante el arranque. |
| Backend | 1.541 resultados: 1.260 aprobados, 1 fallo de infraestructura y 280 omitidos. TypeScript aprobado. El fallo corresponde a la escucha Unix de Evidence. |
| Frontend | TypeScript de aplicación y pruebas, contrato de permisos, verificación de arquitectura y plantillas sin emisión aprobados. Karma compiló y abrió su servidor, pero ChromeHeadless no inició. Suite completa y E2E pendientes. |
| Nueve casos del control 220 | Pendientes en un control restaurado en 220. Conserva las preparaciones sintéticas de Cuentas, PDF de desembolsos y Evaluación crediticia ya integradas. |
| 64 casos de infraestructura | 62 aserciones aprobadas por coincidencia nominal y 1 fallo de cierre del archivo M2M resuelto al aprobar sus cinco aserciones. Queda 1 bloqueo de socket Unix. Véase el cotejo al final. |
| PostgreSQL, P0 y Financial E2E | Aprobadas las pruebas HTTP de Contabilidad (55 acciones críticas) y Préstamos (rutas reales). PostgreSQL completo, P0 con base y Financial E2E pendientes. |
| Baseline, migraciones y verify 135 | El generador completo 223 se detuvo en `initdb`, antes de aplicar SQL. Baseline 223, aplicación secuencial, verify 135, instalación limpia y restauración pendientes. |
| Volumen y conciliación | Motor de formatos comprobado sin base con 5.001 filas y 5.001 importes iguales en cada PDF, XLSX y CSV. Quedan pendientes prueba integrada con datos poblados, filtros, indicadores, totales y cotejo de pantalla para los 50. |
| Recertificación de Financial Core | Pendiente. Se conserva la certificación anterior. |

Los artefactos aprobados para instalación requieren un baseline generado y
el resultado favorable de todos los controles de recertificación.

## Cotejo de los 64 resultados de R2.4-E.1

Se cotejaron los títulos del reporte del runner del control anterior con la
suite completa de R4. El fallo de archivo del runner desaparece junto con
las cinco comprobaciones M2M aprobadas que le corresponden.

| N.º | Prueba anterior | Resultado R4 |
| --- | --- | --- |
| 1 | P0-3: acceso HTTP de consulta no autoriza 55 acciones contables críticas | Aprobada |
| 2 | configuración de Cuentas: consultar no autoriza cambiar nombres, productos ni cobros | Aprobada |
| 3 | firma cubre exactamente querystring, UTF-8 y bytes enviados; sin credenciales en URL/log | Aprobada |
| 4 | HTTP 401: normalizado, sin retry ni eco sensible | Aprobada |
| 5 | HTTP 404: normalizado, sin retry ni eco sensible | Aprobada |
| 6 | HTTP 409: normalizado, sin retry ni eco sensible | Aprobada |
| 7 | HTTP 422: normalizado, sin retry ni eco sensible | Aprobada |
| 8 | 429: Retry-After y backoff exponencial; GET se reintenta | Aprobada |
| 9 | 5xx: retry GET acotado; errores HTML mantienen código HTTP | Aprobada |
| 10 | response inválida: error contractual separado de transporte; no retry | Aprobada |
| 11 | GET_PLANS: acepta la respuesta real actual (contrato canónico + alias coherentes) | Aprobada |
| 12 | GET_PLANS: alias incoherente es ALGOBACK_RESPONSE_INVALID, sin retry | Aprobada |
| 13 | GET_PLANS: HTTP 200 fuera del contrato real es ALGOBACK_RESPONSE_INVALID, sin retry | Aprobada |
| 14 | GET_PLANS: un cambio comercial de AlgoBack (12 -> 10) atraviesa el cliente | Aprobada |
| 15 | GET_PLANS: 10/100/8,33 (equivalente redondeado) se acepta y 8,32 es ALGOBACK_RESPONSE_INVALID | Aprobada |
| 16 | timeout cancela transporte; POST #1 incierto jamás se reintenta | Aprobada |
| 17 | POST #1: 5xx y respuesta perdida/inválida quedan inciertos, sin retry | Aprobada |
| 18 | network GET reintentable; redirecciones nunca seguidas | Aprobada |
| 19 | CHARGE_SUBSCRIPTION: serialización e Idempotency-Key idénticas durante retry | Aprobada |
| 20 | VOID_MANUAL_PAYMENT: serialización e Idempotency-Key idénticas durante retry | Aprobada |
| 21 | contratos bloqueados y datos de tarjeta rechazados antes de red | Aprobada |
| 22 | CREATE_CUSTOMER envía cédula textual con cero inicial y correo | Aprobada |
| 23 | CREATE_CUSTOMER conserva mensaje de validación de AlgoBack y permite documento vacío | Aprobada |
| 24 | YA_SUSCRITO conserva el id remoto sin repetir el POST | Aprobada |
| 25 | cobro rechazado conserva el motivo sin repetir el cargo | Aprobada |
| 26 | P2: #2 crea suscripción sin monto, moneda ni Idempotency-Key | Aprobada |
| 27 | contrato #2 serializa cuatro planes y rechaza legacy sin tocar red | Aprobada |
| 28 | P2: #4 valida tarjeta enmascarada y pagos recientes sin aceptar PAN | Aprobada |
| 29 | P2: #5 y #10 envían solo contrato no monetario y exigen prorrateo null | Aprobada |
| 30 | contrato #10 serializa cuatro destinos y rechaza legacy sin tocar red | Aprobada |
| 31 | P2: POST #2 incierto o 409 no se reintenta | Aprobada |
| 32 | P3: GET #21 firma la lectura de la tarjeta efectiva sin cuerpo ni persistencia | Aprobada |
| 33 | P3: GET #21 rechaza datos inconsistentes o fuera del contrato | Aprobada |
| 34 | P3: #12 firma una sesión sin idempotencia y nunca expone secretos | Aprobada |
| 35 | P3: #12 admite propósito de eliminación sin enviar datos de tarjeta | Aprobada |
| 36 | P3: #12 no reintenta timeout, 5xx ni respuesta inválida | Aprobada |
| 37 | P3: #12 rechaza PAN/CVC y propósito desconocido antes de red | Aprobada |
| 38 | invalid cancellation: safe schema diagnostic, no mutation replay | Aprobada |
| 39 | invalid cancellation: safe json diagnostic, no mutation replay | Aprobada |
| 40 | production loopback proxy boundary selects actual client and ignores forged XFF prefixes | Aprobada |
| 41 | capacity transport establishes connections first, then sends all HTTP concurrently without retries | Aprobada |
| 42 | collections HTTP: permisos reales bloquean consulta, escritura, waiver, aging y cartera | Aprobada |
| 43 | compliance collection reserves UUID detail path, customers first=true | Aprobada |
| 44 | compliance collection reserves UUID detail path, customers first=false | Aprobada |
| 45 | 2H RBAC: sin permisos, toda ruta declarada de Cuentas (salvo la consulta propia por vínculo) responde 403 | Aprobada |
| 46 | 2H RBAC: cajero, supervisor y aprobador solo alcanzan lo suyo; nadie aprueba con permisos de operar | Aprobada |
| 47 | cuentas HTTP: sin permisos cada ruta responde 403 PERMISSION_DENIED | Aprobada |
| 48 | estados de cuenta HTTP: consultar no concede emitir (168) | Aprobada |
| 49 | the SMTP client refuses to send credentials over an unencrypted channel | Aprobada |
| 50 | the SMTP client always demands an encrypted channel, even without credentials | Aprobada |
| 51 | the SMTP client reports the failing stage without leaking credentials | Aprobada |
| 52 | HTTP real: las rutas de garantías exigen el permiso existente en backend | Aprobada |
| 53 | Evidence Unix transport: key expiration, rotation, concurrency and partial/MAC responses | Bloqueada · socket Unix EPERM |
| 54 | M2M válida es aceptada y la clave anterior permite rotación | Aprobada |
| 55 | JWT, cookie y DPoP normales son rechazados aunque exista firma M2M | Aprobada |
| 56 | firma alterada y timestamp vencido son rechazados y auditados | Aprobada |
| 57 | un nonce válido solo se consume una vez | Aprobada |
| 58 | escrituras firman el JSON crudo y exigen actor e idempotencia | Aprobada |
| 59 | Cierre del archivo internal-platform-auth.test.ts | Resuelto · el archivo completó sus cinco pruebas |
| 60 | P0: direct HTTP requests to real loan routes require server-side action permissions | Aprobada |
| 61 | MVP público: no rutas Admin ni recuperaciones incompletas cuando el correo está deshabilitado | Aprobada |
| 62 | SMTP de plataforma con TLS verificado: entrega, reintento acotado y fallos sin falso éxito | Aprobada |
| 63 | un PDF adjunto llega íntegro por una conexión SMTP con TLS verificado | Aprobada |
| 64 | probar la conexión llega hasta el servidor con TLS y no envía nada | Aprobada |
