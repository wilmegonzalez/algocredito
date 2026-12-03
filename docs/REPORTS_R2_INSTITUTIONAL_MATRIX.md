# R2.3 · Reportes gerenciales y operativos

[Cierre integrado, inventario 218–230 y validaciones aplazadas](REPORTS_R4_INTEGRATION_230.md).

## R4.1-B · Certificación sobre el candidato 227

Las 35 posiciones conservan sus permisos y tres formatos declarados. Se
comprobó el inventario y se ejecutaron pruebas focales de lectores, formatos
y autorización. Falta el cotejo poblado de extremo a extremo sobre 227.
El reporte 27 lee las reservas 225 y los hechos canónicos de los pagos en
efectivo 226 y por transferencia simulada 227. El reporte 35 conserva
221 como dependencia de la conciliación integral. El control 220 y la
reconciliación poblada con el mayor siguen pendientes.
[Estado individual y dictamen](REPORTS_R4_INSTITUTIONAL_CATALOG.md#r41-b--estado-del-candidato-227).

## R4.2-B · Consolidación de mora y dependencias activas

Se integra la unión completa de los cortes por préstamo y moneda. Los
préstamos de un solo corte conservan su aporte al agregado de esa fecha.
Las filas detallan los demás avances y mantienen las dependencias
institucionales. [Revisión individual](REPORTS_R4_INSTITUTIONAL_CATALOG.md#r42-b--revisión-individual-de-los-doce-reportes-parciales).

## R4.1-A · Cierre y dependencia por reporte

Las filas de la matriz incorporan las nuevas proyecciones de resumen,
captaciones, provisiones, gestiones y conciliación bancaria. El cierre
individual distingue la funcionalidad entregada de la validación financiera
pendiente. [Cierre de los 12 parciales](REPORTS_R4_INSTITUTIONAL_CATALOG.md#las-doce-brechas-de-r41-a).

## R4 · Integración candidata 218–223

Se conserva la evidencia previa y el alcance de cada fila. R4 integra R2.4-E
con los visores de R3 y la programación candidata. La validación del esquema
integrado sigue pendiente. El catálogo consolidado reúne las 50 fichas y
distingue dependencias técnicas, institucionales y regulatorias.
[Catálogo y dictamen R4](REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## Dictamen local

**NO GO para el cierre de los 35 reportes.** La matriz conserva 22 reportes con cobertura funcional y 13 parciales. El esquema 216 añade histórico prospectivo de capital, PAR y componentes del mayor. El inventario funcional agrupa rutas complementarias en la misma fila.

La base local opera en 217. El 217 corrige la evaluación de las dos políticas
de sucursal por consulta, conservando su alcance de lectura y escritura.
El 214 registra metodologías de Reportes y el 215 ingresos del cliente. La
conciliación disponible proviene de las migraciones 141 y 190. Admin004 admite
184–217 y su puente carece de acceso a las tablas de 214–216.
[Corrección RLS](../database/staged/rls-217/README.md).

## R2.4-E · Dictamen de integración

**Certificación consolidada aplazada.** El worktree de integración reúne
218–222. La reconstrucción del baseline 222 se detuvo en `initdb`.
La base persistente y el baseline predeterminado continúan en 217.
Los reportes con evidencia previa de cobertura conservan ese alcance.
La última columna distingue el alcance completo o parcial y los cambios
que esperan validación conjunta. [Detalle del dictamen](REPORTS_R24E_INTEGRATION.md).

## Matriz de alcance

Las rutas de la tabla usan el prefijo `/reportes/` y llevan al visor común. El Centro muestra únicamente las entradas autorizadas. Los módulos con enlaces usan ese mismo visor. **Disponible** indica que el alcance descrito se puede consultar y exportar. **Parcial** indica que existe una consulta útil y faltan partes del reporte solicitado. **Pendiente** identifica el contrato que falta. La referencia `R` exige `reports.view` y la descarga añade `reports.export`, además de los permisos de la fila. `3F` significa PDF, XLSX y CSV. Los informes de Cumplimiento siguen en su canal confidencial.

| # | Reporte y módulo | Ruta | Estado, permisos y formatos | Fuente, cálculo y dependencias | Pruebas | Estado R2.4-E |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Resumen ejecutivo institucional · Gerencia | `operational-summary` | Parcial · R · 3F | Indicadores existentes de operaciones, cartera y mora. Falta vista institucional comparativa que reúna Ahorros, Caja y rentabilidad con cortes compatibles. R4.1-A agrega captaciones y bóveda al corte operativo, y resultado contable del rango y su comparativo cuando hay cobertura y permisos. Cada fila indica su fecha o período. R4.2-B agrega comparativos por las dos fechas seleccionadas. Usa cortes exactos de cartera, saldos de captaciones y existencias de bóveda en el ámbito habilitado. | PG | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 2 | Rentabilidad · Gerencia | `institutional-profitability` | Parcial · R + `accounting.view` + alcance institucional, descarga `accounting.export` · 3F | ROA y ROE en moneda base con comparativo y apertura verificable. El 214 instalado incorpora margen y eficiencia con clasificación versionada, propósito, vigencia prospectiva y aprobación independiente. Una empresa necesita una versión aprobada completa para publicar las razones. R4.2-B muestra el inicio de cobertura contable y la fecha de apertura evaluada junto a los indicadores disponibles. | Unit, PG 214, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 3 | Desempeño por sucursal · Gerencia | `branch-performance`, `portfolio-history-comparison` | Parcial · R + `branches.reports.view`, cortes añade `loans.view` · 3F | Conteos vigentes existentes. Los cortes guardados comparan capital y prestatarios por sucursal y moneda. En cada corte se conserva la sucursal capturada, dentro de la autorización actual. Faltan metas homogéneas y comparativos de otras actividades. Sucursales enlaza al reporte y a captaciones por sucursal con las guardas de ambos módulos. R4.2-B hace visible el alcance y las sucursales configuradas de las metas existentes de cobranza en el reporte 23. | PG, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 4 | Crecimiento institucional · Gerencia | `portfolio-history-comparison`, `portfolio-observation-series`, `collections-monthly`, `savings-balance-history` | Parcial · R, cortes añade `branches.reports.view` + `loans.view` · 3F | Variación del capital pendiente registrado entre dos fechas exactas y crecimiento sobre capital inicial positivo. Se presentan prestatarios distintos por sucursal y moneda, sin sumar personas entre grupos. El 216 agrega comparaciones observadas de capital por moneda. Los cobros son un flujo separado. Faltan series comunes de captaciones y clientes. R4.1-A incorpora `savings-balance-history`. Saldo de captaciones entre dos fechas, por sucursal y moneda, a partir de movimientos confirmados. La variación porcentual requiere apertura positiva. R4.2-B muestra prestatarios únicos observados por fecha dentro del universo autorizado, deduplicados también entre sucursales y monedas. | PG, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 5 | Maestro y segmentación · Clientes | `clients` | Disponible · R + `clients.view` · 3F | Tipo de persona de `clients.party_type`, cartera visible y filtro natural/empresa. La cartera se agrupa por moneda. Se conservan enmascarado y restricciones de archivo. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente |
| 6 | Cartera consolidada de préstamos · Préstamos | `portfolio` | Disponible · R · 3F | Cartera vigente con saldos derivados del calendario y pagos confirmados. Filtros de sucursal, producto, responsable y estado aplicados según la consulta de R1. | PG | Completo en el alcance previo · regresión 222 pendiente |
| 7 | Cartera por antigüedad de mora · Préstamos | `aging-balance` | Disponible · R · 3F | Saldo agregado por rango de atraso a la fecha operativa vigente. El enlace al histórico 216 agrega capital de préstamos con atraso al momento de la observación. | PG | Completo en el alcance previo · regresión 222 pendiente |
| 8 | PAR30, PAR60 y PAR90 · Préstamos | `portfolio-at-risk`, `portfolio-observation-series` | Disponible · R + `loans.view` · 3F | Capital pendiente total de los préstamos con capital impago más antiguo que el umbral, dividido entre el capital bruto expuesto de cartera activa. Por moneda, con exclusión de castigos aplicados. El 216 conserva el dato de cada observación y lo muestra por mes, trimestre o año. | PG, E2E, PG 216 | Completo en el alcance previo · regresión 222 pendiente |
| 9 | Desembolsos · Préstamos | `disbursements` | Disponible · R · 3F | Importe y moneda del hecho de desembolso. El neto externo descuenta sus reversos y excluye reestructuraciones internas. | PG | Completo en el alcance previo · regresión 222 pendiente |
| 10 | Solicitudes y evaluaciones crediticias · Préstamos | `credit-applications-assessments` | Disponible · R + `loans.view` · 3F | Fecha de alta, estado y condiciones actuales de la solicitud de `loans`. Versiones, fecha y revisión de términos de `loan_credit_assessments` con sus guardas de expediente, sucursal y cartera. El detalle documental se consulta desde el enlace al préstamo. Cada versión ocupa una fila. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 11 | Vencimientos y cuotas proyectadas · Préstamos | `installments`, `collection-projection` | Disponible · R · 3F | Cronograma y pendientes por fecha de vencimiento. Conserva las dos vistas existentes y la condición de cuotas pendientes. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente |
| 12 | Reestructurados y refinanciados · Préstamos | `loan-workouts` | Disponible · R + `workouts.view` · 3F | Solicitud, tipo, estado, crédito de origen y resultado de `loan_workouts`. | PG | Completo en el alcance previo · regresión 222 pendiente |
| 13 | Provisiones y deterioro · Préstamos | `loan-loss-provisions`, `portfolio-ledger-observations`, `provision-allowance-balance` | Parcial · R + `accounting.view`; el histórico añade `loans.view`; descarga `accounting.export` · 3F | Movimientos de provisión asentados y reversos en su fecha. Se vincula la versión de política y su base de exposición cuando el ajuste original las conserva. El 216 congela movimientos netos de provisión y aplicación a castigos. Falta reconciliar saldos de apertura y ajustes externos para acreditar el saldo total de provisión. R4.1-A añade `provision-allowance-balance`. Puente por cuenta y moneda del rol CREDIT_LOSS_ALLOWANCE, con saldos acreditados solo desde adopción contable completa. R4.2-B separa el importe acreedor neto y la cantidad de líneas del mayor sin un hecho vinculado. Conserva la conciliación por cuenta y moneda. | PG, E2E, PG 216 | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 14 | Cartera castigada y recuperaciones · Préstamos | `loan-charge-off-recoveries`, `portfolio-ledger-observations` | Disponible · R + `accounting.view`; el histórico añade `loans.view`; descarga `accounting.export` · 3F | Componentes asentados de castigo y recuperación, enlazados al préstamo, asiento original o reverso. El 216 conserva capital castigado y recuperaciones netas acumuladas, por moneda. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente |
| 15 | Exposición y concentración crediticia · Grupos económicos, Créditos y Centro de Reportes | `economic-group-exposure`, `credit-concentration` | Disponible para gestión · R + `loans.view` + `clients.view` + `clients.compliance.view` + `branches.view-all` en el reporte nuevo · 3F | Capital pendiente vigente por préstamo y versión aprobada del grupo. Desglose por grupo, deudor, sector, producto, moneda o sucursal. La proporción usa capital autorizado de la misma moneda. El informe anterior por deudor conserva sus propios permisos. | PG 218, E2E Chromium y WebKit | Completo para gestión en 218 · validación conjunta bloqueada |
| 16 | Garantías y cobertura · Créditos, Cliente 360° y Centro de Reportes | `credit-guarantees`, `collateral-coverage` | Disponible para gestión · R + `guarantees.view` + `loans.view`. Cobertura añade `clients.view` y `branches.view-all` · 3F | Vínculos y validación desde el inventario existente. La cobertura usa principal vigente, tasación aprobada, cuota de propiedad, gravámenes y distribución por vínculo. | PG 219, E2E Chromium y WebKit | Completo para gestión en 219 · validación conjunta bloqueada |
| 17 | Cartera vencida por cliente · Cobranza | `delinquent-clients` | Disponible · R + `clients.view` · 3F | Vencido por cliente y moneda sobre cuotas activas vencidas con pendiente, dentro de cartera visible. | PG | Completo en el alcance previo · regresión 222 pendiente |
| 18 | Cobros y distribución de pagos · Cobranza | `collections-period`, `payments-received` | Disponible · R, alias de Pagos también `payments.view` · 3F | El total proviene del cobro confirmado. Capital, interés, cargos y mora suman las asignaciones registradas de cada componente. Un componente histórico ausente queda en blanco. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente |
| 19 | Efectividad de cobranza · Cobranza | `collection-cohort-effectiveness`, `collection-cohort-reconciliation`, `collection-approved-revisions`, `collection-goal-attainment`, `recorded-collection-attribution` | Parcial · R + `collections.view` + `payments.view` para cohortes y atribución. Metas exige `collection-goals.view` y alcance institucional · 3F | Capital exigible de cuotas capturadas a la apertura, recuperado al cierre y separado del anticipo y reverso. Requiere metodología aprobada y ambos cortes observados. La conciliación muestra hechos posteriores y el desembolso acreditado. El candidato 222 agrega evidencia prospectiva de las cuotas originadas y un recálculo con aprobación independiente. La recertificación oficial sigue pendiente. R4.2-B muestra los instantes de captura de apertura y cierre de la cohorte con la versión aplicada. | PG 220, Chromium y WebKit | Parcial en 220/222 · acredita cortes observados · validación conjunta bloqueada |
| 20 | Productividad por gestor · Cobranza | `portfolio-by-collector`, `recorded-collection-attribution`, `collection-cohort-effectiveness`, `collection-actions-activity` | Parcial · R, atribución añade `collections.view` + `payments.view` · 3F | La nueva vista usa el responsable registrado en el recibo y conserva una categoría sin atribución. El acceso sigue la cartera autorizada hoy. Efectividad por gestor al abrir la cohorte. El responsable histórico del recibo permanece en su propio informe, incluidos los recibos sin responsable registrado. R4.1-A añade `collection-actions-activity`. Gestiones y préstamos distintos por autor, sucursal registrada y tipo, separados de recibos y metas. R4.2-B muestra usuario, alcance y fecha de cálculo de las metas existentes, por separado de gestiones, recibos y montos. | PG para vista vigente, E2E | Parcial en 220 · falta contexto comparable de gestiones y metas · validación conjunta bloqueada |
| 21 | Promesas y acuerdos de pago · Cobranza | `payment-promises`, `payment-agreements` | Disponible · R, acuerdos añade `collections.view` · 3F | Promesas por fecha y estado. Acuerdos desde `payment_agreements`, con estado vigente, fecha local de registro y de término. Permisos del préstamo y enlace al expediente. Los términos firmados permanecen en el expediente. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente |
| 22 | Recuperación y migración de mora · Cobranza | `portfolio-arrears-migration`, `collection-cohort-effectiveness`, `loan-charge-off-recoveries` | Parcial · R + `loans.view` para visor común · 3F para la migración | Compara dos cortes exactos por préstamo y moneda. Separa saldos y conteos por transición de atraso. El contrato histórico previo conserva recuperación por componente. 220 cuantifica recuperación de vencido inicial. Las recuperaciones posteriores al castigo se consultan en el mayor con permisos de Contabilidad y quedan fuera de la tasa de cartera ordinaria. R4.2-B incluye los préstamos observados en un solo corte. El aporte de un préstamo ausente al agregado de ese corte es cero y la transición se etiqueta «Sin observación». | PG, E2E | Parcial en 220/222 · conserva cuotas con vínculo verificable · validación conjunta bloqueada |
| 23 | Cobros automáticos y mandatos · Cobranza | `auto-debit-mandates` | Disponible · R + `accounts.view` + `loans.view` · 3F | Mandatos personales y empresariales por fecha de registro, vigencia y límite. Ejecuciones por fecha de obligación, estado, importe registrado e intentos. Fuentes canónicas del motor, sin documentos ni referencias de consentimiento. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 24 | Cartera consolidada de ahorros · Ahorros | `account-balances` | Disponible · R + `accounts.view` · 3F | Listado canónico, saldo contable y retenido de funciones 162. Totales separados por moneda. Titular requiere `clients.view`. | E2E, PG de movimientos y autorización general | Completo en el alcance previo · regresión 222 pendiente |
| 25 | Movimientos de cuentas · Ahorros | `account-movements` | Disponible · R + `accounts.view` · 3F | Misma consulta que el visor de Ahorros y la exportación nativa. Saldo previo al periodo más entradas menos salidas acumuladas. Reverso en su propia fecha. | PG, E2E | Completo en el alcance previo · regresión 222 pendiente |
| 26 | Estado de cuenta individual · Ahorros | Centro → Ahorros → Estados de cuenta emitidos y ficha `/cuentas/:id` | Disponible · `accounts.view` y alcance de cuenta, datos añade R y `reports.export` · PDF oficial y datos en XLSX/CSV | Ambas descargas complementarias leen los movimientos, la moneda y las referencias del snapshot emitido, verificando también el PDF original. Se registra descarga de datos. Desde el Centro se elige la cuenta en Ahorros, y desde su ficha se selecciona el estado emitido. | PG, Unit | Completo en el alcance previo · regresión 222 pendiente |
| 27 | Intereses devengados, capitalizados y pagados · Ahorros | `savings-interest-activity` y ficha `/cuentas/:id` | Parcial · R + `accounts.view` + `accounting.view` en el visor común · 3F | Devengos asentados y reversos por fecha del asiento 173. Capitalización neta igual a acreditaciones menos sus reversos ejecutados. Los candidatos 225–227 añaden reservas activas incluidas en el pendiente, hechos de efectivo y transferencia simulada, retención, neto y restituciones. Se agrupan por moneda y fecha operativa. El pendiente al corte usa devengo neto menos acreditación neta y liquidación externa neta de restituciones. Lectura compartida entre pantalla y los tres formatos. Falta cotejo poblado sobre 227. | E2E y PG de movimientos existentes | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 28 | Concentración de captaciones · Ahorros | `savings-concentration` | Parcial · R + `accounts.view` + `clients.view` · 3F | Saldos contables positivos de productos de captación en cuentas activas y suspendidas. Participación por titular principal sobre el saldo visible de su moneda. Corte vigente, sin atribuir copropiedad ni inferir grupo económico o exposición asegurada. R4.2-B aplica la visibilidad de titulares antes de calcular el denominador de cada moneda. | PG, E2E | Parcial · conserva la brecha indicada · regresión 222 pendiente |
| 29 | Cuentas inactivas, restringidas y cerradas · Ahorros | `account-balances` | Disponible · R + `accounts.view` · 3F | El selector del mismo informe admite inactivas por regla de actividad, restringidas por restricción persistida y cerradas por estado. Corte vigente. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 30 | Apertura y cancelación · Ahorros | `account-lifecycle` | Disponible · R + `accounts.view` · 3F | Eventos persistidos de solicitud, aprobación, rechazo y cierre. Fecha local de cada evento y cuenta visible. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 31 | Movimientos diarios · Caja | `cash-movements` | Disponible · R + `cash.view`, Caja habilitada · 3F | Historial de eventos por fecha operativa. Los reversos figuran como eventos separados. | PG | Completo en el alcance previo · regresión 222 pendiente |
| 32 | Aperturas, cierres y cuadre · Caja | `cash-session-reconciliation` | Disponible · R + `cash.view` + `cash.sessions.review`, Caja habilitada · 3F | Una fila por jornada. La última revisión del cuadre aporta importes esperados, declarados y diferencia persistida. El estado distingue la revisión de un cierre definitivo. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 33 | Arqueos y diferencias · Caja | `cash-audits` | Disponible · R + `cash.view` + `cash.audits.resolve`, Caja habilitada · 3F | Arqueos supervisados con esperado, declarado y diferencia guardados. Se excluyen observaciones, evidencias y datos de participantes innecesarios. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 34 | Movimientos y existencias · Bóveda | `vault-movements` | Disponible · R + `cash.view`, Caja habilitada · 3F | Movimientos filtrados por fecha. Existencia monetaria **vigente** por moneda desde entradas menos salidas `POSTED`, según fórmula de Bóveda. El inventario de denominaciones permanece en Caja. | E2E | Completo en el alcance previo · regresión 222 pendiente |
| 35 | Conciliación de pagos y bancos · Contabilidad | `payment-reconciliation`, `bank-reconciliation` | Parcial · R + `reconciliation.view` para pagos. Bancos exige `accounting.view` y exportación `accounting.export`, sin cartera asignada · 3F | Cortes y enlaces al mayor del 141, y créditos importados del 190. Candidato 221 en staging con importación, cruce al mayor, propuesta automática exacta, cruce manual agrupado, doble control, reverso e indicadores. R2.4-D.2 verificó el contenido de los tres formatos con datos sintéticos. PostgreSQL, E2E, P0 HTTP y recertificación bloqueados por el entorno. R4.1-A muestra la cronología de propuestas, aprobaciones, rechazos y reversos 221. El estado 221 lee solo decisiones registradas hasta el día final seleccionado. R4.2-B muestra la cobertura de 221 cuando falta el candidato y conserva el control de mayor y evidencia heredada. | Evidencia R2.1, R2.4-D unitarios | Parcial en 221 · recertificación de cruces y formatos bloqueada |

**PG** valida la consulta y, donde hay semilla, la autorización o concordancia del archivo. **E2E** valida navegación, filtros o disponibilidad de formatos con navegador y API local. Leer una tabla vacía confirma el contrato de consulta, sin acreditar una fórmula con datos poblados.

## R2.4-E.1 · Dependencias de los 11 reportes parciales

| Fila | Dependencia pendiente | Condición de cierre |
| --- | --- | --- |
| 1 | Corte común de cartera, captaciones, caja y rentabilidad, con fecha, moneda y sucursal consistentes. | Requiere definir el perímetro gerencial y comprobar que las fuentes observan el mismo corte. |
| 2 | Metodología de cuentas aprobada para margen y eficiencia, y apertura contable verificable para ROA/ROE. | La aprobación y la evidencia contable corresponden a la institución. |
| 3 | Metas y métricas comparables por sucursal para las actividades que quedan fuera de cartera. | Requiere definición y fuente institucionales de metas por actividad. |
| 4 | Observaciones prospectivas comparables de captaciones y clientes, con criterios de deduplicación. | El histórico de cartera ya disponible no cubre esas dos poblaciones. |
| 13 | Saldo de apertura de provisiones y ajustes externos con vínculo al mayor. | Requiere evidencia contable conciliada para acreditar el saldo total. |
| 19 | Metodología aprobada, observaciones de ambos límites del período y revisiones 222 con evidencia de cuota. | La secuencia candidata reúne las fuentes y la comparación integrada espera PostgreSQL. |
| 20 | Metas comparables por gestor y vínculo histórico entre gestiones y resultados. | El responsable al abrir la cohorte y el responsable del recibo conservan sus significados. |
| 22 | Dos observaciones comparables y vínculo verificable si una obligación cambia de préstamo. | Los casos sin vínculo quedan sin imputación entre préstamos. La evidencia existente conserva la distinción para castigos. |
| 27 | Los candidatos 226 y 227 registran los pagos externos en libros propios vinculados al asiento, la cuenta y la moneda. | Falta certificar esos vínculos, las restituciones y los importes en pantalla, PDF, XLSX y CSV con el mayor y los submayores poblados. |
| 28 | Criterio institucional de atribución de cotitularidad, grupos económicos y alcance de cobertura de depósitos. | El informe vigente declara concentración por titular principal. |
| 35 | Validación del cruce 221 con el mayor y de su historia de propuestas, decisiones, reversos y diferencias. | La cobertura de formatos sintéticos existe. La comparación conjunta de pantalla, archivos y base espera el arnés real. |

## Criterios financieros

- **PAR x.** Numerador igual al saldo total de capital de los préstamos activos y efectivamente desembolsados cuya cuota con capital impago más antigua supera **estrictamente** x días de atraso. Denominador igual al capital pendiente positivo bruto en la cartera autorizada. Se excluyen castigos aplicados, se conserva el tratamiento vigente de reestructuraciones activas y se agrupa por moneda. No se agrega el total de cuotas vencidas ni se reproyecta el saldo histórico. Los snapshots anteriores guardan el atraso general, sin garantizar antigüedad del principal. La metodología de referencia incluye un tratamiento específico para refinanciados, pendiente de validación institucional antes de publicar un PAR normativo. [CGAP, R11](https://www.cgap.org/sites/default/files/CGAP-Consensus-Guidelines-Definitions-of-Selected-Financial-Terms-Ratios-and-Adjustments-for-Microfinance-Sep-2003.pdf).
- **ROA y ROE gerenciales.** Resultado neto del mayor para el rango, incluidos asientos de reverso en su fecha y excluido el asiento de cierre fiscal. Se divide entre el promedio simple de activo o patrimonio entre la víspera inicial y el cierre del período. Patrimonio igual a activo menos pasivo. Las razones no están anualizadas. Solo moneda base y apertura con adopción contable completa. Un denominador nulo o no positivo queda en blanco. La vista compara el período inmediatamente anterior mediante la lógica existente de Contabilidad. [CGAP, R1–R2](https://www.cgap.org/sites/default/files/CGAP-Consensus-Guidelines-Definitions-of-Selected-Financial-Terms-Ratios-and-Adjustments-for-Microfinance-Sep-2003.pdf).
- **Margen financiero y eficiencia operativa.** En 214, ingreso bruto = interés neto + otros ingresos clasificados. Interés neto = ingresos por intereses − gastos por intereses. Margen = interés neto ÷ ingreso bruto. Eficiencia = gastos no financieros de operación ÷ el mismo ingreso bruto. Ambos cocientes se expresan en porcentaje. Se usa el movimiento neto del mayor en moneda base en el período solicitado. Las cuentas de ingresos y gastos se clasifican por UUID, con exclusiones explícitas. Sin aprobación, con cambio de versión dentro del período, cuentas con saldos sin clase o con ingreso bruto no positivo, las razones quedan en blanco. Son indicadores gerenciales del libro local. El FMI prescribe condiciones adicionales para una serie supervisora, incluidas reglas sobre activos improductivos y acumulación en el ejercicio. [FMI, Guía de indicadores de solidez financiera, capítulo 7](https://www.elibrary.imf.org/view/book/9781484396209/ch07.xml).
- **Conciliación bancaria.** El saldo al corte proviene de las partidas de contabilización del mayor en la cuenta, sucursal y moneda del banco. Diferencia igual a saldo del extracto menos saldo del mayor. Una partida conciliada pertenece a un corte cerrado. La evidencia importada de crédito es distinta de la partida conciliada. Las apariciones repetidas indican reimportaciones del identificador de crédito, sin inferir que se debitó o cobró dos veces. La conciliación integral de débitos y otros movimientos de extracto exige ampliar el contrato contable, previa autorización.

- **Captaciones.** `customer_account_ledger_balance_162` aporta el saldo contable vigente de la cuenta. El numerador suma los saldos positivos por titular principal, según las titularidades vigentes, y el denominador suma los de la moneda en el alcance autorizado. La cuenta se atribuye una sola vez. No equivale a distribución legal de cotitularidad ni a cobertura de un fondo de garantía.
- **Metas de cobranza.** Sobre un avance guardado, cumplimiento = resultado registrado ÷ objetivo del mismo avance × 100. Se conserva la unidad de cada meta y se distingue guía operativa de cierre definitivo. No mide la fracción recuperada de toda la deuda exigible.

## Gobierno de la metodología de rentabilidad

En el visor **Rentabilidad institucional → Metodología de rentabilidad**, Administración con
`accounting.settings.manage` puede proponer la clasificación del plan de cuentas. Otra persona
con `accounting.period.manage` aprueba o rechaza con fundamento. Ambas requieren acceso
institucional de sucursales y permiso de Reportes. Las versiones decididas son inmutables.
La activación es prospectiva según la fecha local y la versión se fija por período. El reporte
muestra la versión, base de cálculo e importes agregados en pantalla y en los tres formatos.

El [214](../database/staged/r22a-214/README.md) agrega objetos de Reportes.
Está instalado localmente y conserva la aprobación independiente. Admin004
acepta hasta 213. No se activaron políticas en las bases instaladas.

## Observaciones históricas R2.3

- Un proceso de Reportes intenta la captura cada hora y registra la primera
  observación exitosa por empresa y día civil en su zona horaria. Identifica la
  fecha real, la hora UTC y la versión de fórmula. El proceso usa el mismo saldo
  y la misma antigüedad del principal que el PAR vigente. No genera días previos
  a partir de cronogramas actuales.
- La proyección de cartera y los componentes contables leen una misma
  instantánea de PostgreSQL. Cabecera, filas y auditoría se confirman juntas.
  Una falla revierte el conjunto y la siguiente pasada puede reintentar. La
  restricción única y el bloqueo por empresa arbitran instancias concurrentes.
  Las guardas rechazan modificación, borrado, truncado e inserción tardía.
- El visor elige la última observación registrada dentro de cada mes, trimestre
  o año comprendido en el rango. La hora observada permite distinguir una
  captura durante la jornada de un cierre. Los períodos sin observación no
  tienen filas. Los permisos de lectura verifican la sucursal capturada y el
  alcance actual del préstamo. Importes y denominadores se agrupan por moneda.
- Para el histórico contable se suman componentes de asientos de contabilización
  de préstamos hasta la fecha observada y se invierte el signo de cada reverso.
  `PROVISION_ALLOWANCE` aporta créditos menos débitos. `CHARGE_OFF_ALLOWANCE`
  aporta débitos menos créditos. `CHARGE_OFF_PRINCIPAL` y `RECOVERY` aportan
  créditos menos débitos. Son acumulados de componentes desde el inicio de la
  evidencia disponible, por lo que no se suman las observaciones de distintos
  períodos. La cobertura del saldo del mayor exige apertura y ajustes conciliados.
- Pantalla, PDF, XLSX y CSV usan el mismo visor y conjunto autorizado. PDF y
  XLSX llevan los filtros en sus encabezados. CSV conserva encabezado tabular
  y las fechas y datos de cada observación. Las fuentes históricas previas de
  cartera siguen disponibles para sus comparaciones exactas.
- Alcance de retención y tamaño. La captura registra filas por préstamo y, para
  contabilidad, por préstamo, moneda y sucursal del asiento. Aún falta medir
  el crecimiento y el tiempo de captura con carteras de tamaño institucional.

### Brechas que siguen abiertas

- **Grupos económicos.** KYB conserva relaciones, poderes, beneficiarios y
  documentos, pero falta un registro versionado de pertenencia y revisión
  independiente. Se requiere una política de control o interdependencia con
  vigencia, evidencia y tratamiento de pertenencias superpuestas. Compartir
  un representante no acredita pertenencia. Para concentración, el numerador
  debe atribuir una vez cada préstamo autorizado y conservar su moneda.
  [Comité de Basilea, grandes exposiciones](https://www.bis.org/committees/bcbs/basel-framework/standard/lex).
- **Garantías compartidas.** El valor estimado y el vínculo actuales carecen de
  historial de tasaciones, moneda y cargas verificadas suficientes para
  determinar elegibilidad. Pendientes la gestión de tasaciones con evidencia,
  la política aprobada de valor elegible y una asignación explícita por préstamo
  que impida contar dos veces el mismo valor. La cobertura sigue sin publicarse.
- **Efectividad de cobranza.** Las asignaciones, reversos y metas son fuentes
  existentes, pero falta congelar la cohorte exigible por cuota al corte y
  vincular cada aplicación posterior a esa cohorte con la versión aprobada de
  metodología. Queda por decidir el tratamiento de anticipos, refinanciamientos,
  recuperaciones de castigos y cambios de gestor en numerador y denominador.
  Se conservan los desgloses y la migración de mora disponibles.
- **Otras parciales.** Siguen pendientes las series integradas de captaciones
  y clientes, el hecho contable de pago externo de intereses y la conciliación
  de movimientos no cubiertos por la importación de créditos. El 215 aporta
  ingresos declarados y conserva el contrato bancario de las versiones previas.

### Validación local R2.3

Typecheck de backend y `verify` de frontend aprobados. Backend focal 23/23.
Frontend focal de Reportes y Cartera 75/75. PostgreSQL focal 2/2, con revisión
independiente de rentabilidad, capital expuesto en PAR a 75 días, provisión
generada por el motor existente, concurrencia, rollback, inmutabilidad y
aislamiento por empresa, sucursal y cartera. Instalación limpia restaurada y
secuencia 215 → 216 repetida con ledger previo intacto. Preflight rechaza 213
y la secuencia completa 213 → 214 → 215 → 216 pasó en otra base desechable.
Chromium 2/2 y WebKit
2/2 sobre el baseline limpio 216, con navegación desde Análisis de cartera y
reconciliación del mismo registro en pantalla y los tres archivos. Admin
aprobó sus seis pruebas de contrato y preflight, que confirman el límite 213.
Con los privilegios oficiales aplicados en la base 216 desechable, el panel y
el puente carecen de acceso de tabla y columna a las tres tablas de observación.

## Límites de históricos y cobertura

- Un corte de cartera requiere un run completado para esa fecha exacta. La variación es
  capital final − inicial y el crecimiento es esa diferencia ÷ capital inicial. Los
  traslados entre sucursales pueden explicar variaciones locales. El histórico conserva
  la sucursal del corte y también comprueba acceso al préstamo vigente.
- La migración compara los préstamos observados en ambas fechas. Los ausentes no se
  clasifican como curados ni como castigados. La condición de atraso procede del valor
  guardado de días de atraso. El PAR histórico requiere antigüedad del **principal** y
  saldo expuesto por préstamo al cierre. El snapshot anterior carece de esa distinción.
- Las relaciones KYB verifican representación, propiedad y control de personas en
  expedientes individuales. Falta un vínculo institucional de grupo económico utilizable
  como unidad de concentración. La cobertura requiere valoración elegible con moneda,
  cargas y regla de atribución para activos que respaldan más de una obligación.
- Los recibos anulados se presentan por fecha original y estado vigente en la vista de
  atribución. Los reversos por fecha de ejecución conservan su reporte existente.
  Anticipos, refinanciamientos y cambios de atraso se analizan por separado. La existencia
  de un recibo o un paso a «Al día» no identifica por sí sola qué obligación exigible se
  recuperó.
- El estado individual de Ahorros conserva su PDF oficial. Las descargas de datos se
  generan desde la misma evidencia emitida. La concentración de captaciones solo usa titulares principales y saldos vigentes,
  con alcance y moneda documentados en la matriz.

## Exportación diferida

`POST /api/reports/:code/export-jobs` reutiliza el worker y `background_jobs`, con idempotencia por sesión y límites del visor. Se admite el alcance autorizado de sucursal, cartera y filtros de producto y responsable. Los reportes institucionales o restringidos por su propia fuente conservan sus requisitos. La descarga y la cancelación requieren al solicitante y la sesión original. Se valida membresía, MFA, horario, permisos y sucursales al solicitar, generar, publicar y descargar. Las consultas acotadas del visor aplican de nuevo el alcance de filas al publicar y antes de entregar. La revalidación es puntual en esos pasos, sin historial de revocaciones transitorias en el artefacto. Si cambian el conjunto, los datos o el contexto exportado, el archivo se invalida y se solicita uno nuevo. Los archivos anteriores sin huella se invalidan al intentar descargarlos. Los archivos inaccesibles también quedan sujetos al borrado por expiración.

Valores de omisión de `REPORT_EXPORT_*`: hasta 12.000 filas, 6 MiB, dos trabajos activos por institución, 30 minutos de vida y 12 segundos por sentencia SQL en el worker. El artefacto privado se elimina con el registro de cola expirado. El historial permanece en auditoría. Un respaldo PostgreSQL previo a la limpieza puede contener el artefacto. Los avisos de disponibilidad, fallo y cancelación se encolan en la bandeja del solicitante sin incluir filtros, filas, código de reporte ni enlace de descarga, con deduplicación por trabajo y estado.

## Identidad del PDF

Desde Configuración de empresa, el permiso `organization.manage` permite cargar un logotipo JPEG RGB de hasta 512 KB y 1024 × 1024 px. Se valida en el almacenamiento privado de la empresa y se comprueban propietario, permisos de archivo, ruta, tamaño y huella antes de incluirlo en el PDF. El visor comprueba el último registro cargado para la institución y rechaza la generación si se detecta una pérdida de integridad. El lector de evidencias de Admin conserva su propio alcance y no puede abrir el directorio de logotipos. La URL de identidad de los contratos y recibos mantiene su comportamiento.

## Validación local R2.2-A

- Backend con typecheck y 28 unitarias focales de fórmulas, catálogos, permisos y formatos.
  Frontend con `npm run verify` y 48 unitarias focales.
- PostgreSQL desechable 213. **34/34** para consultas y exportaciones de Reportes, con un
  historial poblado de dos cortes y autorización de sucursal. **12/12** en estados de cuenta,
  incluidos PDF íntegro, CSV/XLSX desde los datos emitidos, aislamiento y rechazo de corrupción.
- Candidato 214. Baseline reconstruido y restaurado de forma aislada. Upgrade desde 213
  con preflight y verify, repetido sin duplicación. PostgreSQL **1/1** para el flujo con
  versión, auditoría, concurrencia, rechazo de autorrevisión, aislamiento y vigencia.
- Admin004/principal213. **44/44** comprobaciones PostgreSQL/HTTP/CLI y restauración del
  par. La prueba del contrato **1/1** confirma 213 admitido y 214 todavía rechazado.
- E2E sobre 213 y el candidato 214, con API local y bases desechables. **6/6 en Chromium y 6/6 en WebKit para cada versión.** El enlace del Centro a estados emitidos se comprobó en ambos navegadores sobre 213. La metodología en navegador valida la propuesta y la ausencia de autoaprobación. La aprobación independiente se prueba en PostgreSQL.

## Validación local R2.1

- Typecheck de backend y 22 unitarias focales. Frontend `npm run verify` y 107 unitarias focales.
- PostgreSQL desechable 213, **33/33**, incluido el límite de exportación, privacidad, formatos, logo, PAR con capital de cuotas futuras, exportación de 5.001 filas con sucursal y cartera restringidas, retiro de asignación, revocación de sesión durante la lectura del worker y después de generar, deduplicación de avisos, cancelación y caducidad. El recorrido local para generar y descargar los tres archivos de 5.001 filas tomó 547 ms una vez invocado el worker. No incluye espera de cola ni carga y limpieza de fixtures.
- E2E focal, **5/5 en Chromium y 5/5 en WebKit**, con API local, rol runtime sin BYPASSRLS y base desechable. Incluye navegación, anchos de pantalla, fuentes nativas y descarga de 5.001 filas.
- Admin004 y principal213, **44/44** comprobaciones de conexión PostgreSQL/HTTP/CLI, restauración oficial desechable y **19/19** comprobaciones de seguridad documental. Lector de archivos en Linux, **6/6**.

## R2.4-A · Exposición de grupos económicos

- **Fuentes.** Se reutiliza la cartera vigente que calcula el capital del calendario
  tras aplicar los abonos confirmados y sus reversos. Participan préstamos con
  desembolso confirmado al corte, saldo de principal positivo y estado vigente.
  Se excluyen castigos aplicados y se respetan las reglas de Clientes sobre
  expedientes archivados y anonimizados. El producto viene del préstamo y la
  sucursal es la que lo administra. El sector económico es el declarado y
  revisado en la membresía vigente. La clasificación agrupa diferencias de
  mayúsculas y conserva una categoría para los casos sin sector declarado.
- **Fórmula.** Capital expuesto = suma del saldo de principal por segmento y
  moneda. Participación = 100 × capital del segmento ÷ capital de toda la
  cartera filtrada de esa moneda. Los filtros de sucursal, producto y responsable
  acotan numerador y denominador. La búsqueda textual opera tras el cálculo de
  ambos. Cada préstamo aporta una vez por dimensión a través de su deudor
  principal. Las relaciones, codeudores y garantías compartidas carecen de efecto
  en la atribución. Los deudores sin versión aprobada vigente figuran como
  «Sin grupo confirmado». Los montos se mantienen en su moneda original.
- **Acceso.** La gestión se vincula desde Clientes, Cliente 360°, Cuentas, Créditos
  y Cumplimiento/KYB. Exige acceso a Clientes y expedientes de Cumplimiento,
  sucursales consolidadas y cartera institucional. Preparar/adjuntar requiere
  `clients.company.manage` y decidir requiere `clients.company.review` y otra
  persona activa. El reporte añade `reports.view` y `loans.view`. Las descargas
  requieren `reports.export` y mantienen enmascaradas las etiquetas sensibles
  sin `sensitive.export`.
- **Vigencia.** La revisión confirma una versión completa con razón, integrantes,
  relaciones y evidencia. Se aplica desde la fecha de inicio hasta el fin
  exclusivo o hasta la siguiente versión aprobada. Sociedades o representantes
  que aparecen en KYB requieren una propuesta expresa para que exista un grupo.
- **Límites.** Consulta gerencial al corte vigente. La serie histórica de
  exposición económica, las exposiciones fuera de balance y los cálculos
  regulatorios requieren una metodología aprobada aparte. Los integrantes son
  personas o empresas registradas en Clientes. El sector admite texto declarado
  y requiere homogeneización institucional si se desea una taxonomía común.
- **Pruebas.** PostgreSQL con roles sin BYPASSRLS reconcilia 2,000 y 1,000 DOP
  con el total de 3,000 DOP, comprueba las seis dimensiones, la búsqueda sin
  alterar el denominador y la exclusión de versiones pendientes. Fuerza SoD,
  rechaza ciclos, relaciones repetidas, evidencias inválidas, clientes ajenos
  y aprobaciones concurrentes que solapan membresías. Chromium y WebKit crean
  un grupo con una persona y una empresa, suben y descargan un documento
  sintético, aprueban con otro usuario y consultan/exportan la cartera en los
  tres formatos mediante la API real.
  [Contrato técnico y pruebas](../database/staged/r24a-218/README.md).

## R2.4-B · Valoración y cobertura efectiva de garantías

- **Gobierno.** Las valoraciones iniciales, periódicas y extraordinarias
  referencian una metodología aprobada por otra persona distinta de quien
  la propuso. El método fija porcentajes explícitos y versionados de admisión
  para el valor comercial y el valor de realización tasado. Cualquier cambio
  requiere una nueva versión y aprobación. Cada valoración conserva evidencia,
  identidad de quien la preparó y decidió, tasador declarado, fechas, motivo y
  referencia a la metodología exacta.
- **Fuentes.** Bienes, documentos y vínculos de `collateral_assets`,
  `guarantee_documents` y `loan_collateral`. Se utiliza el principal pendiente
  individual del calendario de cartera vigente, con desembolso confirmado,
  aplicaciones confirmadas y reversos, y con exclusión de castigos aplicados.
  Los estados de existencia y validación de la garantía siguen en su registro
  original. Una tasación vencida, restringida, sin evidencia activa o pendiente
  de aprobación aporta cero. Una propuesta nueva o rechazada conserva el
  resultado de la versión aprobada anterior mientras siga vigente.
- **Cálculo.** Valor elegible = máximo entre cero y el menor de (comercial por
  porcentaje aprobado) y (realización tasada por porcentaje aprobado), aplicado
  a la cuota de propiedad acreditada, menos la suma de los gravámenes declarados
  en esa moneda. La prelación se registra junto a cada carga. Se deduce el
  importe íntegro de las cargas declaradas. La distribución aprobada se limita
  a 100 % por bien y aplica cada porcentaje a un vínculo activo de la misma
  moneda. El elegible y cada asignación se truncan a centavos. La cobertura
  efectiva del préstamo es el menor de su saldo de principal y la suma de sus
  asignaciones. Consolidado = suma de cobertura efectiva ÷ suma de principal
  de los préstamos con garantía real, separado por moneda y expresado en
  porcentaje. El remanente queda sin asignar y nunca se redistribuye de oficio.
- **Acceso.** Gestión en Todas las sucursales, fuera de cartera asignada.
  Consulta requiere `guarantees.view`, `loans.view`, `clients.view` y
  `branches.view-all`. Preparación añade `guarantees.create`; revisión añade
  `guarantees.validate` y separación de funciones incluso para Owner.
  El reporte requiere `reports.view`; exportar añade `reports.export`.
  Las listas y el Centro de Reportes comparten la misma consulta de cobertura.
  Mis tareas y Notificaciones muestran avisos a quien puede preparar una
  revaloración. «Mis tareas» acota los avisos personales a quien preparó la
  valoración vigente.
- **Límites.** Cifras gerenciales al corte vigente. Pendientes quedan una
  metodología legal de orden de realización y ejecución, valoración histórica
  del portafolio, reglas FX aprobadas y evaluación monetaria de garantes
  personales. Los porcentajes son configurados por la empresa. Los valores
  estimados preexistentes se conservan como datos del inventario.
- **Pruebas.** El caso sintético resta gravámenes y obtiene 800 DOP elegibles
  para dos créditos. Reconcilia 480 y 320 DOP con una cobertura de 40 % sobre
  2,000 DOP de principal; un vínculo adicional en USD queda sin cobertura.
  Se prueban caducidad, rechazo de duplicados y excesos, reemplazos pendientes,
  rechazados y aprobados, y el tope individual por principal. Chromium y WebKit
  verifican revisión independiente, alteración documental, avisos y exportación.
  [Contrato y verificación](../database/staged/r24b-219/README.md).


## R2.4-C · Efectividad y recuperación por cohorte

El Centro de Reportes y Créditos → Gestión de cartera y cobranza abren el
mismo visor. El análisis usa una definición operativa de capital pendiente
de una cohorte cerrada. El registro institucional conserva versión, fundamento,
vigencia prospectiva y decisión. Proponer requiere `collection-goals.manage`.
Decidir requiere otra persona con `accounting.period.manage`. Ambas acciones
requieren alcance institucional y permisos de Reportes, Cobranza y Pagos.
La instalación no registra aprobaciones. La versión vigente al abrir el período
se conserva hasta el cierre de esa cohorte.

| Indicador | Numerador o importe | Denominador y fuentes |
| --- | --- | --- |
| Capital vencido de apertura | Principal pendiente de cuotas con vencimiento anterior al inicio. | Cronograma activo, desembolso confirmado y asignaciones confirmadas en la captura de apertura. |
| Capital exigible nuevo | Principal pendiente al abrir, con fecha de vencimiento entre el inicio y el último día inclusivos. | Misma captura y misma población. Excluye créditos y cambios de cronograma incorporados después de abrir. |
| Capital recuperado | Asignaciones de principal confirmadas al cierre, a cuotas identificadas de esa misma cohorte. El recibo debe estar ausente de la captura inicial, tener fecha operativa dentro del período y ser aplicable desde el vencimiento. Límite por cuota igual al principal pendiente de apertura. | `payments` y `payment_allocations`. Cada asignación se vincula por identificador de cuota y préstamo. |
| Efectividad | Capital recuperado de ambos tramos × 100. | Capital vencido inicial + capital exigible nuevo. |
| Recuperación de vencido inicial | Capital recuperado del vencido inicial × 100. | Únicamente capital vencido de apertura. |
| Anticipos y reversos | Asignaciones a la cohorte antes del vencimiento o clasificadas como prepago. Los recibos del período ya anulados al cierre aparecen en reversos. | Importes informativos, excluidos del numerador. |
| Refinanciamientos, reestructuraciones y castigos | Cuotas de la cohorte cuyos préstamos tienen cambios aplicados en el período o castigo visible al cierre. | `loan_workouts` y `loan_charge_offs`. Los cambios de capital por estas operaciones no se suman como cobros. |
| Recuperación de castigados | Componentes contabilizados de recuperación y reversos en el informe existente. | Hechos del mayor, por moneda. Excluidos de la efectividad ordinaria. |
| Metas y promesas | Resultado sobre la meta de la misma unidad y avance. Las promesas conservan sus estados registrados. | Avances de metas y registros de promesas, en sus visores existentes. |
| Atribución | El filtro de gestor de efectividad usa la asignación al abrir. El informe complementario de cobros agrupa por `payments.responsible_user_id`. | Alcance actual del préstamo, sucursal capturada y filtro aplicado. Nunca se divide la cobranza de un responsable entre la cartera de otra persona. |

El trabajador registra el primer corte observado del primer día de cada mes.
Los cortes mensuales, trimestrales y anuales se calculan por separado entre
sus propias aperturas y cierres. Una tasa anual no suma ni promedia tasas
mensuales. El denominador cero, una asignación ambigua o un calendario
sustituido dejan la tasa en blanco. Los resultados conservan moneda, versión y
período. Al cerrar, la cohorte y los resultados se sellan en una transacción
con auditoría. Un fallo permite reintentar durante el día de corte.

**Límites pendientes.** El método mide un conjunto fijo observado durante el
primer día. No representa un cierre a medianoche. No reconstruye cortes
faltantes ni cubre obligaciones nacidas después de abrir, reasignaciones sin
traza de cuota, reversos de recibos de períodos anteriores o reaperturas
posteriores al cierre. Los pagos en una deuda castigada conservan su informe
contable. Faltan pruebas con casos poblados de refinanciación, reestructuración,
castigo y carteras de volumen institucional. El contrato de Admin para 220 se
verifica al integrar las ramas 218–220.

### Conciliación complementaria del corte 220

En **Conciliar movimientos y ajustes**, el mismo visor y las descargas leen
desembolsos externos desde `loan_disbursements` y componentes efectivamente
contabilizados desde `accounting_events`, `accounting_journal_entries` y
`accounting_event_components`. La consulta exige `reports.view`,
`collections.view` y `accounting.view`, y la exportación además
`reports.export` y `accounting.export`. Los componentes mantienen importe,
lado, moneda y referencia. Una sustitución usa el tipo de `loan_workouts`
para distinguir refinanciamiento de reestructuración. Los componentes
de castigo y recuperación se muestran por separado de los cobros.

Para un rango con apertura y cierre observados se identifica la versión
aprobada del corte y se usa la hora del asiento para señalar registros
posteriores al cierre. La fecha operativa del asiento original y la del
reverso permiten localizar un recibo de un período anterior o un reverso
posterior, consultando el período de cualquiera de los dos. Rango sin
ambos cortes muestra «Sin corte comprobado». El reporte es una conciliación
consultable al momento, por lo que pueden aparecer hechos posteriores, con
su fecha y referencia. Los numeradores y denominadores publicados en 220
siguen sellados.

Para incorporar originaciones al denominador falta conservar el calendario
real desde el desembolso con identidad de cada cuota y vigencias de sus
cambios. El registro del desembolso aporta monto global y fecha. El contrato
puede ser anterior a la regeneración del calendario en el desembolso y el
cronograma actual puede haber sido sustituido. Los hechos sin asiento,
las reasignaciones sin identidad de cuota y la revisión institucional de
correcciones no publican una tasa recalculada. La futura versión necesita
aprobación independiente y una captura verificable y coordinada con R2.4-E.
Esta entrega usa el 220 existente y deja disponible la numeración siguiente.

**Regresión focal.** Backend 23/23, typecheck y `verify` aprobados.
PostgreSQL desechable 11/11 con el arnés existente. Verificó un principal de
200 DOP en su asiento y el reverso con lado inverso, visible desde ambos
períodos. La tasa publicada permaneció en 26 %. Chromium 3/3 y WebKit 3/3
validaron la cohorte, la propuesta institucional y el mismo desembolso de
1.000 DOP en pantalla, PDF, Excel y CSV. La validación poblada descrita a continuación cubre esas operaciones en
la conciliación, antes de ampliar la metodología.

## R2.4-C.2 · Evidencia de cuotas y revisiones del corte

El candidato guarda la identidad de cada cuota, su principal, vencimiento
y vigencia en el momento del desembolso. Incluye UUID de préstamo, sucursal,
operación fuente, hora y transacción PostgreSQL. Las sustituciones por
prepago, cambio de tasa, refinanciamiento y reestructuración dejan sus filas
anteriores y nuevas vinculadas por transacción. Captura además los estados de
pago y los vínculos de asignación, incluidos los anteriores a un SET NULL
provocado por la eliminación de una cuota. La captura y la operación canónica
confirman o revierten juntas. Los disparadores no cambian ningún cálculo ni
asiento financiero.

El denominador de una revisión suma capital vencido inicial, capital del
calendario inicial que venció en el período y principal exigible de nuevas
originaciones externas con calendario observado y reconciliado con su
desembolso. El numerador suma asignaciones confirmadas de principal desde
el vencimiento, con el límite de la obligación identificada. El pago de una
cuota sustituida se vincula por evidencia del UUID previo cuando la
asignación ya no tiene la FK. Anticipos y recuperación posterior al castigo
quedan fuera del numerador ordinario. Refinanciamientos y reestructuraciones
internos no se suman como nuevas colocaciones. Los reversos de recibos de
otro período se muestran en su propia columna según el asiento original y
la fecha operativa del reverso, sin sumarlos dos veces al numerador.
La revisión devuelve cifras por moneda y solo con acceso institucional.

El recálculo registra el corte, la metodología vigente a la apertura, la
fecha de conocimiento, la instantánea de PostgreSQL, el fundamento y los
importes exactos por moneda. Las propuestas del mismo período se serializan
y la decisión corresponde a otra persona con permiso de Contabilidad.
La ausencia de cobertura desde la apertura o de una asignación verificable
bloquea la propuesta. El visor de revisiones aprobadas exporta las mismas
cifras a PDF, Excel y CSV. El corte 220 y cada versión aprobada conservan
sus cifras.

La conciliación de movimientos sigue mostrando los cambios por componente.
El recálculo no supone equivalencias por número entre cuotas de distintos
calendarios. La atribución económica entre cuotas reemplazadas de distintos
préstamos requiere un vínculo verificable de negocio. No se reconstruyeron
históricos anteriores. La instalación y la recertificación oficial esperan
el predecesor 221 de R2.4-E.
[Artefactos](../database/staged/r24c-222/README.md).

### Validación del candidato 222

PostgreSQL focal 12/12. Se comprobó el calendario ejecutado al desembolsar,
la conservación del UUID tras SET NULL, la aprobación por otra persona, el
aislamiento por empresa y un ajuste tardío de 100 DOP. La revisión calcula
100 ÷ 1.300 × 100 = 7,69 % al incluir 300 DOP de nuevas originaciones.
El corte original del mismo fixture mantuvo su recuperación en cero.
La prueba cotejó los valores en el reporte y los tres formatos. Chromium
4/4 y WebKit 4/4 verificaron la navegación y la misma revisión en pantalla,
PDF, XLSX y CSV. Backend focal de Reportes 23/23, typecheck y `verify`
aprobados.

Las suites focales de concurrencia de pagos, Caja P0, Contabilidad P0,
Financial E2E y regresiones de cartera y cobertura contable pasaron 114/114.
La corrida completa preliminar obtuvo 1.848 PASS, 10 FAIL y 14 SKIP.
Nueve resultados fallidos, incluidas sus pruebas raíz, se reprodujeron
también en el control 220 sin la extensión. Pertenecen a Cuentas con cartera
asignada, un PDF de desembolsos y Evaluación crediticia. El fallo propio se
corrigió en la aserción de formato del PDF y pasó al repetir el perfil focal.
Falta repetir la corrida completa sobre el predecesor real 221 y resolver o
acreditar las dependencias del control antes de recertificar.

### Validación poblada de conciliación

Se ejecutaron dos regresiones PostgreSQL sobre una restauración desechable
219 → 220 con un rol de prueba sin superusuario ni BYPASSRLS. Se agregaron
aserciones del visor en copias temporales de las pruebas canónicas, sin
cambiar las pruebas originales. La cobertura contable pasó 9/9. La cartera
devengada pasó 12/12.

En la reestructuración aparecieron los componentes de salida del crédito
original y entrada del resultante, ambos por 50.000 DOP. El refinanciamiento
contabilizado mostró 40.000 DOP de capital resultante y 10.000 DOP de
condonación. Se comprobó que el crédito resultante no aparecía como
desembolso externo. El castigo mostró 10.000 DOP de capital, una recuperación
de 1.000 DOP al crédito y el reverso por el mismo importe al débito. Las cifras
corresponden a los componentes del mayor. Son pruebas del visor de
conciliación y no del recálculo pendiente.

### Validación local R2.4-C

Preflight, upgrade y verify de 220 se ejecutaron dos veces sobre la restauración
desechable del 219. Typecheck del backend y `verify` del frontend aprobados.
Backend focal 23/23, frontend focal 78/78, PostgreSQL 11/11 (una prueba de cohortes
y diez del arnés), Chromium 2/2 y WebKit 2/2. PostgreSQL cotejó 500 de capital
vencido inicial, 500 exigible nuevo, 260 recuperado, 100 anticipado y 80
reversado. La recuperación del vencido fue 40 % y la efectividad 26 %.
Los cierres trimestral y anual concurrentes conservaron su propia apertura.
Navegador comprobó navegación, propuesta, revisión independiente y concordancia
de pantalla, CSV, XLSX y PDF. [Reproducción](../database/staged/r24c-220/README.md).


## R2.4-D · Conciliación de extractos contra el mayor

Candidato 221 implementado en staging. Contabilidad propone cruces uno a uno,
uno a muchos y muchos a uno con consumo íntegro, reservas exclusivas y revisión
independiente. El reporte común muestra saldos, diferencias, partidas pendientes
y vínculos vigentes. El estado de cobertura sigue parcial. R2.4-D.2 verificó los 188 endpoints
inventariados de Cuentas, el catálogo de guardas y las etiquetas de auditoría.
Las comprobaciones de archivos sintéticos pasaron. PostgreSQL, E2E, P0 de
autorización HTTP y la recertificación financiera siguen bloqueados por las
restricciones locales de memoria compartida y escucha. [Contrato, permisos y pruebas](../database/staged/r24d-221/README.md).

## Avance verificable R4.2-B sobre 217

| Reporte | Brecha original | Solución | Fuente | Pruebas | Estado y dependencia |
| --- | --- | --- | --- | --- | --- |
| 22. Recuperación y migración de mora | La unión interna omitía préstamos presentes solo en el corte inicial o final. La suma del capital por moneda podía quedar por debajo de los cortes guardados. | El visor y su exportación incluyen ambos conjuntos autorizados por préstamo y moneda. «Sin observación» identifica la ausencia de una fila en un corte existente. El cero representa su aporte al agregado del corte, sin afirmar un saldo individual. | `portfolio_aging_snapshot_runs` completados y `portfolio_aging_snapshot_loans`, con la autorización vigente de préstamo, sucursal y cartera. | PostgreSQL con dos monedas, ambas direcciones, conciliación de capital, filtros, paginación, consulta HTTP y descargas PDF, XLSX y CSV. | Subbrecha de conciliación entre cortes resuelta. El reporte sigue parcial porque una transición no acredita el motivo ni un cobro atribuido. |

El punto de partida de este cambio es la matriz R2 disponible. El catálogo
`REPORTS_R4_INSTITUTIONAL_CATALOG.md`, la matriz R3 y el consolidado R4.1-A
no están en el checkout ni en las referencias de Git consultadas. El cierre
de los 12 parciales y la revisión de los 34 lectores quedan pendientes
de esa referencia. Se conserva el esquema 217 y la programación existente.
