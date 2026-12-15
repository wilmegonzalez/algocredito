# Estado actual — AlgoCrédito

## Actualización 1.6.4 a 1.6.5 · origen 144 y destino 238

El bloqueo se reprodujo con `baseline_v144` y esquema aplicado 234. El
ledger conserva el origen al migrar. La política de 238 había omitido el
origen 144 admitido por 234. La
[evidencia de rutas](../deployment/reports/baseline-compatibility-evidence-v238-lineage.json)
cubre 144, 217, 233, 234, 236 y 237 directamente hacia 238, además de las
rutas desde 144, 217 y 233 con 234 realmente instalado como paso previo.
También pasó la instalación limpia. El empaquetador comprueba evidencia,
huellas y rutas heredadas antes de compilar. El actualizador comprueba el
paquete contra el ledger antes de copiar el release. La regresión con
paquetes firmados de prueba validó bloqueo temprano, actualización
1.6.4 → 1.6.5, restauración del respaldo de 234 e idempotencia.

## Esquema local 238 · integración y regresiones de PostgreSQL

**GO técnico local.** PostgreSQL 17 completó 1903/1903 pruebas, con cero
fallos, omisiones y cancelaciones. Financial Core se recertificó localmente
sobre este candidato. Las regresiones P0 focales pasaron 113/113, incluidas
las 31 pruebas de Financial E2E. El alcance de esta validación es local.

La prueba de recuperación de Caja pasa con una jornada del mes anterior en
períodos abierto y cerrado por el procedimiento oficial. El expediente
conserva custodia, período y asientos históricos y registra sus dos tramos
en la fecha vigente. Los navegadores verificaron el flujo guiado en 237 y 238.

La corrección del esquema 237 requiere el upgrade incremental 238 por
referencias SQL defectuosas en la liquidación externa de intereses. La
instalación limpia se reconstruyó desde la historia en PostgreSQL 17 y se
restauró desde el [baseline candidato](../database/staged/external-interest-238/algocredito_baseline.json).
El baseline activo y la versión esperada de la aplicación son 238. La
[evidencia vigente](../deployment/reports/baseline-compatibility-evidence-v238.json)
certifica instalación limpia y rutas 234, 236 y 237 hacia 238.
`database/migrate-local.sh` aplicó solo 238 a la base local tras verificar
el SHA-256 del respaldo y ensayar su restauración. Coincidieron las huellas
de 382 tablas de datos, las 479 políticas RLS, los indicadores de 348
tablas con FORCE RLS y las 237 entradas previas del historial.
El verificador de conexión confirmó principal 238/Admin004 en PostgreSQL
local. WebApp reportó HTTP 200 y esquema 238.
El dictamen se registra en el [expediente de Caja](../backend/docs/cash/CASH_INTEGRAL_CERTIFICATION_2026-12-13.md).

## Caja y custodia · integración con autorización 237 (2026-12-14)

**PENDING RECERTIFICATION / NO GO.** Se integraron los nombramientos
operativos, membresías activas, permisos efectivos y propiedad comprobada
con el circuito de Caja. Selección por custodia, guardas de fecha, fondos
idempotentes, transferencias locales y entre bóvedas, y transición de función
sin abandonar cajas asignadas. La devolución y los cierres conservan el
doble control y el libro. Se preparó una prueba de dos cajeros, concurrencia
y cierre sin saldo. Sin cambios del baseline 237 ni la base persistente.

La recuperación de una custodia terminal ya pasa de extremo a extremo en
PostgreSQL 17, Chromium y WebKit. Conserva el flujo guiado y exige revisión
independiente, recepción exacta, contabilización y conciliación. Karma
general pasó 2064/2064 y los perfiles focales de backend y Financial E2E
pasaron. El barrido integral se cerró con el candidato 238 documentado arriba.
[Expediente §10](../backend/docs/cash/CASH_INTEGRAL_CERTIFICATION_2026-12-13.md#10-recuperación-de-custodia-terminal--2026-12-14).

## Caja y custodia · corrección de flujo (2026-12-13)

**PENDING RECERTIFICATION / NO GO para el candidato de Caja.** Autorización
expresa del propietario: corregir devolución, cierres, selección de personal
y simplificar apertura a cierre. La jornada expone importe pendiente y custodia
original, el cajero declara devolución con permiso de operar caja, el oficial
recuenta y el cierre final espera la entrega. Se anticipan pendientes de Bóveda
y Custodia, se permite cancelar la devolución no confirmada con motivo y se
protege la reapertura. Sin cambios de saldos, asientos, historia ni migraciones.
No se aplicó a base persistente.

Prueba focal: 49 PASS / 0 FAIL. Suite backend sin PostgreSQL: 1323 PASS,
285 SKIP y 1 FAIL por restricción del entorno (socket Unix de Evidence:
listen EPERM). Typechecks backend, plantillas Angular y tipos de pruebas pasan.
PostgreSQL completo bloqueado en initdb (shmget: No space left on device),
Docker sin acceso al socket y Chromium no inicia (MachPort permission denied).
Falta ejecutar PostgreSQL completo/P0 y pruebas de navegador en un entorno
autorizado. La prueba de integración de Caja incluye cancelación sin cambios
monetarios, bloqueo por jornadas pendientes y reapertura de custodia aislada.
No se genera release ni se certifica producción.

[Certificación integral y pendientes](../backend/docs/cash/CASH_INTEGRAL_CERTIFICATION_2026-12-13.md) ·
[ADR-016](../backend/docs/cash/adr/ADR-016-cierre-guiado-y-recepcion-de-efectivo.md) ·
[Manual operativo §7](../backend/docs/MANUAL_OPERATIVO.md#7-caja-bóveda-y-cierre-diario).


## Autorización por membresías · esquema candidato 237

Horarios y cartera usan restricciones de la membresía. Las guardas de
Crédito, Caja, sucursales y Cumplimiento consumen propiedad comprobada,
permisos efectivos, asignaciones y elegibilidad operativa. Se retiró del
lote atómico el bloqueo transitorio por cambio de la proyección del rol.

El baseline canónico 237 se reconstruyó y validó con instalación limpia y
upgrades desde 234 y 236. La base local `algocredito` pasó de 234 a 237 mediante
`database/migrate-local.sh` tras respaldar y ensayar la restauración de la
copia real. Pasaron los tres preflights y verificadores. El historial 1–234 se
conservó byte a byte en el cotejo y se verificaron las tres nuevas huellas.
Las huellas de 12 tablas de datos coincidieron, excluyendo la columna nueva
de evidencia de aprobación. API local lista con esquema actual y esperado 237.

En la base actualizada pasaron usuarios, función operativa especializada,
membresías, permisos efectivos, consulta inversa y rechazo entre empresas. Las
rutas protegidas devolvieron 401 sin sesión. El verificador de conexiones
confirmó Admin004/principal237 con el puente segregado. Se reutilizó la
evidencia de Mobile de este candidato. Respaldo y registros locales en
`artifacts/local-db-backups/upgrade-234-to-237.GriAHC/`.
[Contrato y evidencia focalizada](ROLE_MEMBERSHIP_237.md).

## Usuarios y accesos · candidato local 236

235 consolida los permisos efectivos en `membership_roles`. 236 retira
asignaciones obsoletas de propiedad, invalida sesiones afectadas y deja
auditoría. WebApp y Mobile consultan la vista previa del mismo lote atómico.
WebApp ofrece consulta institucional, orígenes, restricciones, SoD y dos
formatos de exportación. Roles conserva la duplicación de un rol administrable
sin asignar usuarios y la búsqueda por permiso. Admin004 acepta principal 236
en pruebas locales.

El baseline 236 quedó en `database/staged/roles-236`. El baseline activo del
repositorio sigue en 234. Las rutas de lote requieren 236 y cierran la operación
cuando la proyección heredada cambiaría guardas de horario o cartera. El
candidato sigue en **NO-GO** para declarar eliminada la dependencia de todos
los consumidores heredados. La base persistente queda fuera de esta intervención.
[Matriz y evidencias](ROLE_MEMBERSHIP_236.md).

## Ahorro a la vista por suscripción · Candidato 234

El plan vigente que incluye Cuentas permite configurar Ahorro a la vista y
tramitar la apertura de cada cuenta sin solicitar habilitación a AlgoCrédito.
La apertura conserva el producto activo, los permisos del personal, las
validaciones del titular y la aprobación independiente cuando corresponda.
La revisión documental existente sigue aplicando a la remuneración.

La migración incremental 234 conserva las suspensiones explícitas y las guardas de
la operadora. Una cuenta activa puede devolver fondos bajo sus controles existentes
cuando el plan vence o se detienen las nuevas operaciones. La API resuelve la
suscripción y PostgreSQL limita la admisión institucional al contexto del tenant.
El historial administrativo, la separación entre bases y los contratos del puente
se conservan. [Parche de compatibilidad de Admin004 con principal 234](admin004-principal-234.patch).

PostgreSQL desechable validó la instalación vacía de 234 y las actualizaciones
desde 144 con checkpoint 233, 217 y 233. El guard de compatibilidad y SHA-256
del baseline pasaron sobre el checkout actual. [Evidencia del baseline](../deployment/reports/baseline-compatibility-evidence-v234.json).
Las compilaciones locales de backend y frontend están en
`artifacts/build-234-local/`. La suite de backend en el entorno restringido
registró 1319 aprobadas, 283 omitidas y un fallo al abrir un socket Unix. El
empaquetado oficial requiere un árbol Git limpio. Queda pendiente validar el
par de releases con Admin004 y los checksums del paquete final.


## Autorización granular de clientes · Esquema local 233

Se añadieron alcances por titularidad, cartera, sucursal e institución.
El directorio, búsqueda y reportes usan el alcance de la sesión. La búsqueda
limitada tiene coincidencias exactas, permiso separado para nombre y cuota
compartida. Exportación y datos personales conservan permisos independientes.
La base local pasó de 217 a 233 con 14 preflights y 16 verificadores aprobados,
sin huecos ni pendientes. Se comprobó RLS con el rol runtime y se verificó el
respaldo anterior. [Matriz y evidencia local](CLIENT_ACCESS_AUTHORIZATION.md).

## Integración final de los reportes · Candidato 230

El código de los 50 reportes quedó integrado en el checkout principal.
La cadena 218–230 está inventariada y coincide con el consolidado. Admin004
se entrega mediante un parche verificado contra su checkout. El punto de partida
de esa integración local fue 217. [Integración, pruebas y actualización posterior](REPORTS_R4_INTEGRATION_230.md).

## Candidato 230 · Cierre de metas y mapeos

El candidato 230 añade ocho familias de metas institucionales al reporte 3 y
versiones de mapeo aprobadas para los reportes 36 y 37. El catálogo reúne
50 reportes funcionales, 150 salidas disponibles y 53 lectores programables.
[Detalle del cierre](REPORTS_R4_INSTITUTIONAL_CATALOG.md#resultado-vigente--candidato-230).

## Candidato 229 · Cotitularidad, cobertura y recuperaciones

Se añadieron participaciones históricas, cobertura interna parametrizada y
vínculos de recuperación entre préstamos con aprobación independiente. Los
reportes 14, 19, 20, 22 y 28 incorporan sus lecturas. El 38 presenta flujo de
efectivo comparativo. El catálogo registra 50 posiciones, 72 lectores comunes,
52 programables y 150 combinaciones de formato. Admin004 admite 229 en su
contrato estático. La base local continúa en 217.
[Resultado por reporte](REPORTS_R4_INSTITUTIONAL_CATALOG.md#resultado-vigente--candidato-229).

## Candidato 228 · Fuentes de reportes

228 registra el vínculo entre una gestión y su recibo, protege los traslados
históricos y captura Préstamos y mayor en la misma lectura. Rentabilidad y provisiones leen la apertura aprobada. Las altas
se reconstruyen por sucursal y la concentración admite grupos aprobados.
El catálogo contiene 50 fichas con su resultado vigente. Admin004 admite 228
en sus comprobaciones estáticas. El esquema persistente sigue en 217.
[Catálogo y cobertura](REPORTS_R4_INSTITUTIONAL_CATALOG.md#resultado-vigente--candidato-228).

## R4 · Cierre funcional de reportes

Se mejoraron las 12 fichas parciales con consultas y métricas de fuentes
canónicas. El visor conserva 50 posiciones institucionales. Se añadió la vista
de altas de clientes para Crecimiento y Sucursales, con sus tres exportaciones.
El consolidado no requiere una migración adicional para estos cambios.
[Detalle por reporte](REPORTS_R4_INSTITUTIONAL_CATALOG.md#cierre-funcional-de-los-12-reportes-revisados).

## R4.1-B · Remediación del consolidado 227

**NO GO.** El consolidado corrige la resolución de cortes históricos y
amplía la programación de 34 a 49 lectores con alcance por sucursal. Pasaron
64 pruebas focalizadas y los tipos de backend. La certificación con PostgreSQL
y navegadores sigue pendiente de un entorno de ejecución Linux autorizado.
El esquema persistente sigue en 217.
[Diagnóstico y reanudación](R41B_CERTIFICATION.md#remediación-del-2-de-diciembre-de-2026).

## R4.1-B · Certificación del candidato 227

**NO GO para actualizar la base persistente.** El consolidado reúne 218–227.
La base persistente sigue en 217. El baseline limpio 217 coincide con su
huella publicada. El baseline 227, la cadena ejecutada, el par Admin004/227
y la recertificación siguen pendientes. Los perfiles desechables 220, 227
y Admin004/227 quedaron preparados. Aprobadas las pruebas focales, P0 HTTP
y verificaciones estáticas de esta revisión. Los 50 reportes se revisaron
individualmente. [Dictamen y resultados](R41B_CERTIFICATION.md).

## R4.2-A.3 · Liquidación bancaria simulada

El candidato 227 incorpora órdenes, reserva compartida, evidencia firmada,
asientos y restituciones simuladas, y enlaza la conciliación 221 y el reporte
27. PostgreSQL y la recertificación siguen pendientes. La base persistente
conserva 217. [Contrato operativo](R42A3_BANK_INTEREST_SETTLEMENT.md).

## R4.2-A.2.1 · Liquidación de intereses en efectivo

Implementación candidata 226. Regla contable y fiscal aprobada, reserva
vinculada a la versión, egreso de Caja, comprobante, devolución y reporte 27
están en código. La validación transaccional y la recertificación del Financial
Core siguen pendientes. La base persistente conserva 217. [Contrato](R42A21_CASH_INTEREST_SETTLEMENT.md).

## R4.2-A.2 · Guarda candidata de reservas

Candidato 225 sobre 224 en el consolidado. Incluye exclusión transaccional
entre reserva y capitalización, consulta en Ahorros y reporte 27. El runtime
queda en lectura. El circuito de efectivo, retenciones y reversos queda
pendiente. La base persistente sigue en 217 y no hay recertificación.
[Estado técnico](R42A2_EXTERNAL_INTEREST_RESERVATIONS.md).

## R4.2-A.1 · Preparación de liquidación externa

Candidato 224 con política institucional, modalidades por producto y
solicitudes administrativas con aprobación independiente. El reporte 27
incorpora el saldo pendiente de acreditar. Efectivo y transferencia siguen
bloqueados. La reserva efectiva requiere autorización separada del Financial
Core. [Contrato y pendientes](R42A1_EXTERNAL_INTEREST_PREPARATION.md).

## R4.2-B · Integración sobre R4.1-A — 2026-12-01

Se identifica el consolidado por ambas matrices y el catálogo de 50
reportes. Se integra la corrección de Migración de mora y su regresión
procedentes del checkout 217. Se cierran brechas de proyección y se
conserva el estado parcial donde falta evidencia o autorización. El corte
mantiene 217 persistente y los candidatos 218–223 intactos. El pago externo
de intereses queda fuera de alcance.
[Revisión individual](REPORTS_R4_INSTITUTIONAL_CATALOG.md#r42-b--revisión-individual-de-los-doce-reportes-parciales).

## R4.2-A · Diseño de pago externo de intereses — 2026-12-01

Arquitectura pendiente de aprobación. Propone una liquidación excluyente por
ciclo, separa acreditación, efectivo y banco y delimita las extensiones
necesarias del Financial Core. El reporte 27 conserva su estado parcial.
La activación requiere evidencia institucional, dictamen fiscal, autorización
expresa de implementación y recertificación. [Diseño y decisiones](R42A_EXTERNAL_SAVINGS_INTEREST_ARCHITECTURE.md).

## R4.1-A · Cierre funcional sobre el candidato 223 — 2026-12-01

Conserva los 50 alcances y las tres salidas por alcance. El visor general
tiene 67 lectores, que incluyen vistas complementarias. El resumen incorpora
fuentes autorizadas, se agrega el puente de provisiones, gestiones registradas,
captaciones por sucursal, decisiones bancarias por fecha de registro y cortes
de auxiliares. La programación admite un lote de sucursales y amplía su lista
a 34 lectores. No requiere migración adicional. Sin certificación integrada.
[Catálogo, permisos y estado individual](REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## R4 · Consolidación de los 50 reportes — 2026-12-01

**NO GO para certificar o actualizar la base persistente.** Integrados R2.4-E,
R3 y R3.1-A/B/C. La secuencia 218–223 está preparada en el worktree candidato.
La base y el manifiesto de instalación siguen en 217. La recertificación exige
PostgreSQL, Chromium, WebKit, transporte Unix y resultados obligatorios.
[Dictamen y catálogo](REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## R3.1-C · Automatización de reportes · 2026-12-01

Implementación aislada en `codex/r31c-scheduled-reports` sobre las fuentes
verificadas de 217. Incluye programación, cola canónica, historial,
notificaciones privadas y descargas acotadas al destinatario. El candidato
223 exige el predecesor 222. Principal 217, baseline vigente y Admin004
conservan sus versiones. Pendiente consolidar la secuencia 218–222,
verificar el upgrade oficial y recertificar el par con Admin004 en 223.
[Contrato y límites](REPORTS_R31C_SCHEDULING.md).

## R3.1-B · Reportes de Cumplimiento sobre 217

Los reportes 44–48 disponen de PDF, XLSX y CSV en sus módulos. C2/K3 y C3
usan el expediente y los permisos nativos. C4/C5 aplican sus guardas
institucionales y C6 deriva archivos de la revisión vigente con sello
y aprobación verificados. La entrega directa registra actor, huellas y
versión en la bitácora aplicable. Aprobación focal sin conexión y de tipos.
PostgreSQL desechable y E2E quedan pendientes de infraestructura autorizada.
[Fuentes, rutas y alcance](REPORTS_R3_INSTITUTIONAL_MATRIX.md#r31-b--reportes-de-cumplimiento).

## R3.1-A · Conciliación, fiscal y auditoría

R3.1-A incorpora a R3 el registro fiscal interno, las exportaciones de supervisión C-07 y el control vigente de los cuatro auxiliares sobre 217. Ahorros conserva el corte institucional por moneda. El corte histórico conjunto y las pruebas con PostgreSQL y navegador quedan pendientes.
[Matriz y fuentes](REPORTS_R3_INSTITUTIONAL_MATRIX.md#r31-a--fuentes-verificadas-y-límites).

## R3 · Reportes institucionales sobre 217

Implementación local parcial en `/tmp/algocredito-r3`. El catálogo conserva
50 posiciones institucionales. Se habilitó CSV para estados, diario, mayor
y auxiliar de cartera. Los informes internos C7, resumen fiscal, cobertura
de screening y bitácora usan PDF, Excel y CSV. Permanecen pendientes la
conciliación integral de auxiliares, los alcances regulatorios y confidenciales,
los mapeos aprobados donde sean necesarios y la programación periódica.

Las pruebas PostgreSQL y E2E quedan pendientes de un entorno autorizado.
R2.4-E.1 y sus candidatos 218–222 conservan su estado aplazado. La base
persistente y el esquema esperado siguen en 217.
[Matriz, permisos y pendientes](REPORTS_R3_INSTITUTIONAL_MATRIX.md).

## R2.4-E.1 · Certificación aplazada y continuidad de R3 — 2026-11-30

**Certificación aplazada por restricciones del entorno.** El worktree reúne 218 y 219
con sus artefactos, 220 y 222 de Cobranza y 221 de Conciliación bancaria.
El candidato Admin004 admite 184–222 en el contrato estático y conserva la
separación de privilegios. La compatibilidad del par real sigue pendiente.
El baseline predeterminado y la base persistente permanecen en 217.
R3 puede iniciar el análisis de sus candidatos sobre las fuentes verificadas
en 217. Las dependencias de 218–222 conservan el estado de candidato.
[Resultados, pendientes y continuidad](REPORTS_R24E_INTEGRATION.md).


## Avance parcial R4.2-B · 2026-12-01

En el árbol 217, Migración de mora concilia ahora el capital de los dos
cortes autorizados por moneda, incluidas observaciones de un solo corte.
El reporte sigue parcial para atribución de recuperaciones. Typecheck,
`npm run verify`, backend focal 23/23 y PostgreSQL desechable 15/15.
Admin004 admite el esquema 217 según su contrato vigente.
El cierre R4.2-B requiere ubicar el consolidado R4.1-A y su catálogo.
[Matriz y alcance](REPORTS_R2_INSTITUTIONAL_MATRIX.md#avance-verificable-r42-b-sobre-217).

## Actualización de la base local a 217 — 2026-11-30

**Aplicada y verificada en loopback.** El migrador local aplicó únicamente
217 tras verificar y restaurar el respaldo SHA-256 de 216 y ensayar la
migración. Las huellas de las 350 tablas preexistentes y las entradas
anteriores del historial coincidieron. El checksum de 217 se registró,
sin huecos ni migraciones pendientes.

Verify 217 confirmó FORCE RLS y las dos políticas restrictivas de Reportes.
El rol real del runtime confirmó un InitPlan para `app.branch_ids` en cada
tabla. La prueba desechable confirmó aislamiento de empresa y sucursal en
lectura y escritura. El resto del catálogo RLS conservó sus huellas.

La API local respondió `ready` con esquema actual y esperado 217, la WebApp
HTTP 200 y el verificador del par confirmó Admin004/principal217.

Respaldo y evidencia privados en
`~/Library/Application Support/AlgoCredito/local-upgrade-217/20261130T131445Z.4jrvHz/`.

## Integridad del esquema 217 · R2.3 — 2026-11-30

**Certificado en PostgreSQL desechable.** 217 conserva los predicados de
sucursal de Reportes y lee `app.branch_ids` en una subconsulta escalar no
correlacionada, siguiendo 205. Se comprobó un InitPlan en cada política,
lectura y escritura con aislamiento de empresa y sucursal, conservación de
filas y ledger y repetición directa. Se mantuvieron las guardas de 216.

El analizador estático reconoce únicamente el DROP y CREATE dinámicos
adyacentes con mismo nombre, esquema y tabla. Pasó 18/18 con casos negativos.
Los 483 SQL históricos de upgrade, preflight y verify conservaron sus huellas.
Verify 135 original pasó durante la reconstrucción completa. También pasaron
instalación limpia, restauración, matriz histórica, 74 rutas desde baselines
originales y regresión de Reportes en PostgreSQL, Chromium y WebKit.
[Evidencia de compatibilidad](../deployment/reports/baseline-compatibility-evidence-v217.json).

Admin004 admite principal 184–217 y rechazó 218 en PostgreSQL desechable.
Conexiones 45/45 y seguridad documental 19/19 con restauración del par.
El puente sigue excluido de los datos y rutinas privadas. En el corte de
esta certificación, la instalación persistente estaba en principal 216 y Admin004.

217 se reservó para esta corrección en el estado compartido de R2.4. El
siguiente trabajo de esquema debe comprobar la numeración disponible.
[Contrato y procedimiento de prueba](../database/staged/rls-217/README.md).

## Integración local 214–216 · R2.3 — 2026-11-30

**Principal 216 y Admin004 verificados en loopback.** El baseline canónico usa
el artefacto 216 aprobado para restauración. Las versiones 214 y 215 conservaron
sus checksums registrados. Se restauró el respaldo de 215 en un clúster
desechable antes de aplicar únicamente 216 a la base local. Coincidieron las
huellas de 347 tablas preexistentes y las entradas anteriores del ledger.
La API local responde `ready` en 216 y la WebApp responde HTTP 200.
El verificador de conexiones Admin confirmó 004/216. El puente carece de
acceso a las cinco tablas privadas de metodología, ingresos y capturas.

La instalación limpia, la matriz de migración histórica y las 73 rutas de
baselines originales pasaron. La regeneración desde el baseline 215 produjo
las mismas huellas de esquema y datos que el artefacto 216 incorporado.
[Evidencia de compatibilidad](../deployment/reports/baseline-compatibility-evidence-v216.json).
El generador de historia con el conjunto
completo de verificadores falla al ejecutar nuevamente el verificador 135 sobre
216. Dos políticas de sucursal leen `app.branch_ids` fuera de un InitPlan.
La corrección corresponde a una nueva migración. La suite estática de
migraciones pasó 16/17. Su comprobación de repetición no reconoce el
`DROP POLICY IF EXISTS` dinámico de 216. La ejecución doble se verificó en
PostgreSQL. Se conservaron las versiones ya probadas y sus verificadores.

**R2.4** puede continuar en el entorno funcional local. La reconstrucción
canónica completa permanece pendiente. **NO GO para el cierre de R2**.
[Matriz y evidencia](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

Respaldo y evidencia privados en
`~/Library/Application Support/AlgoCredito/local-upgrade-216/20261130T124014Z.tNP3DO/`.

## Actualización de la base local a 215 — 2026-11-30

**Aplicada y verificada en loopback.** El migrador local aplicó primero 214
(metodología de Reportes) y luego 215 (sueldo del cliente o socio). Antes de
aplicar se comprobó el SHA-256 del respaldo de 213, se restauró en PostgreSQL
desechable y se ensayó la secuencia y su repetición. Coincidieron las huellas de
las 345 tablas preexistentes. Se conservaron las entradas previas del ledger y
se verificaron ambos checksums, las guardas y los permisos del runtime.

En el corte de esta actualización, la API local respondía `ready` con esquema actual y esperado 215. La WebApp
responde HTTP 200. El migrador local ahora acepta el caso sin pendientes en
Bash 3.2. El manifiesto canónico sigue en 213 y la base de Admin queda fuera de
esta actualización. Su compatibilidad con principal 215 sigue pendiente.

Respaldo y evidencia privados en
`~/Library/Application Support/AlgoCredito/local-upgrade-215/20261130T093022Z.qdgdkn/`.

## Ingresos del cliente o socio · candidato 215 — 2026-11-30

El perfil registra sueldo neto declarado con historial. La solicitud de préstamo
consulta el dato en solo lectura y la evaluación conserva la versión usada. El
candidato local 215 depende de la reserva 214 de Reportes. La promoción del
baseline y el contrato de compatibilidad Admin siguen pendientes.
[Contrato y validación](../frontend/docs/CREDIT_ASSESSMENT.md#ingresos-vigentes-en-el-perfil-del-cliente-o-socio--candidato-215).

## R2.2-A · Metodologías financieras y cortes comprobables

Principal 213 tiene 22 reportes con cobertura funcional y 13 parciales. Los datos de estados de cuenta emitidos se descargan desde Ahorros en Excel y CSV, con enlace desde el Centro. Nuevas vistas de cortes exactos, migración de mora, atribución histórica de recibos y devengo/acreditación de Ahorros. El candidato aislado 214 reserva el versionado y la aprobación independiente de clasificaciones, sin activarlas. Admin004 admite el vigente 213 y rechaza el candidato 214. Promoción conjunta pendiente de coordinar con R2.2-B. [Matriz, fórmulas y dependencias](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

## R2.1 · Cierre parcial de reportes — 2026-11-29

Sobre principal213, el visor incorpora PAR, concentración por deudor, ROA y ROE gerenciales, conciliación bancaria, acuerdos, versiones de evaluación, mandatos, concentración de captaciones, garantías y avances de metas. Los PDF admiten el logotipo custodiado. La cola admite sucursal y cartera restringidas, contrasta el conjunto autorizado al publicar y descargar y emite avisos privados. **NO GO para cierre del catálogo**. La matriz registra 21 reportes con cobertura funcional y 14 parciales. [Matriz, dependencias y evidencia](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

## R2 · Reportes gerenciales y operativos — 2026-11-29

El Centro incorpora diez entradas sobre las 33 de R1 y exportación diferida con la cola vigente, sobre el mismo esquema 213. La matriz de 35 solicitudes distingue 17 con cobertura funcional, 11 parciales y siete pendientes. El catálogo completo y la notificación general siguen abiertos. [Matriz, fórmulas, permisos y evidencia](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

## R1 · Centro de reportes institucionales — 2026-11-29

Fundamentos verificados en local sobre el esquema 213. Inventariadas 33 entradas (32 resultados distintos). El Centro enlaza las categorías desde los módulos de origen y el visor exporta PDF, XLSX o CSV con los filtros y las columnas aplicadas. Descarga autorizada y auditada hasta 5.000 filas. El catálogo de 50, los logotipos custodiados y la exportación asíncrona quedan planificados en R2/R3. [Inventario, contrato y pruebas](REPORTS_R1_ARCHITECTURE.md).

## Actualización de la base local a 213 — 2026-11-29

**Aplicada y verificada en loopback.** AlgoCrédito pasó de **212 a 213** con el migrador local. Se comprobó SHA-256 del respaldo, se restauró en PostgreSQL desechable y se ensayó el upgrade antes de aplicar. Las huellas de **345 tablas** coincidieron y el ledger anterior se conservó. La verificación 213 y el checksum registrado pasaron, sin huecos. La API devolvió `ready` para 213 y la WebApp HTTP 200. La base de Admin sigue en **004**. Su compatibilidad con principal 213 queda pendiente porque su contrato admite hasta 212.

Respaldo y resultados privados en `~/Library/Application Support/AlgoCredito/local-upgrade-213/20261129T190648Z.pUGJgz/`.

## Confirmación de designaciones de terceros · esquema 213

El permiso de propuesta permite confirmar las propuestas propias para otra persona. La persona designada sigue excluida de su confirmación. El cambio está en WebApp, API y PostgreSQL, con auditoría de la confirmación por el proponente. Baseline 213 generado y restaurado desde la historia canónica. La certificación funcional se hizo con bases desechables. Admin004 declara compatibilidad hasta 212. [Alcance y validación](compliance/COMPLIANCE_C1_FOUNDATION.md#confirmación-de-designaciones-de-terceros-213).

## Actualización de bases locales a 212 — 2026-11-29

**Aplicada y verificada en loopback.** AlgoCrédito pasó de **211 a 212** con el migrador local. Admin permaneció en **004**, con el par 004/212 verificado. Se validaron los respaldos SHA-256, su restauración y el ensayo 211 → 212 con una copia desechable. Coincidieron las huellas de las filas preexistentes de **345 tablas del principal y 11 de Admin**, y los ledgers históricos se conservaron. La API principal y ambas interfaces respondieron HTTP 200. El puente conserva las seis columnas de metadatos autorizadas y queda fuera de los registros confidenciales, financieros y de las guardas privadas.

Pruebas en bases sintéticas desechables: **57/57** en clientes empresariales, estructura, Préstamos, Ahorros, cobro automático y frontera de permisos, y **32/32** en KYB, riesgo, screening e investigaciones. La restauración inicial requirió recrear en el clúster desechable el rol de puente al que se refiere una política RLS. El ensayo se completó antes de aplicar 212. La actualización no habilitó políticas empresariales.

Respaldos y evidencia privados en `~/Library/Application Support/AlgoCredito/local-upgrade-212/20261129T130258Z.HcmDzg/`.

## K6.1 · Autorización de operaciones empresariales — 2026-11-29

**GO técnico local K0–K6.1.** Financial Core recertificado dentro del alcance autorizado. PostgreSQL 1850 aprobadas, 0 fallidas y 10 omitidas cubiertas en perfiles separados. Esquema esperado y baseline **212** en el repositorio. Restringidas la lectura privilegiada, la vinculación de débitos con su orden exacta y las escrituras desde sesiones Mobile. Admin004 admite 184–212 sin acceso a la nueva huella ni a las guardas privadas. Las pruebas se ejecutaron sobre bases desechables. La habilitación empresarial sigue apagada por omisión y sujeta a las decisiones institucionales, jurídicas y regulatorias vigentes. [Dictamen y resultados K6.1](customers/K61_BUSINESS_AUTHORIZATION.md).

## Consolidación K6 de clientes empresariales — 2026-11-28

**NO GO de habilitación integral.** El cobro automático canónico empresarial pasó con cuota exigible, asiento cuadrado, consumo único, reintento y rollback. El expediente recuperó el snapshot de lectura y Mobile conserva la consulta en la ficha del préstamo empresarial. Quedan pendientes los controles protegidos de privilegio y vinculación exacta del débito, y la política de canal en la API. PostgreSQL completo 1848/0/10, con las diez omisiones cubiertas en perfiles separados. Esquema 211 y estado deshabilitado por defecto conservados. [Pruebas y condiciones de cierre](customers/K6_BUSINESS_CUSTOMERS_CONSOLIDATION.md).

## Actualización de bases locales — 2026-11-27

**Aplicada y verificada.** AlgoCrédito en `localhost:5432` pasó de **194 a 211** con 17 migraciones oficiales. Admin ya estaba en **004** y su verificador confirmó el esquema y los checksums. Se verificó el SHA-256 de los dos respaldos previos y se restauraron en un PostgreSQL desechable antes de actualizar. Las huellas de filas de las 298 tablas principales preexistentes y las 11 administrativas coincidieron al comparar sus columnas originales. Se conservaron los ledgers previos. API principal HTTP 200/ready y conexión Admin–principal 004/211 verificada. Se aplicó la configuración documental canónica al puente local, que conservaba permisos anteriores a C5. El puente quedó limitado a seis columnas de metadatos autorizados y sin acceso a las tablas K5.

Respaldos y evidencia privados en `~/Library/Application Support/AlgoCredito/local-upgrade-211/20261127T092233Z/`.

## Ahorro empresarial K5-B · operaciones — 2026-11-27

**Implementado y recertificado en local; apagado por omisión.** Esquema esperado y baseline **211**
(`business_savings_operations`); ≤210 intactas. Autorización del propietario para FC-K5-1 (apertura y activación),
FC-K5-2 (facultades al ejecutar) y FC-K5-3 (mandatos y reintentos):
- cuentas de empresa solo con política K5 `operationsEnabled`, producto elegible, contrato aprobado y KYB, aprobadas
  por otra persona;
- retiros, transferencias y cierres con la instrucción de firmantes, revalidada bajo bloqueo en la misma transacción;
  cada débito consume una sola constancia, también ante SQL directo;
- mandatos ligados a su instrumento aprobado; revocarlo los suspende; ningún reintento evita la autorización;
- cierre con acto `ACCOUNT_CLOSE` y devolución aprobada por otra persona.

Sin cambios de intereses, comisiones, saldos, Caja ni contabilización; personas sin cambios; afiliaciones de empresas
bloqueadas; Mobile solo consulta. PostgreSQL completo 1847/0/10, focal 15/15, backend 1229/0, frontend 2038/2038,
E2E Chromium 3/3 y WebKit 1/1, Admin 211 PASS. [Contrato, pruebas y pendientes](customers/K5B_BUSINESS_SAVINGS_OPERATIONS.md).

## Ahorro empresarial K5-A · preparación — 2026-11-26

Esquema y baseline vigentes **210**. Política deshabilitada por omisión, elegibilidad versionada de productos y expedientes de contratos, firmantes y mandatos en Cliente 360° y Ahorros. Las cuentas, afiliaciones y operaciones empresariales permanecen bloqueadas. Admin004 admite 184–210 con el puente excluido de los objetos K5. La entrada K4-B conserva su evidencia de recertificación en el esquema 209.
[Alcance, controles, pruebas y requisitos de K5-B](customers/K5A_BUSINESS_SAVINGS_FOUNDATIONS.md).

## Clientes empresariales K4-B: puertas del financiamiento — 2026-11-26

**Implementado y recertificado en local; apagado por omisión.** Esquema esperado y baseline **209**
(`business_lending_gates`); ≤208 intactas. Autorización del propietario para FC-1 a FC-5 del Financial Core:
- préstamo a empresas solo con política K4 aprobada que lo habilite y producto que admita empresas;
- originación y desembolso con constancia de puertas revalidada en la misma transacción, también ante SQL directo;
- firmas individuales o mancomunadas de los representantes, con evidencia, antes de firmar el contrato;
- readiness documental de empresa por categorías;
- aval corporativo con KYB aprobado y poder `GUARANTEE_GRANT` vigente.

Cuentas y afiliaciones de empresa siguen bloqueadas; préstamos de persona sin cambios. Mobile no ofrece empresas y la
API las rechaza sin la huella de requisitos. PostgreSQL completo 1825/0/10, focal 8/8, backend 1229/0, frontend 210/210,
E2E Chromium 3/3 y WebKit 1/1, Admin 209 40/40.
[Contrato, pruebas y pendientes](customers/K4B_BUSINESS_LENDING_GATES.md).

## Clientes empresariales K4-A: fundamentos del financiamiento — 2026-11-26

**Implementado y probado en local; el préstamo a empresas sigue bloqueado.** Esquema esperado y baseline **208**
(`business_lending_foundations`, tras C8 sin migración); 201–207 intactas. Incluye:
- política institucional `K4-BUSINESS-LENDING` sobre el motor C1, sin umbrales del sistema;
- tipo de cliente por producto (solo personas por omisión; los existentes no cambian);
- análisis financiero versionado de la empresa con indicadores exactos, en Cliente 360° → Financiamiento;
- límites estructurados de poderes con aprobación por otra persona;
- modelo de firmas individuales y mancomunadas, con inserciones bloqueadas;
- validaciones previas con `FINANCIAL_LOCK` siempre en FAIL;
- nombres de empresa corregidos en WebApp y Mobile.

Sin cambios del Financial Core ni del Billing Core. PostgreSQL focal 7/7 y regresiones 63/63, P0-4 31/31, backend
1229/0, frontend 207/207, E2E Chromium 3/3 y WebKit 1/1, Admin 208 39/39.
[Capacidades, pruebas y preparación para K4-B](customers/K4A_BUSINESS_LENDING_FOUNDATIONS.md).

## Cumplimiento C8 — consolidación v207 — 2026-11-26

**GO técnico local.** Sobre el esquema 207 y la versión comercial vigente: editor visual KYB, seguimiento conectado con Mis tareas y Notificaciones, navegación accesible y ensayos K2/K3 aislados. Admin conserva Admin004 y el puente documental restringido. Las dependencias externas de C3 y C6 siguen pendientes.
[Alcance, evidencias y dictamen local](compliance/COMPLIANCE_C8_CONSOLIDATION.md).


## Clientes empresariales K4: préstamos y garantías — arquitectura — 2026-11-26

Solo diseño: no cambia código, esquema ni versión, y los bloqueos financieros de K1–K3 siguen.

El préstamo de empresa usa el mismo motor que el de persona. Lo nuevo es la capa que lo rodea:
- elegibilidad por institución y producto;
- análisis financiero empresarial ligado a la evaluación 196;
- puertas KYB y de representación revalidadas al desembolsar;
- firmas mancomunadas sobre la misma versión del contrato;
- aval corporativo con KYB del garante.

Cinco cambios acotados del Financial Core (FC-1 a FC-5), en dos migraciones cuya numeración se coordinará con C8.
Quedan 10 decisiones de política pendientes y sin umbrales del sistema.
[Arquitectura, riesgos y plan](customers/K4_BUSINESS_LENDING_ARCHITECTURE.md).

## Clientes empresariales K3: KYB e integración con Cumplimiento — 2026-11-26

**Implementado y probado en local.** Versión y baseline:
- esquema esperado y baseline **207**, construido desde la historia completa;
- **205** corrige la verificación 135 con funciones de invocador en 23 políticas, sin cambiar el acceso;
- **206** es K2;
- **207** es K3.

Funcionalidad:
- KYB en Cumplimiento (`/cumplimiento/kyb`): perfil de debida diligencia de la empresa sin licencia de cuentas.
- Matriz de riesgo KYB configurable y aprobada por otra persona. Exige diligencia reforzada si hay una PEP en la
  estructura.
- Screening C3 de la empresa y de sus contrapartes no clientes, ancladas al expediente.
- PEP de personas relacionadas.
- Avisos de seguimiento: perfil, riesgo, beneficiarios desactualizados, poderes y registro vencidos, screening y PEP.
- Cliente 360° muestra el resumen y enlaza al expediente.
- Identidad entre sucursales detectada sin revelar el expediente ajeno.

Restricciones: el bloqueo financiero de K1 sigue y no hay migraciones históricas modificadas.

Pruebas:

| Prueba | Resultado |
| --- | --- |
| Focal sobre v207 | 66/66 |
| C5, C6 y C7 | 8/8, 10/10 y 6/6 |
| Rutas 198–207, historia, instalación limpia y matriz de migraciones | PASS |
| Frontend unitario | 103/103 |
| E2E | Chromium 3/3; WebKit 1/1 |
| Admin 207 | 38/38 |

Admin admite principal 184–207.
[Funcionalidad, pruebas y límites](customers/K3_BUSINESS_KYB.md).

## Clientes empresariales K2: estructura, representación y beneficiarios finales — 2026-11-26

Integrada en el árbol principal como migración **206**, sin cambios desde el worktree `algocredito-kyb2`. Incluye:
- relaciones societarias sin duplicar clientes y cadenas de propiedad;
- poderes con revisión independiente;
- cálculo exacto de beneficiarios finales (Reglamento 408-17 arts. 4 y 38) con determinaciones versionadas;
- tres pestañas en Cliente 360°.

El bloqueo financiero de K1 sigue. Desde K3, una participación sin identificar que podría alcanzar el 20 % bloquea
la aprobación. [Modelo, permisos y pruebas](customers/K2_BUSINESS_STRUCTURE.md).

## Compliance C7 · Programa y gobierno — 2026-11-26

Esquema canónico 204. Programa anual, obligaciones verificadas por perfil C1,
calendario, capacitación, efectividad de controles, hallazgos y remediación.
Informe de gestión e índice de evidencias con alcance C7. Admin004 probado
contra 204. Verify 135 y migraciones históricas conservados.
[Alcance, permisos, pruebas y límites](compliance/COMPLIANCE_C7_PROGRAM.md).

## Compliance C6 · Reportes regulatorios — 2026-11-26

Esquema canónico 203. K1 (201) y C5 (202) consolidados antes de añadir C6.
Preparación interna ROS/RTE, doble control, plazos, historial, custodia de
huellas y constancias externas registradas manualmente. Admin004 probado
con 203. Sin formato oficial de carga acreditado.
[Contrato, fuentes, pruebas y límites](compliance/COMPLIANCE_C6_REGULATORY_REPORTING.md).

## Clientes empresariales K1: empresa y expediente societario — 2026-11-26

**Integrado desde el worktree aislado `algocredito-kyb` antes de C6.** Incluye:
- migración 201 `business_clients`, inmutable desde su integración en los baselines v202/v203: `party_type`, razón social y nombre comercial;
- RNC válido y sin duplicar;
- naturaleza inmutable;
- perfil societario versionado con aprobación de otra persona;
- documentos con huella;
- bloqueo en la base de préstamos, cuentas y afiliaciones para empresas.

Personas existentes intactas: huella antes y después, todas `PERSON`. Pruebas: PostgreSQL focal 20/20, frontend
2005/2005 y backend unitario sin fallos propios.

La secuencia 200 → 201 → 202 pasó las verificaciones de migración y el focal de C5 sobre la 201 definitiva.
[Alcance, pruebas, integración pendiente y K2](customers/K1_BUSINESS_CLIENTS.md).

## Compliance C5 · Alertas e investigaciones — 2026-11-25

Implementado sobre el esquema 202, reservado después de K1 (201). Bandeja de
Screening y AML con expedientes, responsables, fuentes, evidencias y cronología.
La disposición exige política C1 aprobada y decisión independiente. La
secuencia 200 → 201 → 202 se consolidó y probó antes de C6.
[Permisos, política, pruebas y pendientes](compliance/COMPLIANCE_INVESTIGATIONS.md).

## Compliance C4 · Monitoreo transaccional — 2026-11-25

Esquema 200 con vista de lectura de operaciones, reglas versionadas, simulación,
ejecuciones periódicas y retrospectivas, revisión independiente e historial
confidencial. Las instalaciones nacen sin reglas. Admin004 admite 184–200 y
mantiene aislada la proyección AML. K0 conserva su alcance sin migración.
[Operación, pruebas y límites](compliance/COMPLIANCE_C4_MONITORING.md).

## Compliance C3 · Screening y PEP — 2026-11-25

Esquema 199 con baseline restaurado. Cumplimiento queda como módulo principal
e incluye expedientes KYC, evidencias, consultas de listas, revisión independiente
y PEP. Admin004 admite 184–199 sin privilegios nuevos. OFAC SDN/no SDN se
verificó con sus XML públicos. ONU y UE quedan condicionadas a documentar
la reutilización y validar el acceso. Las políticas de programación y alta
gerencia nacen inactivas. [Contrato, pruebas y límites](compliance/COMPLIANCE_C3_SCREENING.md).

## Clientes empresariales K0: nombre visible unificado — 2026-11-25

**GO técnico local de K0; sin clientes empresariales.** El nombre del cliente sale de una sola pieza: SQL
(`clientNameSql`, `clientSearchTextSql`), Node (`clientDisplayName`) y Angular (pipe `clientName`). Unas 160 expresiones
en unos 50 archivos del backend y 27 del frontend dejan de componerlo a mano. Texto, API, orden, índices, snapshots de
documentos, RBAC y RLS no cambian; sin migración ni versión. Una guardia impide nuevas composiciones manuales.
Frontend 1997/1999 y backend 1196 PASS / 4 FAIL; E2E de Préstamos en Chromium y WebKit 38 PASS / 1 FAIL. Todos los fallos
son de C2/C3 en curso. Se corrigió un defecto de K0 en la búsqueda global; esa suite PostgreSQL no se volvió a ejecutar.
[Alcance, pruebas y preparación para K1](customers/K0_CLIENT_DISPLAY_NAME.md).

## Clientes empresariales y KYB: arquitectura — 2026-11-25

Solo diseño; sin código, migraciones ni versiones. El cliente sigue siendo uno (`clients` con `party_type`).
Lo societario va en tablas nuevas, y las personas relacionadas no duplican expedientes. El beneficiario final se
calcula con el 20 % directo o indirecto, después el control y por último el mayor rango gerencial
(Reglamento 408-17 arts. 4 y 38). Para operar hace falta un representante con poder vigente.
Fases K0–K5; los firmantes en cuentas requieren autorización del Financial Core.
[Detalle](customers/BUSINESS_CLIENTS_KYB_ARCHITECTURE.md).

## Compliance C2 · Debida diligencia y riesgo — 2026-11-25

**Validación técnica local del expediente C2 de persona natural, esquema 198.** C2 amplía el KYC existente y conserva evaluaciones
inmutables ligadas a la versión KYC y a la matriz de C1 aprobada por otra
persona. La revisión programa el plazo configurado y la bandeja muestra
vencimientos, cambios y expedientes pendientes. Las instalaciones nacen sin
matriz. Admin004 conserva su esquema y admite principal184–198 sin acceder a
datos KYC ni de C2. PostgreSQL focal 28/28, E2E Chromium 6/6 y WebKit 2/2,
57 rutas de actualización y restauración verificadas. El circuito de alta
gerencia PEP y KYB/C8 siguen pendientes.
[Operación, alcance y límites](compliance/COMPLIANCE_C2_DUE_DILIGENCE.md).

## Compliance C1: fundamentos — 2026-11-25

**GO técnico local de C1 y del par WebApp/Admin con schema197.** Validado solo en bases desechables. Incluye:
- módulo `/cumplimiento`;
- perfil regulatorio versionado con evidencia y aprobación independiente;
- oficial de cumplimiento con confirmación independiente, también para el Owner;
- barrera confidencial por designación, en backend y PostgreSQL;
- políticas versionadas;
- bitácora encadenada separada de la purga operativa, con catálogo de conservación de diez años.

No cambia el KYC ni el Financial Core. Una prestamista no se presume obligada ni exenta.

Admin004 (1.5.15) con WebApp 1.5.16 admite 184–197 y rechaza 198. El puente no puede leer las tablas de C1
ni las evidencias exclusivamente C1. Instalación limpia, 56 orígenes de baseline, upgrade 196→197 y
restauración de datos C1 aprobados. PostgreSQL 1736 PASS, 0 FAIL, 10 omisiones condicionales cubiertas
en las ejecuciones separadas de Ahorros y SoD.
La autoridad para suspender de urgencia y restablecer acceso sigue pendiente, al igual que los criterios regulatorios
documentados. El dueño con DDL o el superusuario puede alterar el mecanismo de retención.
[Resultados y decisiones pendientes](compliance/COMPLIANCE_C1_FOUNDATION.md#cierre-de-validación).

## Compliance LA/FT/FP: arquitectura, fase 1 — 2026-11-25

Solo diseño, sin implementación ni cambios de código, schema o versión. Contiene:
- matriz normativa (Ley 155-17, Reglamento 408-17, GAFI, ISO 37301);
- inventario de lo que ya existe y brechas reales;
- arquitectura, modelo de datos y permisos;
- decisiones pendientes y fases C1–C8.

Brechas principales: beneficiario final y KYB, listas ONU, monitoreo, RTE y ROS, casos confidenciales
frente al Owner y retención de 10 años.
Pendiente legal: si una prestamista con fondos propios es sujeto obligado.
[Documento](compliance/COMPLIANCE_PHASE1_ARCHITECTURE.md).

## Suscripción: reactivación y cambio de plan — 2026-11-23

Validación técnica local en el checkout 1.5.15. La interfaz indica el
vencimiento de la autorización de borrar tarjetas y permite consultar el
estado. Un rechazo definitivo ya no deja la reactivación pendiente y la
lectura bajo bloqueo evita repetir un comando ya aplicado. Sin cambios de
precios, períodos, versión ni 3DS. Frontend 223/223 y verify, backend 60/60,
PostgreSQL focal 20/20 y Billing 101/101, Chromium y WebKit 20 PASS y 1 SKIP
de CSP por motor. El contrato disponible no acredita revocación anticipada.
[Hallazgos, contrato y evidencia](../backend/docs/integrations/billing-subscription-resume-2026-11-23.md).

## WebApp consolidada y Admin compatible con principal196 — 2026-11-23

**GO técnico local**. Caja, Arqueos y Bóveda conservan 195. Se integraron Pagos y
Conciliación, Cliente 360° y Evaluación Crediticia histórica 196. Plataformas
probadas juntas, con los esquemas 195→196 y Admin004. Sin cambios de versiones
comerciales, Financial Core o Billing Core.
[Validación, conflictos resueltos y límites](WEBAPP_SCHEMA196_INTEGRATION_2026-11-23.md).

## Evaluación crediticia versionada — 2026-11-23

Integrada desde `codex/evaluacion-crediticia`. El esquema local **196** agrega
historial de evaluación de solo adición con autor, fecha, motivo, anexos,
escenarios firmados e indicadores por moneda. El expediente presenta el
resultado histórico y permite preparar una versión posterior. Instalación,
compatibilidad de 56 rutas y restauración verificadas en bases desechables.
Versión comercial 1.5.14. La consolidación conserva la dependencia de Caja 195.
[Contrato, pruebas y límites](../frontend/docs/CREDIT_ASSESSMENT.md).

## Pagos y conciliación: excepciones y duplicados — 2026-11-23

**GO técnico local; no productivo.** La gestión de excepciones de conciliación ya tiene pantalla.
- **Operaciones → Conciliación:** filtros, búsqueda, paginación, detalle con el cobro, historial
  con autores, notas de investigación y decisiones con justificación.
- **Resolver** exige citar un reverso o asiento real; la revisión tiene concurrencia optimista
  (`FINDING_STALE`).
- **Posibles cobros duplicados:** señal de solo lectura.
- **Corregido:** nombre del cliente sin `clients.view`, moneda fija en RD$ y desborde móvil.
- Sin migración, schema ni versión; no mueve dinero ni asientos.
- **Pruebas:** PostgreSQL nueva 9/9 (RED 1/8), PostgreSQL completo 1702 PASS/0 FAIL/10 SKIP, backend 1188 PASS,
  frontend 1975/1975 y `verify`; E2E Chromium 3/3 y WebKit 1/1.
- Integrado desde `claude/pagos-conciliacion`, sin commit.
[Detalle y pendientes](../backend/docs/RECONCILIATION_EXCEPTIONS_2026-11-23.md).

## Caja: cierres bloqueados por arqueos activos — 2026-11-22

**GO técnico local; no productivo.** Cuadre y cierre de jornada, cuadre y cierre de custodia y cierre del día
de bóveda se rechazan (409 `CASH_AUDIT_BLOCKS_CLOSURE`, con el código del arqueo) mientras un arqueo en conteo
o declarado cubre su caja, custodia o bóveda. Abrir el día y aprobar un cuadre siguen libres.
- **Dónde:** comprobación en el servicio, disparadores en PostgreSQL contra SQL directo, y un candado por
  sucursal compartido con la creación del arqueo contra carreras.
- **Defecto previo corregido:** ningún arqueo podía cancelarse (`resolved_by` violaba el CHECK 061).
- Fuente, baseline y `EXPECTED_SCHEMA_VERSION` **195**; 195 no aplicada a la base local (sigue en 194);
  061–194 intactas. Sin cambios de saldos, asientos, diferencias ni movimientos.
- **Pruebas:** PostgreSQL nueva 9/9 (RED 1/8 sin la comprobación del servicio), Caja + Financial E2E 177/177,
  PostgreSQL completo 1702 PASS/0 FAIL/10 SKIP, backend 1188 PASS, frontend 1969/1969, compatibilidad 55 rutas
  140–195; E2E Chromium 6/6 y WebKit 2/2.
- **Aviso:** `verify:full` ejecutó también el `ng build` de producción local (sin despliegue).
[Causa, alcance, archivos y pendientes](../backend/docs/cash/AUDIT_CLOSURE_GUARD_2026-11-22.md).

## Caja: arqueos, diferencias e historial — 2026-11-19

**GO técnico local.** Se reutilizan arqueo por denominación, expedientes de sobrante/faltante con
revisión independiente y bloqueos de cierre existentes. Corregido: el detalle por ID de arqueos y
diferencias era más abierto que el listado (un cajero leía arqueos ajenos de su sucursal; ahora 404).
Historial paginado y filtrado en el servidor (arqueos, diferencias y jornadas), detalle del arqueo
por denominación y participantes; el historial de jornadas ya no descarta un filtro mientras carga.
Sin migración, schema, versión ni cambios de dinero o asientos. El cierre con un arqueo en curso,
pendiente en este corte, quedó resuelto el 2026-11-22 (entrada siguiente). PostgreSQL de Caja 137/137 (nueva 5/5, RED
sin la corrección), backend 1188 PASS, frontend 1966/1966 y verify; E2E Chromium 3/3 y WebKit 1/1.
[Detalle, decisiones y pruebas](../backend/docs/cash/AUDITS_HISTORY_2026-11-19.md).

## Autorrevisión KYC — 2026-11-19

Catálogo v1 cerrado. La bandeja y el expediente explican la falta de política
formal por procedimiento y de autoridad independiente designada. El Owner
sigue sujeto a revisión independiente incluso cuando es el único usuario
autorizado. El flujo administrativo está diseñado y su implementación de
escritura queda pendiente de esas decisiones. [Alcance, pruebas y límites](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md#autorrevisión-kyc--2026-11-19).

## Calendario compartido de fechas — 2026-11-19

Los 96 campos de fecha abren el calendario con un clic o toque en el campo (antes solo con el
icono), permiten seguir escribiendo, navegan por mes y año y resaltan rangos Desde/Hasta. Solo
frontend: valores, contratos de API, validaciones y reglas financieras sin cambios.
[Detalle](../frontend/docs/VISUAL_MODERNIZATION.md#calendario-compartido-clic-en-el-campo-escritura-y-rangos--2026-11-19).

## Escalabilidad de Roles, Usuarios y Reportes — 2026-11-19

Roles consulta miembros y candidatos paginados desde PostgreSQL. Usuarios pagina, busca y
filtra en el servidor (2.000 personas: 2,86 MB → 36 KB por página); Caja, el filtro de cobrador
y Horarios usan esa misma página. Sin cambiar el contrato anterior de `GET /users` ni las membresías
([detalle](../frontend/docs/ROLE_MEMBERSHIPS.md#listado-general-de-usuarios-paginado--2026-11-19)). Reportes
consulta clientes bajo demanda y ordena en el servidor siete reportes.
[Membresías](../frontend/docs/ROLE_MEMBERSHIPS.md#paginación-del-servidor)
· [Reportes](../frontend/docs/REPORTS_MODERNIZATION_2026-11-19.md#escalabilidad-de-consultas).

## Asistente de primeros pasos — 2026-11-19

**GO técnico local de presentación.** Registro, aprovisionamiento idempotente y guarda del servidor se conservan.
Corregido:
- «Finalizar guía» activo con pasos sin revisar (ahora lista lo pendiente);
- la guía se vaciaba al volver a la pestaña;
- un conflicto entre ventanas exigía volver a consultar a mano;
- el aviso consultaba la API en cada navegación tras finalizar.

Solo frontend. Frontend 1936/1936 y verify PASS; PostgreSQL de onboarding y registro 18/18; E2E Chromium y WebKit
3/3. [Detalle](../backend/docs/onboarding/design.md#correcciones-del-asistente--2026-11-19).

## Notificaciones y «Mis tareas» — 2026-11-19

**GO técnico local.** Se corrigieron fallos concretos sin rehacer lo que ya funcionaba:
- respuestas tardías que pintaban otra bandeja o filtro (bandeja, campana y «Mis tareas»);
- contador de acción desfasado entre la lista, el icono y otras pestañas (`actionCount` aditivo en `GET /notifications`);
- aviso de un recurso que ya no está disponible no reflejado como leído;
- avisos sin acceso que se veían como enlaces normales;
- estados vacíos idénticos en todas las bandejas;
- tarea cerrada por otra persona que seguía ofreciendo «Completar».

Sin migración, schema, permisos ni reglas financieras. Frontend 1931/1931 y verify PASS; backend 1188 PASS y build PASS;
PostgreSQL notificaciones/agenda/tareas 47/47; E2E Chromium 2/2 y WebKit 2/2, con RED previo.
[Detalle](../frontend/docs/NOTIFICATIONS_TASKS_2026-11-19.md).

## Integración de Dashboard y Reportes — 2026-11-19

**GO técnico integrado local.** Ambos trabajos conviven en el árbol actual.
El visor bloquea exportaciones cuando falla la consulta de los filtros aplicados.
[Validación y alcance](../frontend/docs/REPORTS_MODERNIZATION_2026-11-19.md#integración-con-dashboard).

## Visor de reportes — 2026-11-19

**GO técnico local de presentación.** El visor de los 33 reportes reconoce `integer` y `date` (antes
cantidades a la izquierda y fechas ISO), cancela consultas superadas, exporta con los filtros
aplicados (no con los del panel sin aplicar), atiende el cambio de reporte en la misma pantalla y
oculta el selector de estado que el servidor no llena. Fichas de filtros, validación de fechas,
tamaño de página, enlaces a préstamo/cliente según permiso y filtros recordados solo en memoria (R-03).
Solo frontend: sin API, cálculos, permisos, schema ni versión. Unitarias 1916/1916, verify PASS,
E2E Chromium/WebKit 2/2. Después, con autorización del propietario, la API envía el filtro de
estado real de cada reporte (rótulo y valores, 400 si no es válido); sin SQL ni cálculos.
El orden por columna se amplió después a los reportes indicados arriba.
[Detalle](../frontend/docs/REPORTS_MODERNIZATION_2026-11-19.md).

## Integración de listados y membresías de roles — 2026-11-18

**GO técnico integrado.** Cobranza respeta Tabla con desplazamiento horizontal local y Fichas como
opción explícita. Ambos trabajos están presentes en el árbol principal.
E2E integrado de evolución 7/7 Chromium y WebKit, membresías 2/2 por motor
Chromium/WebKit/Firefox, navegación y tablas 6/6. Frontend 1900/1900 y verify.
Cuentas integral 3/3 Chromium y 1/1 WebKit. PostgreSQL desechable 52 PASS
y 1 SKIP de volumen SoD. [Detalle](../frontend/docs/PRODUCT_EVOLUTION_2026-11-18.md#integración-con-membresías-de-roles--2026-11-18).

## Listados y presentación transversal — 2026-11-18

**GO técnico local de presentación.** Clientes, Préstamos, Pagos, Cobranza y Empleados
recuerdan búsqueda/filtros/página al volver de una ficha, solo en memoria de la sesión (R-03).
Barra superior sin truncar sucursal/fecha; tablas de Clientes y Cobranza compactas con
acciones fijas; indicadores de Cobranza accionables; agenda del Inicio y sección de solicitudes
de Cuentas ajustadas. Solo frontend: sin API, reglas financieras, permisos, schema ni versión.
Consolidación: Cobranza sin columnas fijas (tabla a 1440, fichas en contenedores estrechos),
filtros de Cuentas en banda propia, plan de cuentas plegado con conteo y expansión recordada,
persistencia en Cuentas/Usuarios/Auditoría. Unitarias 1896/1896, verify PASS, E2E Chromium/WebKit
6/6, UX fase 2 6/6, Cuentas integral Chromium 3/3 y WebKit 1/1. Sin commit/
build productivo/deploy. [Detalle y límites](../frontend/docs/PRODUCT_EVOLUTION_2026-11-18.md).

## Suscripción: refinamiento visual de `/suscripcion` — 2026-11-18

**GO técnico local de presentación.** Jerarquía de botones con clases globales, gestión
de la suscripción con «Cancelar» en `danger ghost`, plan vigente como estado, pestaña y
modal de tarjetas compactos. Cada tarjeta tiene un menú contextual; el menú compartido
admite `[portal]="false"` dentro de diálogos. Historial en una sola superficie. Sin
cambios de AlgoBack/3DS, polling, idempotencia, autorizaciones, Billing Core, schema ni
versión. Corregido además: cerrar el modal durante la comprobación #21 dejaba la página
en «Comprobando» hasta recargar; ahora la página repite la lectura si quedó sin resultado.
Unitarias 1889/1889 y `verify` PASS. E2E del contrato actualizado: Chromium y WebKit
móvil 19 PASS / 1 SKIP condicional. La suite legacy falla en T/V igual que HEAD limpio,
por expectativas 3DS obsoletas. Sin build productivo,
commit ni deploy. [Decisiones, archivos y evidencia](../frontend/docs/SUBSCRIPTION_UX_REFINEMENT_2026-11-18.md).

## Registro de tarjeta: finalización tardía 3DS — 2026-11-17

**GO técnico local del cliente; no certificación bancaria productiva.** `procesando`
faltaba en la allowlist y disparaba RESPONSE_INVALID, detención del polling y
falso error. Ahora conserva iframe/espera; vencimiento sin resultado queda
indeterminado y recupera por GET autorizado. Solo aprobación e ID presente en
lista completan y cierran automáticamente el modal 3DS, actualizando UI sin recarga.
RED focal 4 FAIL; frontend final 1885/1885 y verify PASS; PG Billing 101/101,
Chromium 20/20 y WebKit 20/20 con simuladores. Producto vigente conservado;
sin Billing/Financial Core, CSP/Nginx, schema, baselines, producción ni build
productivo/commit/deploy. [Evidencia, archivos y dependencia de AlgoBack](../frontend/docs/PAYMENT_METHOD_3DS_FINALIZATION_2026-11-17.md).

## 3DS: ACS y acceso a iframe externo — 2026-11-17

**GO técnico local del alcance corregido.** CSP Nginx ALGOBACK admite el origen ACS
exacto reportado solo en frame-src; frontend elimina lectura de contentDocument,
sin cambiar sandbox, polling, sesiones o aprobación. Frontend 1876/1876 y verify;
E2E con CSP canónica y ACS HTTPS separado 18/18 WebKit y 18/18 Chromium; PostgreSQL
Billing 101/101, render Nginx y contrato readiness PASS. Incluye negativo CSP del
padre, navegación real proveedor→ACS y Challenge aprobado/rechazado/cancelado/expirado.
No se consultaron servidores reales; no se certifica CSP del HTML remoto ni banco
real. Publicación futura debe incluir frontend y configuración Nginx; no se hizo
build productivo/deploy ni se alteró Billing Core, versiones, schema o baselines.
[Evidencia, responsabilidad de AlgoBack y límites](../frontend/docs/3DS_ACS_CSP_SAME_ORIGIN_2026-11-17.md).

## Alta de tarjeta: Challenge directo — 2026-11-17

Corregido `paso=challenge` en la respuesta inicial de agregar tarjeta; antes se exigía
Method o iframes legacy. Unión por etapa, apertura directa, SID/polling/confirmación
existentes; sin continuar ni aprobación prematura. Cancelación/expiración cierran el
transporte y conservan recuperación segura. Frontend 1876/1876+verify; E2E con CSP
canónica 17/17 WebKit y 17/17 Chrome, y PG Billing 101/101. Sin cambios financieros, versiones,
producción o deploy. [Evidencia y límites externos](../frontend/docs/PAYMENT_METHOD_3DS_DIRECT_CHALLENGE_2026-11-17.md).

## Alta de tarjeta: desafío 3DS pendiente — 2026-11-16

Corregida localmente la compatibilidad frontend con `desafio_pendiente/challengeUrl`
devuelto por continuar después de Method-only. URL validada con origen existente;
iframe preservado en polling, sin inferir aprobación ni repetir operaciones. RED 2,
GREEN Suscripción 197/197, frontend 1870/1870+verify, WebKit E2E 12/12 y PG Billing
101/101. Versión 1.5.8 conservada, sin Billing Core ni proveedor real/deploy. GO local
de esta corrección, sin certificar el resultado bancario externo.
[Reproducción, cambios y límites](../frontend/docs/PAYMENT_METHOD_3DS_CHALLENGE_2026-11-16.md).

## Licenciamiento Enterprise de cuentas — 2026-11-16

**GO técnico local del alcance autorizado; no productivo.** Modo de salida completado
para downgrade y vencimiento real: excepciones por finalidad/recurso/empresa en API y
servicios, con guardas financieras originales. Actividad nueva requiere Enterprise;
cuentas sin cupo comercial separadas de clientes. UI refleja FULL/EXIT/READ_ONLY y no
presenta salida como permiso para operar normalmente. Conserva afiliación independiente.
28 fallos anteriores resueltos. PG completo 1672 PASS/0 FAIL/10 SKIP; ampliado 36/36
cubre esos diez casos condicionales, integridad adicional 20/20; backend 1184 PASS/251
SKIP condicionados a PG; frontend verify y 1867/1867; E2E Chromium/WebKit/Firefox 3/3.
Versión 1.5.7/schema194 intactos, sin precios, migraciones, baselines o bases persistentes.
[Contratos, evidencias y límites](../backend/docs/accounts/ENTERPRISE_LICENSING_2026-11-16.md).

## Suscripción en pestañas e historial paginado —2026-11-16

Implementado localmente, versión1.5.6/schema194 conservados. `/suscripcion` mantiene
plan/consumo, métodos e historial en pestañas estándar accesibles; lectura diferida y
criterios conservados. Páginas de25 y total remoto correcto aunque el espejo sea parcial;
búsqueda/estado/método en PostgreSQL sobre pagos sincronizados, con límite explícito.
Sin cambios financieros, permisos, migraciones o AlgoBack. Frontend1863/1863+verify,
focal194/194, PG lectura4/4, PG Billing101, Chromium11+legacy44 y WebKit escritorio11PASS.
Emulación WebKit móvil falló en navegación lateral antes del módulo; no certificada.
[Contrato, pruebas y límites reales](../frontend/docs/SUBSCRIPTION_TABS_HISTORY_2026-11-16.md).

## Eliminar tarjeta después de cancelar renovación —2026-11-16

**GO técnico local del flujo solicitado; no productivo ni certificación remota.**
Por petición concreta del propietario, `cancelada_pendiente` permite ofrecer «Eliminar» y
emitir sesión #12 para DELETE #22 sin esperar a vencer el período pagado. Se conservan
permisos, operaciones/pagos pendientes, historia, precio y fecha de acceso. Activa sigue
bloqueada; reactivar espera a que venza la capacidad de borrado auditada. No se implementa
el protocolo v1 diseñado ni se presume que el proveedor ofrezca sus garantías adicionales.
PG focal15PASS, módulo frontend192PASS, PG Billing101PASS y Chromium10PASS sintéticos.
Producto1.5.5/schema194 intactos; sin DB persistente ni operación real de AlgoBack.
[Implementación, evidencia y límites](../backend/docs/integrations/payment-method-detachment-contract-2026-11-15.md).

## Métodos de pago: recuperación de verificación —2026-11-14

**GO técnico local de recuperación/presentación; NO-GO del objetivo completo.**
TTL de AlgoBack conserva «Verificar nuevamente», lectura fresca sin replay y descarte de
respuestas tardías; auth principal vencida vuelve al acceso existente. Precio contratado,
catálogo, acceso pagado y Billing backend intactos. La desvinculación con cancelación
programada permanece protegida: la autorización era condicional a garantías remotas que
el contrato vigente no acredita exhaustivamente. Sin migraciones/versiones/build productivo.
Frontend1851/1851+verify,backend122/122,PG Billing101/101;Chromium9,Firefox9,WebKit móvil44PASS.
[Contrato, evidencia y límite pendiente](../backend/docs/integrations/payment-method-recovery-2026-11-14.md).

## Upgrade de la base local a194 —2026-11-14

**APLICADO con autorización expresa del propietario.** Base local `algocredito` en
localhost:5432,186→194, ocho upgrades oficiales mediante `database/migrate-local.sh`
con rol migrador. Preflight/verify de cada versión y SHA-256187–194 PASS; ledger
previo hasta186 idéntico, sin huecos ni pendientes. SQL/baselines fuente intactos.
API detenido durante el cambio, privilegios oficiales runtime actualizados y lectura
de respaldo para tablas nuevas; reiniciado y `/api/health/readiness` HTTP200/ready.
Sin producción, cambios de versión, commit/push/deploy ni migraciones de Admin.

Respaldo privado previo: dump completo186 con rol backup/BYPASSRLS, SHA-256 y catálogo
pg_restore verificados, esquema/ACL, roles sin contraseñas y ledger. No se realizó
restore completo en este mantenimiento. Evidencia/recuperación (0700/0600):
`~/Library/Application Support/AlgoCredito/local-upgrade-194/20261115T015132Z/`.
Readiness usa `/api/health/readiness`; la sonda inicial a `/api/health/ready` era una
ruta inexistente, no un fallo de arranque. Las advertencias previas de compatibilidad
Admin194 siguen vigentes; esta tarea solo actualiza la base principal local.


## Transferencias entre distintos titulares y sucursales —2026-11-14

**GO técnico local del módulo; no productivo ni conjunto.** Se completa la combinación
faltante mediante el motor existente: misma institución/moneda, titulares identificados,
ambas sucursales accesibles, reservas, límites, aprobación independiente y reversos
vigentes. Guarda nueva194 retira solo titular único entre sucursales; contabilización193
idéntica. Fuente/baseline194, no aplicada a persistente;193 y anteriores intactas.
PG completo1651PASS/0FAIL/10SKIP, focal transferencias27/27, reportes runtime22/22;
backend1177PASS/249SKIP;frontend verify+1837/1837;Chromium/WebKit12/12;298 tablas
intactas en upgrade/restore;54 rutas baseline e historia/fresh/emptyPASS. Versión1.5.4
conservada. Admin no modificado y requiere certificación194 separada.
[Evidencias y omisiones](../deployment/reports/holder-branch-transfers-194-2026-11-14.md).

## Evidencias bancarias opcionales192 —2026-11-13

**GO técnico local del módulo; no GO de liberación conjunta/productiva.** Evidencias
para transferencias/cheques189, importaciones190 y conciliaciones, desde la operación
y su revisión; reutiliza archivos privados/ClamAV, visor, auditoría, permisos y UI.
Adjuntar/archivar no confirma ni cambia dinero/historia. Fuente/baseline192, sin aplicar
a persistente;191 y anteriores intactos. PostgreSQL1644PASS/0FAIL/8SKIP, focal11PASS/
1SKIP, backend1177PASS, frontend1821/1821+verify; Chromium/WebKit6/6. Upgrade191→192/
restore con297 tablas anteriores intactas;52 rutas baseline, fresh/empty/historia/
matrizPASS. Versión1.5.4 conservada; Admin requiere certificación192 separada.
[Contrato, pruebas y límites](../backend/docs/accounts/BANK_OPERATION_DOCUMENTS.md).

## Transferencias entre sucursales —2026-11-14

**GO técnico local; NO-GO productivo.** Autorización expresa del propietario sobre las guardas de transferencias (Financial Core). Una
transferencia puede ir entre cuentas de **distintas sucursales de la misma empresa**, inicialmente solo entre cuentas del **mismo titular**,
misma moneda y con todas las reglas de 2E (fondos, restricciones, límites, umbral y aprobación independiente, reserva, idempotencia,
reverso). Asiento sin cuentas puente (ACC-INV-023): débito del pasivo de depósitos en la sucursal de la cuenta de origen y crédito en la
de destino. Quien opera (y quien aprueba) debe ver ambas cuentas: la RLS de sucursal decide; una cuenta fuera de su alcance no existe para
él. Nueva migración **193** (`customer_account_branch_transfers`) que solo reemplaza dos guardas de 169 y añade la del mismo titular
entre sucursales; sin tablas ni columnas nuevas; 169–192 intactas. Fuente/baseline/`EXPECTED_SCHEMA_VERSION` **193**; **193 no aplicada a
bases persistentes; Admin no se modifica y su compatibilidad con 193 queda pendiente de certificación.** El Panel y los reportes no cuentan
la transferencia como captación ni retiro. Cierre de integración: el fallo de `bank-statement.e2e.ts` no era del producto (sin
`BANK_STATEMENT_E2E=1` el revisor carece de `accounting.view`; con su configuración pasa 3/3 y la configuración de reportes ya no lo recoge).
[Contrato, reglas y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md#12-transferencias-entre-sucursales-2026-11-14). Sin commit/push/build/deploy.

## Panel de Cuentas de ahorro —2026-11-13

**GO técnico local de presentación y lectura; NO-GO productivo.** Pestaña «Panel» dentro de `/cuentas` (permiso
`accounts.view`), independiente del inicio de la aplicación, que no cambia. `GET /accounts/dashboard` agrega todo en
PostgreSQL sobre el subledger: saldo a la fecha de corte frente a movimientos del período, depósitos (efectivo,
transferencia bancaria y cheque), retiros, captación neta, reversos aparte, transferencias internas fuera de la
captación, intereses acreditados (con devengados pendientes aparte), comisiones cobradas, cuentas activas, inactivas y
próximas, aperturas, distribución por producto y sucursal y puente exacto del saldo. Una moneda por bloque; alcance por
RLS, sucursal y cartera. Solo consulta: sin migración, schema, Financial Core ni Admin. Los conteos de estado son el
estado actual, no una reconstrucción histórica. PostgreSQL del panel 5/5 con rol runtime (incluye 40 000 movimientos),
frontend de cuentas 243/243 y E2E real. [Contrato y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md). Sin commit/push/build/deploy.

## Reintento manual de débitos fallidos191 —2026-11-13

**GO técnico local del módulo; NO-GO de liberación conjunta/productiva.**
Implementación autorizada de un único adicional por ejecuciónFAILED recuperable,
con ambos permisos, motivo, ventana/intervalo y autoridad vigente. Reutiliza runner,
cobro170, locks, SAVEPOINT, idempotencia, auditoría y REC/MOV; revalida la obligación
bajo locks, no reinicia contadores ni cambia importes/fórmulas. Fuente/baseline191;
191 no aplicada a persistente;187–190 intactas. PostgreSQL completo1643PASS/0FAIL/8SKIP,
focal31/31, backend1175PASS, frontend1816/1816 y verify, Chromium/WebKit2/2 reales, upgrade190→191 con296 tablas
anteriores idénticas/restore;51 rutas baseline y fresh/empty/historia/matrizPASS.
Producto1.5.3 sin cambiar; sin builds productivos, commit, push, empaquetado ni deploy.
**Compatibilidad Admin191 pendiente: no usar el GO local del módulo para liberar el par.**
[Contrato, evidencia, límites y actualización](../backend/docs/accounts/AUTODEBIT_MANUAL_RETRY_PROPOSAL.md#implementación-autorizada-2026-11-12-cierre2026-11-13).

## Apertura de cuentas y revisión de cumplimiento: rediseño UX —2026-11-12

**GO técnico local de presentación; NO-GO productivo.** Solicitud de apertura en tres pasos (buscador y
resultados ya no se superponen, estado vacío y «Cambiar» titular, requisitos accionables, envío con motivo) y
expediente de cumplimiento por secciones con una acción principal según el estado, bandeja en dos columnas y
historial plegado. Un usuario operativo ya no recibe instrucciones para administrar roles; solo `team.manage`
ve ese acceso. Solo frontend: sin backend, RBAC/RLS, SoD, Financial Core, schema ni versión. Unitarias 1800/1800,
`verify` PASS, E2E de apertura Chromium 6/6 y WebKit móvil 2/2. **Corrección 2026-11-12:** la revisión de cumplimiento pasó a bandeja estándar (tabla, búsqueda y paginación en servidor) con vista de detalle propia; sin «Gestionar usuarios» en ese flujo; unitarias 1809/1809, E2E Chromium 9/9 y WebKit 3/3. **Filtros y orden (2026-11-12, autorizados):** `GET /clients/compliance-reviews` admite `risk`, `branchId`, `preparedBy`, `sort` (lista permitida) y `order`, más facetas, todo en PostgreSQL y compatible con las solicitudes anteriores; «responsable» pasó a «preparado por» porque no se almacena asignación de revisor. PostgreSQL completo 1642 PASS/0 FAIL/8 omitidas (incluye 3000 expedientes), frontend 1812/1812, E2E Chromium 9/9 y WebKit 3/3. Pendiente previo ajeno: `e2e/accounts/accounts.e2e.ts`
falla en HEAD por el filtro de inactividad. Sin commit/push/build/deploy.
[Detalle, capacidades ausentes y límites](../frontend/docs/ACCOUNT_OPENING_COMPLIANCE_UX.md).

## Cierre de preparación conjunta —2026-11-11

GO técnico local para solicitar autorización de commit y release; NO-GO productivo.
Compatibilidad explícita público1.5.3/Admin1.5.2, sin aumentar versiones; Bash5 e
instalaciónPASS y par9/9. Admin de ensayo dirty conserva su bloqueo; pendientes
commits autorizados y verificación del par definitivo limpio. [Cierre](../../algocredito-admin/docs/RELEASE_CLOSURE_2026-11-11.md).


## Revisión conjunta de liberación —2026-11-11

Público ya confirmado por el propietario en090d354/version1.5.3/schema190, limpio al
inicio; Admin sigue1.5.2 con31 archivos pendientes. GO para preparación, **NO-GO para
sellar par definitivo/productivo** por versión desigual y Admin dirty. Sin cambios
funcionales. Cruce runtime61PASS/1SKIP opcional, recuperación297 tablas/secuencias,
workers/readiness200, audits backend0/0; ensayo público temporal íntegro, Admin
empaquetador rechaza dirty. [Inventario, pruebas y checklist](release/JOINT_RELEASE_READINESS_2026-11-11.md).


## Extractos bancarios y confirmación asistida —2026-11-11

**GO técnico local del módulo público; NO-GO productivo.** Autorización
expresa de persistencia y adaptación puntual189. CSV canónico de créditos con ID
bancario estable; banco/importe/moneda/referencia/fecha, correspondencias exactas,
ambiguas, utilizadas y sin correspondencia. Importar no acredita: otra persona
confirma por189; evidencia de consumo único y dinero se confirman/retroceden juntos.
RLS/sucursal, auditoría, replay, concurrencia e inmutabilidad; sin nuevos permisos
ni cambios de importes/historia. Fuente/baseline/EXPECTED_SCHEMA_VERSION **190**;
187/188/189 intactas; **190 no aplicada a bases persistentes**. Versión1.5.2 conservada.
PostgreSQL completo1634PASS/0FAIL/8SKIP, P0/Financial E2E del runner; runtime11/11
con auditoría fallida, RLS y SoD; backend1175PASS/247SKIP, frontend1790/1790+build;
E2E Chromium/WebKit6/6; baselines140–190(50 rutas), historia1/2, fresh/empty,
restore y matrizPASS. Límites: formato bancario explícito, sin autenticidad bancaria
automática, sin tolerancias ni cheques automáticos. Admin004/principal190 fue
certificado posteriormente en la tarea dedicada: [evidencia](../../algocredito-admin/docs/ADMIN_SCHEMA190_COMPATIBILITY.md).
[Implementación, evidencia y actualización](../backend/docs/accounts/BANK_STATEMENT_ASSISTANCE.md).
Sin commit, push, merge, tag, deploy ni cambios de base persistente.


## Depósitos por transferencia bancaria y cheque —2026-11-10

**GO técnico local; NO-GO productivo.** Decisiones D1–D13 aprobadas y fases 1–4 autorizadas expresamente sobre el
Financial Core. Registrar una transferencia o un cheque no acredita: queda en tránsito, fuera del saldo y del
disponible; otra persona lo confirma en el banco (sin excepción OWNER) y entonces, en una transacción, se asienta
banco receptor → pasivo de depósitos, se acredita `BANK_TRANSFER_IN` o `CHECK_DEPOSIT` y se emite el MOV. Rechazo,
cheque devuelto y vencimiento (30 días) sin efecto; un cheque devuelto se vuelve a presentar enlazado; referencias y
cheques sin duplicados. Reverso posterior con reserva y aprobación de otra persona; sin fondos, incidencia sin dinero.
Banco de la misma sucursal y moneda; una fecha bancaria ya conciliada rechaza la acreditación. Fuente, baseline y
`EXPECTED_SCHEMA_VERSION` **189**; 188 y anteriores intactos; **189 no aplicada a ninguna base persistente.** PostgreSQL de depósitos bancarios 10/10 con rol runtime (vencimiento con el superusuario desechable); upgrade 188→189 (288 tablas idénticas), historia 172→189, compatibilidad, instalación limpia y vacía, matriz y unit PASS; PostgreSQL completo 1633 PASS / 0 FAIL / 8 SKIP (las ocho requieren el superusuario desechable o el volumen opcional), P0 y Financial E2E incluidos; backend 1172/0; verify:full 1786/1786; E2E Chromium y WebKit 6/6.
[Diseño e implementación](../backend/docs/accounts/CUSTOMER_ACCOUNTS_NON_CASH_DEPOSITS_DESIGN.md#7-implementación-migración-189-2026-11-10). Sin commit.

## Reporte consolidado de movimientos —2026-11-10

**GO técnico local; NO-GO productivo.** Sobre el reporte de movimientos existente: detalle paginado en PostgreSQL
(`GET /accounts/movements/detail`) con la misma consulta que el CSV; filtros de sucursal, cuenta y moneda (resumen,
detalle y archivo) y de tipo y estado (solo detalle y archivo, para que el resumen siga cuadrando). Estado Original,
Revertido o Corrección con sus enlaces; comisiones y devoluciones con tipo propio; entregas de cierre marcadas. Archivo
con cuatro columnas nuevas al final y filtros auditados. Sin migración, permiso ni regla financiera nueva. Reporte 7/7 y
cierres 12/12 con rol runtime; PostgreSQL completo 1624 PASS / 0 FAIL / 7 SKIP (las siete requieren el superusuario desechable; las del reporte corrieron 7/7 en su arnés), P0 y Financial E2E incluidos; backend 1172/0; verify:full 1779/1779; E2E Chromium y WebKit 3/3.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#81-reporte-consolidado-detalle-paginado-y-más-filtros-2026-11-10). Sin commit.

## Comisión de mantenimiento mensual —2026-11-10

**GO técnico local; NO-GO productivo.** Cada producto puede tener una comisión mensual, exenta si el saldo al cierre del
mes llega a un monto, sin impuesto (exención declarada con respaldo); la aprueba otra persona y rige desde el primer día
de un mes. Solo el proceso automático cobra, una vez por cuenta y mes cerrado: si no hay disponible (sin bajar del
mínimo) no se cobra y queda anotado, nunca deuda. Asiento pasivo → ingreso por comisiones, MOV propio, devolución con
aprobación ajena. Autorización expresa sobre el Financial Core. Fuente, baseline y `EXPECTED_SCHEMA_VERSION` **188**;
187 y anteriores intactos; **188 no aplicada a ninguna base persistente.** PostgreSQL de comisiones 5/5 con rol runtime;
upgrade 187→188 (284 tablas idénticas); historia 153→188, baselines 140–188, instalación limpia y vacía, matriz y backup/restore PASS; PostgreSQL completo 1623 PASS / 0 FAIL / 6 SKIP (las seis requieren el superusuario desechable; las dos de comisiones corrieron en su arnés), P0 y Financial E2E incluidos; backend 1172/0; verify:full 1776/1776; E2E Chromium y WebKit 3/3.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#10-comisión-de-mantenimiento-mensual-2026-11-10-migración-188). Sin commit.

## Cierre de cuentas con saldo en un paso —2026-11-10

**GO técnico local; NO-GO productivo.** Liquida intereses hasta ayer, entrega todo el saldo (efectivo o transferencia a
otra cuenta del titular) y cierra en una transacción; con doble control, la solicitud de siempre la aprueba otra persona
y el cierre se completa después. Corrige que una cuenta con saldo mínimo no pudiera cerrarse nunca. Fuente y baseline
**187** en ese corte (desde comisiones, 188) (`customer_account_closings`, autorización expresa sobre la guarda del mínimo);
principal 186 y anteriores intactos. **187 no aplicada a ninguna base persistente.** Cierre PostgreSQL 12/12 con rol
runtime; upgrade 186→187 (284 tablas idénticas), historia 153→187, baselines, instalación limpia, matriz y
backup/restore PASS; completo 1620 PASS / 0 FAIL / 4 SKIP (las cuatro que requieren el superusuario desechable), P0 y Financial E2E incluidos; backend 1172/0; verify:full 1767/1767; E2E Chromium y WebKit 3/3.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#9-cierre-con-saldo-en-un-paso-2026-11-10-migración-187). Sin commit.

## Reporte de movimientos de cuentas —2026-11-10

**GO técnico local; NO-GO productivo.** Pestaña «Movimientos» en `/cuentas`: por período (hasta 366 días) y producto,
saldo inicial y final, entradas, salidas y neto por moneda, y totales por tipo de movimiento; CSV con cada movimiento
(tope 10 000, auditado, titular solo con `clients.view`). Decisión del propietario: un reverso cuenta como corrección en
su fecha, sin cambiar el período del original. Solo lectura, sin migración, Financial Core, Billing ni Admin. Corregido
de paso: en el listado, una respuesta tardía de un filtro anterior podía pisar la del nuevo. PostgreSQL del reporte 5/5
con rol runtime; completo 1608/0 (4 omitidas que requieren el superusuario desechable);
backend 1172/0; verify:full 1761/1761; E2E Chromium y WebKit 3/3.
[Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#8-reporte-de-movimientos-por-período-2026-11-10). Sin commit.

## Versión nueva de producto de cuentas —2026-11-10

**GO técnico local; NO-GO productivo.** La pantalla de productos publica versiones nuevas desde la vigente (todas sus
condiciones, motivo obligatorio, historial con autor, sin publicar si nada cambia). El formulario añade saldo mínimo,
monto mínimo de apertura, doble control y topes de retiro, que el API ya aceptaba y la pantalla dejaba vacíos.
`expectedVersion` opcional: si otra persona publicó antes, 409 `ACCOUNT_PRODUCT_VERSION_STALE` sin escribir. Cuentas
abiertas y solicitudes pendientes conservan su versión. Sin migración, schema, Financial Core, Billing ni Admin.
PostgreSQL de versiones 7/7 con rol runtime (RED 4 sin la comprobación); completo 1605/0 (2 omitidas);
backend 1172/0;
verify:full 1755/1755; E2E Chromium y WebKit 3/3. [Detalle](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#7-versión-nueva-de-producto-2026-11-10). Sin commit.

## Inactividad de cuentas de ahorro —2026-11-09

**GO técnico local; NO-GO productivo.** Decisión del propietario: marcar y avisar, sin bloquear. Una cuenta ACTIVE
cuyo producto tiene días de inactividad se marca «Próxima a inactividad» los 30 días previos e «Inactiva» al
cumplirse, contando solo operaciones del titular (no intereses, débitos automáticos ni correcciones); sale sola con
su próxima operación. Calculada al leer (`account-dormancy.ts`), sin migración ni schema. Filtro compartido por
listado, totales y CSV; marca en la fila y aviso en la ficha; campo en el producto nuevo. Alertas operativas al
personal con alcance de Cuentas, revalidadas al entregar y protegidas por la retención. Sin cambios de saldos,
intereses, capacidades, Financial Core, Billing ni Admin. PostgreSQL inactividad 7/7 y reporte 10/10 con rol runtime;
completo 1598/0 (2 omitidas que requieren el superusuario desechable); backend 1172/0; verify:full 1750/1750; E2E
Chromium y WebKit 3/3 (1440, 768, 390). Productos existentes: con una versión nueva (entrada 2026-11-10).
[Regla, avisos, pruebas y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#6-inactividad-de-cuentas-decisión-del-propietario-2026-11-09). Sin commit.

## Cuentas de ahorro: estado vigente y reporte de saldos —2026-11-09

**GO técnico local; NO-GO productivo.** Inventario de todas las capacidades de Cuentas: completas las fases 160–186;
faltaba un reporte de la cartera de cuentas. Nuevo `GET /accounts/summary` (totales por moneda, saldo contable y
retenido de las funciones canónicas) y `GET /accounts/export` (CSV completo, `reports.export`, titular solo con
`clients.view`, auditado, tope 5 000 con 422), con la misma condición que el listado; tarjetas de totales y botón en
`/cuentas`. La ficha explica cómo dejar en 0.00 una cuenta con saldo antes de cerrarla. Solo lectura y presentación:
sin migración, schema, versión, Financial Core, Billing ni Admin. Pendientes de decisión: comisiones, inactividad
(`dormancy_days` sin efecto), cierre con saldo en un paso, transferencias entre sucursales, retenciones fiscales,
depósitos no en efectivo y gestión manual de débitos. PostgreSQL con rol runtime 10/10; completo 1598/0 (1 omitida
opcional); backend 1172/0; verify:full 1747/1747; E2E Chromium/WebKit 2/2 cada uno.
[Clasificación, propuestas y evidencia](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md). Sin commit.

## Seguimiento de funciones y etiquetas de Roles —2026-11-09

**GO técnico local del ajuste.** Los selectores muestran las cuatro funciones canónicas;
Caja deshabilitada o falta de autorización explican el bloqueo, sin ocultar las opciones.
Listado y ficha conservan la función real; no la convierten a General. Principal/estados
reutilizan StatusBadgeComponent con contraste/altura uniformes, sin cambios de membresía.
RED unitario2 fallos y navegador6 → GREEN6/6 en Chromium/WebKit/Firefox; regresiones de
diseño12/12 y membresías3/3; verify:full1725/1725 y build PASS. Cuatro nombramientos reales
con auditoría, roles intactos y cero jornadas/asignaciones de Caja en PostgreSQL desechable.
Sin backend, reglas, permisos, schema, versión, datos persistentes o Admin; sin commit/deploy.
[Informe, evidencia y límites](../frontend/docs/ROLES_UX_REDESIGN.md#seguimiento-funciones-de-caja-y-etiqueta-principal-2026-11-09).


## Roles y función operativa —2026-11-09

**GO técnico local del alcance probado.** Fichas/Tabla/Lista con jerarquía y métricas
alineadas, contador abre miembros; detalle con pestañas accesibles y selector contextual.
Usuarios permite cambiar función operativa desde su etiqueta o menú sin editar roles,
identidad ni sucursal; funciona sin Caja y conserva las restricciones de acceso existentes.
Nuevo rol ofrece un perfil inicial revisable «Oficial de negocios» (no rol de sistema ni
asignación automática). Creación/nombramiento usan los servicios y permisos actuales.
RED3 fallos esperados por contador ausente → GREEN12/12 en Chromium/WebKit/Firefox,
cinco anchos320–1440, dos temas y zoom CSS200%. Regresiones membresías3/3 y editor18/18;
PostgreSQL/runtime29/29; frontend verify:full1720/1720 y build final PASS.
Sin modificaciones nuevas de backend, API, autorizaciones, Financial Core, versión,
schema, migraciones, bases persistentes o Admin. Se preserva todo el trabajo previo.
Aviso de tamaño CSS Roles13.18kB/12kB documentado; Windows/Edge y lector real no certificados.
[Informe, recorrido, capturas antes/después, comandos y límites](../frontend/docs/ROLES_UX_REDESIGN.md).
Sin commit, push ni deploy.


## Membresías bidireccionales de roles —2026-11-08

**GO técnico local.** Roles tiene detalle Usuarios/Permisos y la ficha de Usuarios permite
agregar/retirar adicionales con el mismo componente. Deltas individuales transaccionales,
conteos canónicos, auditoría e invalidación tenant de sesiones; conserva principal, OWNER,
identidades técnicas, aislamiento y permisos existentes. Sin snapshots de adicionales al editar otros datos.
RED3 fallos por detalle inexistente → GREEN3/3 Chromium/WebKit/Firefox; frontend verify:full
**1711/1711** y build; backend1172 PASS/0 FAIL/237 SKIP (modalidad sin PostgreSQL), build PASS;
PostgreSQL/runtime real **29/29**, con concurrencia, IDOR, RLS, rollback de auditoría y sesiones aisladas.
Sin cambios financieros, versión, schema, baselines, bases persistentes o Admin; sin commit/push/deploy.
[Implementación, contrato, capturas, resultados y límites](../frontend/docs/ROLE_MEMBERSHIPS.md).

## Remediación UX fase 2 — UX-03/05 —2026-11-08

**GO técnico local del alcance.** Cabecera distribuida según ancho real del área de trabajo;
rótulos/valores contenidos y texto completo accesible. Directiva compartida habilita foco y
flechas solo en tablas con scroll horizontal; al desaparecer el desborde, Tab omite la región.
RED6 fallos esperados → GREEN6/6 Chromium/WebKit/Firefox; ocho anchos320–1440, dos temas y zoom CSS200%.
Verify:full **1703/1703** y build PASS; cinco unitarias nuevas, UX-01/02 **9/9** y44 regresiones
préstamos/cartera/metas/recibos PASS. Sin cambios financieros, API, permisos, versión, schema o bases persistentes.
UX-04 sigue pendiente. [Evidencia, límites y comandos](UX_UI_TRANSVERSAL_AUDIT_2026-11-08.md#cierre-de-remediación-fase-2--ux-03-y-ux-05).
Sin commit, push ni deploy; se preservan todos los cambios previos.

## Remediación UX P1 — UX-01/02 —2026-11-08

**GO técnico local de esta fase.** Diálogo de empleado reutiliza AccessibleDialogDirective: foco, Tab/Shift+Tab,
Escape con descarte autorizado, cierre bloqueado al guardar y foco de origen restaurado, también en WebKit.
Búsqueda de Auditoría y destinatario de Notificaciones tienen etiquetas asociadas persistentes.
RED9/9 fallos esperados → GREEN9/9 en Chromium/WebKit/Firefox. Verify:full **1698/1698** y build;
44 casos de regresión de préstamos/cartera/metas/recibos cubiertos en Chromium/WebKit mediante tandas aisladas,
con CSP de producción para recibos. Sin cambios de reglas, permisos, API, backend, schema, versión ni bases persistentes.
UX-03/04/05 pendientes. [Evidencia, límites y comandos](UX_UI_TRANSVERSAL_AUDIT_2026-11-08.md#cierre-de-remediación-p1--ux-01-y-ux-02). Sin commit.

## Auditoría transversal UX/UI, fase 1 —2026-11-08

**Solo auditoría; remediación pendiente.** Cinco hallazgos confirmados: foco/Escape de alta de empleado,
nombres accesibles de dos filtros, rótulos del contexto superpuestos, selector de destinatario vacío y
scroll de tablas no enfocable en WebKit. No se implementan cambios de producto. Chromium/Firefox420 observaciones
cada uno; WebKit301 y FAIL por timeout de captura; enfocados tres motores3/3 y frontend verify PASS.
Sin certificación UX integral, sin cambios financieros, permisos, schema, versión ni bases persistentes.
[Hallazgos, evidencias, exclusiones y plan por fases](UX_UI_TRANSVERSAL_AUDIT_2026-11-08.md). Sin commit.

## Auditoría del conteo de pruebas frontend —2026-11-08

**GO técnico local de la suite actual.** HEAD reproducido1676/1676; árbol actual1694/1694, cero skipped.
209 specs versionados siguen descubiertos, más uno nuevo; +18 casos netos.1693 es el log anterior de cartera,
antes del caso del anexo pendiente.1683 no está acreditado como total final: aparece en progreso parcial.
Restituidas dos aserciones explícitas en tests del expediente, sin cambiar producto ni aumentar el conteo.
Verify:full final1694/1694 y build. [Inventario, diferencias y límites](FRONTEND_TEST_COUNT_AUDIT.md). Sin commit.

## Gestión de cartera — selección progresiva —2026-11-08

**GO técnico local de UX/UI; no es GO productivo.** Búsqueda/sucursal visibles y seis grupos expandibles con los 32
criterios originales, casillas, contadores y limpieza. Conserva vistas, exportación, destinos y cuatro etapas; confirma
alcance, responsable y vigencia antes de asignar. Selección conservada al paginar y retirada al consultar otros criterios;
no asigna resultados desactualizados. Sin backend, reglas, permisos, schema ni versión.
Frontend verify:full **1693/1693** y build; Chromium/WebKit **4/4**, regresión backend/PostgreSQL afectada **8/8**;
80 combinaciones visuales de etapas, anchos320–1440 y temas. Todo en PostgreSQL desechable. Sin commit.
[Análisis, flujo, capturas y límites](../frontend/docs/PORTFOLIO_MANAGEMENT_UX.md).

## Supervisión de funciones C-07, fase 3 —2026-11-09

**GO técnico local; NO-GO productivo.** Informe de solo observación en Auditoría → Supervisión de funciones
(`/auditoria/segregacion`): para C-07a–f, h e i dice quién hizo cada paso y si fue la misma persona, sin bloquear ni
cambiar datos ni políticas. Distingue misma persona (permitida, para revisar), funciones separadas y sin evidencia
suficiente; C-07g queda fuera (un solo paso). Fuentes: columnas de actor del propio flujo, no la bitácora. `audit.view`,
acceso a todas las sucursales y sin límite de cartera, más el permiso de cada dominio; filtros, búsqueda, paginación y
CSV en el servidor; detalle accesible. Sin migración, permiso, índice, contrato existente, Financial Core ni versión.
PostgreSQL de la supervisión 9/9 con rol runtime y operaciones reales; completo 1588/0 (1 omitida opcional); backend
1172/0; verify:full 1744/1744; E2E Chromium/WebKit/Firefox 9/9. F1 y F2 intactos. 200 000 cobros: p95 163 ms.
[Cobertura, límites y evidencia](SOD_C07_AUDIT.md#fase-3-supervisión-de-funciones-solo-observación-2026-11-09). Sin commit.

## Segregación de funciones C-07 —2026-11-09

**GO técnico local de las correcciones; NO-GO productivo.** F1: registrar un gasto «ya pagado por banco» exigía solo
preparar (`accounting.journal.create`) y saltaba el permiso de pago (`journal.post`) que exigen el pago por banco y por
Caja. F2, con autorización expresa sobre Caja protegida: nadie ajusta formalmente la gaveta de la que responde, salvo el
propietario. Los demás conflictos son decisiones de negocio, con una propuesta de política SoD configurable por fases.
Sin cálculos, asientos, saldos, migraciones ni versión. PostgreSQL completo 1578/1578 con P0 y Financial E2E; C-07 8/8
y F2 5/5 con rol runtime (RED antes de cada corrección); backend 1172/0; verify:full 1727/1727.
[Matriz, evidencia y fases](SOD_C07_AUDIT.md). Sin commit.

## Selector por fila y editor de roles —2026-11-08

**GO técnico local; no es GO productivo.** El estilo de «Asignado a» de Clientes es ahora la clase compartida
`row-select`, aplicada también a Horarios de acceso; los selectores de formularios no cambian. El editor de roles dejaba
el último grupo («Empleados y nómina») y sus permisos bajo el pie: ahora usa el patrón `form-modal`/`panel-body`. Solo
presentación. Chromium/WebKit/Firefox 6/6, revisión visual 4/4, verify:full 1703/1703.
[Detalle](../frontend/docs/VISUAL_MODERNIZATION.md#selector-por-fila-y-editor-de-roles-2026-11-08). Sin commit.

## Expediente del préstamo reorganizado —2026-11-07

**GO técnico local de presentación; no es GO productivo.** Cabecera con identidad y estado una vez, siguiente paso sin
botones repetidos, una sola franja de cifras (lo pactado si aún no se desembolsa) y pestañas Resumen, Pagos, Cronograma,
Documentos, Actividad y Administración, con `?vista=`. El traslado de sucursal pasa a un diálogo. Solo frontend: sin
cálculos, estados, permisos, transiciones, desembolsos, backend, schema ni versión. Alto a 360 px 11 198→1 687 px.
Cierre de calidad (2026-11-08): un anexo elegido y no enviado se ve, se puede quitar y salir de la ficha pide
confirmación; las dos cifras de saldo coinciden con cobros reales (5/5): la diferencia de las capturas venía de la
semilla E2E, ya corregida. Frontend verify:full 1694/1694; expediente Chromium/WebKit/Firefox 8/8; Préstamos 40/40 por
motor; Cuentas Chromium 3/3 y WebKit 1/1. [Decisiones, comparación y riesgos](../frontend/docs/LOAN_FILE_REDESIGN.md). Sin commit.

## Modal Nueva meta —2026-11-07

**GO técnico local; no es GO productivo.** El guardado llamaba al cierre manual antes de liberar `saving`, y el guardia lo impedía.
Crear/editar cierran tras el éxito real; errores conservan campos; un refresco pendiente ya no pierde la actualización. Confirmación con
acceso al detalle, doble envío bloqueado y foco restituido también en WebKit. Sin cálculos, reglas, backend, persistencia, schema ni versión.
Frontend verify:full 1686/1686 y build; E2E reales Chromium4/4 y WebKit4/4 sobre PostgreSQL desechable. Otros seis cierres de creación
inspeccionados sin esta misma causa. [Causa, alcance y evidencia](../frontend/docs/COLLECTION_GOAL_MODAL.md). Sin commit.


Seguimiento visual: Objetivo agrupa miles con el control compartido existente, manteniendo el número enviado. Fechas y acciones se
separan y ajustan al ancho de tarjeta; no desbordan con títulos largos. E2E verifica los cinco anchos320–1440px y ambos temas.

## Tarjetas, cobro, expediente y clientes —2026-11-07

**GO técnico local; no es GO productivo.** Revisión de las cinco capturas del propietario, solo presentación. Causa principal: el cuerpo con scroll de los diálogos largos encogía sus filas, y los resultados de búsqueda del cobro
quedaban en 12px sin poder elegirse; ahora sus filas miden su contenido. Tarjetas con estado largo, fila de favoritos montada, «Liquidado» en un préstamo sin desembolsar y selector por fila corregidos.
Revisión estricta a 360/768/1280/1440: Chromium, WebKit y Firefox 4/4; matriz 450 visitas × 3 motores sin incidencias; frontend 1686/1686. [Causas, evidencia y límites](../frontend/docs/VISUAL_MODERNIZATION.md#revisión-de-tarjetas-cobro-expediente-y-clientes-2026-11-07). Sin commit.

## Visor de recibos —2026-11-07

**GO técnico local; no es GO productivo.** Tras confirmar un cobro, el visor mostraba «This content is blocked»: cargaba el recibo como `blob:` y la CSP de producción (`frame-src 'self'`) lo bloqueaba.
Ahora va en `srcdoc` con sandbox vacío, más estricto que antes, sin tocar la política ni cobros, recibos, numeración o PDF. Préstamos y recibo con la CSP de producción: Chromium 40/40, WebKit 40/40;
frontend 1677/1677. Edge en Windows NOT RUN. [Causa, evidencia y riesgos](../frontend/docs/RECEIPT_VIEWER.md). Sin commit.

## Caja, cartera y sucursales —2026-11-06

**GO técnico local; no es GO productivo.** `CASHIER` atiende cualquier cartera de su sucursal; `COLLECTOR` y gestores, solo la suya; un cliente trasladado no deja solicitudes sin dueño.
Corregido C-13: `VIEWER` creaba solicitudes de excepción de límite. **D-6, con autorización expresa sobre Caja protegida:** el efectivo entra y sale de una caja solo por quien responde por ella (cobro, movimiento, devolución, desembolso), también frente a `OWNER`
y revisores; siguen las correcciones con su permiso. Sin migración ni cambios de importes o asientos. Recertificado: PostgreSQL 1530/1530 con P0 y Financial E2E, backend 1171/0/234, frontend 1674/1674, navegador Chromium y WebKit. Cinco decisiones pendientes.
[Matriz, decisiones y límites](CASH_PORTFOLIO_BRANCH_AUDIT.md). Sin commit.

## Privacidad de borradores y navegador (R-03) —2026-11-06

**GO técnico local; no es GO productivo.** Borradores, recientes/favoritos y contexto personal de
apertura quedan solo en memoria de la pestaña, ligados a usuario/empresa/sesión. Se conserva
recuperación al reabrir en la misma pestaña; recargar descarta el trabajo.

El NO-GO anterior venía de un defecto de sincronización del nonce DPoP en el navegador, no de una
exposición: se perdía al cambiar de empresa y provocaba una cadena de renovaciones entre pestañas
hasta el 429. Corregido solo en el frontend, sin cambios de backend, contratos, límites, MFA,
schema, versión, Billing ni Admin. También se corrigió un defecto real de privacidad: otra
identidad que entraba en otra pestaña no invalidaba el formulario abierto de la anterior.

Frontend verify:full 1657/1657 y build; recorridos de sesión Chromium 9/9 y WebKit 9/9, con tres
repeticiones estables; Préstamos 39/39 por motor, Cuentas Chromium 3/3, Passkeys 4/4. PostgreSQL,
P0 y Financial E2E no se repiten por no cambiar backend. Safari/Edge/Chrome instalados y Windows
sin ejecutar. [Causa, evidencia y riesgos](../frontend/docs/BROWSER_DATA_PRIVACY.md#cierre-de-sesión-pestañas-y-empresas-2026-11-06). Sin commit.

## Autorización contable (R-02) —2026-11-06

**C-12 corregido (2026-11-06):** un usuario limitado ve el período y su estado, pero no quién cerró ni por qué: ni en la lista, ni en la bitácora, ni en los asientos del cierre anual y sus exportaciones, dos vías
que halló un barrido de las rutas GET. Sin cambios de cierres, asientos ni datos guardados. También se corrigieron los filtros de la bitácora, que rechazaban entidades con guion y acciones con dígitos, y la limpieza de las suites con rol real, ahora como dueño: 39/39. PostgreSQL 1540/1540 con P0 y Financial E2E, frontend 1676/1676, navegador Chromium y WebKit 5/5. GO técnico local; no autoriza producción. [Detalle](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md#c-12-información-de-cierres-contables-2026-11-06).

**C-11 corregido (2026-11-06):** `preflight`, `transitions` y `health` exigen acceso a todas las sucursales, y la conciliación de caja se limita al alcance del usuario. Sin cambios de
cálculos ni migración. PostgreSQL 1516/1516 con P0 y Financial E2E, frontend 1661/1661, navegador Chromium y WebKit 2/2. También se corrigió un defecto ajeno: un rol sin `dashboard.view` colgaba la pestaña por un bucle de
redirección en `/inicio`; ahora entra a su primer módulo o a `/perfil`. [Detalle](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md#c-11-información-contable-entre-sucursales-2026-11-06).

**GO técnico local; no es GO productivo.** Contabilidad sigue siendo institucional: la cartera no la limita. Corregidos seis defectos:
metadata de auditoría y nombre del cliente en asientos sin su permiso, conciliación de cartera sin alcance de sucursal, descarga fiscal con
solo consulta, corrida de conciliación con solo consulta y, autorizado por el propietario, cierre y reapertura de período por usuario de una sucursal.
Sin migración, reglas económicas ni asientos; versión y esquema intactos.
PostgreSQL 1514/0/0 con P0 y Financial E2E; backend 1171/0/232; frontend 1633/1633. [Matriz, evidencia y riesgos](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md). Sin commit.

## Hardening de seguridad —2026-11-05

**GO técnico local; no es GO productivo.** Sin P0 demostrado. Corregidos dos P1: rutas de cliente (cumplimiento,
afiliaciones, cuentas, ciclo de vida, traslado, cola de revisión) ignoraban la cartera asignada. También límite de
contraseñas por cuenta y dos errores 500. Sin migración, reglas económicas, Billing ni Admin; versión y esquema intactos.
Con autorización del propietario, la cartera también limita en Cuentas las lecturas (34 rutas y dos listados), las escrituras
(37 rutas), la apertura y cinco bandejas. En una escritura manda la cuenta de la que sale el dinero. Se decide en la ruta y
ningún cálculo cambia. PostgreSQL 1502/0/0 con P0 y Financial E2E; backend 1171/0/231; barrido 1101 peticiones. R-03 con GO técnico local (ver su sección). [Matriz, límites y reproducción](SECURITY_HARDENING_AUDIT_2026_11.md). Sin commit.

## Selectores y calendarios propios del frontend público —2026-11-05

**GO técnico local; NO-GO para certificar Windows y WCAG.** Los menús que pintaba el sistema operativo
se sustituyen por paneles de la aplicación en los select simples y `input type=date`, con una sola pieza
compartida (`shared/ui/popup`) y sin reescribir plantillas: el control nativo sigue siendo la fuente de
verdad de valor, `ngModel`, validación y eventos. Angular CDK22.2.2 es dependencia nueva, en un chunk
diferido (inicial446.69kB); si no carga, se usa el menú nativo. Sin cambios de versión, backend, API,
permisos, SQL, Admin ni reglas de negocio. Quedan nativos `select[multiple]`, `time` y `datetime-local`.
Verify:full1616/1616, build y audit de producción0. Recorrido real41 rutas×3 anchos con94 selectores y
17 calendarios abiertos, teclado, modal, táctil y tema oscuro: Chromium, WebKit y Firefox4/4. Matriz450
visitas×3 motores,0 incidencias. Regresión E2E de flujos críticos PASS (detalle en TESTING).
**NOT RUN:** Windows, Safari/Edge/Chrome instalados, dispositivos físicos y lectores de pantalla reales.
[Informe, cobertura y pendientes](../frontend/docs/VISUAL_MODERNIZATION.md). Sin persistente/producción/commit.

## Controles y responsive del frontend público —2026-11-05

**GO técnico local de cambios compartidos; cobertura integral multi-OS pendiente.**
Inventario automático186 plantillas/129 hojas previas/52 rutas/2266 controles. Nuevo
mixin controls amplía la base existente a formularios fuera de grids; reserva palabras
completas en acciones, mantiene tablas con scroll contenido y campos nativos accesibles.
Corrige desbordamientos320px en Auditoría/Plantillas, nombres accesibles de asignación
por cliente y3 main anidados. Menú de fila con foco después del render, flechas/Home/End,
Escape y devolución de foco; mismos eventos/acciones/permisos. Sin dependencias nuevas,
versión1.5.1 y principal186/Admin004 intactos. No se modifica Admin, backend runtime,
contratos API, seguridad, navegación funcional, SQL, historia o semántica financiera.
Trabajo previo de PDF/pruebas backend/docs preservado. Sin persistente/producción/commit.

Verify:full1600/1600 PASS, tipos/arquitectura632 TS/build PASS (avisos existentes);
matriz real45 vistas×5 anchos×2 temas×3 navegadores=1350 combinaciones sin incidencias
registradas. Chromium/Firefox/WebKit, formularios y cambios sin guardar; galería de
estrés60 combinaciones reproduce texto vertical antiguo y prueba corrección/scroll.
Apertura existente Chromium6/6,WebKit2/2 PASS. Sin P0/Financial E2E globales por alcance
exclusivamente visual. NO declarar auditoría integral finalizada: Windows Chrome/Edge,
dispositivos/lectores reales y estados/modalidades/fichas pendientes se enumeran en el
[informe visual](../frontend/docs/VISUAL_MODERNIZATION.md), con capturas y repetición.

## PDF de contratos: diseño3 —2026-11-04

**GO técnico local.** Corrige texto encimado («destinado a:») y firmas tomadas por sección en la plantilla por
defecto. Los contratos nuevos usan `pdfLayoutVersion:3`; los emitidos conservan su diseño y huella: para ver el
cambio en un préstamo hay que generar otra versión. Sin SQL ni cambios de importes.
PostgreSQL completo1481/0/0, backend1167 PASS/228 SKIP, build y arquitectura PASS; frontend sin cambios.
`{{frequency}}` se imprime en español (SEMANAL/QUINCENAL/MENSUAL) solo en contratos nuevos; el emitido conserva su texto
y `loan.frequency` el valor interno. [Decisión](DECISIONS.md), [pruebas](TESTING.md).

## Notificaciones y comunicaciones a clientes —2026-11-03

**GO técnico local; NO-GO productivo.** Fuente, baseline y `EXPECTED_SCHEMA_VERSION` **186**
(`client_communications`); principal185, Admin004 y anteriores intactos; producto1.5.0.
**Base local persistente en186 (2026-11-04, autorización expresa):** preflight/verify/checksum PASS, cero pendientes;
respaldo privado restaurado con282 tablas idénticas y, tras migrar, solo cambian el ledger y las3 tablas nuevas (vacías).
Admin acepta principal184–186 (hallazgo de orden resuelto; su copia de `smtp-client.ts` se sincronizó) con64/64 sobre186.
API y Admin reiniciados, salud200. Respaldo en Library/Application Support/AlgoCredito/local-upgrade-186. Sin producción ni Billing/AlgoBack.

Configuración → Notificaciones y comunicaciones (`/configuracion/comunicaciones`): servicio de
correo (mudado desde Empresa, con proveedores, prueba de conexión y de envío), avisos, plantillas e
historial. Eventos: pago/abono con PDF, anulación, débito automático realizado y agotado, depósito,
retiro, transferencia, cuenta activada y recordatorio. Sin correo: `NO_RECIPIENT`, la operación sigue
y el operador ve el aviso; agregar correo no reenvía. Sustituye la cola provisional del comprobante.
Sin cambios de Financial Core: el worker lee `audit_logs`, escrita en la transacción de cada operación.

Pruebas: PostgreSQL completo1480 PASS/0 FAIL/0 SKIP (P0/Financial E2E; 2 suites nuevas); backend
1158 PASS/228 SKIP (PG aparte y Dart), build y arquitectura; `verify:full`1596; E2E Chromium39/WebKit39;
185→186, baselines184–186, historia1/2/153, instalación limpia, matriz, restore y contratos PASS.
Fallo intermitente de `postgres-customer-accounts-autodebit-alerts` caso08 (dos veces, una sin suites en paralelo): el
barrido retiene la ejecución y el worker la aplaza a su siguiente pasada, sin perder ni duplicar el intento (caso08b lo
demuestra). La prueba asumía el intento ya hecho; ahora hace esa pasada, conservando sus aserciones. Focal15/15 en8 corridas.
NOT RUN: buzones reales, API
de proveedor (solo SMTP), débito automático real con correo (auditoría sintética) y persistente.
[Contrato](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#comunicaciones-a-clientes-y-socios-2026-11-03).

## Excepciones de débitos automáticos —2026-11-03

**GO técnico local de la bandeja y el seguimiento; NO-GO productivo.** Sin migración:
principal185/Admin004, producto1.5.0, Financial Core, motor171, barrido172 y la
corrección25P02 intactos. Cuentas → Alertas → «Todos los débitos»: vistas, filtros
(sucursal, préstamo/cuenta/cliente, período), motivo explicado y clasificado
(cliente/operativo/técnico; 55P03/40P01 sin códigos SQL), intentos, próximo intento,
estado de la cuota, acción permitida, alertas y observaciones auditadas. Nunca cobra,
reintenta ni marca SUCCEEDED: la cuota pendiente se cobra en Pagos (cobro canónico).
Confirmar el resultado = cerrar la alerta172, que ahora registra el estado de la cuota.
Reintento manual, asignación a otra persona y cola de recuperación no implementados
(requieren migración y Financial Core). Hallazgo corregido con autorización del
propietario: las consultas171 (ejecuciones, mandatos, detalle y respuestas de mandato)
ya no devuelven el nombre del titular sin `clients.view`; RED7/2→GREEN9/9.

Pruebas: PostgreSQL completo1460 PASS/0 FAIL/0 SKIP (P0/Financial E2E; suite nueva8+raíz);
backend1150 PASS/226 PG SKIP, build y arquitectura5/5 PASS; frontend1580/1580 y build
producción PASS; el `noUnusedLocals` de `compliance-reviews.page.ts` (1.5.0) se corrigió
después sin cambio funcional: `verify:full` completo PASS (1581/1581). E2E integral Chromium2/2 y
WebKit1/1. Sin bases persistentes, producción, versión ni commit/push/tag/deploy.
[Contrato, permisos, pruebas y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_EXCEPTIONS.md).

## Bandeja de cumplimiento: errores y referencias —2026-11-02

**Activada localmente con autorización expresa del propietario.** Principal184→185
por migrador oficial, solo185 pendiente; preflight/verify/checksums PASS,185/185 y
cero pendientes. Respaldo restaurado en cluster desechable:282 tablas históricas
idénticas; comparación de filas/columnas anteriores después de migrar también
idéntica. API antiguo detenido durante mantenimiento; nuevo PID14239, readiness200
(schema185/esperado185), salud200, sin errores de arranque/workers observados.
Consulta real con runtime/OWNER devuelve1 evaluación pendiente. Admin004 sin
modificación (salud200); custodio disponible. Sesión web aún requiere recarga para
reintentar contra el proceso nuevo. Copia privada en Library/Application Support/
AlgoCredito/local-maintenance-185/2026-11-02T17-36-54.323Z; sin credenciales en docs.
Sin producción, cambios de roles/.env, versión, commit/push/tag/deploy.


La ruta estática se reserva también en customersRouter antes del detalle UUID,
conservando accountsRouter aislado y sus permisos. La UI separa error de lista
vacía, sin falso0 pendientes, reintento y referencias inválidas explicadas antes
de montar expediente. OWNER mantiene revisión independiente; búsqueda por nombre
sigue usando search. Fuente inicial ya respondía200 con PG desechable: no se
atribuye el400 del usuario a una causa no observada. GO de mejoras comprobadas;
NO-GO del cierre forense hasta capturar la solicitud fallida si reaparece.
Sin Financial Core,185/004, bases persistentes, versión ni producción.
[Informe y evidencia](../backend/docs/accounts/COMPLIANCE_QUEUE_UUID.md).

## Corrección autorizada171/172 —2026-11-02

Implementados SAVEPOINT de locks y recuperación antes de registrar intentos;
primer SQLSTATE preservado. Scanner172 reclama ejecución y referencias
mandato/préstamo/cuenta con KEY SHARE/SKIP LOCKED antes de sus tres altas.
55P03/40P01 consumen un intento TECHNICAL_ERROR, mantienen espera/máximo existente.
Regresión focal9/9 PASS (con máximo3, tres scanners, procesos y caídas antes/después
de COMMIT), backend1145 PASS/225 PG SKIP, build y arquitectura5/5 PASS.
**GO técnico local de la corrección171/172:** PostgreSQL completo1451/1451,
0 FAIL/0 SKIP, P0 y Financial E2E incluidos. Regresión final9/9 confirma auditoría
durable también de los fallos; no nueva certificación de infraestructura productiva.
Solo dos servicios runtime modificados;185/004 y tests existentes intactos.
Sin bases persistentes/producción/versión/Billing/commit/push/tag/deploy.
[Corrección, pruebas y riesgos](../backend/docs/accounts/AUTODEBIT_25P02_INVESTIGATION.md#corrección-autorizada-2026-11-02-estado-vigente).

## Investigación worker171/25P02 —2026-11-02

**Causa reproducida; NO-GO para cerrar el incidente del worker171.** El catch de
`lockForPayment` intenta registrar un intento en una transacción ya abortada,
antes del SAVEPOINT monetario:55P03/40P01 quedan ocultos por25P02. Se probó inversión
entre ejecución FOR UPDATE del worker y FK cuenta/ejecución del scanner172.
Once pasadas originales21/21; dos tuvieron deadlock natural con víctima scanner.
Diagnóstico final7/7, con timeouts, scanner real, terminación de backend, SIGKILL
antes/después de COMMIT y3 procesos reiniciados. Cero duplicados/commits parciales
en esos casos; REC/MOV/auditoría/conciliación coherentes. Obligación planificada
recuperada incluso fuera del horizonte3d. No garantiza ejecución oportuna bajo
contención persistente: el fallo no registra intento ni avanza su contador.

No se modificó Financial Core ni sus pruebas;1695 fuentes previas/migraciones
principales y Admin conservan hashes. Principal185/Admin004, versión1.4.9 y bases
persistentes intactos. No se recertifica globalmente el motor ni se atribuye a un
primer error concreto cada fallo histórico cuyo log SQL ya no existe. Propuesta
puntual pendiente de autorización específica; sin producción/commit/deploy.
[Informe y reproducción](../backend/docs/accounts/AUTODEBIT_25P02_INVESTIGATION.md).

## Socios automáticos y revisión de cumplimiento —2026-11-02

**GO técnico local del módulo; sin activación persistente ni GO productivo.**
Fuente principal185 preparada/certificada, Admin004 intacto, producto1.4.9 sin cambio.
Serie de socios `MEMBERS` en el motor comercial existente: automática, global por
institución/período, prefijo/año/relleno y código de sucursal visible, independiente
de AHO; recibos idempotentes y referencias históricas conservadas. Nueva cola KYC
por nombre y sucursal, mismo perfil/decisiones, revisores autorizados y motivos
reales de bloqueo. OWNER ve trabajo ajeno pero no revisa su propia preparación.
Países por nombre, evaluación explícita sin riesgo bajo/PEP/fondos preseleccionados,
documentos existentes, versiones, retorno a apertura y respuestas tardías protegidos.
No se cambian cálculos, apertura/aprobación financiera ni política de suspensión.

PG1451/1451 (P0/Financial E2E), focal24/24; backend1145 PASS/225 PG SKIP ejecutados
separadamente; frontend verify:full1571 y builds PASS. Chromium6/6 escritorio/tablet/
móvil, WebKit2/2 móvil reales; Admin/Linux64/64 sobre185, contrato de arranque1/1 y
par7/7. Build/restore185, migradores oficiales184→185/185→185, matriz/instalación
vacía y replay SQL/restauración con282 tablas históricas idénticas PASS.392
componentes históricos principales intactos. Capturas/logs en artifacts/member-compliance.

**Observación previa conservada:** reapareció25P02 en el test concurrente del
worker171 durante una pasada; la final1451/1451 pasa. No se modificó el worker ni
se declara resuelta su causa. No es una nueva certificación global del motor.
Admin fue adaptado únicamente a compatibilidad184–185 (antes exigía184 exacto).
En una futura actualización desde184/004: Admin compatible primero, público185
después. No se aplicó185, no se cambiaron roles/.env/bases persistentes ni Billing,
producción, versión, commit/push/tag/deploy. [Informe vigente](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md#corte-vigente-2026-11-02).

## Clientes, socios y apertura guiada —2026-11-01

**GO técnico local del flujo mejorado**, sin migración ni modificación de reglas
financieras. La ficha del cliente ahora usa el preflight existente antes del POST;
la apertura general permite subsanar afiliación/cumplimiento en el panel existente
y documentación en el expediente, misma pestaña y retorno con cliente/producto/
motivo/clave. El estado de navegación no autoriza; el backend revalida y aporta
el nombre del titular de la consulta RLS existente. Sin alta automática de socio,
cuenta ni aprobación. Solo campos/acciones permitidos; nombres largos y control de
archivo corregidos en WebKit móvil. Numeración canónica intacta y probada entre
productos/sucursales/actores; cero números reservados al comprobar requisitos.

Pruebas: PG1449 PASS/0 FAIL/0 SKIP (P0/Financial E2E), focal22/22; backend1143 PASS/
225 PG SKIP y build; frontend verify:full1568/1568 y build. Chromium6/6 y WebKit2/2
reales, capturas en `artifacts/client-lifecycle`. El modelo conserva afiliación
ACTIVE/ENDED; no se simulan solicitudes de membresía pendientes ni caducidad automática.

**Observación no cerrada por esta tarea:** el primer ensayo tuvo un fallo
concurrente del worker171 (25P02); no reapareció en tres baterías posteriores, dos
completamente PASS. No se modificó ese motor, no se inventa una causa ni se certifica
su ausencia. El GO es del flujo implementado, no una nueva declaración global de
fiabilidad financiera ni GO productivo. Producto1.4.9/principal184/Admin004 intactos;
sin bases persistentes, Billing/AlgoBack, commit, push, tag ni deploy.
[Informe y límites](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).

## Habilitación de ahorro simplificada y solicitud en revisión de solo lectura —2026-11-01

**GO técnico local; NO-GO productivo.** Solicitud del propietario. Sin migración:
principal184/Admin004, producto1.4.9, Financial Core, suspensión y autorización
exclusiva de Admin intactos. Ahorro a la vista muestra una sola tarjeta de estado
(no habilitado, borrador, en revisión, información adicional, no aprobada, aprobada,
suspendida, revocada, vencida) con fecha de envío, «Qué sucede ahora», acción
siguiente, «Ver mi solicitud» de solo lectura y «Consultar estado»; historial,
registro anterior y acciones secundarias quedan plegados. Textos sin códigos.

**Defecto corregido:** con la solicitud inicial en revisión el asistente de5 pasos
seguía editable y permitía reenviar. Ahora el backend devuelve `request`
(underReview/submittedAt/submittedVersion/canEdit) y rechaza ENABLED/DRAFT con409
`ACCOUNT_DECLARATION_UNDER_REVIEW` sin escribir. Bloqueo limitado a PENDING_REVIEW
vigente y sin NEEDS_INFO/REJECTED/CANCELED de Admin; la renovación (RENEWAL_REVIEW)
conserva el contrato174 de actualización. Replay idempotente intacto; el retiro
sigue siendo la suspensión voluntaria canónica con contraseña. NEEDS_INFO muestra
la observación, precarga y crea una versión nueva. La vista se actualiza sola cada
30s mientras hay revisión abierta y la pestaña está visible.

Fechas: el aparente desfase de4h de la solicitud local eran dos eventos distintos
(envío12:37 y observación16:36 RD); no hay error de almacenamiento. La UI formatea
en la zona horaria de la empresa; los timestamps guardados no cambian.

Pruebas: PostgreSQL completo1447 PASS/0 FAIL/0 SKIP (P0/Financial E2E incluidos; 9
nuevos); backend1143 PASS/0 FAIL/225 PG SKIP, build y arquitectura PASS; frontend
verify:full1561/1561 y build PASS. E2E configuración Chromium15/15 y WebKit5/5.
`operator.e2e` esperaba el texto «no se sustituye desde Configuración», retirado por
el trabajo de identidad182/183; su aserción ahora comprueba la frase vigente «Su
identificación jurídica se conserva», con la misma garantía (identidad no sustituible). Capturas antes/después en
`artifacts/savings-enablement-ux-2026-11-01/` (estados sintéticos). Sin bases
persistentes, producción, commit/push/tag ni versión.

## Lectura documental compatible con macOS y Linux —2026-11-01

**IMPLEMENTADA Y ACTIVADA LOCALMENTE.** Resuelve el bloqueo Darwin del corte anterior.
El navegador mantiene la misma API autenticada de visualización/descarga. El custodio
público conserva resolución por ID registrado, alcance HMAC/nonce, tenant/snapshot,
versión, SHA-256, MIME, tamaño, permisos y auditoría. Admin no recibe acceso a archivos.
Linux conserva su lectura por descriptores/procfs. macOS añade openat a través del
Python3 del sistema (`/usr/bin/python3 -I -S`), sin shell, PATH ni entorno heredados,
sin paquetes Python/npm nuevos. Cada directorio queda fijado por descriptor;
O_NOFOLLOW, identidad propietaria, permisos privados, enlaces duros, archivo regular,
tamaño y tiempos antes/después se verifican antes de emitir bytes. Subproceso limitado
a3s y10MiB. Si falta el intérprete o no funciona el adaptador, falla cerrado. Otros
sistemas de backend no están certificados; los clientes web no dependen de su SO.

Se corrige además la raíz relativa local: el custodio usa la misma resolución absoluta
del almacenamiento público y sigue rechazando una raíz con enlaces simbólicos. Sin
editar .env, claves, roles, migraciones, versión1.4.9 ni reglas financieras. Backend
público reiniciado en loopback3000/readiness200; handshake firmado desde Admin true.
Lectura confinada y hashes de los3 documentos registrados de la solicitud local PASS,
con consulta técnica de solo lectura; no se registra examen jurídico ni aprobación
por el agente. El propietario debe abrir/descargar cada archivo y registrar su revisión.

Pruebas: macOS nativo8/8; Linux original5/5 sin relajar aserciones; protocolo3/3;
backend1142 PASS/0 FAIL/224 PG SKIP (no se repite PG/P0 global por esta adaptación
no económica); builds públicos/Admin PASS. Integración real Linux público→Admin→
público Chromium/WebKit2/2 y Unix11/11 PASS, incluida apertura/depósito sintético100DOP.
Regresión UI de errores/requisitos12/12 PASS escritorio/móvil Chromium/WebKit, con
HTTP sintético declarado como tal. Evidencia `algocredito-admin/artifacts/evidence-portable`.
La integración completa de navegador citada corre en Linux desechable; en la Mac real
se verifica adaptador, archivos registrados y canal firmado, sin suplantar la sesión
ni la revisión humana del propietario. La aprobación sigue siendo una acción humana.
No producción, commit, push, tag ni deploy.

## Superadministración de ahorro y visualización documental —2026-11-01

**CORTE ANTERIOR: bases184/4 aplicadas; el bloqueo macOS descrito abajo fue resuelto por el adaptador documentado al inicio.**
Petición expresa del propietario: poder solicitar/revisar/aprobar/ejecutar ahorro
con su Superadmin y ver el contenido/origen de los documentos. Se sustituye la
segregación estricta solo para SUPERADMIN en solicitudes de elegibilidad de ahorro;
los demás roles y tipos administrativos conservan sus reglas. No es autoridad
financiera del suscriptor ni del runtime público.

Nuevas principal184 y Admin004;183/003 y anteriores intactas.184 conserva firmas,
RLS y puente acotado y registra `superadmin_single_actor` solo en las decisiones
nuevas del caso autorizado.004 exige usuario ACTIVE, MFA habilitado y concesión
SUPERADMIN no revocada antes de admitir la propia decisión. Sesión/roles vigentes,
MFA, reautenticación, revisión humana, hashes, vigencia, versión e idempotencia
siguen exigidos. El Superadmin no puede ejecutar sin revisar los documentos ni
sin aprobar; no se autoactiva el ahorro al enviar la declaración. Otras operaciones
(reset MFA, trials, suspensión de tenant, representación) mantienen su segregación.
El historial y los recibos registran la misma persona sin inventar aprobadores.

La ficha recibe capacidades del backend: no ofrece acciones que el rol no puede
solicitar. «Abrir revisión de documentos» lleva al expediente existente, no a otra
arquitectura. La revisión muestra nombre original, fecha de registro y autor;
permite visualizar PDF/PNG/JPEG en una pestaña documental o descargar mediante el
mismo socket Unix autenticado, con auditoría e integridad antes de entregar bytes.
Sin rutas arbitrarias ni acceso de Admin al directorio privado. Los metadatos de
presentación no cambian la huella previa de las constancias documentales.

La evidencia `synthetic-maintenance.png` se marca como mantenimiento local, no
como carga manual del OWNER ni como licencia. Los registros de la declaración de
Empresa Demo incluyen archivos anteriores y esa evidencia sintética; se conservan
snapshots, referencias y fechas. Nunca se deduce validez jurídica del título ni del
hash. Los documentos finales deben ser examinados por la persona administradora.

Pruebas: principal1438 PASS/0 FAIL/0 SKIP (P0/Financial E2E incluidos), backend
público1134 PASS/0 FAIL/224 PG SKIP en la suite unitaria. Construcción/restauración
canónica184, instalación limpia, migrador oficial original183→184 y184→184,
prefijo histórico real183→184, negativos de integridad, permisos/RLS y repetición
PASS. Admin004 instalación nueva/upgrade y repetición literal SQL PASS. Contratos
de despliegue PASS; par y layout6/6 y4/4. La compatibilidad de fuentes anteriores
se compone con los43 baselines y27 prefijos ya certificados hacia183, no se afirma
haber repetido44 rutas directas. Evidencia anterior archivada, catálogos extendidos.
Admin/Linux64/64 PASS; E2E público→Admin→público Chromium/WebKit2/2 y Unix11/11
PASS, con apertura/depósito100DOP, metadatos, descarga y apertura de previsualización.
PDF sintético probado además del PNG. Captura Chromium muestra el texto del PDF;
WebKit headless entrega/abre el blob y descarga, pero su visor PDF nativo no pinta
contenido en la captura (revisión visual Safari real pendiente). La interfaz
ofrece Descargar y explica ese fallback, sin añadir un motor PDF/dependencias.
Compilaciones Admin backend/frontend PASS; bundle inicial350.60kB (aviso de596B
sobre el presupuesto, sin dependencia nueva). Evidencia y capturas en el checkout
Admin: `artifacts/superadmin-savings-184`.

Hubo dos defectos reproducidos y corregidos antes del cierre: repetición propia
tras ejecutar devolvía403; ahora recupera su resultado sin duplicarlo solo para
Superadmin/ahorro. La primera implementación afectaba la respuesta terminal de
reset MFA; se acotó y las64 pruebas completas pasan sin cambiar sus aserciones.
La primera prueba de rutas seleccionó mal el caso negativo al limitar fuentes;
el harness permite selección validada de positivos y conserva todos los negativos.
Un ensayo navegador chocó con otro contenedor en4311; se repitió secuencialmente,
sin modificar permisos, límites ni aserciones. Catálogo de errores actualizado.

Activación persistente expresamente autorizada y aplicada exclusivamente en local
el2026-11-01: principal183→184 y Admin3→4 mediante migradores oficiales, preflights
y verify. Respaldos previos de ambas bases, archivos privados y ambos entornos;
restauración en PostgreSQL17 desechable y comparación de282 tablas principales y12
Admin PASS. Tras migrar, todas las filas históricas y columnas previas permanecen
idénticas, incluidos usuarios/MFA/documentos; solo se agrega una fila a cada ledger
y la nueva marca nace false. Checksums183 principales registrados y4 Admin coinciden;
la fila inicial1 nunca tuvo checksum y se conserva sin inventarlo. Cero pendientes.
Conexiones cruzadas reales rechazadas; puente principal y runtime Admin permitidos
solo en su base correspondiente. No se alteraron roles ni contraseñas.

Ambos backends reiniciados en loopback3000/4310: readiness público HTTP200 con184,
salud Admin HTTP200. Solo se añadieron las dos variables del canal a cada .env;
claves independientes de MFA, privadas0600, con vigencia90días. Socket local estable
en `~/.algocredito-evidence-local/custodian.sock`, directorio0700/socket0620.
Respaldo privado fuera de Git: `~/Library/Application Support/AlgoCredito/
local-superadmin-184-admin4/20261101T202851Z`.

**BLOQUEO LOCAL REAL / NO-GO del recorrido documental en macOS:** el custodio y su
lector confinado certificados exigen Linux (`/proc/self/fd` + O_NOFOLLOW); los dos
procesos actuales son nativos Darwin. El handshake firmado devuelve disponibilidad
false; configurar claves/socket no convierte macOS en plataforma compatible.
No se sustituyó por lectura insegura por rutas ni se desactivaron comprobaciones.
La webapp conserva bloqueada la revisión/aprobación que dependa de documentos.
Las pruebas Linux/Chromium/WebKit citadas arriba siguen siendo evidencia del código
en un entorno Linux desechable; no prueban que esta webapp Mac pueda leer documentos.
Pendiente operativo: ejecutar los servicios y el custodio en Linux local con sus
identidades separadas y acceso privado, o desarrollar/certificar por separado un
lector nativo seguro equivalente. No se cambió la arquitectura local para ocultar
este impedimento ni se aprobó automáticamente la solicitud del propietario.
No producción, cambio de versión1.4.9, commit, push, tag ni deploy.


## Compleción local de Empresa Demo —2026-11-01

**APLICADO Y PROBADO exclusivamente en datos sintéticos locales.** Autorización
concreta del propietario para resolver el bloqueo sin otra empresa; confirmó
«Todo es de prueba». La operadora histórica DIRECT/COMPANY versión1 carecía de
RNC/tipo y conservaba el nombre comercial. Los datos actuales de suscripción no
corregían esa revisión congelada: `account_effective_institution_176` no devolvía
una institución y Continuar permanecía bloqueado correctamente, con explicación
antes demasiado genérica. Ahora la vista devuelve VALID, sin identityIssues,
RNC, operadora versión2 y OWNER puede gestionar la declaración.

Principal local **181→183**, Admin **3** sin migración, producto **1.4.9** intacto.
182 añade recibo/revisión de compleción,183 admite el nombre comercial histórico;
ambas son inmutables tras sus ensayos satisfactorios. No se editó SQL/preflight/
verify≤181:379 archivos conservan exactamente el inventario anterior. Los
catálogos preservan entradas anteriores y la política181 quedó archivada.
El API distingue ahora identidad histórica incompleta de una entidad distinta;
no recomienda editar facturación ni crear otra empresa para ese caso.

API público detenido durante mantenimiento. Respaldo principal+roles sin
contraseñas, SHA-256, restore PG17 aislado y comparación de281 tablas PASS antes
de aplicar. Migrador local oficial, preflight/verify182/183,182 checksums de
upgrades registrados coinciden,183/183,0 huecos/pendientes. Herramienta offline
sintética: preflight, aplicación y replay PASS, nueva evidencia/versión/auditoría.
**Todas las filas anteriores de281 tablas preservadas;66 raíces financieras
idénticas.** No cambia organizations, suscriptor, RNC comercial, préstamos,
acreedores, contratos, documentos emitidos, saldos ni asientos históricos.
Runtime sin escritura de recibos/elegibilidad ni EXECUTE de revisión privilegiada.

Respaldo y evidencia privados, fuera de Git: `/Users/wilmegonzalez/Library/Application Support/AlgoCredito/local-identity-completion-183/20261101T161227Z`.
API público recompilado y reiniciado: readiness HTTP200,183/183. Admin arrancado
en127.0.0.1:4310:health200, conservando usuarios, MFA y configuración. Frontends
de desarrollo existentes4200/4320 conservados; refrescar el asistente para leer
la nueva identidad. No se concede elegibilidad ni se activa ahorro: OWNER debe
completar declaración/documentos y continuar la revisión administrativa vigente.

Pruebas actuales: PostgreSQL1438 PASS/0 FAIL/0 SKIP (P0 y Financial E2E incluidos),
backend1134 PASS/0 FAIL/224 PG SKIP en la suite sin DB; frontend1552/1552,
compilaciones público/Admin PASS; E2E real público→Admin→público en Chromium y
WebKit2/2 y canal Unix11/11, apertura/depósito100DOP sintéticos por navegador.
Admin/Linux62/62 y contratos de despliegue completos PASS.
Reparación focal: autoridad, RLS, no concesión, inmutabilidad, sustitución,
contradicción histórica y concurrencia PASS. Baseline183 limpio,43 baselines
originales y27 prefijos históricos→183 PASS; pares/layout Admin6/6 y4/4.
Ver evidencia local `artifacts/operator-completion-183` y Admin
`artifacts/operator-completion-183/playwright`.

La primera pasada PostgreSQL tuvo1437 PASS/1 FAIL por elección de índice+Sort en
el harness RLS. Se excluye Sort solo dentro de su transacción de prueba,
conservando todas las aserciones; repetición completa1438/1438 PASS. Una primera
pasada E2E falló porque su fixture llegaba a181 mientras Admin exigía183; ahora
aplica182/183 y el recorrido completo pasó. No se ocultan estos fallos ni se
modifica SQL certificado para acomodar expectativas estáticas.

GO de esta corrección local; no es GO productivo ni paquete de release. No
producción, Billing/AlgoBack, reglas monetarias, commit/push/tag/deploy ni versión.
La herramienta no sirve para regularizar identidades reales; eso requiere
revisión jurídica formal. [Contrato y límites](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md#completar-una-identidad-histórica-ausente--2026-11-01).

## Identidad protegida y motivos de bloqueo del asistente —2026-11-01

Corrección solicitada por el propietario tras observar edición local y Continuar
inactivo sin explicación. Identidad declarada protegida en GET/PATCH y UI también
sin vínculo AlgoBack o en trial. El legado sin declaración puede completar la
inicial. La proyección de Cuentas usa tipo de persona/documento de la operadora
cuando existe; no mezcla ese tipo con el del pagador. Asistente muestra motivos
reales junto a Continuar (identidad, actividad, respaldo, documentos, fiscalidad),
con descripción accesible. No se retiran guardas ni se habilita ahorro por cédula.
Backend1133 PASS/0 FAIL (224 PG SKIP), frontend1551/1551 y compilaciones PASS.
Expectativas antiguas que permitían sustituir identidad declarada en trial se
actualizaron por el contrato expresamente solicitado, conservando los casos de
legado, normalización y denegación. Sin migraciones, cambios de datos persistentes,
Billing/AlgoBack, reglas financieras, versión ni commit. Los procesos ya iniciados
desde dist necesitan reinicio para cargar el backend compilado nuevo.


## Aplicación persistente exclusivamente local181 —2026-10-31

Solicitud expresa del propietario («aplica el upgrade181 a la DB»). Principal local
**180→181** con `database/migrate-local.sh` (rol migrador): preflight181 PASS, verify180
y181 PASS, checksum181 sellado, 179 checksums históricos coinciden,0 pendientes y0 huecos.
Antes: API público detenido, respaldo principal+roles sin contraseñas con SHA-256 y
restauración en PG17 desechable con las280 tablas idénticas. Aplicados los SQL oficiales
de privilegios runtime y puente; comprobación de privilegios efectivos PASS: PUBLIC y
runtime sin EXECUTE del contrato181, solo el puente lo ejecuta, runtime solo lee la
tabla nueva (RLS/FORCE). Las280 tablas previas, ledger≤180 incluido, idénticas tras
aplicar; tabla nueva vacía. Admin sigue en3, sin cambios. API público rearrancado
(`dist` al día con las fuentes): readiness HTTP200,181/181. Sin producción, SQL fuente,
roles, credenciales, reglas económicas, versión, commit/push/tag ni despliegue.
Respaldo y evidencia privados fuera de Git:
`~/Library/Application Support/AlgoCredito/local-upgrade-181/20261101T034907Z`.
Sustituye «Las bases persistentes conservan180/3» de la entrada siguiente.

## Cierre de revisión de ahorro181 —2026-10-31

**GO técnico local del flujo; NO-GO productivo.** Principal181 informativo
nuevo;180 y Admin003 intactos. Admin continúa schema3, producto1.4.9. Proyección
pública durable, revisión documental propia por custodio Unix y recorrido único
real ya ejecutado en Chromium/WebKit (rechazo→subsanación→revisión segregada→
concesión→producto→apertura→depósito). Certificación del árbol y auditoría completas; no confundir esta entrada con
autorización productiva.
PostgreSQL principal1438/0/0, backend1133/0, frontend1550/1550, baseline181 limpio,
41 rutas originales,25 prefijos históricos y ensayo Admin37/37 y Admin/Linux62/62 PASS. Sin cambios
a bases persistentes, reglas económicas, producción, commit/push/tag ni versión.
[Informe dueño](../../algocredito-admin/docs/SAVINGS_UX_CLOSURE.md).

La entrada parcial anterior queda como corte histórico; sus tres integraciones
de desarrollo están resueltas en fuentes. Las bases persistentes conservan180/3.


## Experiencia de ahorro y consultas Admin —2026-10-31

**IMPLEMENTACIÓN PARCIAL; NO-GO del cierre integral.** Corregidos selector de
empresas en Suscripciones, filtros/paginación de ahorro, accesos a revisiones,
solicitudes duplicadas y alcance del aviso documental. Textos públicos más
claros y resumen de operadora sin razones técnicas. Se conserva la máquina de
aprobación y toda semántica financiera. No se tocó SQL certificado ni bases
persistentes. Pendientes reales: proyección pública durable de rechazo/NEEDS_INFO,
revisión documental segura de ahorro DIRECT y E2E único completo entre ambos
productos. No declarar GO por suites separadas. [Hallazgos, cambios y límites](../../algocredito-admin/docs/SAVINGS_UX_CLOSURE.md).

## Aplicación persistente exclusivamente local180/Admin3 —2026-10-31

Autorización expresa adicional del propietario: principal179→180 y Admin1→3 con
respaldo/preflight, sin forzar contradicciones. **APLICADO Y VERIFICADO:**180/180 y3/3,
cero pendientes, checksums/verify y privilegios oficiales PASS. Las bases y roles
ya existían; sin recreación ni cambio de credenciales. Ambas bases respaldadas y
restauradas en PG17 desechable antes de aplicar. Inventario jurídico/financiero
READ ONLY PASS. Todas las filas históricas de279 tablas principales y10 Admin,
ledger previo incluido, idénticas al respaldo al proyectar columnas originales.
API público detenido durante mantenimiento y restaurado con readiness200; Admin
probado health200 y detenido para dejar4310 libre al desarrollo del propietario.
Sin cambios de SQL fuente, reglas económicas, versión, producción, commit o deploy.
[Estado y respaldo privado](../../algocredito-admin/docs/PROJECT_STATE.md).
Esta entrada sustituye las referencias históricas a schema local179/Admin1.

## Traslado de AlgoCrédito Admin a proyecto propio —2026-10-31

Autorización expresa para mover el panel a
`/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`, sin reconstruirlo.
Frontend exclusivo ahora en `frontend/`, backend en `backend/src/admin/`, SQL
Admin byte a byte en `database/admin/` y scripts en `deployment/admin/` del
nuevo proyecto. Utilidades compartidas copiadas con procedencia registrada;
no se copia el servidor público ni motores financieros al runtime Admin.
Documentación específica trasladada con referencias desde este checkout.
El custodio público, contratos SQL e historial principal permanecen aquí.

Producto y schemas sin cambios por esta tarea; no bases persistentes,
producción, commit/push/tag ni despliegue. El nuevo Git Admin está inicializado
sin commits ni remoto; requiere revisión y primer commit autorizado antes de
producir paquetes definitivos. Los paquetes nuevos declaran su repositorio y
commit propio; compatibilidad del par por schemas/versiones/runtime e integridad,
sin exigir igualdad imposible de commits entre proyectos independientes. Paquetes
antiguos conservan la guarda histórica de mismo commit.

Estado y evidencia actual del panel: [PROJECT_STATE Admin](../../algocredito-admin/docs/PROJECT_STATE.md).
Los cortes históricos inferiores describen el monorepo anterior. Las fuentes
públicas no dependen de Admin para compilar o empaquetar.

## Elegibilidad de ahorro exclusiva de AlgoCrédito Admin —2026-10-31

**GO técnico local; NO-GO productivo.** Solicitud expresa del propietario. Principal/baseline/
`EXPECTED_SCHEMA_VERSION` **180** (certificada, inmutable) y Admin **3**; producto **1.4.9** por
release del propietario (`10ad622`, `5abd466`, ya publicados; este agente no hizo commit/push/tag).
Sin producción, bases persistentes, Billing/AlgoBack ni cambios de fórmulas, saldos, asientos,
acreedores o historia.

La declaración OWNER (174) o la firma (161) son base jurídica que se solicita revisar; captar
exige además una decisión de plataforma append-only que solo escribe el contrato definer180 desde
el puente Admin (segregación, reauth, caducidad, recibo, auditoría). La admisión SQL161 hereda la
condición en aperturas, depósitos, transferencias, pagos desde cuentas, débitos e intereses;
suspender/revocar/vencer conserva saldos, historia y devoluciones. Transición: solo quien tenía
base vigente y cuentas vivas sigue en `LEGACY_TRANSITION` (no es aprobación). Suspensión: el propietario decidió mantener
la política vigente (pagos desde cuentas e intereses quedan detenidos y diferidos; retiros y
devoluciones siguen); la alternativa que los mantenía no se adopta.

Incidente de inmutabilidad: una edición posterior del contrato de 180 y su baseline se
**revirtió** byte a byte desde la evidencia certificada (SQL `f1c5adca…`, baseline `81a89873…`).
La causa real era de orden: `migrate.sh` verificaba antes de reponer privilegios (corregido) y
ahora comprueba privilegios efectivos también en `restore.sh`. `10ad622` contiene la 180 editada:
confirmar que ninguna instalación la aplicó. El paquete `algocredito-admin-1.4.9` publicado falla
en el ensayo de restauración (Admin3): corregido en el árbol, requiere paquete nuevo.

Validación: PostgreSQL completo **1438 PASS/0 FAIL/4 SKIP** (Admin/Linux aparte), P0/Financial
E2E incluidos; Admin 46/46; instalación, restore, upgrades históricos y compatibilidad 40 rutas
→180; orden de privilegios RED/GREEN; recuperación con `restore.sh`; Debian bash5 (roles,
update/rollback, fallos, instalación); ensayo Admin 37/37; contratos PASS.
[Informe, incidente y entregables](SAVINGS_PLATFORM_ELIGIBILITY.md) ·
[TESTING](TESTING.md#elegibilidad-de-ahorro-decidida-por-admin--2026-10-31).

## Parche de seguridad de autorización preparado sobre 1.4.8 —2026-10-31

**GO técnico del parche; NO-GO productivo.** Las ocho correcciones se aislaron del trabajo
paralelo sin commit y se aplicaron sobre HEAD `35ca74f` (1.4.8, principal 179, Admin 1) en un
worktree sin commits: 23 archivos, sin migraciones, patch exportado y verificado con
`git apply --check` en `artifacts/security-patch-1.4.8-2026-10-31/`. Sobre esa base: PostgreSQL
1414/0/1 (P0, Financial E2E), Admin 25/25 (incluye el caso nuevo de cambio de roles),
backend 1130/0, frontend 1534/1534, paquete Admin de ensayo + despliegue 32/32, update/rollback,
instalación, rutas de fallo, par de paquetes y contratos PASS. Rollback de código compatible
con el privilegio nuevo. Hasta publicar la revisión documental, la aprobación institucional no
tendrá vía (Admin 1.4.8 responde 503). Pendientes: commit revisado, paquetes limpios, decidir
versión (1.4.9 recomendado) y verificar servidor.
[Informe y procedimiento](../deployment/reports/security-patch-1.4.8-2026-10-31.md).

## Auditoría de autoridad administrativa y recuperación excepcional —2026-10-31

**IMPLEMENTADO Y PROBADO LOCALMENTE.** Solicitud expresa del propietario. Producto **1.4.8**,
principal/baseline **179** y Admin **2** sin migraciones; Financial Core, Billing/AlgoBack,
reglas económicas, operadoras jurídicas y permisos financieros intactos. Sin producción, bases
persistentes, commit/push/tag/despliegue.

Corregidos con RED/GREEN: **H-01 (alta)** el runtime público podía autoaprobar su institución con
UPDATE directo (ahora solo columnas `status, ended_by, end_reason, version`, por
`runtime-privileges.sql`); **H-02 (alta)** la API interna HMAC del público decidía instituciones
y entregaba su evidencia sin Admin (410 `INTERNAL_INSTITUTION_REVIEW_RETIRED`); H-03 cambio de
correo/contraseña de personas con membresía desactivada en otra empresa; H-04 cambio de correo
sin invalidar enlaces ni enfriamiento (`MEMBER_LOGIN_IDENTITY_CHANGED`, 72 h en Admin); H-05
aprobación crítica sin caducidad ni comprobación de aprobadores activos (24 h); H-06 cómplice con
rol concedido por el solicitante (parcial); H-07 soporte sobre su propia cuenta; H-08 reset MFA
sin invalidar enlaces. Recuperación excepcional reutiliza la máquina de solicitudes existente.

Validación: Admin PostgreSQL **37/37**; boundary público 7/7 e identidad 3/3 (RED previos);
backend 1140 PASS/0 FAIL/226 SKIP, build/arquitectura PASS; PostgreSQL completo 1425 PASS/0 FAIL/
3 SKIP (fixture MONTHLY dependiente del día corregido en la prueba, sin cambiar aserciones); upgrade 175→176, backup/restore y
separación de roles PASS; detalle en
[TESTING](TESTING.md#auditoría-de-autoridad-administrativa--2026-10-31). Pendientes R-01…R-04
(API HMAC de suscripción/trials, confianza del puente, alta de administradores por un solo
SUPERADMIN, reemplazo de correo del OWNER): requieren autorización. **GO técnico local; NO-GO
productivo.** [Matriz, inventario, procedimiento y riesgos](ADMIN_SECURITY_AUTHORITY_AUDIT.md).

## Recuperación pública de contraseña por correo —2026-10-31

**IMPLEMENTADO Y PROBADO LOCALMENTE; deshabilitado por omisión.** Solicitud expresa del
propietario. Producto **1.4.8** y principal/baseline **179** conservados, sin migración: la tabla
178 de tokens se reutiliza. Financial Core, Billing/AlgoBack, permisos e identidades jurídicas
intactos. No se accedió a producción ni a bases persistentes; sin commit/push/tag/despliegue.

Auditoría: tokens (256 bits, hash, un uso, 30 min, supersede), solicitud genérica tras COMMIT,
consumo atómico, `auth_version` y avisos ya existían. **Defecto real corregido:** el interceptor
Angular trataba `/auth/password-recovery*` como rutas protegidas; sin sesión no enviaba la
petición y volvía a `/acceso`, por lo que la recuperación nunca funcionó desde el navegador.
Añadidos: `POST /api/auth/password-recovery/verify` (vencido/usado/inválido y política real sin
consumir), tope 10/h por IP además de 3/h por cuenta, auditoría `PASSWORD_RECOVERY_REQUESTED`,
correo texto+HTML en español con asunto RFC 2047, reintento SMTP único solo antes de que el
servidor pudiera aceptar el mensaje, y pantalla rediseñada con todos los estados (token retirado
de la URL vía router, enlace pegado en la misma pestaña, `no-referrer`). MFA, passkeys, cuentas
desactivadas y recuperación iniciada por Admin conservan su comportamiento.

Validación: backend 1137 PASS/0 FAIL/223 SKIP, build y arquitectura PASS; PostgreSQL completo
1414 PASS/0 FAIL/2 SKIP (raíces Admin, ejecutadas aparte 32/32), P0 y Financial E2E incluidos; recuperación focal 11/11 con SMTP TLS local; Admin 32/32; frontend
`verify:full` 1547/1547 y build; E2E Chromium 3/3 y WebKit 3/3. Detalle en
[TESTING](TESTING.md#recuperación-pública-de-contraseña--2026-10-31).

Instalador: `install.sh`, `app.env.j2` y Ansible configuran `PLATFORM_MAIL_MODE`/`PLATFORM_SMTP_*`
(disabled por omisión, `spool` rechazado, validación previa; contraseña solo por entorno o
prompt oculto, nunca en `install.answers` ni en la salida; una reinstalación conserva el SMTP
instalado). Sustituye el pendiente anterior de la plantilla sin esas variables.

Pendientes: activación productiva autorizada (claves `PLATFORM_*` y remitente con
SPF/DKIM/DMARC); entregabilidad real no verificada; Admin sigue con su propio entorno SMTP.
[Contrato, configuración y procedimiento](../backend/docs/PASSWORD_RECOVERY.md).

## Revisión documental institucional integrada —2026-10-31

**IMPLEMENTADO Y PROBADO LOCALMENTE.** Público custodio y Admin consumidor conectados
por socket Unix firmado, dentro de los procesos existentes. Sin nuevo servicio/puerto
ni lectura directa de almacenamiento por Admin. Nonces durables en PostgreSQL resisten
reinicios; sesión/MFA/reauth/RBAC actuales y pertenencia/versiones se verifican en servidor.
Constancias e invalidaciones append-only ligadas a sesión, documentos/hashes y solicitud;
aprobar exige revisión humana explícita y nueva comprobación. Una verificación fallida
invalida revisiones previas y exige nuevas descargas, aunque se restauren los bytes.
La transición sigue usando exclusivamente la función oficial179 y las guardas176/177.

**GO técnico local del flujo integrado**: Linux12/12, E2E real Chromium2/2 y WebKit2/2
(descarga → constancia → APPROVED v2 en PostgreSQL), aprobación concurrente/idempotente,
rechazo/revocación, alteraciones, auditoría fallida con rollback y aislamiento UID/PG.
Regresión principal1414 PASS/0 FAIL/3 SKIP (raíces Admin/Linux separadas), P0 y Financial
E2E incluidos; Admin32/32 y UI existente16/16; releases locales37/37. Detalle y límites
en [informe canónico](ADMIN_INSTITUTION_EVIDENCE_REVIEW.md) y [TESTING](TESTING.md).

Producto1.4.8, principal/baseline179 y Admin2 existentes; ninguna migración/grant nuevo,
Financial Core sin cambio semántico. Actualizar público primero y Admin después; un
custodio ausente/incompatible conserva503 sin flag de bypass. Configuración/rotación y
respaldo preparados, no ejecutados en instalaciones reales. El GET legado no acotado
continúa bloqueado; el flujo operativo usa POST con vinculación y versión exactas.
**Sin producción, bases persistentes, expedientes reales, commit/push/tag ni despliegue.**
El trabajo paralelo de recuperación/SMTP y los cambios previos se preservan.

## Admin: presentación general y Passkeys —2026-10-31

**IMPLEMENTADO Y PROBADO LOCALMENTE.** Solicitud expresa del propietario: mejorar toda
la presentación del panel, convertir claves/textos internos en etiquetas agradables en
español y aplicar Passkeys siguiendo AlgoCrédito, con decisiones autónomas. Producto
**1.4.8** y principal/baseline **179** conservados; fuente administrativa **2**, con
nueva migración exclusivamente de autenticación y manifiesto propio. SQL/Admin1 y
migraciones/baselines principales intactos; Financial Core sin cambio semántico.
La base persistente anteriormente registrada en Admin1 **no fue actualizada en esta
tarea**: requiere el upgrade oficial antes de arrancar este nuevo API. No se accedió a
producción ni a bases persistentes; sin commit/push/tag/despliegue.

Navegación, tarjetas, tablas, login y vistas responsive renovados; roles, eventos,
estados, resultados y claves de suscripción se presentan en español sin cambiar el
contrato HTTP. Estado de plataforma usa fichas; auditoría filtra acciones con etiquetas.
«Mi acceso» permite a todo administrador gestionar sus propias llaves (máximo4), con
registro inicial contraseña+TOTP reciente, ingreso con verificación del dispositivo,
reauth para acciones sensibles y revocación auditada que cierra todas sus sesiones.
Cookies/CSRF, red, permisos, segregación y alternativa contraseña+TOTP conservados.
RP del origen propio configurado, con dominio HTTPS; desarrollo `localhost`, sin IP
numérica. Desafíos ligados/de un uso, expiración, cuenta/sesión/versiones, firma/UV,
contadores, límite concurrente y atomicidad de auditoría probados.

Validación: Admin PostgreSQL **32/32**, incluidos11 casos Passkeys; ambas raíces contabilizadas;
backend **1129 PASS/0 FAIL/222 SKIP** condicionales; PostgreSQL completo **1403 PASS/
0 FAIL/2 SKIP** (las dos raíces Admin ejecutadas aparte), P0/Financial E2E incluidos.
Frontend público **1534/1534**, verify:full/build PASS; Admin tipos/build PASS y E2E
**11/11** Chromium/WebKit (escritorio/tablet/móvil, temas, TOTP/segregación) con ceremonia
Passkey real mediante autenticador virtual Chromium. Upgrade pobladoAdmin1→2,
instalación limpia/repetición, ledger/artefacto alterados y downgrade rechazados;
transición histórica178→179 con destinoAdmin2 e historia/huellas preservadas PASS.
Ensayo oficial de instalación/backup/restore/update/rollback Admin **37/37**; control
de flujo **6/6**, empaquetado/compatibilidad **5/5**. Paquetes dirty solo de ensayo en
`/tmp`; no son un release productivo. Detalles y evidencia en
[TESTING](TESTING.md#admin-presentación-y-passkeys--2026-10-31) y [contrato Admin](ADMIN_PANEL.md).

Pendientes: paquete definitivo desde commit limpio y upgrade autorizado sobre la base
real; smoke del RP/HTTPS con dispositivo físico. No se verificaron red/servidor reales
ni se resolvieron SMTP/aprobación documental por esta tarea. Los bloqueos de Passkeys
«no implementado» de cortes históricos inferiores quedan sustituidos por este alcance
local; los pendientes operacionales anteriores siguen vigentes.

## Instalación Admin integrada y upgrade conservador —cierre2026-10-31

Autorización del propietario: mejorar instalación/upgrade Admin y cerrar sus defectos,
solo local, preservando el trabajo previo. Sin producción, bases persistentes, cambio
de versión/schema, reglas financieras/Billing, commit/push/tag ni despliegue.
`install` guiado integra certificado (opcional local), Nginx y filtro privado, o informa
acceso pendiente con `--defer-network`. `configure-network` retoma esa fase y sincroniza
dominio/CIDR de API y Nginx sin reprovisionar DB; valida IP local, TLS y VPN explícita.
Respaldo y recuperación ante fallo, filtro propio persistente mediante systemd, sin
editar la política global. `update` rechaza cambios de red y conserva configuración,
claves y credenciales; respaldo incluye TLS/red registrados y falla antes de activar
release si están incompletos. Paquetes siguen usando solo versión en nombre descargable.

PROBADO: control de flujo6/6, empaquetado/compatibilidad5/5, ensayo de instalación y
upgrade37/37 en PostgreSQL desechable, red Debian12.15 y13.7 con25/25 comprobaciones
cada uno. Incluye cliente autorizado/denegado, frontend Admin esperado y HTTPS con
certificado verificado, varias redes sin reemitir TLS, fallos de recarga Nginx/reinicio
API recuperados, respaldo de TLS manual anterior sin exigir nueva configuración,
TLS registrado ausente bloqueando upgrade y huellas/permisos preservados tras rollback.
La huella de todas las tablas principales no cambió; readiness público200.
Evidencia local ignorada por Git: `artifacts/admin-installation-2026-10-31/`.

Validación y límites en [TESTING](TESTING.md) y [guía del operador](../deployment/admin/README.md).
Artefactos generados solo de ensayo dirty en `/tmp`, no para desplegar. Pendientes:
commit revisado/paquetes definitivos, aplicar el upgrade autorizado por el propietario,
recuperar el TOTP real expuesto y verificar en el servidor VPN/TLS/firewall y orden de
arranque VPN antes de Nginx. Ninguna infraestructura real se da por verificada aquí.

## Corrección local del instalador Admin y recuperación TOTP —2026-10-30

Incidencia posterior de red reportada por el operador: `check-network` ocultaba que
faltaba `deployment/scripts/platform/validate-nginx-site.sh` en el paquete Admin.
Corregidos empaquetador (incluye dependencia oficial) y salida del comprobador
(muestra diagnóstico real). No atribuir ese fallo a sintaxis Nginx sin ejecutar el
validador. Los paquetes anteriores siguen sin ese archivo; no se modifican releases
activos ni se omiten comprobaciones para aplicar red. Regresión de empaquetado4/4.

Fuente actual1.4.8 (cambio de versión previo del propietario), principal179/Admin1 sin
migraciones nuevas. Autorización específica para corregir lectura del SQL privado y
preparar recuperación local auditada de un factor administrativo expuesto. No acceso al
servidor, bases persistentes, secretos reales, commit ni despliegue. Paquetes de ensayo
locales fuera del repositorio, marcados dirty; no equivalen a artefactos productivos.

El instalador abre el SQL de aislamiento como root y lo entrega por stdin al proceso
PostgreSQL; conserva temporal0700 y verificadores del archivo original. Recuperación por
CLI local interactiva con root/confirmación, contraseña actual y prueba del NUEVO TOTP.
Cambio de factor cifrado, auth_version, revocación de sesiones y auditoría son atómicos;
no cambia contraseña, roles, estados ni datos financieros. Rechaza cuentas bloqueadas o
deshabilitadas; no añade ruta HTTP ni omite MFA. Los artefactos anteriores no contienen
esta nueva orden: reemplazo del factor real y entrega del release corregido PENDIENTES.
Contrato operativo en [guía Admin](../deployment/admin/README.md#recuperación-local-de-un-factor-totp-administrativo-expuesto).

A petición expresa, nombre descargable Admin pasa a `algocredito-admin-<versión>.tar.gz`
y su `.sha256`; carpeta extraída también sin identificador. Público ya usa la versión.
`releaseId`, commit, huellas y verificadores internos se conservan; archivos antiguos
siguen siendo compatibles. No se renombran ni se alteran paquetes ya emitidos.

Validación local: backend1129 PASS/0 FAIL/221 SKIP, build PASS; Admin PostgreSQL20/20,
incluida recuperación por terminal simulada, rollback ante fallo de auditoría y sesiones
anteriores rechazadas. Regresión SQL privado Debian PASS y extractor de paquetes3/3.
Empaquetado de ensayo con nuevo nombre e integridad oficial PASS; comprobación normal
mantiene rechazo de paquetes dirty. No es entrega productiva. [Pruebas](TESTING.md#instalador-admin-y-recuperación-local-totp-2026-10-30).


## Cierre productivo1.4.7 —commit local autorizado y preparación definitiva (2026-10-30)

El propietario autoriza el commit LOCAL de los desarrollos revisados y dos paquetes oficiales
reproducibles desde el mismo commit limpio. No push/tag/deploy, producción, bases persistentes,
reglas financieras/comerciales, Billing/AlgoBack ni cambio de versión. Producto1.4.7 y fuente
principal179/Admin1 conservados; Zod4.6.7.

Inventario anterior396/396 coincide sin cambios inesperados. Scanner143 coincidencias de
fixtures/templates,0 secretos operativos; no archivos privados/generados. Baseline179 canónico
sin datos operativos; migraciones176–179/Admin1 y636 archivos DB íntegros. Menú actualizado
solo en la expectativa obsoleta: shell y permisos sin cambios. Launcher Chromium alineado con
Playwright instalado. Se añaden rechazos explícitos175 sin retirar el negativo177.

Validación previa: backend1128/0 FAIL +build, frontend1534 +verify:full/build, Admin19/19 y
Chromium/WebKit10/10; PostgreSQL1403/0 FAIL/1 SKIP (Admin aparte), P0/Financial E2E incluidos;
menú/acceso/recibos/responsive WebKit36/36 y Chromium36/36, incluido accesos rápidos. Backup/
restore oficial y fresh179 sin datos operativos PASS. El fallo de expectativa WebKit anterior
queda RESUELTO; los validadores Zod recertificados permanecen idénticos.

El primer commit local745000ed quedó limpio y produjo dos builds idénticos de cada paquete.
El ensayo limpio reprodujo un defecto del arnés: el negativo dirty utilizaba el paquete real
como si siempre fuese dirty. Se corrige con una copia temporal marcada true, sin alterar
paquetes ni guardas; se añade aceptación positiva del paquete limpio sin override, también
fuera de selftest. La corrección es solo del arnés y se registra en otro commit local, sin
reescribir historia; ambos paquetes se regeneran desde la revisión final limpia.

El commit se crea únicamente con la lista revisada y pruebas críticas aprobadas. Los paquetes
se generan posteriormente, sin dirty ni omisión de pruebas. **GO técnico del par exige**
verificadores, audit runtime0, mismo commit limpio y reproducibilidad; resultado/commit/SHA
exactos en `artifacts/final-release-1.4.7-2026-10-30/FINAL-REPORT.json`, fuera de Git para no
alterar la revisión empaquetada. [Preparación y límites](../deployment/reports/final-release-preparation-1.4.7-2026-10-30.md).
**NO-GO productivo** hasta schema/backup/restore reales, VPN/TLS/red, servicios y ventana
verificados/autorizados. [Procedimiento manual](../deployment/admin/README.md).


## Zod corregido y contratos financieros recertificados —2026-10-30

Autorización expresa para GHSA-mrhx-c7xc-m3w5 y compatibilidad exclusiva de validadores.
Backend Zod3.25.76→4.6.7 oficial; producto1.4.7 y principal179/Admin1 conservados.
No SQL, migraciones, bases persistentes, reglas económicas/comerciales ni producción.
Los PATCH no materializan defaults; fechas, enteros, records, coerciones y mensajes
personalizados conservan los contratos anteriores. Servicios de persistencia/cálculo intactos.

Equivalencia:159.629/159.629 casos,764 referencias a esquemas,99 módulos originales cargados;
misma prueba de PATCH/persistencia/auditoría en PostgreSQL con3.25.76 y4.6.7:PASS ambos.
PostgreSQL completo1403 PASS/0 FAIL/1 SKIP (Admin aparte19/19), P0 y Financial E2E incluidos;
backend1128 PASS/0 FAIL/221 SKIP, build PASS; frontend1534 PASS/verify:full/build.
Admin Chromium/WebKit10/10 con correo disabled; ensayo paquete31/31. Audit omit=dev:
0 avisos en backend/frontend y en los componentes runtime extraídos público/Admin.

**GO técnico local de la corrección y equivalencia financiera.** No es GO definitivo
para desplegar: paquetes productivos siguen pendientes del commit limpio autorizado y
verificación del par definitivo. El candidato Admin y el componente público son dirty,
solo de ensayo; el empaquetador público completo sigue rechazando correctamente el árbol.
Cuentas Chromium3/3 (escritorio/tablet/móvil). WebKit préstamos/recibos/responsive:
34 PASS/1 FAIL/1 no ejecutado; expectativa de menú heredada, con el mismo FAIL bajo
Zod3. No es regresión ni se modifica esa aserción. Detalle en el informe de cierre.
**NO-GO productivo:** persisten VPN/TLS/red reales, estado/schema y respaldo productivo,
restauración de ensayo, ventana y autorización de despliegue. No se ejecutaron.

[Contrato y diferencias](../backend/docs/ZOD4_SECURITY_COMPATIBILITY.md) ·
[Informe vigente](../deployment/reports/zod-release-closure-2026-10-30.md).
El NO-GO por Zod del corte29/10 inferior queda sustituido por esta evidencia; sus demás
límites operacionales permanecen. Sin commit/push/tag/deploy ni cambio de versión.


## Cierre mínimo MVP1.4.7 — NO-GO técnico por Zod3; NO-GO productivo (2026-10-29)

Fuente principal179/Admin1 y producto1.4.7 conservados. No se consultó producción ni
se modificaron bases persistentes. Se preserva el resto del working tree autorizado.

- Recuperaciones sin entrega configurada: emisión/finalización bloqueadas en API pública
  y Admin; interfaz recibe disponibilidad del backend. Correo disabled es válido para MVP.
- Archivos privados y aprobación institucional:503 explícito también por API directa;
  sin flag de desbloqueo. Metadata, rechazo/revocación y guardas jurídicas permanecen.
- Excepción AlgoBack ligada al entrypoint Admin mediante marca interna, no a una variable
  sola. Admin rechaza secretos/credenciales públicos, regulatorios, migradores y AlgoBack.
- Directorio privado público inaccesible por systemd; cookies/CSRF/TOTP/reauth/permisos
  vigentes. Sin WebAuthn ni SMTP nuevos. Trials existentes sin cambios a planes pagados.
- Respaldo pareado: falta de principal o recibo sin intención compatible hacen fallar el
  ensayo. Validador del par verifica contenido, schemas, versión y revisión limpia común.

Backend1122/0, Admin19/19, frontend1534/1534 +build; Chromium/WebKit10/10 con correo
habilitado para ensayo y10/10 con correo disabled. Respaldo/restauración públicos PASS;
Debian12.15/13.7:15/15 por entorno para Nginx/nft/systemd-analyze; rollback público Debian13
Node24 PASS. Ensayo de paquete31/31 y restore root Debian13 PASS; evidencia final en el informe.
Suite financiera1402/0 anterior conservada, sin cambios financieros ni necesidad de repetirla.

El paquete público local `artifacts/algocredito-1.4.7.tar.gz` corresponde a schema175:
NO usarlo con este Admin. El candidato Admin es dirty y solo sirve para ensayo. Los
paquetes definitivos deben regenerarse del mismo commit limpio; no se hace commit por
instrucción expresa. **GO técnico:NO** por1 aviso HIGH de Zod3.25.76 en backend.
Parche directo a4.6.7 cambia defaults del PATCH de productos (cargos, rangos y mora),
reproducido sin modificar Financial Core ni DB. Solo esa actualización queda detenida
por la política protegida; requiere autorización específica y recertificación. Parches
body-parser2.4.0/qs6.17.1 y frontendZod4.6.7 aplicados; frontend audit0.
GO productivo:NO, sin resolver ese bloqueo, par definitivo, VPN, diagnóstico,
respaldo productivo/restauración, TLS/red real y mantenimiento autorizado. SMTP y passkeys
no bloquean el MVP con las funciones dependientes cerradas.
[Informe](../deployment/reports/mvp-production-closure-2026-10-29.md).
El corte de preparación inferior es histórico; sus bloqueos SMTP/passkeys se sustituyen
por el alcance MVP de este apartado. Sin commit/push/tag/deploy ni cambio de versión.

## Despliegue productivo público + Admin — preparado y ensayado; NO-GO productivo (2026-10-29)

**IMPLEMENTADO y PROBADO LOCALMENTE; NO EJECUTADO en producción.** Producto 1.4.7 sin cambio.

**Implementado.**
- Despliegue independiente de Admin: `package-admin.sh` (paquete propio, reproducible, sin
  secretos ni dependencias de desarrollo) y `admin-deploy.sh` (18 órdenes, simulación por
  omisión, root + `--apply` + `--confirm`).
- Unidad systemd endurecida, vhost Nginx privado, tabla nftables propia con reversión,
  respaldo y restauración Admin ensayables.
- El público conserva sus scripts.

**Defectos reales encontrados y corregidos.** El Admin no arrancaba en producción:
- heredaba la exigencia de facturación AlgoBack del API público; se acotó con
  `APP_PROCESS_ROLE=admin` y el público rechaza esa marca;
- el correo `spool` está prohibido en producción;
- la salud no distinguía qué proceso respondía;
- `http2 on` no existe en Nginx 1.22.

**Probado.**

| Prueba | Resultado |
|---|---|
| Ensayo Admin con el paquete final | 29/29 PASS |
| Debian 12.15 y 13.7 reales (contenedores): `nginx -t`, `nft -c`, filtro aplicado (autorizado/no autorizado, 4310/5432 ocultos), `systemd-analyze verify`, reversión | 15/15 PASS cada uno |
| Paquete | Bytes idénticos en dos builds |
| Backend `test:build` | 1119 PASS / 0 FAIL / 220 SKIP |
| `admin-panel-local` | 18/18 |
| `deployment-contract` | PASS |
| PostgreSQL completo | 1402 PASS / 0 FAIL / 1 SKIP |
| `update-rollback` público (Debian 13, Node 24) | PASS |

**NO-GO productivo.** Siguen bloqueados:
- VPN inexistente;
- paquetes desde un commit limpio (sin autorización de commit);
- estado real de producción y respaldo productivo SIN VERIFICAR;
- firewall y Nginx del servidor no desplegados;
- SMTP real;
- passkeys Admin;
- aprobación institucional, porque el Admin no puede leer los documentos privados del
  público.

Sin acceso a producción, bases persistentes, red, commit, push, tag ni deploy.
[Guía](../deployment/admin/README.md) ·
[Informe y GO/NO-GO](../deployment/reports/production-deployment-preparation-2026-10-29.md).

## AlgoCrédito Admin independiente — estado fuente179/Admin1 (2026-10-29)

**IMPLEMENTADO y PROBADO LOCALMENTE; transición persistente local APLICADA (ver abajo).** Fuente principal
`EXPECTED_SCHEMA_VERSION=179`, baseline179, preflight/upgrade/verify179; Admin1 con ledger,
manifest/checksum y migrador independientes. Producto1.4.7 sin cambio.178 SQL/preflight/verify,
checksums registrados y baseline original conservados. Se reutilizan API y frontend Admin.

Dos bases y tres roles: público solo principal, administrativo solo Admin, puente explícito
solo principal con permisos de seguridad/metadatos, sin lectura financiera ni secretos públicos.
CONNECT a PUBLIC retirado; sin propiedad/elevación/membresías runtime. Intención administrativa
durable + efecto/recibo principal atómicos + confirmación recuperable; cancelar tras efecto
se rechaza. Recuperación/reset MFA conservan segregación y actor histórico.

**PROBADO:** PostgreSQL completo1402 PASS/0 FAIL/1 SKIP (suite Admin aparte); Admin18/18;
backend1117 PASS/0 FAIL/220 SKIP y build; frontend verify:full1531 PASS/build; Admin build;
Chromium/WebKit10/10 (cinco proyectos, temas/responsive). Upgrade poblado178→179 por migrador
oficial, MFA original, bigint, sesiones antiguas, recibo alterado y fuente cambiada, checksum
de ledger, filas/secuencias financieras históricas iguales; instalación limpia, vacío/repetición,
historia1/2→179 y matriz PASS. 39 archivos baseline originales140–173/175–179→179 PASS; 23 prefijos de ledger históricos
153–178→179 PASS; contratos de despliegue, checksums originales178 y diff sin errores.
[Informe](../deployment/reports/admin-database-separation-2026-10-29.md) y
[evidencia](../deployment/reports/admin-database-separation-2026-10-29.json).

**PostgreSQL local persistente178→179 + Admin1 APLICADO (29/10, autorización expresa).**
Respaldo completo (roles globales + principal, SHA-256) y restauración de ensayo en clúster
desechable con285 huellas idénticas antes de cambiar nada. Tablas administrativas178 vacías:
nada que trasladar (plan oficial sin escrituras). Dueño/migrador `algocredito_migrator`
separado del runtime `algocredito` con `role-separation.sql` oficial; `algocredito_admin`
(dueño `algocredito_admin_owner`, runtime `algocredito_admin_runtime`) y puente
`algocredito_admin_integration`; claves solo en ~/.pgpass. Admin1 con `migrate-admin.sh`;
179/179 con `migrate-local.sh`, huecos0, checksums178/179 y ledger previo iguales; privilegios
e aislamiento CONNECT/TEMP oficiales, cruces rechazados con conexiones reales. RLS/FORCE
251/251 y300 políticas iguales; 183 tablas financieras/comerciales idénticas tras arrancar.
API público readiness200 179/179 con cuatro workers sanos; API Admin arranca con sus
autocomprobaciones (Admin1, puente179, sin cruces). `.env` público sin cambios; entorno del
panel fuera del repo. Primer SUPERADMIN creado por el propietario con la CLI local y login
real con MFA PASS. Pruebas: backend1117/0 FAIL, Admin18/18, upgrades178/177→179 y prefijos
históricos PASS, E2E Chromium/WebKit10/10. CONNECT de PUBLIC en la base `postgres` fuera de alcance.
[Informe](../deployment/reports/local-schema179-admin1-applied-2026-10-29.md).

**NO EJECUTADO:** acceso a producción, VPN/firewall/red privada/SMTP real/nginx/servidor Debian.
Por instrucción del propietario,178 está solo en desarrollo y producción no tiene178; no se
conectó para revalidarlo. Limitaciones y procedimiento: [ADMIN_PANEL](ADMIN_PANEL.md).
Sin commit, push, tag ni deploy. El bloque siguiente es evidencia histórica, no estado fuente vigente.

## Histórico: implementación compartida178 y aplicación local (2026-10-29)

**IMPLEMENTADO y PROBADO LOCALMENTE en bases desechables; no desplegado.** Proceso API propio
(`backend/src/admin`, solo loopback), frontend propio (`frontend/admin`), schema **178**
`platform_admin_console` (fuente, baseline v178 y `EXPECTED_SCHEMA_VERSION=178`); aplicada a la PostgreSQL
local persistente (ver abajo); producción no. Rol PostgreSQL propio (`admin-privileges.sql`); runtime público sin acceso al panel.
Recuperación de contraseña por correo añadida al API/frontend públicos. Pruebas: PostgreSQL completo
**1402 PASS/0 FAIL/1 SKIP** (la omitida es la suite del panel, que corre en su arnés: 16/16 PASS), P0 y
Financial E2E incluidos; backend 1117 PASS/0 FAIL/220 SKIP (raíces PG ejecutadas aparte) y build PASS; frontend
`verify:full` 1531 PASS y build; E2E del panel Chromium/WebKit 10/10 (escritorio/tablet/móvil, temas);
red 4/4 unitarias y 29 render (nginx -t/nft -c OMITIDAS); upgrade oficial 177→178 desde baseline e historia,
38 baselines 140–178→178, instalación vacía, upgrade-001, instalación limpia y matriz PASS.
**Pendiente:** WebAuthn de administradores, SMTP real, aprobación institucional sobre vinculación real;
VPN/firewall/despliegue NO EJECUTADOS. Sin commit/push/tag/deploy. [Documento propietario](ADMIN_PANEL.md).
**PostgreSQL local persistente 177→178 aplicada (29/10, autorización expresa):** respaldo verificado y
restauración/ensayo PASS, migrador local oficial, 178/178 sin pendientes ni huecos, 20.356 huellas previas
idénticas, roles/ACL/RLS/.env sin cambios; backend `npm run dev` readiness HTTP200 178/178 y cuatro workers
sanos. Rol del panel autorizado (29/10) pero no creado: el rol habitual no tiene CREATEROLE; el usuario debe
crearlo como superusuario y fijar su clave y el primer administrador (pasos en ADMIN_PANEL). Entorno privado
del panel preparado fuera del repositorio. En esa base el runtime es dueño y sí puede leer las tablas del panel.
[Informe](../deployment/reports/local-schema178-applied-2026-10-29.md).

## PostgreSQL local actualizado176→177 — 2026-10-29

**GO técnico local del upgrade; API y workers operativos.** Autorización expresa
posterior a la implementación. algocredito(::1:5432), PostgreSQL17.11, rol habitual
algocredito;81 empresas. Aplicado/esperado177/177, cero pendientes y huecos0.
Producto1.4.7 sin cambio. Solo177 por migrador local oficial; preflight/verify
globales y81 contextos PASS;176 checksums coinciden (175 anteriores más177).
Entrada inicial1 sin checksum conservada; no sellado histórico inventado.

Backend/workers detenidos durante mantenimiento. Respaldo completo sin BYPASSRLS
mediante snapshot único/porciones RLS, privado y fuera del repo; restauración real
con20.275 huellas/22.938 filas idénticas y1.050 FK sin violaciones; ensayo177 PASS.
Tras aplicar, todas las huellas anteriores y secuencias iguales; roles/ACL/RLS,
ledger previo y .env conservados.22 identidades de operadora original registradas,
cero reasignaciones. No se forzó ningún preflight ni se corrigieron datos jurídicos.

Backend `npm run dev` operativo127.0.0.1:3000; readinessHTTP200/177/177. Cuatro workers
completaron ciclos sin fallos/issues.13.536 huellas financieras/comerciales iguales
también después de arrancar. Sin producción, modificaciones de Billing/AlgoBack,
reglas/roles/.env, commit/push/tag/deploy. Sin pruebas monetarias sintéticas en la
base persistente. Ownership local anterior conservado, sin certificación productiva.
[Informe, respaldo, límites y evidencia](../deployment/reports/local-schema177-applied-2026-10-29.md).

> El corte de implementación inferior describe el28/10, cuando177 todavía no se
> había aplicado; la autorización y actualización persistente de este apartado
> sustituyen ese pendiente, conservando los límites funcionales del modelo.


## Operadora única — implementada y probada localmente (2026-10-28)

**GO técnico local del modelo de una única entidad jurídica operadora estable por
tenant; no READY FOR PRODUCTION.** El suscriptor de AlgoBack permanece separado.
Producto1.4.7/HEAD6e6f063 sin cambio. Fuente, baseline y versión esperada177;
preflight/upgrade/verify y artefacto reconstruido/restaurado desde historia.
**177 NO aplicada a PostgreSQL persistente:** esta tarea no consulta ni modifica
esa base, sus roles, datos, archivos .env o procesos. Su aplicación requiere
posterior autorización. La API con estas fuentes requiere177 para estar ready.

PostgreSQL completo **1402 PASS/0 FAIL/0 SKIP**, incluidos P0-1/P0-2/P0-3/P0-4,
Financial E2E y22 casos focales de operadora (incluidos, no sumados otra vez).
Backend1113 PASS/0 FAIL/219 SKIP (raíces PG ejecutadas aparte), build PASS.
Frontend verify:full1531 PASS y build de producción PASS. Configuración Chromium12
(escritorio/tablet/móvil), WebKit4 (móvil); operadora WebKit3 (tres tamaños), temas
claro/oscuro, navegación/permisos/formularios/cambios sin guardar y sin overflow PASS.
Sistema visual Chromium3/WebKit1 PASS; diffs y arquitectura/tipos PASS.

Migrador oficial176→177 desde baseline y desde historia real, mantenimiento,
checksum/verify/repetición/runtime no propietario/RLS PASS. Todas las filas
históricas previas idénticas.37 baselines originales disponibles→177 y negativos
sin escrituras PASS; instalación vacía, historias1/2 y matriz con ambos linajes v1,
equivalencia, rollback/huecos/checksum PASS. Baseline174 original no existe localmente:
su ruta continúa NOT VERIFIED. Solo historias1/2/176/177 se certifican para177;
las demás no se dan por probadas por herencia de evidencia176.

La representación177 aprobada permite fijar operadora solo sin historia incompatible;
no habilita Ahorro automáticamente. Una aprobación176 requiere alcance global177
y nueva revisión independiente, sin ampliar poderes por el upgrade. Revocar/vencer
conserva identidad y obligaciones; nuevos compromisos que requieren autoridad se
bloquean, preservando devoluciones y resolución autorizadas. Cambios de nombre o
representante mantienen la misma entidad fiscal y su historia. Ahorro sigue siendo
opcional para Préstamos. No cambian libros, importes, reglas monetarias ni acreedores.

**BLOQUEADO por contrato:** sustitución de entidad con historia, contradicciones
históricas sin revisión, representación no vigente, fiscalidad incompatible o
retenciones representadas no soportadas. Límite heredado documental: se conservan
snapshots/acreedores, pero no se certifican los bytes visuales de REC antiguos cuyos
logo/pie/formato originales nunca se almacenaron. Sin producción, Billing/AlgoBack,
commit/push/tag/deploy. Se conserva el working tree y las optimizaciones previas.
[Contrato, detalle y límites](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md),
[informe con logs y huellas](../deployment/reports/single-financial-operator-2026-10-28.json),
[compatibilidad](../deployment/reports/baseline-compatibility-evidence-v177.json).

> Cortes históricos inferiores: sus diagnósticos y versiones describen su fecha.
> El NO-GO general de representación y la propuesta multiinstitución del25/10 quedan
> sustituidos por la decisión de operadora única y sus condiciones verificables.

## Eficiencia de recursos — cierre local (2026-10-26)

**GO técnico local de las optimizaciones conservadas; no certificación productiva ni
ahorro global de RAM demostrado.** Producto1.4.7/HEAD6e6f063 sin cambio; schema176/176,
readiness200. Se reutilizan formateadores visuales acotados (240,19→5,76ms por15.000
formatos), se pausa solo el contador de notificaciones oculto (2→0 GET/65s) y se
ordena una vez cada ventana de métricas (16,25→5,82ms con50 rutas). Medianas de tres
ensayos alternados; no son porcentajes de ahorro del sistema completo.

Caché/prebundle Angular probados y **descartados/revertidos**: arranque más rápido,
pero RSS CLI en reposo156,92→892,09MiB en el ensayo aislado. angular.json queda igual
al inicio; sin límites artificiales de memoria. No se tocan workers financieros,
pool, SQL monetario, Billing/AlgoBack, migraciones, roles ni .env.9.643 huellas
tabla/tenant de dominios monetarios idénticas a la evidencia previa; ledger/ACL/RLS
y roles conservados. Auditoría, sesiones y snapshots automáticos de cartera siguen
su actividad habitual. Institución operadora/emisor representado conserva su bloqueo.

Validación: PostgreSQL1392 PASS/0 FAIL/0 SKIP; backend1111 PASS/218 SKIP/0 FAIL;
frontend verify:full1514 PASS y build; Financial E2E dentro del PostgreSQL completo;
recursos Chromium/WebKit1/1 por ejecución; UI financiera Chromium2/WebKit1;
Nginx render/operación real PASS; tipos/arquitectura y diff--check PASS. Fallo
histórico employee-form-dialog no reproducido; sin modificar Empleados.
No producción, cambios persistentes de configuración, commit/push/tag/deploy.
[Documento propietario y límites](RESOURCE_EFFICIENCY.md).
[Evidencia agregada](../deployment/reports/resource-efficiency-2026-10-26.json).

## Upgrade local175→176 completado; API y workers operativos (2026-10-25)

**GO técnico local del upgrade.** algocredito(::1:5432), PostgreSQL17.11, usuario
habitualalgocredito; schema176/176, cero pendientes y huecos0. Producto1.4.7 sin
cambio; fuentes176 certificadas intactas. Migrador local oficial exit0; preflight y
verify globales y81 tenants READ ONLY PASS; checksum176 registrado/comprobado.
Autorización expresa sin respaldo. No producción, roles/propietarios/.env, versiones,
commit/push/tag/deploy ni escrituras monetarias sintéticas.

Backend/watch y workers detenidos antes de migrar.20351 huellas anteriores idénticas;
ledger previo, roles, propietarios/ACL/RLS y .env conservados. Nuevas tablas de
vinculación vacías con RLS/FORCE RLS. Reiniciado npm run dev en conexión existente:
readinessHTTP200/aplicado176/esperado176. Cuatro workers con ciclos exitosos y sin
fallos;11426 huellas financieras iguales después de reanudar. Backend operativo
127.0.0.1:3000, señal privada temporal, sin reconfigurar archivos de entorno.

Este corte sustituye el175/176 y HTTP503 del diagnóstico inferior, preservado como
historia. **El NO-GO de habilitación representada por coherencia financiera continúa**;
actualizar schema no retira el bloqueo. Runtime conserva ownership local previo.
[Informe y checksum](../deployment/reports/local-schema176-applied-2026-10-25.md).

## Cuentas: emisor autorizado, coherencia jurídica-financiera bloqueada (2026-10-25)

**NO-GO de habilitación representada; implementación financiera detenida por alcance.**
Se recibió autorización expresa para emisor/atribución mínima. El límite del mismo prompt
impide rediseñar libros, trasladar obligaciones o modificar sustancialmente Caja. El modelo
vigente no fija institución por cuenta, custodia, rol ni hecho/asiento; un encabezado nuevo
no acredita la titularidad del efectivo ni la liquidación entre entidades. Pagos desde cuentas
reducen pasivo contra cartera/ingresos del préstamo en un solo circuito interno. Tampoco176
modela vigencia independiente del poder de representación (sí vigencia de la declaración).
No se retiró ACCOUNT_INSTITUTION_DOCUMENT_ISSUER_PENDING ni se cambiaron emisores/finanzas.

Producto1.4.7/HEAD6e6f0631cd81b471ac7809ac8a8121ab6ca27255 y fuente/baseline176 intactos;
local persistente175, algocredito(::1:5432) comprobado READ ONLY. API observada ya en HTTP503
por aplicado175/esperado176 antes del ajuste de mensajes. No se migra ni se intenta forzar
readiness; no se cambian .env, roles, propietarios, conexiones, historia, Billing/AlgoBack,
préstamos o producción. No nueva migración177, versión, commit/push/tag/deploy.

Único cambio runtime: explicación del bloqueo (mismo código/condición) y avisos UI, sin
alterar aceptación, MFA, auditoría, borradores/suspensión o aprobación. Sondeo READ ONLY
176 con runtime sin owner/super/BYPASSRLS, metadatos/FK/índices/RLS y harness desechable.
PostgreSQL focal146 PASS/0 FAIL/0 SKIP (incluye Financial E2E y documentos históricos);
backend focal36 PASS; frontend verify:full1506 PASS; configuración Chromium9/WebKit3 PASS;
builds/tipos/arquitectura/sintaxis/diff PASS. Sondeo rechaza3 destinos/configuraciones
inseguros antes de conectar. No se suman1392 históricos como una ejecución completa nueva.
Dinero/documentos representados y vencimiento propio de representación BLOCKED/NOT RUN;
las regresiones del circuito existente no acreditan esos requisitos.

[Diagnóstico, propuesta por componente y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATOR_ISSUER_COHERENCE.md),
[evidencia verificable](../deployment/reports/accounts-issuer-coherence-2026-10-25.json).
Siguiente decisión: autorizar atribución/segregación institucional de Caja/Mayor, su
conciliación/cierre y política de cruces, conservando motores e historia. No implementado.

## Cuentas: institución operadora separada de la facturación — schema176 (2026-10-25)

**GO técnico local del corte176; habilitación representada BLOQUEADA por coherencia financiera (diagnóstico superior).**
Autorización expresa del propietario. Producto1.4.7 y HEAD6e6f063 sin cambios.
Fuente/baseline/`EXPECTED_SCHEMA_VERSION` **176** (`account_operating_institution`,
baseline v176 desde historia, catálogo y evidencia v176 publicados tras ejecutar).
**Base persistente sigue en175: 176 NO aplicada.** Sin Billing/AlgoBack, producción,
roles, .env ni commit/push/tag/deploy. La identidad de facturación no cambia.

El OWNER registra con MFA la institución que representa (razón social, RNC válido,
cargo, poder/acta/nombramiento por el almacenamiento seguro); queda en revisión y solo
una persona de la plataforma, ajena a la empresa, la aprueba o rechaza por la API
interna firmada. La habilitación usa la institución efectiva (representada aprobada o
la empresa directa apta); revocar detiene nuevas operaciones. Aprobar no habilita
ahorro. Comprobantes MOV y estados EDC se emiten aún con la identidad de la empresa en
servicios del Financial Core: **no se modificaron**; habilitar con institución
representada responde 409 `ACCOUNT_INSTITUTION_DOCUMENT_ISSUER_PENDING` (borrador y
suspensión permitidos). Requiere autorización específica para cambiar ese emisor.

PostgreSQL completo1392 PASS/0 FAIL/0 SKIP (suite nueva11+raíz); backend1110 PASS/
218 SKIP, build y arquitectura5 PASS; frontend verify:full1506 PASS. E2E configuración
Chromium9/WebKit3, apertura3/1, Cuentas3/1, integral2/1 PASS; WebKit configuración e
integral FAIL una vez (pestaña y bandeja de retiros, zonas sin cambios) y PASS al
repetir sin cambios. Upgrade175→176, 173→175, 35 rutas→176, historias153–172,
instalación limpia/vacía, matriz, backup/restore, roles, upgrades158→172, contratos
PASS. Arnés de historias: la repetición de SQL161/164 tras los upgrades protegidos
por versión 174–176 revertía funciones redefinidas; ahora se hace en una copia.
[Contrato 176](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATING_INSTITUTION_176.md) ·
[Evidencia v176](../deployment/reports/baseline-compatibility-evidence-v176.json).

## Cuentas: identidad institucional frente a facturación (2026-10-25)

**GO técnico local de la corrección.** La separación estructural se implementó después en176 (corte superior).
Producto1.4.7, HEAD6e6f063 y schema175 sin cambios; sin migración, Billing/AlgoBack,
Financial Core, base persistente ni producción. La habilitación reutiliza la única
identidad de `organizations` (la del suscriptor/facturación, bloqueada al vincular
AlgoBack) y el aviso pedía corregir en otra pestaña datos inmutables. Ahora la lectura
clasifica el problema (persona física, RNC protegido o dato editable), el aviso es
compacto, solo enlaza lo editable por el router con regreso, y nunca propone cambiar el
tipo de persona ni un RNC bloqueado; la guarda SQL174 sigue decidiendo. Corregido además
«Salir sin guardar» que no cerraba el editor. Una persona física sigue sin poder habilitar
captación: registrar una institución operadora distinta requiere migración y evidencia
(propuesta en el contrato UX, no implementada). PostgreSQL1380 PASS/0 FAIL/0 SKIP;
backend1108 PASS/217 SKIP, build y arquitectura PASS; frontend verify:full1503 PASS;
configuración Chromium9/WebKit3, apertura Chromium3/WebKit1. El API compilado persistente
no se reinició: no carga este código. Sin commit/push/tag/deploy.
[Diagnóstico, cambio y propuesta](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md#identidad-institucional-frente-a-identidad-de-facturación--2026-10-25).

## Cuentas: configuración separada y habilitación guiada (2026-10-25)

**GO técnico local de UX.** Producto real1.4.7 y HEAD6e6f0631cd81b471ac7809ac8a8121ab6ca27255
sin cambios. Persistente175/175, cero pendientes, consulta oficial solo READ ONLY;
readinessHTTP200 antes/después. No se repiten upgrades ni se modifica .env,
roles/propietarios/conexiones, datos financieros, Billing/AlgoBack o producción.
API/workers locales preexistentes no reiniciados; runtime conserva su ownership.

Configuración → Configuración de cuentas (`/configuracion/cuentas`) reúne productos,
habilitación, débitos y ocho nombres. `/cuentas` conserva operaciones/bandejas y
`/cuentas/:id` detalles; marcadores anteriores compatibles y secciones por permisos.
Cinco pasos de declaración, documentos privados, borrador/confirmación separados,
historia/suspensión y aceptación/MFA intactos. Motivos precisos de identidad desde
un dato adicional de lectura; recuperar foco actualiza la empresa y exige nueva
confirmación si cambia su identidad. El metadato nuevo se probó en API aislado;
el proceso compilado persistente no se reinicia para cargarlo y la UI admite el
contrato previo. No hay migraciones nuevas ni cambios de Financial Core.

PostgreSQL completo1380 PASS/0 FAIL/0 SKIP; backend focal30 PASS; frontend
verify:full1498 PASS, tipos/arquitectura/build PASS. Chromium11 y WebKit5 escenarios
únicos PASS: configuración en ambos temas, borradores/documentos, permisos/rutas,
apertura presencial y ciclo financiero integral, incluido préstamo sin cuentas.
Capturas WebKit requirieron espera acotada de tema/animación; repetición final PASS,
sin reducir asserts financieros. git diff --check PASS. Empleados intacto; avisos
previos de build my-integrity/SCSS de Suscripción permanecen. Backend unitario
completo, nuevo upgrade/restore y producción NOT RUN; no se atribuyen resultados.

[Contrato UX, archivos, límites y reproducción](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md),
[evidencia y SHA de logs](../deployment/reports/accounts-configuration-reorganization-2026-10-25.json).
Trabajo previo preservado; sin commit/push/tag/deploy ni preparación de release.

## Upgrade local173→175 aplicado y backend operativo (2026-10-25)

**GO técnico local del upgrade.** algocredito(::1:5432), PostgreSQL17.11,
usuarioalgocredito; schema175/175 y0 pendientes. Producto real1.4.7 ya presente
al comenzar, sin cambio de versión; HEAD observado6e6f0631cd81b471ac7809ac8a8121ab6ca27255. SQL174/175,
manifiestos y checksums certificados intactos. Preflight/upgrade/verify oficiales
PASS en orden; migrador local exit0, huecos0 y sellado oficial de ambas huellas.
No backup/restore por dispensa expresa. No producción ni commit/push/tag/deploy.

Mantenimiento sin API/workers hasta validar:269 tablas anteriores/80 tenants,
ledger previo, roles/propietarios/ACL y .env idénticos. Nuevas declaraciones y
archivos0, RLS/FORCE RLS/InitPlan verificados. Tras reanudar:11285 huellas
financieras sin diferencias;47 préstamos,136 cuotas,26 pagos,42 allocations,
37 asientos/82 líneas preservados.0 cuentas/mandatos/intereses programados.
Solo trabajo ALGOBACK_PROVISIONING FAILED no reclamable; sin jobs contables
pendientes. No dinero ni declaraciones ficticias, ni pruebas monetarias persistentes.

**API local reanudado**: servidor normal compilado,127.0.0.1:3000,
readinessHTTP200/version1.4.7/schema175/175. Débitos/alertas/intereses READY;
cuatro workers completaron ciclos sin errores, señal80/80 sin atrasos/conciliación
fallida. Señal privada temporal en/tmp, sin modificar .env. Metadatos normales
DPoP/snapshots de cartera cambiaron; datos financieros no. Se conserva el runtime
propietario local previo, no segregación productiva; no se cambiaron roles.

Único ajuste de herramienta: ROOT en database/migrate-local.sh usa el padre
inmediato del layout vigente. RED ruta/--check GREEN,11 contratos y build PASS.
No se editaron migraciones publicadas ni servicios financieros/Billing/AlgoBack.
Este estado sustituye la pausa/schema173 del corte3D inferior, que se conserva
como historia de certificación antes de este upgrade.
[Informe, checksums y controles](../deployment/reports/local-schema175-applied-2026-10-25.md).

## Fase3D — habilitación institucional OWNER cerrada localmente (2026-10-25)

Producto1.4.6/HEAD5534d4ba49cb1a3896fcb249ef1ad34c9fbb9617 sin cambios.
Fuente/baseline175; PostgreSQL persistente algocredito(::1:5432) confirmado173
mediante BEGIN READ ONLY. **174/175 no aplicadas a la base persistente**. API
persistente sigue pausada, sin listener3000; no se reiniciaron sus workers.
Producción NO ACCEDIDA. Sin cambios de .env, roles, propietarios o conexiones
persistentes. Sin commit/push/tag/deploy; trabajo paralelo anterior preservado.

OWNER real, con reconfirmación/MFA, puede preparar/presentar/suspender la
habilitación de ahorro a la vista mediante declaración y respaldo privado.
Versiones, identidad, términos aceptados y archivos son inmutables y auditables;
no constituyen licencia oficial. Solo tipos implementados, sin habilitar productos
reservados; cooperativa requiere socio vigente. Firmas161/historia intactas y
prohibiciones expresas prevalecen. Sin retención soportada/documentada no acreditar
intereses; devengos y fórmulas intactos. Devolución legítima tras suspensión/expiry
se separa de nuevas aperturas con autorización humana adicional y sin omitir los
controles de retiro, Caja, saldo, titularidad, restricciones o segregación.

Migraciones174/175 y baseline175 preparados, probados y congelados al cierre.
175 corrige InitPlan detectado por verify135. El primer freeze fue prematuro;
autorización humana expresa permitió corregir SOLO esos dos borradores antes
publicación/aplicación persistente.173 y anteriores no cambiaron. Upgrade oficial
173→175, preflight/verify/checksums/mantenimiento/repetición SQL, instalación limpia,
34 baselines, historia v1/v2 y matriz canónica PASS. Catálogo incluye no-op175.

PostgreSQL1379 PASS/0 FAIL/0 SKIP; backend1104 PASS/216 SKIP/0 FAIL;
frontend verify:full1488 PASS/0 FAIL. Chromium11/WebKit4 (configuración6/2,
apertura3/1, integral2/1); tipos/build/arquitectura, Nginx y contratos PASS.
Respaldo/restauración monetario272 tablas/todas las secuencias idénticas y dos
archivos legales/fiscales SHA verificados; débito pendiente y2 acreditaciones
una sola vez, conciliación exacta y readiness200/175 con cuatro workers sanos.
Employee-form-dialog no modificado; fallo histórico no reproducido en esta suite.

EXPLAIN falló solo sobre copia reutilizada: contraste fresco173/174 y completo175
PASS, prueba intacta. Verificador de despliegue corregido para reutilizar catálogo
histórico165/166 ya publicado y no confundir un identificador no_truncate con SQL;
HEAD reprodujo el defecto, SQL histórico intacto,12 formas reales bloqueadas por PG.
**GO técnico local3D; NO-GO activación productiva** hasta aplicación autorizada de
upgrade/roles/monitor del host y requisitos institucionales/fiscales. No se exige
certificar50,000 para esta fase ni se declara esa capacidad.
[Contrato e informe completo](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md),
[evidencia de cierre y archivos](../deployment/reports/accounts-phase3d-2026-10-25.json).

## Fase3C.2 — seguridad, supervisión y recuperación aisladas (2026-10-24)

Preparación técnica local implementada: separación explícita propietario/runtime/
respaldo/importador; ACL sin membresías administrativas, TEMP/setval o EXECUTE público
innecesarios; señal privada y timer independiente de API, integrado al gate oficial.
No se cambian reglas financieras, criptografía, migraciones ni producto1.4.6/schema173.
Autorización posterior requerida para aplicar roles/conexiones/timer a destino real.

Backup/restore monetario oficial en DOS clústeres desechables:270 tablas y todas las
secuencias idénticas, archivos privados verificados; depósito/retiro/transferencia/
pago/intereses/mandatos/comprobantes reales sintéticos, conciliación exacta. Pendiente
restaurado cobra una vez; dos acreditaciones pendientes una vez; segunda pasada y
replay idempotente sin duplicar dinero. API normal restaurado200/173 y cuatro workers
sanos; monitor continúa después de detenerlo. Roles reales no propietarios, RLS/
FORCE RLS y clientes por sucursal, auditoría, SECURITY DEFINER y permisos probados.

PostgreSQL1361 PASS/0 FAIL/0 SKIP; backend1099 PASS/215 SKIP/0 FAIL;
arquitectura5, snapshot4, sonda9, render6, builds/tipos, roles/RLS, recuperación,
33 baselines/matriz, Nginx y contratos PASS. UI y systemd nativo NOT RUN en esta fase.

Evidencia de cierre y resultados finales en el [documento propietario3C.2](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATIONAL_READINESS_PHASE_3C2.md)
y [registro verificable](../deployment/reports/accounts-phase3c2-2026-10-24.json).
GO de preparación local sujeto a esos resultados; NO-GO de activación productiva
hasta controles del host, roles, receptor de avisos y requisitos regulatorios/fiscales.
No se exige50,000 para cerrar3C.2 ni se declara esa capacidad. Admisión sigue false.

**API local persistente pausado deliberadamente**: se detuvo su watcher antes de
editar server.ts para no reiniciar workers contra datos persistentes. Readiness200/
173 persistente fue observado al inicio; los nuevos200 son de bases desechables.
No se modificaron .env, conexiones, roles, propietarios ni datos persistentes.
Frontend/sidebar y trabajo3B/3C/3C.1 preservados. Sin commit/push/tag/deploy.

## Fase3C.1 — cierre de capacidad; objetivo50,000 NO-GO (2026-10-24)

20 empresas/5,000 clientes adicionales; transporte preparado:1,000/1,000 lecturas
HTTP completadas sin ampliar pool20. Política alternativa20/4/1024/64/2s acota cola;
p99 1.62s, sin gate1.37s; no prueba1,000 monetarias ni500 empresas. No activar: opt-in
sigue false; piloto128 rechaza356/500 y856/1,000. Integridad de las tres copias PASS,
20 operaciones por etapa, duplicados con único efecto y conciliación20 empresas.
Backend1095 PASS/215 SKIP; builds/tipos/arquitectura5, render3, despliegue y runtime1
PASS. PostgreSQL RED1359 PASS/2 FAIL: el test seleccionaba otra ejecución del mandato
(NOTHING_DUE), mientras la enlazada al pago sí quedaba REVERSED. Autorización humana
expresa recibida para corregir solo el selector del test por tenant/mandato/pago y
mantener todos los asserts. GREEN completo1361 PASS/0 FAIL/0 SKIP; focal14/14
en tres repeticiones, incluida la rama AUTO_DEBIT. Sin cambios de motor financiero.
Recorrido principal Cuentas Chromium3/WebKit1 y apertura presencial WebKit1 nuevos
PASS, con esperas/selectores actualizados a la UI vigente, sin cambiar sus operaciones.
Las 5,000/10,000/50,000 HTTP y carga combinada de workers siguen NOT RUN por límites
del entorno; 1,000 lecturas no cumplen el SLO candidato p99≤1s ni prueban producción.
Readiness preexistente HTTP200, producto1.4.6/schema173/173; no se cambió el backend
persistente, su configuración ni su base. Sin migraciones, roles, Financial Core
runtime, Billing, versiones o publicación. **NO-GO objetivo50,000/producción**.
[Informe de capacidad, diagnóstico RED y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CAPACITY_PHASE_3C1.md).


## Configuración autorizada de Cuentas — UX local validada (2026-10-24)

Productos y permisos de operación, ocho nombres singular/plural y ayudas de débitos
automáticos; sin códigos internos en la vista habitual ni aviso de módulo separado.
Permisos y disponibilidad siguen en backend; sin Financial Core/API/SQL nuevos.
Frontend verify:full1485 PASS; permisos/autorizaciones25 PASS; Chromium3/WebKit1
PASS en ambos temas, responsive. Sin acceso ni cambios a PostgreSQL persistente,
roles, .env, claves, versión o producción; API local no se reinició en esta tarea.
Al cierre se observó un backend preexistente en127.0.0.1:3000 con cwd backend;
no se inició ni detuvo. La pausa de3C.1 es un corte histórico, no el estado actual.
Sin commit/push/tag/deploy.
Vacío confirmado: exportación/verificación/importación existen, pero no expediente
completo de solicitud/revisión/emisión independiente. Confianza pública productiva
vacía; OWNER no se autoautoriza. No se implementa emisión ni habilitación regulada.
[Implementación, diagnóstico separado, pruebas y pendientes](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md).


## Fase3C.1 — capacidad/admisión local; objetivo50,000 NO-GO (2026-10-24)

Verificado producto1.4.6/HEAD5534d4ba49cb1a3896fcb249ef1ad34c9fbb9617;
fuente y persistente173. La base algocredito(::1:5432) se consultó solo READ ONLY.
Readiness200/173 observado antes de detener deliberadamente el watcher local
preexistente para evitar reinicios/escrituras de workers durante ediciones.
**API persistente pausado al cierre**; no confundir con los APIs desechables de prueba.
No se cambiaron .env, roles, propietarios, conexión, datos financieros ni migraciones
persistentes. Trabajo3B/3C/sidebar preservado; sin versión nueva ni publicación.

Implementado: admisión opcional antes de adquirir PoolClient, límites globales/tenant,
cola round robin acotada, timeout/503 Retry-After, cancelación solo de espera y permiso
hasta client.release. Observación agregada de pool/transacciones/SQL/CPU y cierre
HTTP499 sin duplicar active. DB_ADMISSION_ENABLED=false por defecto; piloto16 activos,
4/tenant, cola128/8 y500ms, sin incrementar pool20. No es cola monetaria durable ni
política distribuida, y pool.query/importador conservan sus rutas existentes.

Ensayo real HTTP/auth/DPoP/RLS con20 empresas y5,000 clientes adicionales, checkpoint
idéntico antes/después:100/100 HTTP exitosas; p95 216.46→226.11ms. A500 y1,000 hubo
ECONNRESET y503 de capacidad: NO-GO, no aceptación por contabilizar respuestas.
Cola pico pool775→1. Sostenido5s/16 en vuelo/100ms think time:675 y695 éxitos sin
rechazos; no es máximo de throughput. Ruido80+20: las20 solicitudes de otras19
empresas pasaron; el gate rechazó68 de la ruidosa. Depósito/retiro/transferencia/
pago:20/20 cada etapa;8 respuestas duplicadas con4 efectos;20 aperturas sin dinero.
Balances exactos y conciliación en20 empresas.5,000/10,000/50,000 HTTP NOT RUN por
límite seguro del Mac8GB; no se certificó carga monetaria500×100 ni flota multiinstancia.

PostgreSQL1361 PASS/0 FAIL/0 SKIP con gate activo (política amplia de regresión);
backend1092 PASS/215 SKIP, build/tipos/arquitectura5 PASS; runtime no dueño1 y
config render3 PASS. Chromium integral2/WebKit1 PASS con la política piloto.
Contratos de despliegue PASS; frontend verify:full no repetido (sin cambios UI).
[Informe, SLO candidatos, arquitectura, riesgos y reproducción](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CAPACITY_PHASE_3C1.md).
GO local del mecanismo de protección; **NO-GO del objetivo y NO READY FOR PRODUCTION**.
No Financial Core/Billing/AlgoBack/precios, nuevas dependencias, commit/push/tag/deploy.

## Fase3C — endurecimiento local; NO-GO productivo (2026-10-23)

Producto verificado1.4.6, HEAD5534d4ba49cb1a3896fcb249ef1ad34c9fbb9617;
fuente/baseline/persistente173/173, readiness HTTP200. Base local consultada solo en
READ ONLY: runtime algocredito sin super/BYPASSRLS/CREATEDB/CREATEROLE, propietario
de1374 objetos pg_class; no se cambiaron roles, propietarios, conexiones ni .env.

Implementado: preflight canónico rechaza runtime privilegiado/propietario o con
membresía elevada antes de ACL; salud de workers con duración, último éxito e
incidencias atendidas por empresa, códigos seguros; sonda API independiente y
harness de roles/carga. Reglas/SQL financieros y migraciones intactos. Trabajo previo
3B/sidebar preservado. RED/GREEN de roles y telemetría ejecutados.

PostgreSQL final **1361 PASS/0 FAIL/0 SKIP**, incluidos P0/Financial E2E.
RED anterior1359 PASS/2 FAIL: fixture temporal de intereses y su suite, idéntico a
HEAD (SHA256 ef5d3373…). Con autorización expresa se corrigieron solo las fechas
de suspensión/reactivación en la zona de la empresa, conservando aserciones,
cálculos y servicios. Repetición completa GREEN; sin cambios de reglas financieras.
Backend1088 PASS/215 SKIP (PG se ejecuta aparte), frontend verify:full1483 PASS con
build; arquitectura5; Chromium apertura3/integral2, WebKit apertura1/integral1.
Roles/SECURITY DEFINER paths, backup/restore sintético, upgrade172→173, matriz/
instalación limpia, compatibilidad11, contratos y render Nginx PASS. Último usa
Jinja2 existente en entorno previo, sin instalar dependencias.

Objetivo comunicado:500 empresas×100 operaciones simultáneas (50,000). Ensayo
**sintético MOV**, pool20 y espera2s:876/700 completadas en dos corridas;49,124/49,300 fallidas; no certifica
throughput monetario. **NO-GO de capacidad**. Vigilancia externa programada, revisión
exhaustiva de privilegios, separación persistente y recuperación monetaria tras
restore integral siguen pendientes. [Contrato 3C, evidencia, procedimientos y
fronteras](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PRODUCTION_HARDENING_PHASE_3C.md).
Sin producción, migraciones persistentes, operaciones monetarias de prueba en la
persistente, versiones nuevas ni commit/push/tag/deploy. No READY FOR PRODUCTION.

## Fase3B — apertura presencial: GO técnico local (2026-10-23)

Producto detectado1.4.6, HEAD5534d4b, fuente/persistente173/173 y readiness200;
no versión ni schema modificados. Cliente→producto elegible→revisión; formulario
canónico de Clientes integrado mediante composición y protección de cambios sin
guardar; orientación backend sin reserva/dinero, bandeja paginada con sucursal,
solicitante y búsqueda. Activación y depósito separado por Caja intactos.

PostgreSQL1360 PASS/0 FAIL/0 SKIP, focal20; backend1086 PASS/214 SKIP;
frontend verify:full1483 PASS y build; focal UI28. Integral Chromium3 (tablet
repetido GREEN tras espera explícita de navegación), WebKit1; presencial visual
Chromium3/WebKit1. Arquitectura/contratos/matriz/compatibilidad11 y diff check PASS.
Sin cambios de Préstamos, Financial Core, Billing/AlgoBack, migraciones, roles ni
conexiones persistentes; trabajo previo del sidebar preservado. Sin producción,
operaciones sintéticas persistentes ni commit/push/tag/deploy. El mínimo de apertura
existente es informativo y se presenta como referencia; imponerlo para activar
requiere otro alcance financiero. No READY FOR PRODUCTION.
[Contrato, matriz A–J, archivos, evidencia y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPENING_PHASE_3B.md).

## Cuentas: todos los planes y cupo — GO técnico local (2026-10-23)

Autorización comercial expresa: Cuentas incluido en todos los derechos vigentes,
cupo independiente igual a `entitlements.limits.clients` (on-premises conserva
ilimitado). PENDING_APPROVAL reserva; ACTIVE/SUSPENDED consumen; REJECTED/CLOSED
liberan sin borrar historia. Barrera tenant y conteo agregado de todas las sucursales
en solicitud/aprobación; operaciones existentes no consultan ese cupo. UI muestra
uso/disponibles y evita ofrecer apertura agotada; regulatorio permanece separado.
Sustituye el pendiente histórico de licencia/llave accounts en AlgoBack, sin nuevos
campos externos ni modificar Billing. Sin cambios de Financial Core o precios.

PostgreSQL **1359 PASS/0 FAIL/0 SKIP**, P0/Financial E2E incluidos; focal19,
integral37; backend1086 PASS/214 SKIP, frontend verify:full1473 PASS, tipos/builds/
arquitectura PASS; Chromium3/WebKit1; contratos, compatibilidad11 y upgrade oficial
172→173 desechable PASS; diff check PASS. Las pruebas de pérdida de licencia usan
ahora suscripción realmente vencida, conservando aserciones. Sin migración nueva:
producto1.4.5, fuente/persistente173/173, readiness HTTP200; sin operaciones
sintéticas persistentes, autorizaciones ficticias ni producción. Sin commit/push/
tag/deploy. [Política, archivos, evidencia y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_COMMERCIAL_CAPACITY.md).

## Upgrade local173 aplicado — 2026-10-23

Autorización expresa del propietario, con dispensa de respaldo/restauración.
Base local algocredito (::1:5432) **172→173**, única pendiente aplicada: preflight
oficial (80 tenants), upgrade, verify y sellado canónico PASS; checksum `ce6cfd19…`,
0 pendientes. Producto1.4.5/HEAD f12e869 sin cambio. Backend npm run dev iniciado
localmente, readiness **HTTP200,173/173**; workers de intereses, débitos y alertas
READY, sin errores de esquema. Antes de iniciar:0 cuentas y0 mandatos/ejecuciones,
sin operaciones monetarias programadas. Huella de21 tablas financieras idéntica
antes/después/tras arranque (47 préstamos,26 pagos,37 asientos). Roles, propietarios,
conexiones y .env intactos; configuración local runtime=propietario permanece.
Sin producción ni operaciones de prueba. [Informe y límites](../deployment/reports/local-schema173-applied-2026-10-23.md).
Los cortes inferiores que dicen persistente172 corresponden al estado anterior;
esta aplicación autorizada los sustituye para el estado local vigente.

## Corrección 3A-01 — RESUELTO / GO técnico local (2026-10-23)

Autorización expresa para corregir solo bloqueos. RED 40P01 determinista entre
retiro (MOV→cuenta) y transferencia (cuenta→MOV). Dos cambios de código: barrera MOV
existente antes de cuentas en transferencias/reversos y pagos de cuota/capital
desde cuenta (incluye automático); conserva préstamo primero y UUID de cuentas.
Sin consumo anticipado de números, reglas financieras, reintentos ni SQL nuevos.

Diez pares en ambos órdenes: focal 54 PASS; PostgreSQL completo **1358 PASS/0 FAIL/0
SKIP** (P0-1…P0-4 y Financial E2E); backend 1086 PASS/0 FAIL/214 SKIP; frontend
verify:full 1472 PASS con build. Tipos/arquitectura, matriz/instalación limpia,
upgrade oficial 172→173 y 33 baselines 140–172 PASS. Cuentas Chromium 3/WebKit 1,
integral 2H+3A 2/1, Préstamos 36/36 por motor; conciliación exacta. Render Nginx SKIP
por Jinja2 ausente en Python disponible y entorno de pruebas anterior (sin cambios
Nginx); sin tocar Empleados: fallo antiguo no reproducido. Riesgo: mayor espera
por tenant/MOV; sin benchmark productivo. **GO técnico local de 3A-01; NO READY FOR
PRODUCTION**. [Grafo, pruebas, archivos y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md).

Producto 1.4.5/HEAD f12e869 sin cambios; fuente y bases desechables 173. Persistente
**172**, localhost `::1:5432`, verificada en READ ONLY; 173 intacta y sin aplicar.
No iniciar backend/worker persistente ni migrar sin autorización posterior.
Sin producción, Billing/AlgoBack, roles, conexiones, commit/push/tag/deploy.

## Cuentas — fase3A intereses de ahorro (corte local autorizado, 2026-10-23)

HEAD f12e869, producto1.4.5 sin cambio. Fuente/baseline/`EXPECTED_SCHEMA_VERSION` **173**
(`customer_accounts_savings_interest`, baseline v173 desde historia). **Base local persistente en
172, sin aplicar 173** (solo consultas `BEGIN READ ONLY`; sin tablas de intereses ni ejecutor):
aplicarla requiere autorización posterior. El backend local con este código informa migraciones
pendientes (alerta `PENDING_MIGRATIONS` existente, ahora 172/173); al cierre no estaba corriendo.
Autorización del propietario: Fase3A (cálculo, devengo y acreditación de intereses de ahorro) y
solo las extensiones del Financial Core para devengo, acreditación, tipos contables, guardas
SQL, conciliación, reversos y comprobantes; sin cambios de amortización, intereses de
préstamos, mora, allocations, cobros, Caja, transferencias ni débitos automáticos.

Condiciones por producto con vigencia sin retroactividad y aprobación de otra persona (sin
excepción OWNER); remunerar exige declarar el tratamiento fiscal con su respaldo (sin motor ni
retenciones). La base calcula el interés simple diario sobre el saldo contable al cierre de
cada día local (subledger), con mínimo, retenciones según la base, estado, base 365/360 y un
redondeo por tramo mensual. Devengo (gasto / intereses por pagar) y acreditación (por pagar /
pasivo de depósitos, `INTEREST_CREDIT` con MOV, sin Caja ni CJ/EG) separados; worker cada
30 min con ejecutor técnico y guarda de schema antes de escribir; liquidación anticipada antes
de cerrar; reversos con aprobación y `REVIEW_REQUIRED` sin fondos; conciliación y estados de
cuenta con intereses. UI: panel por producto, bandejas y sección en la ficha de la cuenta.
Interbloqueo real con el retiro corregido (período → MOV → cuenta). **Hallazgo 3A-01** registrado fuera del alcance original; corregido después con autorización
específica (véase el cierre vigente anterior).

PostgreSQL **1338/1338, 0 FAIL/0 SKIP** (suite 3A 16+raíz, RED en172); backend1086 PASS/214
SKIP, tipos, build y arquitectura PASS; frontend `verify:full`1472 SUCCESS con build; E2E
Cuentas Chromium3/WebKit1, integral 2H+3A Chromium2/WebKit1, Préstamos36/36 por motor,
fundación3/1, Numeraciones3/1; upgrade172→173 RED+guarda+PASS, 33 baselines140–172→173,
historias153/156–172, instalación limpia/vacía, matriz, backup/restore, roles, contratos PASS;
catálogo y evidencia v173 publicados tras ejecutar. Sin commit/push/tag/deploy.
**GO técnico local de 3A; NO READY FOR PRODUCTION** (173 sin aplicar en la persistente, llave
comercial AlgoBack, autorización regulatoria real, contrato fiscal y validación
productiva pendientes; 3A-01 resuelto en el cierre vigente al inicio de este documento).
[Informe](../deployment/reports/accounts-phase3a-savings-interest-2026-10-23.md) ·
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_SAVINGS_INTEREST_PHASE_3A.md) ·
[Evidencia v173](../deployment/reports/baseline-compatibility-evidence-v173.json).

## Cuentas — estabilización final de interfaz: 2H-04, 2H-08, 2H-09 y avisos (corte local autorizado, 2026-10-22)

HEAD f12e869, producto1.4.5 y schema172 sin cambio (base local172/172, readiness HTTP200; sin
migración ni operaciones en la persistente). Autorización del propietario: estabilización final de
la interfaz de Cuentas y corrección de 2H-04/2H-08/2H-09, sin nuevas operaciones financieras ni
cambios de reglas, Financial Core, Billing o AlgoBack. `/cuentas` sin el aviso técnico extenso
(ni «intereses todavía no»); aviso de licencia según `commercial.reason` real (pendiente de
habilitación comercial o suscripción no confirmada, nunca «el plan no lo incluye»; sin aviso con
el módulo habilitado) y restricción regulatoria aparte. **2H-04 RESUELTO**: depósito sin respuesta
queda fijo y se comprueba con la misma clave («Comprobar y reintentar», replay del servidor).
**2H-08 RESUELTO**: el menú de cuenta salía 108 px a 1440 px recortado por el marco; la barra
superior cede ancho (búsqueda, chip con elipsis y `title`, menú compacto desde 1280 px), exigido
en E2E a 1440/1280/1024 px, tablet y móvil. **2H-09 RESUELTO**: el error era `GET
/api/auth/organizations` del menú de cuenta sin manejador, abortado por WebKit al cambiar de
documento; ahora se cancela con el componente y un fallo real se dice en el menú. Pagos cancela
sus lecturas al salir e informa fallos de búsqueda/importes.

Frontend `verify:full`**1461 SUCCESS** con build; E2E Cuentas Chromium3/WebKit1, integral 2H
Chromium2/WebKit1, Préstamos Chromium36 y WebKit6/6 corridas tras corregir (antes 4 fallos en10),
fundación visual Chromium3/WebKit1; backend1081 PASS/213 SKIP, build y arquitectura PASS;
`git diff --check` PASS. PostgreSQL no repetido (sin cambios de contrato; último1321/1321).
Validación visual automatizada, sin inspección manual. Sin commit/push/tag/deploy.
**GO técnico local; NO READY FOR PRODUCTION** (llave comercial AlgoBack, autorización
regulatoria real y validación productiva pendientes).
[Informe §17](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#17-estabilización-final-de-la-interfaz-2h-04-2h-08-2h-09-y-avisos-2026-10-22).

## Cuentas — cierre2H: 2H-03 alertas operativas de débitos automáticos (corte local autorizado, 2026-10-22)

HEAD f12e869, producto1.4.5 sin cambio. Fuente/baseline/`EXPECTED_SCHEMA_VERSION` **172**
(`customer_accounts_autodebit_alerts`, baseline v172 desde historia). **Base local persistente
171→172 aplicada el2026-10-22** con autorización expresa y dispensa de respaldo: backend local
detenido de forma ordenada (0 configuraciones, mandatos y ejecuciones en80 empresas), preflight
oficial, upgrade, verify y checksum canónico PASS (`2c2a8cad…`, igual al publicado), cero
pendientes, huella de datos idéntica, readiness HTTP200 (172/172), worker y alertas READY; sin
alertas ni cobros; roles, propietarios y conexión intactos.
[Aplicación local](../deployment/reports/local-schema172-applied-2026-10-22.md).
Autorización del propietario: «AUTORIZO corregir el hallazgo 2H-03 … No crear funcionalidades
financieras nuevas». Sin cambios del motor de cobros, límites de reintentos, amortización,
intereses, mora, allocations, Billing ni AlgoBack; avisos solo internos.

**2H-03 RESUELTO**: tabla propia `customer_account_autodebit_alerts` (una por ejecución y tipo:
fallo definitivo, reintentos agotados, fallo técnico reiterado, ejecución sin procesar más allá
del margen configurable, por defecto 60 min) con guarda de condición real, historia de solo
añadir, RLS de empresa y sucursal. Barrido idempotente fuera del cobro, al terminar la pasada
del worker y en el monitor de alertas (observa un worker detenido; la caída del proceso entero
exige vigilancia externa). Aviso interno por el outbox (permiso de Cuentas, sucursal y cartera,
sin importes). Bandeja en `/cuentas` (pestaña Alertas): consultar, filtrar, reconocer, marcar
atendida e historial; reconocer o atender nunca cobra ni reintenta (`accounts.autodebit.manage`,
conflictos sin excepción OWNER, versión optimista).

PostgreSQL **1321/1321, 0 FAIL/0 SKIP** (suite de alertas14/14, RED en171); backend1081 PASS/
213 SKIP, tipos, build y arquitectura PASS; frontend `verify:full`1452 SUCCESS con build; E2E
integral 2H Chromium2/WebKit1 (bandeja de alertas con worker real) y Cuentas Chromium3/WebKit1;
upgrade171→172 RED+5 PASS, 32 baselines140–171→172, historias153/156–171, instalación
limpia/vacía, matriz, backup/restore, roles, contratos PASS; catálogo y evidencia v172
publicados tras ejecutar. Sin commit/push/tag/deploy.
**GO técnico local con172 aplicada localmente; NO READY FOR PRODUCTION** (llave comercial
AlgoBack, autorización regulatoria real y validación productiva pendientes).
[Informe §16](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#16-cierre-de-2h-03-alertas-operativas-de-débitos-automáticos-2026-10-22) ·
[Evidencia v172](../deployment/reports/baseline-compatibility-evidence-v172.json).

## Cuentas — cierre2H: 2H-01 y 2H-02 resueltos (corte local autorizado, 2026-10-22)

HEAD f12e869, producto1.4.5 y schema171 sin cambio (**sin migración**); base persistente sin
operaciones de prueba. Autorización del propietario para corregir 2H-01 y 2H-02 con las
modificaciones mínimas del Financial Core, sin cambiar reparto, amortización, intereses, mora
ni contabilidad. **2H-01 RESUELTO**: la previsualización entrega una huella de la intención
(préstamo, modalidad, importe, fecha operativa, saldo con mora y reparto línea por línea) y el
cobro canónico la recalcula con el préstamo bloqueado; si cambió, 409 `PAYMENT_INTENT_STALE`
sin escribir nada. Obligatoria en todo pago presencial desde cuenta (directo y aprobación, la
huella vive en la de la solicitud); opcional en `POST /payments` (móvil/sincronización); el
débito automático no la usa. **2H-02 RESUELTO**: el contexto de cobro trae `autoDebit` y Pagos
avisa del mandato activo sin bloquear ni mostrar la cuenta; tras un 409 muestra qué cambió y
pide confirmar de nuevo, sin reenvío automático.

RED determinista (guarda retirada en copia del backend: el pago confirmado para la cuota 1 se
cobró tras el débito automático como adelanto de la cuota 2) → GREEN suite 2H14/14 ×4.
PostgreSQL **1307/1307, 0 FAIL/0 SKIP**; backend1076 PASS/212 SKIP, tipos, build y
arquitectura PASS; frontend `verify:full`1445 SUCCESS con build; E2E Cuentas Chromium3/WebKit1,
integral 2H Chromium2/WebKit1, Préstamos Chromium36 y WebKit36 en dos repeticiones (una corrida
previa con 1 FAIL intermitente de consola, 2H-09); deployment-contract y diff-check PASS.
**GO técnico local; NO READY FOR PRODUCTION** (llave comercial AlgoBack, autorización
regulatoria real y validación productiva pendientes). Sin commit/push/tag/deploy.
[Informe §15](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#15-cierre-de-2h-01-y-2h-02-2026-10-22) ·
[Contrato 2F §11](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md#11-intención-confirmada-del-cobro-cierre-2h-2026-10-22).

## Cuentas — fase2H validación funcional integral (corte local autorizado, 2026-10-22)

HEAD f12e869, producto1.4.5 y schema171 sin cambio (sin migración); base local
persistente171 solo consultada, sin operaciones de prueba. Autorización del propietario:
validación integral y corrección de defectos reales de integración, pruebas e interfaz sin
cambiar reglas ni contratos financieros. Recorrido presencial completo en PostgreSQL
desechable (apertura, depósito con aprobación, retiro con reserva y reverso, transferencia
con aprobación y reverso, cuota y abono a capital con la cuenta y su anulación, débito
automático con reintentos, suspensión y revocación, estados de cuenta) conciliado tras cada
paso: saldos, subledger↔pasivo, partida doble, Caja física↔contable, allocations y MOV.
Préstamos sin Cuentas (cliente sin cuenta y empresa sin el módulo) PASS; seguridad,
concurrencia y worker revisados. Interfaz validada solo con pruebas automatizadas sobre la
compilación de producción (sin verificación visual manual).

Hallazgo **2H-01 (ALTO, pendiente de autorización)**: un pago manual de cuota con la cuenta
concurrente con el débito automático de esa cuota puede aplicarse como adelanto de la
siguiente; sin cuota cobrada dos veces, sin pérdida, conciliado y reversible. Corregirlo
cambia el contrato del cobro. 2H-02/2H-03 (aviso de mandato en Pagos, alertas de débitos
fallidos) documentados sin implementar. Corregidos: input oculto de `app-loan-documents`
que desbordaba en tablet/375px, matriz RBAC derivada del router, suite E2E de Préstamos
desactualizada y ahora en harness desechable.

PostgreSQL **1305/1305, 0 FAIL/0 SKIP** (P0-1…P0-4, Financial E2E, suite 2H); backend1072
PASS/212 SKIP, build, tipos y arquitectura PASS; frontend `verify:full`1442 SUCCESS con
build. E2E Cuentas Chromium3/WebKit1, integral 2H Chromium2/WebKit1, Préstamos
Chromium36/WebKit36, Numeraciones3/1; upgrade170→171, deployment-contract sin omisiones.
**GO técnico local de Cuentas fases1–2G integradas; NO READY FOR PRODUCTION** (2H-01, llave
comercial AlgoBack, autorización regulatoria real y validación productiva pendientes).
Sin commit/push/tag/deploy.
[Informe](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md).

## Cuentas — fase2G débitos automáticos de cuotas (corte local autorizado, 2026-10-21; 171 local 2026-10-22)

HEAD f12e869, producto1.4.5 sin cambio. Fuente/baseline/EXPECTED_SCHEMA_VERSION
**171** (`customer_accounts_autodebit`, baseline v171 desde historia). Base local
persistente **170→171** aplicada el2026-10-22 con autorización expresa y dispensa
de respaldo: preflight oficial en80 empresas, upgrade/verify y checksum canónico
PASS (`745a608d…`, igual al publicado), cero pendientes, readiness HTTP200 (171/171),
backend sin reinicio manual; roles, propietarios y conexión intactos.
El intento del2026-10-21 se detuvo porque el worker2G creó el usuario técnico sobre
170 antes de comprobar el schema y el preflight171 exige ese ID libre. Corregido sin
tocar171: el worker confirma en `schema_migrations` y en la estructura que171 está
aplicada al inicio de cada pasada y, si no, no escribe (aviso acotado). Regresión
desechable RED/GREEN en el harness170→171. Se eliminó solo la fila accidental, tras
escanear en solo lectura 257 tablas × 80 empresas sin otras referencias. Tras el
upgrade el worker creó solo el ejecutor inactivo; sin configuración, mandatos ni
débitos. [Aplicación local](../deployment/reports/local-schema171-applied-2026-10-22.md) ·
[bloqueo previo](../deployment/reports/local-schema171-blocked-2026-10-21.md).
Producción NOT VERIFIED.
Autorización del propietario: Fase2G y extensiones mínimas para integrar el scheduler
con los contratos financieros existentes (lista en el contrato §11).
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_PHASE_2G.md).
El titular autoriza en persona (formulario firmado en el expediente del préstamo o
archivado, referencia única) que sus cuotas se paguen al vencer desde su cuenta; otra
persona aprueba si la empresa lo exige (sin excepción OWNER). El worker de cuentas, por
empresa y en su zona/ventana, cobra cada obligación `(mandato, vencimiento)` una vez
con el cobro canónico de 2F (origen `AUTO_DEBIT`, ejecutor técnico sin credencial),
importe decidido por el motor de préstamos, todo o nada, reintentos acotados; reverso
por la anulación canónica. UI en préstamo, cuenta y `/cuentas`.

PostgreSQL **1293/1293, 0 FAIL/0 SKIP** (P0-1…P0-4, Financial E2E; suite nueva16+raíz,
RED en170); backend1067 PASS/211 SKIP; frontend `verify:full`1442 PASS con build.
E2E Cuentas Chromium3/WebKit1 (registro y aprobación de mandato), Numeraciones3/1.
Upgrade170→171, 31 baselines140–170→171, historias153/156–170, instalación
limpia/vacía, matriz, backup/restore, roles, contratos PASS; catálogo y evidencia v171
publicados tras ejecutar. Sin commit/push/tag/deploy.
Tras la guarda de schema (2026-10-22): PostgreSQL1293/1293 0 FAIL/0 SKIP, backend
1069 PASS/211 SKIP, build y arquitectura PASS; frontend sin cambios.
**GO técnico local de2G con171 aplicada localmente; NO READY FOR PRODUCTION** (llave
comercial AlgoBack, autorización regulatoria real y validación productiva pendientes).
[Informe](../deployment/reports/accounts-phase2g-autodebit-2026-10-21.md).

## Cuentas — fase2F pagos de préstamos desde cuentas (corte local autorizado, 2026-10-21)

HEAD f12e869, producto1.4.5 sin cambio. Fuente/baseline/EXPECTED_SCHEMA_VERSION
**170** (`customer_accounts_loan_payments`, baseline v170 desde historia); base local
persistente **169→170** aplicada el2026-10-21 con autorización expresa y dispensa
de respaldo/restauración (riesgo local aceptado). Única pendiente170; preflight
oficial en80 empresas, upgrade/verify y checksum canónico PASS; cero pendientes.
La migración no declara ventana especial de mantenimiento. Readiness HTTP200
(170/170), backend continúa funcionando sin reinicio; roles, propietarios
existentes y conexión intactos.
[Aplicación local](../deployment/reports/local-schema170-applied-2026-10-21.md).
Autorización del propietario: Fase2F y modificación exclusiva de componentes protegidos
imprescindibles (lista en el contrato §8). [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md).
El titular autoriza en persona pagar cuotas o abonar a capital con su cuenta: el
cobro canónico (`registerPayment`, extraído de `postPayments` sin cambiar reglas)
con la cuenta como fuente de fondos; mismo reparto, REC y contabilidad de componentes
contra el pasivo de depósitos; débito MOV con el mismo hecho, en una transacción, sin
Caja/CJ/EG. Aprobación con reserva desde el umbral del producto; reverso por la
anulación canónica del cobro. UI: selector «Fuente de pago» en Pagos. Préstamos sin
referencia a cuentas.

PostgreSQL **1276/1276, 0 FAIL/0 SKIP** (P0-1…P0-4, Financial E2E; suite nueva22+raíz,
RED en169); backend1062 PASS/210 SKIP; frontend `verify:full`1434 PASS con build.
E2E Cuentas Chromium3/WebKit1 (incluye pago de cuota con cuenta), Numeraciones3/1.
Upgrade169→170, 30 baselines140–169→170, historias153/156–169, instalación
limpia/vacía, matriz, backup/restore, roles, contratos PASS; catálogo y evidencia v170
publicados tras ejecutar. Sin commit/push/tag/deploy.
**GO técnico local de2F; NO READY FOR PRODUCTION** (llave comercial AlgoBack,
autorización regulatoria real y validación productiva pendientes; upgrade local170 resuelto).
[Informe](../deployment/reports/accounts-phase2f-loan-payments-2026-10-21.md).

## Cuentas — fase2E transferencias internas (corte local autorizado, 2026-10-21)

HEAD f12e869, producto1.4.5 sin cambio. Fuente/baseline/EXPECTED_SCHEMA_VERSION
**169** (`customer_accounts_transfers`, baseline v169 desde historia); base local
persistente **168→169** aplicada el2026-10-21 con autorización expresa y dispensa
de respaldo/restauración (riesgo local aceptado). Única pendiente169; preflight
oficial en80 empresas, upgrade/verify y checksum canónico PASS; cero pendientes.
Readiness HTTP200 (169/169), backend continúa funcionando sin reinicio. Roles,
propietarios existentes y conexión sin cambios.
[Aplicación local](../deployment/reports/local-schema169-applied-2026-10-21.md).
Autorización del propietario: Fase2E y extensión estrictamente necesaria de componentes financieros
(lista en el contrato §8). [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md).
Una transferencia es una operación con un hecho de pasivo a pasivo y dos movimientos
(débito origen, crédito destino) en una transacción; sin Caja; misma sucursal;
doble control desde el umbral con reserva; reversos con aprobación independiente
e incidencia sin dinero si el destino ya no tiene fondos; comprobantes MOV.

Cierre del E2E móvil: el 429 de `/auth/refresh` era del harness (límites por
dirección compartidos por los tres proyectos; los pasos E2E de 2E añadían cargas
completas, 9 refresh por recorrido sobre 20 en total). Corregido en el spec con
navegación SPA, tope de refresh y presupuesto consultado al servidor; sin cambiar
límites ni autenticación. El E2E cubre ahora doble control y reverso. Tres avisos
de la UI que decían que las transferencias no existían, corregidos (solo texto).

PostgreSQL **1253/1253, 0 FAIL/0 SKIP** (P0-1…P0-4 y Financial E2E incluidos);
backend1057 PASS/209 SKIP; frontend `verify:full`1422 PASS y build production.
E2E Cuentas Chromium3/WebKit1, Numeraciones Chromium3/WebKit1. Upgrade168→169,
29 baselines140–168→169, historias153/156–168, instalación limpia/vacía, matriz,
backup/restore, roles, contratos PASS; catálogo y evidencia v169 publicados tras
ejecutar. Sin commit/push/tag/deploy.
**GO técnico local de2E; NO READY FOR PRODUCTION** (llave comercial AlgoBack,
autorización regulatoria real y validación productiva pendientes; upgrade local169 resuelto).
[Informe](../deployment/reports/accounts-phase2e-transfers-2026-10-20.md).

## Release 1.4.4 — bloqueo frontend de Empleados corregido (2026-10-20)

HEAD5e5e38e, producto1.4.4 (versión fijada por el propietario en ese commit; esta
tarea no la cambia). `package-release.sh` se detenía en frontend1415 PASS/1 FAIL:
`employee-form-dialog.component.spec.ts`, «un fallo de API…». Causa raíz: el spec
enviaba un alta sin salario base y la validación legítima de salario obligatorio
(ya en el código) cortaba `save()` antes de llamar a la API, así que el error
simulado del backend nunca se emitía. Corrección solo del spec, autorizada: datos
válidos con salario y comprobación de que la API se llama; prueba nueva del
salario obligatorio (vacío o cero no llama a la API, muestra el mensaje y marca el
campo). Validación y lógica de salarios sin cambios. Frontend `verify:full`
**1417 PASS/0 FAIL** con tipos, arquitectura y build production PASS; Empleados57/57.
El FAIL conocido citado en los cortes de abajo queda resuelto desde aquí.
`package-release.sh` no se volvió a ejecutar en esta tarea (lo ejecuta el propietario).

## Cuentas — fase2D estados de cuenta (corte local autorizado, 2026-10-20)

Producto1.4.3 y HEAD065aa02 sin cambios. Fuente/baseline/EXPECTED_SCHEMA_VERSION
**168** (`customer_accounts_statements`). **Persistente local167→168** aplicada el
2026-10-20 con autorización expresa (sin respaldo, por decisión del propietario):
preflight/upgrade/verify168 PASS, checksum sellado igual al archivo, cero pendientes,
readiness200 (168/168); roles, dueños y conexión sin cambios.
Estado de cuenta derivado del subledger por fecha operativa: inicial, créditos,
débitos, final y saldo posterior; reversos como compensaciones sin duplicar.
Emisión EDC con snapshot inmutable verificado por la base, PDF determinista y
reimpresión que exige su SHA-256; consulta propia por vínculo confirmado. Solo
documentos: sin cambios de préstamos, mayor, Caja, cierres, contabilización ni saldos.

PostgreSQL **1231 PASS/0 FAIL/0 SKIP** (P0-1…P0-4 y Financial E2E incluidos; suite
nueva11+raíz, RED10/11 en167); backend1055 PASS/208 SKIP; frontend1415 PASS/1 FAIL
conocido de employee-form-dialog; tipos, arquitectura y builds PASS. Cuentas
Chromium3/WebKit1 y Numeraciones3/1 PASS. Upgrade167→168, 28 baselines140–167→168,
historias153/156–167, instalación limpia/vacía, matriz, backup/restore, roles,
contratos PASS; catálogo y evidencia v168 publicados tras ejecutar.
**GO técnico local de2D; NO READY FOR PRODUCTION** (llave comercial
AlgoBack y autorización regulatoria real pendientes).
[Informe](../deployment/reports/accounts-phase2d-statements-2026-10-20.md) ·
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATEMENTS_PHASE_2D.md).

## Cuentas — fase2C.1 (corte local autorizado, 2026-10-19)

Producto1.4.3 y HEAD065aa02 sin cambios. Fuente/baseline/EXPECTED_SCHEMA_VERSION
**167** en ese corte (desde2D, 168):165 integridad/aprobaciones/reversos/vencimientos,166 procedencia completa,
167 verificación de restore consolidado. **Persistente local164→167** aplicada el
2026-10-20 con autorización expresa (sin respaldo, por decisión del propietario):
preflight/upgrade/verify165–167 PASS, checksums sellados iguales a los archivos,
cero pendientes; backend local readiness200 (167/167). Roles/dueños sin cambios.
El corte del 2026-10-19 describía la persistente en164 con readiness503.
No confundirlo con el readiness200 histórico del cierre164 que sigue abajo.

PostgreSQL **1219 PASS /0 FAIL /0 SKIP**; integridad19 PASS, incluyendo reverso
con original cerrado, falta de efectivo y elusión por runtime; backend1049 PASS/
207 SKIP; frontend1409 PASS/1 FAIL conocido de employee-form-dialog. Types,
arquitectura y builds PASS. Chromium Cuentas3 y Numeraciones3 PASS, WebKit1+1 PASS.
Backup/restore167, instalación limpia, 27 baselines140–166→167, historia1/2/164,
no-op167, preflight/verify, privilegios/RLS, Nginx y deployment contracts PASS.
Préstamos/cálculos/Billing/AlgoBack sin cambios en este alcance. SQL<=164 intacto.

**Implementación y regresiones financieras locales completadas; NO-GO para
activar el cambio persistente o producción**: falta autorización específica del
upgrade165–167, persiste el fallo UI de Empleados, y no se certifican contratos
comerciales externos ni autorizaciones regulatorias reales. El runtime persistente
sigue propietario; no se cambia conexión ni roles. No declarar READY FOR PRODUCTION.
[Informe](../deployment/reports/accounts-phase2c1-close-2026-10-19.md) ·
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRITY_PHASE_2C1.md).

## Cuentas de Clientes fase2C — retiros en efectivo (2026-10-19)

HEAD`065aa02`, producto1.4.3 sin cambio. Schema/baseline/`EXPECTED_SCHEMA_VERSION`
**164** (`customer_accounts_withdrawals`). Base local persistente **163→164**
aplicada con autorización expresa el 2026-10-19: respaldo lógico completo de
244 tablas/80 empresas, restaurado (19,651 filas, 17,625 huellas idénticas,
868 FK sin violaciones), preflight/SQL/verify y sellado canónico. Datos anteriores
preservados; solo catálogo CASH_WITHDRAWAL ENABLED y nueva fila164. Backend
**ready200, 164/164, cero pendientes**, conexión existente sin cambios.
[Informe y evidencia](../deployment/reports/accounts-phase2c-close-2026-10-19.md).
Runtime persistente sigue propietario, NOSUPERUSER/NOBYPASSRLS: roles separados
validados en copia desechable, no implantados sobre la conexión persistente.
Wrapper Debian completo no ejecutado sobre la persistente (SQL oficiales y
rutina canónica de sellado); harness oficial desechable PASS.

Autorización expresa («Autorizo ampliación»): retiros integrados con Caja,
Contabilidad, reservas y subledger, con ampliaciones aditivas de restricciones
protegidas (mismo nombre, solo valores nuevos). Sin cambios de préstamos, pagos,
allocations, mora, amortización, cierres, reversos, recibos,
`accounting_line_guard_124`, roles contables, Billing, AlgoBack ni precios.

Un retiro (`POST /accounts/:id/withdrawals`, permisos `accounts.withdrawals.request`
y `.execute`) bajo el umbral de doble control del producto se entrega en una
transacción: salida en la jornada del cajero (billetes con existencias, EG global,
`CASH_OUTFLOW`), hecho `CUSTOMER_ACCOUNT_WITHDRAWAL` con asiento débito
`CUSTOMER_DEPOSITS_LIABILITY`/crédito `CASHIER_CASH_CONTROL` (nunca gasto ni
UNMAPPED), débito `CASH_WITHDRAWAL`, retiro, comprobante MOV y auditoría. Desde el
umbral: solicitud con reserva operativa, aprobación por otra persona
(`.approve`/`.reject`), cancelación o vencimiento con liberación, y entrega posterior
que consume la reserva una vez; quien aprueba no solicitó ni entrega (sin excepción
OWNER, también en la base). Guardas diferidas a COMMIT; topes por operación y
diario; autorización regulatoria vencida o revocada: fallo cerrado. UI: retiro en el
detalle de cuenta, bandeja «Retiros por decidir» en `/cuentas`, comprobante y
reimpresión; avisos actualizados. Transferencias e intereses no existen.

Recertificación de este cierre: PostgreSQL1200 PASS/0 FAIL/0 SKIP; backend1048
PASS/206 SKIP; frontend1401 PASS/1 FAIL conocido en `employee-form-dialog`;
Cuentas y Numeraciones Chromium3+3/WebKit1+1; builds/tipos/arquitectura,
backup/restore, migraciones y contratos de despliegue PASS.

Pasivo: **RED reproducido** en datos sintéticos: asiento manual con dos actores
aceptado, diferencia DOP1.00 detectada por conciliación. No corregido: guardas
protegidas fuera de la autorización de cierre. [Plan2C.1](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PHASE_2C1_PLAN.md)
prepara protección mínima, reversos, aprobación de depósitos y vencimientos,
con archivos/constraints y pruebas; implementación pendiente de autorización.
**GO local para migración y flujos actuales2B/2C; NO-GO para cierre integral o
producción**, por pasivo sin control preventivo, fallo frontend y runtime dueño.
No READY FOR PRODUCTION; migración productiva no realizada ni autorizada.
[Contrato, validación y riesgos](../backend/docs/accounts/CUSTOMER_ACCOUNTS_WITHDRAWALS_PHASE_2C.md);
resultados en `docs/TESTING.md` (sección 164).

## Cuentas de Clientes fase2B — depósitos en efectivo (2026-10-19)

HEAD`065aa02`, producto1.4.3 sin cambio. Schema/baseline/`EXPECTED_SCHEMA_VERSION`
**163** (`customer_accounts_deposits`); base local persistente 162 en ese corte
(desde el 2026-10-19 en 163, ver fase2C). Autorización expresa («Autorizo la propuesta completa»): depósitos
integrados con Caja, Contabilidad y subledger, con ampliaciones aditivas de
restricciones protegidas. Sin cambios de préstamos, pagos, allocations, mora,
amortización, cierres, reversos, recibos, Billing, AlgoBack ni precios.

Un depósito (`POST /accounts/:id/deposits`, permiso `accounts.deposits.create`)
confirma en una transacción: entrada en la jornada del cajero (billetes, cambio,
CJ, límites), hecho `CUSTOMER_ACCOUNT_DEPOSIT` con asiento débito
`CASHIER_CASH_CONTROL`/crédito `CUSTOMER_DEPOSITS_LIABILITY` (nunca ingreso ni
UNMAPPED), crédito `CASH_DEPOSIT`, depósito, comprobante MOV inmutable y
auditoría. Guardas de completitud diferidas a COMMIT; solo el titular deposita;
sin excepción OWNER. Conciliación subledger↔pasivo. UI: formulario con titular
fijo, comprobante y reimpresión; `/cuentas` con aviso actualizado, Buscar alineado
y filtros con tokens del tema oscuro. Retiros/transferencias/intereses no existen.

Validación: suite de depósitos RED en162/GREEN24; PostgreSQL completo1170/1170
0 FAIL/0 SKIP (P0-1…P0-4, Financial E2E); backend1048 PASS/205 SKIP; frontend
verify y build PASS, pruebas1393/1394 (FAIL `employee-form-dialog` preexistente);
E2E Cuentas Chromium3/WebKit1 (depósito real; RED visual del botón), Numeraciones
3/1; upgrade162→163 2 RED+4 PASS; batería de migraciones en `docs/TESTING.md`.
**GO técnico local de 2B**; no READY FOR PRODUCTION (llave comercial, migración
local y productiva pendientes). [Contrato y riesgos](../backend/docs/accounts/CUSTOMER_ACCOUNTS_DEPOSITS_PHASE_2B.md).

## Cuentas de Clientes fase2A — subledger, saldos y retenciones (2026-10-18)

HEAD`065aa02`, producto1.4.3 sin cambio. Schema/baseline/`EXPECTED_SCHEMA_VERSION`
**162** (`customer_accounts_ledger`). Base local persistente **161→162** aplicada por
autorización expresa (preflight/upgrade/verify y sellado; datos de 218 tablas × 80
empresas idénticos; backend local ready 162/162; respaldo solo de esquema, sin
restauración completa por FORCE RLS). [Informe](../deployment/reports/local-schema162-applied-2026-10-18.md).
Autorización expresa limitada al subledger del módulo accounts y sus contratos
internos: sin cambios en préstamos, amortización, intereses, mora, pagos,
allocations, cierres, mayor, Billing, AlgoBack, precios ni licencias.

Implementado: movimientos inmutables con secuencia por cuenta, idempotencia y
compensación; saldos derivados (contable, retenido, mínimo, disponible sin recorte);
retenciones administrativas (permiso nuevo `accounts.holds.manage`, liberación por
otra persona) y reservas operativas consumibles; guardas de fondos, restricción,
estado, conflicto de interés (sin excepción OWNER) y cierre con saldo cero en la
base; consultas de saldo, saldo a fecha, historial paginado, propias por vínculo
CONFIRMED y conciliación preparada (mayor `NOT_CONFIGURED`). UI: cuatro saldos,
historial con saldo corrido, retenciones. **Ninguna operación monetaria**: los seis
tipos reales quedan RESERVED con contabilidad obligatoria; no hay ruta de depósito,
retiro ni transferencia.

Validación: RED (sin tablas en161; privilegios previos con UPDATE/DELETE) y GREEN.
PostgreSQL completo **1146/1146, 0 FAIL/0 SKIP** (P0-4 incluido); subledger17;
backend1048 PASS/204 SKIP condicionales; frontend tipos/arquitectura/build PASS y
pruebas1388/1389 (único FAIL `employee-form-dialog`, preexistente en HEAD y fuera de
alcance). E2E Cuentas Chromium3/WebKit1, Numeraciones3/1. Batería de migraciones
18/18 (compatibilidad140–161→162, historias153–161, 161→162 y anteriores, fresh,
vacía, matriz, backup/restore, roles), clean-install y deployment-contract PASS.
Catálogo y evidencia v162 publicados tras ejecutar. **GO técnico local de 2A**; no
READY FOR PRODUCTION; depósitos/retiros (2B/2C) requieren Caja y Contabilidad.
[Contrato y riesgos](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LEDGER_PHASE_2A.md).

## Schema161 aplicado a la base local con el usuario existente (2026-10-18)

Instrucción posterior del propietario limitada a aplicar con `algocredito`.
Base local `::1:5432/algocredito`: **157→161**, upgrades158–161, preflight y verify
PASS; cuatro verify finales PASS, hashes SQL e historia del ledger preservados.
Comparación de filas/columnas originales de217 tablas visibles por tenant sin
cambios. Backend detenido durante aplicación y reiniciado; health/live/readiness
HTTP200, schema/expected161. Sin cambio de conexión, roles ni propietarios.

Aplicación directa de SQL oficiales y rutina canónica de sellado; no se afirma
ejecución integral del wrapper de despliegue. `RUNTIME_OWNERSHIP_CONFLICT` sigue
pendiente: runtime continúa siendo dueño. Respaldo solo de esquema y exportación
de datos visibles, **sin restauración completa certificada**. No GO de despliegue.
El intento detenido descrito debajo queda como evidencia previa, superado solo
en cuanto a aplicación del schema. Sin cambios a Empleados; su fallo conocido
permanece documentado. [Resultado y límites](../deployment/reports/local-schema161-applied-2026-10-18.md).

## Upgrade persistente local 157→161 — detenido antes de cambios (2026-10-18)

Destino confirmado `algocredito` en `::1:5432`, schema157. Se usó la conexión
existente de `backend/.env`: `algocredito` es dueño/runtime, sin CREATEROLE ni
BYPASSRLS. Respaldo completo real FAIL por FORCE RLS; volcado incompleto eliminado.
Sin respaldo recuperable, restauración ni separación de roles: **NO-GO local**.
No se ejecutó el migrador, no hubo cambios de roles/datos/conexión ni se detuvieron
escritores. Se requiere acceso administrativo local para preparar el respaldo y
probar primero la separación en una restauración desechable. El fallo conocido
`employee-form-dialog` permanece documentado, sin cambios a Empleados.
[Resultado y evidencia](../deployment/reports/local-upgrade-157-161-2026-10-18.md).

## Cuentas de Clientes fase1.5 — diseño de seguridad y habilitación (2026-10-18)

Implementado después en la migración161 (aplicada a la base local, sección superior).
La migración comercial que este diseño numeraba 162 no se creó: 162 es el subledger
(fase2A) y la comercial tomará la próxima libre. Texto original del diseño:
Solo diseño; sin código, schema, Billing ni Financial Core. Estado de entrada igual:
HEAD53acbeb, producto1.4.2, schema160 local. Riesgos P1 antes de dinero: runtime con
EXECUTE sobre la función de autorización160, autorizaciones sin firma, ON_PREMISES sin
vía legítima (el HMAC del plano interno es simétrico) y ausencia de vínculo
usuario↔cliente. Propuesto: 161 (vínculos usuario-cliente, guardas de conflicto sin
excepción OWNER, vista propia de solo lectura, documento Ed25519 firmado por la
plataforma, identidad de instalación, rol regulatorio dedicado), 162 comercial
(Billing, coordinado con AlgoBack por el catálogo estricto) y 163+ ledger (Financial
Core). Tres autorizaciones separadas. **BLOCKED**: fase2 espera esas autorizaciones.
[Diseño](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PHASE_1_5_SECURITY.md).

## Cuentas de Clientes fase1 — implementación local (2026-10-18)

HEAD53acbeb, producto1.4.2 sin cambio. Schema/baseline/`EXPECTED_SCHEMA_VERSION`
**160** (`customer_accounts_foundation`); DB persistente no migrada. Autorización
expresa del propietario limitada a la sección12 de la arquitectura: infraestructura
sin dinero. Sin cambios de préstamos, pagos, allocations, mora, caja, contabilidad,
reversos, cierres, recibos, Billing ni precios.

Implementado: catálogos inmutables de clases/tipos (solo SAVINGS_DEMAND disponible),
autorización legal por clase solo vía función acotada del plano interno firmado,
productos versionados, solicitud idempotente, aprobación independiente (también
OWNER), número AHO al activar con el motor de numeraciones, estados/restricción/
historial append-only, titular principal, afiliaciones, perfil de cumplimiento con
revisión por otra persona, nomenclatura, retención de auditoría ampliada. UI
`/cuentas`, `/cuentas/:id` y pestaña «Cuentas y cumplimiento» del cliente. Saldo
0.00 declarado; ninguna operación monetaria. Llave comercial: solo ON_PREMISES o
simulador de desarrollo; el contrato AlgoBack no publica `accounts`.

Validación: PG Cuentas18, unit/HTTP8, backend1038 PASS/202 SKIP, frontend
verify:full1372 SUCCESS, E2E Cuentas Chromium3/WebKit1, Numeraciones3/1, upgrade
159→160, historias, baselines140–159→160, fresh/empty/matriz/contrato/role-access
y backup-restore PASS; PostgreSQL completo **1115/1115, 0 FAIL/0 SKIP** (P0 y
Financial E2E incluidos). Con autorización expresa: verify160 acepta `baseline_v160`
y repeat159 (prueba protegida) simula la fila histórica 159 en baselines posteriores.
**GO técnico local de fase1**; no READY FOR PRODUCTION (dependencias comercial,
regulatoria, usuario-cliente y ON_PREMISES documentadas).
[Arquitectura, resultados y riesgos](../backend/docs/accounts/CUSTOMER_ACCOUNTS_ARCHITECTURE.md#13-implementación-local-de-la-fase-1-2026-10-18).

## Cierre operativo nativo159 y candidato reproducible — 2026-10-17

Estado de entrada actualizado: HEAD333dd89, producto1.4.1 y schema/baseline159,
checkout limpio. No se cambió versión. DB persistente157 según contexto del
propietario, sin conexión ni escritura en esta tarea. Sin producción, commit,
push, tag, deploy ni instalación del paquete.

QEMU11.1.2/HVF ya instalado en macOS arm64: Debian13.7 real temporal con2CPU/2GiB,
ISO oficial firmada/SHA512, disco/SSH privados sin carpetas compartidas. flock
util-linux2.41.5 y systemd257 reales. failure-paths31 PASS (antes30+1 SKIP),
update-rollback/contratos PASS. Nuevo harness: dos update.sh reales con flock
nativo; segundo rechazado, una activación sintética; liberación tras fallo del
updater, parada systemd y servicio fallido23 PASS. Los dobles canónicos DB/API/
Nginx se declaran; no se presentan como runtime instalado. PostgreSQL17.11 real:
historia157→159 oficial, datos/RLS/runtime/repetición PASS en clúster desechable.

RED/GREEN solo de prueba: priorizar GNU stat -c y fallback BSD en release-integrity;
mismas assertions/permisos, GREEN Debian y macOS. Sin Financial Core ni código
instalable modificado. Candidato1.4.1-bbf8fc023bae construido dos veces desde333dd89
limpio: archivos tar idénticos,5586 archivos verificados, SHA e6861b7983a1b87eb9c731f7c34ff77632fdd4f325030c1dd4e6b4db1052b947.
Paquete local en artifacts/candidates/1.4.1-333dd89-ops/, sin publicar/instalar.
Las modificaciones posteriores son tests/docs/evidencia, no se falsifica gitDirty.

**Bloqueo flock cerrado; GO del alcance operativo nativo probado.** Certificación
productiva integral del release general **NO-GO**: la política vigente exige E2E
del candidato instalado en Debian12/13; instalarlo estuvo expresamente prohibido.
No READY FOR PRODUCTION. No se extrapola arm64 a amd64 ni se usan servicios
productivos para probar. VM/disco/ISO/claves temporales destruidos al cierre.
[Informe y evidencias](../deployment/reports/operational159-debian-2026-10-17.md).


## Endurecimiento de identificadores de Caja159 — validación local (2026-10-17)

Autorización explícita posterior para corregir las columnas originales, sin
ampliar reglas financieras. HEAD1c27c27 y producto1.4.0 conservados. Código/schema
esperado/baseline159; base persistente157 confirmada solo con BEGIN READ ONLY,
sin migración. SQL/preflight/verify históricos hasta158 y artefactos158 intactos.

159 añade guardas invoker/RLS a pagos, movimientos, entregas, traspasos y jornadas.
Sella códigos emitidos; permite únicamente la asignación inicial existente con
reserva del mismo tenant/tipo/transacción. Metadatos técnicos sin default ni
backfill preservan historia y filas pendientes; no se añaden secuencias paralelas.
La ventana maintenance es obligatoria en el migrador. Ningún cambio de importes,
allocations, saldos, asientos, reversos, cierres ni Billing/AlgoBack.

RED158: cinco tablas aceptan reescritura por runtime no dueño. GREEN159:14 PASS,
0 FAIL; migrador rechaza ejecución sin ventana conservando158. PostgreSQL completo
1097 PASS/0 FAIL/0 SKIP, incluyendo P0-1/P0-2/P0-3/P0-4 y R-02. Backend1030 PASS/
201 SKIP (200 raíces PG ejecutadas aparte;1 Dart ausente), frontend1357 SUCCESS.
Tipos/arquitectura/builds PASS. Numeraciones y Caja/Usuarios: Chromium3+3,
WebKit1+1 PASS; Nginx render y dos configuraciones reales PASS. Baselines140–158,
historias1/2/153/156/157/158→159, fresh/matriz/repeticiones/negativos PASS.

El bloqueo de códigos históricos queda corregido en159. El informe158 sigue
siendo NO-GO histórico. Despliegue del conjunto aún NO-GO: carrera real de dos
actualizadores omitida por falta de flock/entorno Debian; no se certifica el
paquete publicado ni producción. Rollback solo de código no certificado/seguro;
procedimiento de forward-fix o restauración coherente separado y documentado.
[Informe y evidencia](../deployment/reports/cash159-recertification-2026-10-17.md).
Sin producción, migraciones persistentes, commit/push/tag/deploy.


## Recertificación de cajeros/CJ/EG158 — NO-GO local (2026-10-17)

HEAD1c27c27/producto1.4.0 conservados; código/baseline158, DB persistente157
consultada solo en lectura, sin migrar. R-02 reproducido en HEAD aislado tanto
con156 como con158: mismo1540 frente al máximo fijo1100. La cuota440 del préstamo
sustituto venció el15/oct; Reporting estaba correcto. Usuario autorizó corregir
solo esa expectativa temporal, ahora exacta según fecha operativa y deuda viva.
Sin cambios de Reporting, cálculos, pagos, importes, saldos, asientos ni Billing.

PG final1083 PASS/0 FAIL/0 SKIP; backend1030 PASS/200 SKIP condicionales (199 PG
ejecutados aparte y1 Dart ausente); frontend1357 SUCCESS. P0-1/regresiones financieras,
P0-2 propio18, P0-3 propio15 y P0-4 E2E31 PASS en runner completo. Numeraciones
Chromium3/WebKit1 y Caja/Usuarios/permisos Chromium3/WebKit1 PASS. Billing simulado
Chromium51/WebKit51 PASS. Tipos/arquitectura/builds, Nginx real/render, integridad de
migraciones, baselines140–157 e historias1/2/153/156/157→158, instalación limpia,
repetición y contratos deployment PASS. Una carrera de actualización se omite por
falta de flock nativo; producción y restauración de recuperación NOT RUN.

Correcciones RED/GREEN mínimas: formato CJ compatible con código de jornada
(sin cambiar constraints); sincronización de scripts ignora directorios de caché;
cleanup del actualizador no reinicia código anterior si el schema avanzó o es
desconocido. Migraciones/preflight/verify/baselines de entrada intactos.

**Bloqueo vigente:** el runtime real no dueño puede reescribir los códigos originales
de cash_movements y cash_sessions por SQL; ambas pruebas FAIL y rollback completo
en DB desechable. Las reservas/registro congelado sí están protegidos, pero no
sustituyen esa guarda. No se afirma una vía HTTP ni protección absoluta ante DDL
de dueño/superusuario. Se pidió autorización para un upgrade posterior; no se
modificó158. Código anterior sobre158 falla42501 al escribir contadores retirados:
rollback solo de código inseguro, mantenimiento explícito obligatorio.

**NO-GO**, no READY FOR PRODUCTION. Evidencia, archivos, comandos y procedimientos
manuales de despliegue/recuperación:
[informe](../deployment/reports/cash158-recertification-2026-10-17.md).
Sin producción, base persistente, cambios de versión ni commit/push/tag/deploy.

## Identidad de cajeros y series CJ/EG de la empresa — local (2026-10-17)

HEAD1c27c27, producto1.4.0 sin modificar. Schema/baseline158 con preflight/verify,
baseline reconstruido desde historia y evidencia de compatibilidad158. Autorización
explícita del Financial Core limitada a identidad de cajeros, generación CJ/EG,
Numeraciones, recibos y número de operación del cobro; sin cambios de importes,
saldos, allocations, contabilidad, reversos, cierres, desembolso ni Billing.

CJ (ingresos) y EG (egresos) son dos series globales por empresa en Administración
→ Numeraciones y secuencias (CJ-{SEQ:6}/EG-{SEQ:6} editables, preview sin consumo).
Cobro CASH con jornada, movimientos, entregas, apertura de jornada (CJ), traspasos y
desembolsos en efectivo reservan en su transacción existente. Historia congelada en
cash_sequence_legacy_codes como piso/colisión; códigos y duplicados históricos
intactos. Contadores por cajero retirados (evidencia, runtime sin escritura, ruta
antigua410). Código de cajero: CAJ0001… para nuevos, existentes intactos, edición
con cash.cashiers.manage, motivo y auditoría. Recibos nuevos con bloque «Información
de caja» y cashInfo; los anteriores se reimprimen idénticos. Sin roles ni cuentas
futuras. [Contrato](../backend/docs/numbering/design.md).

Validación: RED en estado de entrada: unitario3 FAIL/1 PASS (el PASS es la
reimpresión idéntica de un recibo anterior) y PG nuevo0/5. GREEN: unitario4,
PG nuevo6 (cajeros intercalados, identidad, concurrencia, rollback, aislamiento,
historia). Backend1029 PASS/200 SKIP PG condicionales; frontend1357 SUCCESS;
tipos, arquitectura y builds PASS. PG completo1083: 1081 PASS/2 FAIL/0 SKIP, mismo
R-02 previo y su raíz; C19 y P0-4 Financial E2E PASS. Migrador oficial: baselines
140–157→158, historias1/2/153/156/157, fresh, matriz, vacía y negativos PASS;
157→158 con historia de caja, duplicados, piso, runtime no dueño, RLS e inmutabilidad
PASS. E2E Numeraciones Chromium3 PASS. Evidencia
[v158](../deployment/reports/baseline-compatibility-evidence-v158.json).

La base local persistente sigue en157: no se aplicó158 (no solicitado en esta
intervención). Pendiente de despliegue y validación productiva. Sin producción,
commit/push/tag/deploy. Estado del core: PENDING RECERTIFICATION en el inventario
hasta resolver la recertificación global (R-02 previo). Logs /tmp/cash158-*.

## Contratos configurables y diseño de numeraciones — local (2026-10-16)

HEAD detectado1c27c27, producto1.4.0 sin modificar. Schema/baseline157, con
preflight/verify y upgrade aplicado a la base local desde156. Cinco numeraciones:
préstamos, contratos, recibos, empleados y nómina. Contratos usa CON-{YYYY}-{SEQ:6}
por defecto, formato/reinicio/próximo consecutivo editables, límite real50
caracteres. Otros módulos conservan32. Solo metadatos157: no ALTER de loan_contracts.

postLoanContract reserva la referencia en la transacción existente antes del
snapshot/PDF. Conserva UUID, versión por préstamo, importes, cronograma, reglas
de sustitución/firma y documentos anteriores. UI reutiliza PageHeader,
IconComponent, settings-card y experience: selector discreto, ayuda plegable,
formulario adaptable y preview coherente con Suscripciones. Sin dependencias.
[Diseño/API](../backend/docs/numbering/design.md).

RED enum CONTRACTS ausente; GREEN focal11. Backend1024 PASS/199 PG SKIP,
frontend1358 SUCCESS, tipos/arquitectura/builds PASS. Una prueba nueva de edición
programática detectó falta de markForCheck tras selección async; corregida sin
relajar expectativas. PG focal15 PASS, incluyendo handlers reales de contrato,
snapshot/PDF/hash, versiones, preservación anterior, concurrencia/tenant, cambios
de relleno y límite50. Completo1076 PASS/2 FAIL/0 SKIP: mismo R-02 conocido y su
suite raíz; C19 PASS. No se cambia Reporting ni se declara recertificación global.
E2E Chromium escritorio/tablet/móvil3 y WebKit móvil1 PASS; formatos de contratos
independientes de recibos, persistencia, sin overflow, capturas claro/oscuro
revisadas. Capturas finales desactivan transiciones finitas y quitan hover.

Baseline157 reconstruido/restaurado desde historia; SQL hasta156 intacto.
Migrador oficial: baseline140–156→157, historia1/2/153/156, fresh y repetición
idempotente PASS con datos, runtime no dueño y RLS. Las rutas153/156 se construyen
realmente desde v1 mediante el migrador, no renombrando ledgers de un baseline.
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v157.json).

Local persistente:157 confirmado/sellado, verify y --verify-only PASS;
--check-pending indica cero upgrades pendientes. Servicio local devuelve cinco
módulos, preview de contrato y límite50; metadatos previos conservados. Respaldo
parcial de esquema, ledger y metadatos por tenant en
/tmp/algocredito-contract-numbering-HFDDda (sin respaldo financiero completo por
la limitación FORCE RLS existente). Se retiraron los archivos temporales de
conexión tras verificar. El paso final de privilegios conserva el bloqueo
RUNTIME_OWNERSHIP_CONFLICT de la configuración local; no se alteran roles ni RLS
ni se marca la ejecución integral como PASS. apply-summary.json conserva ese
resultado. No producción, commit/push/tag/deploy ni cambios a Billing/precios.
Logs /tmp/numbering157-*, capturas /tmp/algocredito-numbering.

## Próximo consecutivo editable y upgrade local — fase156 (2026-10-16)

Producto1.3.39 sin cambios. Schema/baseline156: configuración comercial con
inicio, período y generación; permite elegir el próximo entero libre, mayor o
menor al máximo, sin renumerar historia ni consumir números en preview. API usa
texto decimal exacto de hasta18 dígitos; validación backend, revisión, fecha
local, auditoría, RLS y unicidad existentes. Cambios limitados a numeraciones,
sin alterar semántica financiera. [Diseño/API](../backend/docs/numbering/design.md).

Error de pantalla reproducible por estructura: base local algocredito en153,
sin commercial_numbering_formats/issues. Usuario autorizó migrar con la conexión
existente, sin preparar credenciales nuevas. Migrador oficial aplicó154/155/156;
preflight/verify PASS, --verify-only PASS en156 y --check-pending sin upgrades
pendientes. Consulta
local real del servicio: cuatro módulos con preview, sin advertencias. SQL previo
hasta155 conserva exactamente su inventario. No producción ni commit/push/deploy.

Límite operativo: el paso posterior de privilegios se detuvo por
RUNTIME_OWNERSHIP_CONFLICT (runtime y dueño son la misma cuenta local). No se
cambiaron roles ni se desactivó RLS; no declarar la ejecución integral del migrador
PASS. Las tres migraciones sí están confirmadas, selladas y verificadas. Respaldo
**parcial** del esquema y schema_migrations en
/tmp/algocredito-local-upgrade-L3gyn1; no contiene datos financieros completos,
porque el respaldo total con la cuenta actual está impedido por FORCE RLS.
Resumen de aplicación: apply-summary.json, conservado junto a logs sanitizados.

Validación: focal10 PASS, backend1023 PASS/199 PG SKIP, frontend1357 SUCCESS y
focal6 PASS; tipos/arquitectura/builds PASS. PG completo1074 PASS/2 FAIL/0 SKIP:
mismo R-02 previo y su suite raíz, por fecha del fixture; no se modifica ni se
relaja Financial Core. PG numeraciones13 PASS, incluido inicio editable,
concurrencia, reinicios, rollback y precisión18; C19 PASS en suite completa.
E2E Chromium escritorio/tablet/móvil3 PASS y WebKit móvil1 PASS. Primera corrida
WebKit falló al abrir sidebar; repetición completa sin cambios PASS, conservando
el fallo. Captura móvil revisada visualmente. No recertificación global.

Baseline156 reconstruido/restaurado. Migrador oficial baseline140–155→156,
historia1/2/153, fresh y no-op PASS. Historia153 se construye desde v1 mediante
el migrador y se prueba con datos, runtime no dueño, aislamiento y repetición
SQL156. La fixture inicial duplicaba la principal automática y suponía RLS en el
registro global organizations; se corrigió la preparación, manteniendo assertions
de aislamiento sobre las tablas realmente tenant-owned. Evidencia publicada solo
tras ejecución. [Resultados](../deployment/reports/baseline-compatibility-evidence-v156.json).
Logs /tmp/numbering156-*. No cambia Billing, precios ni versiones del producto.

## Numeraciones y secuencias Cloud — fase inicial155 (2026-10-16)

Producto1.3.39 sin cambio. Schema/baseline155, dos tablas de metadatos nuevas,
preflight/verify y runtime con reservas append-only. Administración → Numeraciones
y secuencias permite configurar préstamos, recibos, empleados y períodos de
nómina, con variables, relleno, reinicios, límites32 y preview sin consumo.
organization.manage en UI/backend. No renumera historia ni cambia UUIDs,
cálculos, allocations, caja, asientos, fiscalidad o contratos externos.
Mora no tiene secuencia propia; numeraciones internas/fiscales/protegidas
se inventariaron y conservan gestión original. [Diseño, inventario y API](../backend/docs/numbering/design.md).

Validado: unit8 PASS; backend1021 PASS/199 PG SKIP condicionales; frontend1355
SUCCESS; tipos, arquitectura y builds PASS. PostgreSQL nuevo10 PASS, dirigido
anterior42 PASS (incluye C19), completo1071 PASS/2 FAIL/0 SKIP: único caso R-02
previo de Reporting y su suite raíz, dependiente de fecha real del fixture.
No se modificó ese reporte ni su prueba; no se declara recertificación global.
E2E real con runtime no dueño: Chromium escritorio/tablet/móvil3 y WebKit móvil1
PASS; navegación, preview sin consumo, guardado y persistencia tras recarga.

Baseline155 reconstruido/restaurado desde historia; upgrades oficiales140–154→155,
rutas1/2, instalación vacía y segunda ejecución sin cambios PASS, con RLS y
preservación de datos. [Evidencia](../deployment/reports/baseline-compatibility-evidence-v155.json).
Se conservaron fingerprints, política y artefactos históricos. Solo clústeres
locales desechables; no se migró ninguna DB persistente ni producción. Sin
commit/push/tag/deploy. Capturas /tmp/algocredito-numbering; logs /tmp/numbering-*.
Persisten avisos anteriores de optional chaining y CSS de Suscripciones; no se
incrementaron presupuestos ni se actualizaron dependencias.

## Referencias de recibos — cambio local (2026-10-16)

Recibos nuevos: `REC-2026-000001`, consecutivo numérico por empresa y año local
de emisión, como préstamos. Sustituye la propuesta Base32 rechazada. Conserva
históricos y snapshots; incluye anulados. El UNIQUE existente y reintentos
acotados del INSERT con savepoint resuelven colisiones, sin un cerrojo adicional
por empresa. No cambia schema, versión, importes, allocations ni asientos.
Decisión y alcance en `DECISIONS.md`.

Validación final numérica: focal4 PASS, tipos y build backend PASS;
backend1017 PASS/198 PG condicionales SKIP; frontend1351 SUCCESS.
PostgreSQL dirigido34 PASS/0 FAIL/0 SKIP, incluido C19 y recibo000001/000002,
snapshot e idempotencia. PostgreSQL completo1061 PASS/2 FAIL/0 SKIP:
único caso R-02 del panel y su raíz. Usa fecha real con fixture del15/oct/2026:
DOP1540 frente al máximo1100 esperado. No usa el generador ni registro de pagos;
se conserva visible, sin modificar Reporting ni relajar pruebas. No se declara
recertificación global. El SQL y los parámetros financieros del INSERT se
compararon con HEAD normalizando espacios: sin cambios.
Logs: /tmp/receipt-numeric-{green,types,build-final,backend-final,frontend,
focused-postgres,postgres-final}.log.
Sin producción ni DB persistente, migraciones, commit/push/deploy.

## Lenguaje visual global desde Suscripciones — validación local

Se extraen patrones de Suscripciones a la base Sass compartida: encabezados,
superficies, fichas, tablas, botones, estados, selectores, plegables y foco.
Menús/paginación y formularios reutilizan tokens; objetivos44px y fuente16px en
móvil, movimiento reducido y alto contraste. Solo presentación: sin cambios de
negocio, Financial Core, Billing backend, API, permisos, schema o versión por esta
intervención. Se conservan los cambios anteriores en el working tree.

Frontend1351 SUCCESS; verify/tipos/arquitectura y build de producción PASS.
E2E visual Chromium3 y WebKit móvil1 PASS, ocho rutas por recorrido en claro/oscuro;
regresión Suscripciones actualizada12 E2E PASS con simulador local. Se conservan
avisos de optional chaining y presupuesto CSS; no se elevaron límites del build.
Sin DB persistente, producción, commit/push/deploy. [Alcance y evidencia](../frontend/docs/VISUAL_FOUNDATION.md).

Seguimiento: el sidebar que había quedado fuera se integra con el mixin compartido: rótulos discretos sin marcos, selección tenue, contadores simples y perfil con separador. Solo estilos; se conservan navegación, permisos e inert/aria-expanded. Focal31 PASS, Chromium escritorio/tablet/móvil3 PASS y WebKit móvil1 PASS, con capturas del sidebar cerrado/abierto.

## Asistente de configuración Cloud — implementación local (2026-10-15)

Producto1.3.39 sin cambio. Schema/baseline154: migración no financiera autorizada,
solo probada en clústeres desechables. Nueva guía `/configuracion-inicial` de seis
pasos, persistencia por empresa, reanudación, omisiones opcionales y finalización.
Reutiliza configuración, sucursales, usuarios/roles, perfil y readiness. No altera
Financial Core, Billing, AlgoBack, precios ni el sello operativo existente.
Empresas anteriores conservan NULL y pueden abrirla voluntariamente; no hay
redirección forzada. organization.manage requerido en UI y backend.

Validación local: backend1013 PASS/0 FAIL (198 PostgreSQL SKIP ejecutados aparte),
frontend1345 PASS, PostgreSQL completo1063 PASS/0 FAIL/0 SKIP. Instalación vacía,
14 upgrades140–153→154 y rutas históricas1/2 probados con migrador oficial, RLS y
runtime no propietario. Recorrido UI escritorio/tablet/móvil y build de producción
locales. Detalle y resultados finales: [onboarding](../backend/docs/onboarding/design.md).

No se tocaron bases persistentes ni producción; sin commit/push/deploy. No se
certifica registro externo contra AlgoBack ni invitaciones por correo (se reutiliza
el alta existente de Usuarios). Validación productiva pendiente. Se preservaron
los cambios previos de la tarea de Billing en el working tree.

**Última actualización: 2026-12-15**

## Renovación, gracia y cancelación SaaS — validación local

Producto detectado1.3.39/schema153, sin cambios de versión ni migraciones.
Se comprueba que ACTIVE con pago inicial confirmado conserva escritura con
fecha de cobro pasada durante la gracia informada por el propietario. La
sincronización de EXPIRADA retira acceso; una renovación aprobada actualiza fecha
y pagos sin generar cargos locales. No se añade contador, scheduler ni reintentos.
Se preservan aislamiento, prueba de pago, tarjetas, idempotencia y Financial Core.

La acción web se llama Cancelar suscripción: #5 no garantiza cancelar solo la
renovación ni conservar el período pagado. La confirmación advierte del posible
fin del acceso. La UI deja de confundir cinco días con cinco intentos, evita
avisos duplicados y retira el aviso de reintentos tras un pago completado.

PostgreSQL completo1052 PASS/0 FAIL/0 SKIP; focal SaaS101 PASS incluye además la
prueba de indisponibilidad añadida después de iniciar el completo. Backend1011
PASS/197 omisiones condicionales; frontend1332 PASS; tipos, builds, arquitectura5
backend/frontend y diff-check PASS. Billing E2E actualizado6 por Chromium y WebKit
móvil; regresión anterior44 Chromium PASS. Primer fallo de nuevas fixtures se
corrigió simulando reloj sin alterar snapshots inmutables; RED/GREEN de textos
registrado. No se modificó código de acceso del backend ni sus plazos de caché.

PARTIALLY COMPLETED: sigue pendiente la semántica contractual de cancelación
anticipada y la primera renovación bancaria productiva. El margen existente de
confirmación (refresco6h/máximo7d por defecto) puede retrasar revocación en una
caída; no equivale a gracia comercial ni a confirmación en tiempo real.
Guía de lectura posterior al despliegue, contratos faltantes y límites:
backend/docs/integrations/billing-renewal-grace-validation.md.
Sin producción, datos persistentes, cobros, cancelaciones reales, commit/push/tag/deploy.

## Modernización visual de Suscripción y Facturación

Producto detectado 1.3.37/schema153. Cambio exclusivamente de presentación:
plan vigente con nombre/estado/precio jerarquizados y precios contratados
rotulados frente al precio de catálogo; avisos y acciones de facturación en una
barra compacta; ciclo y «Aplicar cambio» integrados sobre las tarjetas de planes;
métodos de pago e historial de pagos en bloques separados. El historial pasa a
tabla adaptable (fecha legible, importe, moneda, estado, e-CF) con detalle bajo
demanda que conserva el valor original recibido. Sin cambios de servicios,
contratos, estados, permisos, cobros, backend, schema ni Financial Core.
El historial dispone ahora de un componente y una sección propios, fuera del
desplegable de tarjetas, y consulta el endpoint de pagos existente sin sesiones
de tarjeta. Distingue error de consulta e historial vacío; cancela lecturas al
cambiar el contexto o destruirse. Presentación simplificada: monto, método,
fecha y comprobante; precio del plan/tipo de cambio bajo detalle. Un método
desconocido se presenta como No informado, no como otra tarjeta; solo identifica
marca/últimos dígitos cuando el propio registro del pago los contiene. No se
atribuye un pago histórico a la tarjeta predeterminada actual.
La evidencia aportada del pago identifica method:azul; se presenta como Tarjeta
y se conserva AZUL en el detalle, sin inferir marca ni últimos dígitos.
Validación local de esta separación: frontend1328 PASS; suscripciones167 PASS;
Chromium6 y WebKit6 E2E con proveedor simulado; matriz PostgreSQL SaaS95 PASS
por harness, typechecks/arquitectura/build/diff-check PASS. Revisión visual de
historial claro/oscuro a390/1280px. El build conserva un aviso de presupuesto
CSS de subscription.page.scss; no impide compilar. No se modifica producción,
backend, schema, precios, permisos, operaciones financieras ni Financial Core.



## Configuración del contrato API W en instalaciones CLOUD

El instalador selecciona por defecto el contrato actualizado de AlgoBack, lo
transmite como booleano a Ansible y lo persiste en el entorno y respuestas
exportadas. Conserva una selección instalada explícita; entorno/respuestas
permiten reemplazarla. Ansible directo y ejemplos incluyen el default true.
Las actualizaciones de releases conservan el entorno; el fallback del backend
permanece false para compatibilidad. Reemplaza el default de instalación
conservador descrito en las intervenciones anteriores. El propietario confirmó
una compra mensual real; no se acredita todavía una renovación automática.

Validación local: fallo RED del default reproducido, flujo de instalación en
seco y contratos de despliegue GREEN; sintaxis shell y diff-check PASS. Sin
cambios de versión, schema, datos, Financial Core ni operaciones productivas.

## Compra posterior a contrato histórico impagado y expirado

Entrada limpia main/1cb0f32, producto1.3.36 y schema/baseline153 detectados.
La fecha histórica no era el bloqueo: el reconciliador exigía confirmar CANCELADA
para una petición antigua HTTP200/response-invalid aunque #2 permite contratar
tras EXPIRADA. El lector canónico añade una comprobación estricta de terminación
del contrato impagado: intención cancelar, un intento finalizado antes de la
observación, identidad explícita/alta_pagada:false por #4, #8 completo vacío,
segunda lectura #4 y ausencia de otros comandos/pagos/generaciones incompatibles.
El mutex protege la comprobación; no se repite #5 ni se envía #2/#7 automáticamente.

Se conserva RECONCILIATION_REQUIRED en la operación original y se registra
TERMINAL_UNPAID_CONTRACT con cancellationExecutionConfirmed:false. Se resuelve su
bloqueo técnico, no se fabrica una confirmación de cancelación. canContract puede
pasar a true con canWrite=false; la web conserva consentimiento y cobro inicial.
La fecha histórica permanece hasta que una compra autorizada obtiene renovación
oficial. Ante pagos, comandos inciertos, identidad o evidencia insuficientes,
conservar bloqueo y la recuperación administrativa existente.

Validación final: matriz nueva25 PASS; PostgreSQL completo1047 PASS sin FAIL/SKIP;
backend1010 PASS/197 omisiones condicionales; frontend1319 PASS; tipos, arquitectura,
builds e integridad de migraciones PASS. Chromium/WebKit móvil:1 recuperación+6
contrato actualizado+44 regresiones anteriores por motor; matriz runtime95 por
harness final. git diff --check PASS. Todos los pagos/proveedores son simulados.

Pruebas y resultado final de esta intervención: docs/TESTING.md y
backend/docs/integrations/billing-terminal-unpaid-recovery.md. La recuperación
real926 sigue sin ejecutarse desde local. No hay cambios de precios, versiones,
schema, migraciones, RLS, permisos, Financial Core ni bases persistentes;
sin commit/push/tag/deploy.

## Cliente operativo de recuperación auditada SaaS

Entrada limpia main/ce3cdfe, producto1.3.35 y schema/baseline153 detectados.
Preservado el contrato actualizado y la protección de cobros/acceso/3DS. Se añade
al build backend un cliente firmado de cancellation-recovery: inspección,
preparación local, propuesta y aprobación independiente. Reutiliza el contrato
HTTP y la firma existentes, sin SQL, bypass, endpoints, permisos ni migraciones.
Cada envío exige --execute; archivos privados, hash de evidencia y clave/cuerpo
duraderos. No genera identidades ni fechas; no reintenta automáticamente.

La prueba HTTP firmada sobre PostgreSQL desechable demuestra resolución de la
cancelación incierta, canContract=true y canWrite=false. Mantiene la operación
original, auditada como ADMINISTRATIVE_REVIEW, y no envía otro #5 ni #7. La
contratación pagada continúa por el flujo vigente, con autorización explícita.

Backend1010 PASS/196 omisiones condicionales; cliente8 PASS; focal PostgreSQL84
PASS sin FAIL/SKIP; PostgreSQL completo1022 PASS sin FAIL/SKIP; build y
arquitectura5 PASS; git diff --check PASS. No se reejecuta frontend/Billing de navegador:
no hay cambios de UI ni de los flujos de contratación/3DS.

Procedimiento: backend/docs/integrations/billing-cancellation-recovery-operator.md.
La recuperación926 sigue pendiente de revisión de procedencia/fecha auténticas,
dos actores legítimos y ejecución manual autorizada. Herramienta implementada y
validada localmente; producción no operada. Sin cambio de versión/precios/schema,
Financial Core, bases persistentes, commit/push/tag/deploy.

## API W actualizada: alta pagada, generaciones y recuperación SaaS

Entrada main/d88b608, producto detectado1.3.34, schema/baseline153. Working tree
limpio al comenzar; se conservan las implementaciones anteriores. La especificación
API W13-10-2026 suministrada por el propietario documenta #2 cobrar_ahora/reutilizada,
#4 alta_pagada/monto_ciclo, #10 y #12/#13/#16/#21/#22. Sustituye los bloqueos
anteriores por ausencia de esos contratos. No acredita despliegue remoto.

Implementación local: alta atómica con clave estable/consentimiento, recontratación
con ID reutilizado, aislamiento por operación local, acceso solo con alta vigente
pagada, rechazo de #7 antiguo, tarjetas separadas por capacidad, cambios de
plan/ciclo inmediatos/programados y recuperación escalada desde la operación.
Se conserva la revisión administrativa histórica, 3DS y el flujo split existente.
Validación final: PostgreSQL1022 PASS sin FAIL/SKIP; focal84 PASS; backend1002
PASS/196 omisiones condicionales; frontend1319 PASS; Chromium/WebKit móvil44
regresiones y6 pruebas actualizadas por motor; tipos, arquitectura, builds,
integridad y contratos de despliegue PASS. Nginx TLS real se validó en loopback.
Esto no acredita interacción bancaria real.

Una lectura terminal confirmada retira acceso aunque falle una lectura posterior;
no concede derechos desde la proyección sin snapshot correspondiente. Se conserva
el pago histórico aprobado. Los cobros pendientes del flujo anterior también se
exponen como PAYMENT, con consulta acotada y escalamiento sin repetir cargos.
La recomendación visual de precio utiliza el catálogo recibido del backend.

No se activa automáticamente el contrato actualizado en producción: opción
ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED requiere confirmar su despliegue remoto.

Los contratos documentados están implementados; quedan ambigüedades concretas de
pago de prorrateo, borrado secundario con capacidad amplia, sustitución por ID y
alta cuyo primer ID se perdió. Evidencia y procedimiento: backend/docs/integrations/
algoback-api-w-updated-contract.md. Estado PARTIALLY COMPLETED y validación real
pendiente del propietario. Sin cambios de versión/schema/baseline/precios,
migraciones, Financial Core, DB persistente ni producción; sin commit/push/tag/deploy.

## Recuperación administrativa SaaS y consulta independiente de tarjeta

Entrada main/784863e, producto detectado 1.3.33, schema/baseline153. Se preservan
las correcciones anteriores. El incidente histórico no tiene recibo final guardado;
EXPIRADA no acredita CANCELADA. Se incorporó GET/POST administrativo firmado de
cancellation-recovery: intención/identidad/tiempo, revisión de dos actores delegados,
mutex/idempotencia y auditoría ADMINISTRATIVE_REVIEW. Conserva el comando original
incierto y estado remoto; no concede acceso pagado. Requiere evidencia externa
auténtica y una integración administrativa autorizada que implemente la firma.
No hay consola web nueva ni reparación SQL de estados.

El método seleccionado autorizado por #21 puede consultarse en un modal sin
payment-session ni habilitar modificaciones. No equivale a inventario completo.
Nueva contratación desde contrato terminado, inventario/alta terminal,
sustitución contractual y borrado sin obligaciones siguen BLOCKED por contrato
externo. No se modificó926 ni se ejecutó producción. Estado PARTIALLY COMPLETED.

Validación final: PostgreSQL997 PASS sin FAIL/SKIP; backend989 PASS/195
omisiones condicionales; frontend1313 PASS, tipos/arquitectura/builds PASS;
Chromium44 y WebKit móvil44 PASS, con proveedor simulado.

Validación y procedimiento posterior al despliegue:
backend/docs/ALGOBACK_BILLING_FINAL.md, addendum2026-10-14. Sin cambios de
versión, schema, precios, permisos o Financial Core; sin bases persistentes,
commit/push/tag/deploy. Las secciones anteriores conservan evidencia histórica.

## Cancelación SaaS aceptada seguida de expiración — corrección local

Entrada main/b35717a; producto detectado1.3.32, schema/baseline153. Se preservaron
los dos documentos ya modificados. RED demostró que #5 final válido/SUCCEEDED
seguido inmediatamente de #4 EXPIRADA devolvía confirmationPending=true y dejaba
STATE_CANCELAR_PENDING. La corrección conserva el recibo auditado de la última
operación aceptada, su identidad/tiempo y el estado remoto expirada. No resuelve
respuestas200 rechazadas, no cambia derechos ni contratos terminales. Diagnóstico
seguro del cliente separa JSON inválido de campo/tipo incompatible sin registrar
cuerpos ni secretos. No se relaja ningún schema de respuesta.

La información externa entregada por el propietario describe cancelación y
expiración automática, pero no es un comprobante incorporado por el reconciliador.
No se puede reconstruir el JSON histórico si ambos servidores no conservaron
el cuerpo. Recuperar926 exige evidencia administrativa verificable y un mecanismo
auditado todavía no implementado. Nuevas altas/lista terminal/sustitución/borrado
siguen sujetas a contratos externos; no se inventan transiciones.

WebKit móvil reprodujo además reutilización de iframe Method/Challenge y load
del documento inicial about:blank que ocultaba el progreso. RED focal demuestra
ambos; instancia por etapa y guarda de presentación pasan GREEN sin modificar
continuar/polling/aprobación, CSP, sesiones o solicitudes bancarias. El helper E2E
exige cierre observable antes de navegar. Las ejecuciones WebKit FAIL y sus casos
no ejecutados se conservan. Final Chromium/WebKit móvil44 PASS por motor.

Validación final: PostgreSQL focal52/completo990 PASS sin FAIL/SKIP; backend989
PASS/195 omisiones condicionales; contratos/arquitectura/integridad54 PASS;
frontend componente53/completo1312 PASS, tipos/arquitectura/builds/diff-check PASS.
Matriz runtime no propietario38 PASS por harness final. Detalles y fallos WebKit
previos en backend/docs/ALGOBACK_BILLING_FINAL.md. Sin versión/migración/precios/permisos
nuevos, Financial Core, bases persistentes, producción ni commit/push/tag/deploy.
Estado global PARTIALLY COMPLETED; no READY FOR PRODUCTION.

## Incidente histórico de billing: respuesta200 rechazada — pendiente

La evidencia de lectura aportada por el propietario confirma un STATE_CHANGE
incierto del caso926 con un intento, HTTP200 y ALGOBACK_RESPONSE_INVALID. No
hay confirmación canónica CANCELADA ni recibo de cancelación aceptada en las
fuentes consultadas. El cliente rechazó la respuesta antes de acreditarla;
sin cuerpo original no puede distinguir JSON no interpretable de estructura o
valores incompatibles. No se concluye que el proveedor no cancelara.

Nueva contratación y gestión terminal de tarjetas tienen restricciones
independientes en el código/contrato vigente; resolver la operación no promete
habilitarlas. La recuperación funcional sigue pendiente. Próxima evidencia:
respuesta original sanitizada y Content-Type, sin repetir la mutación; transición
terminal y garantías de tarjetas siguen sin contrato acreditado. Informe
canónico: backend/docs/ALGOBACK_BILLING_FINAL.md, incidente HTTP200 rechazado.
Solo documentación y datos entregados por el propietario; sin acceso productivo,
cambios de estados, Financial Core, versión/schema o operaciones reales.

## Diagnóstico de recuperación y guía posterior al despliegue — parcial

Entrada limpia main/a12b5da; producto detectado1.3.31, schema/baseline153.
Se preservaron las correcciones previas. El resultado BLOCKED ahora identifica
qué falta acreditar: intención original, confirmación final de cancelación
posterior o confirmación de otro cambio. El lector y sus filtros son los mismos;
no se fuerza READY ni se alteran operaciones históricas. UI muestra Sin pago
confirmado sin prometer un cobro en curso. Contratos terminales no se habilitan
por tarjeta apta o HTTP200.

Evidencia nueva final: PostgreSQL focal95 y completo987 PASS sin FAIL/SKIP;
backend focal113 PASS, completo987 PASS/195 omisiones documentadas; frontend
focal151/completo1312 PASS, tipos/arquitectura/builds PASS; runtime no propietario35
PASS y Chromium/WebKit móvil44 PASS por navegador. El fallo intermitente previo
no se reprodujo en esta ejecución; causa no demostrada, historia FAIL preservada.
3DS, Financial Core, database/, versiones y permisos intactos.

Guía canónica A–D para el propietario tras su despliegue manual y reporte A–S:
backend/docs/ALGOBACK_BILLING_FINAL.md, sección recuperación/preparación.
Lectura y revisión histórica preceden cualquier contratación autorizada. No
se operó sobre926. Sin prueba histórica válida mantiene BLOCKED; sin contrato
para nueva alta/renovación terminal, lista completa terminal, sustitución por ID
u obligaciones de borrado, esas capacidades siguen BLOCKED. No se requiere
acceso directo al proveedor para el desarrollo local ya realizado.
PARTIALLY COMPLETED; validación real productiva pendiente. No READY FOR
PRODUCTION, operaciones reales, migraciones, bases persistentes, precios nuevos,
commit/push/tag/deploy.

## Recuperación integral SaaS local — parcial

Entrada limpia main/f191ebf; producto detectado1.3.30/schema153. Preservada la
resolución previa por prueba final posterior a la solicitud. Billing/reconcile
ahora distinguen COMPLETED/PENDING/BLOCKED con motivos acotados usando el mismo
lector de intención/confirmación; prueba suficiente esperando lock queda PENDING.
HTTP200 pendiente ya no muestra éxito. Cancelada/expirada se presentan como plan
anterior; monto remoto queda como importe informado sin inferir total anual ni
cambiar precios temporales. La gestión de tarjetas explica restricciones sin
prometer que actualizar elimine un bloqueo contractual.

Evidencia final: focal94 PASS, PostgreSQL completo986 PASS sin FAIL/SKIP;
backend987 PASS/195 omisiones explicadas; frontend1309 PASS con tipos,
arquitectura y builds PASS; contratos21 PASS; Chromium44 PASS y WebKit móvil final44 PASS. Diagnóstico previo WebKit39 PASS/1 FAIL/4 no ejecutadas
(suspendida conservaba Cancelada); repetición44 PASS. Fallo intermitente sin
causa confirmada, no ocultado y sin modificar3DS.

Lista completa terminal, sustitución/vínculo por ID, obligaciones por tarjeta y
nueva contratación posterior siguen BLOCKED por contrato externo. No se afirma
resolución productiva de926: propuesta privada/administrativa documentada, sin
ejecutarla ni fabricar prueba. Sin evidencia suficiente el bloqueo se conserva.
Financial Core, schema, precios, permisos y bases persistentes intactos.
Informe canónico: backend/docs/ALGOBACK_BILLING_FINAL.md, recuperación integral
local. PARTIALLY COMPLETED; no READY FOR PRODUCTION ni commit/push/tag/deploy.

## Reconciliación pendiente tras cancelación/expiración — parcial

Entrada limpia main/4408c66; producto detectado1.3.29/schema153. Reproducido:
#5 responde502 y #4 confirma cancelada durante un lock; después #4 devuelve
expirada. El reconciliador ignoraba el comprobante anterior y mantenía el comando
pendiente. Ahora exige intención y prueba final posterior a la solicitud,
correlacionada con #4/snapshot, tenant, vínculo e ID remoto. Conserva expirada
y la operación terminal, añade resolución auditada y no repite operaciones.
Expiración sola/cancelación programada/prueba anterior/otro tenant no resuelven.

Billing añade pendingOperation {type,status}: pendingChange solo trata planes.
READY de provisioning no significa acceso pagado ni permiso de tarjetas. Sin
pago aprobado y #8 correspondiente, canWrite/canChargeNow permanecen false;
estados terminales mantienen restricciones contractuales. El DTO recibido era
AlgoCrédito, no #4: no se afirma la resolución real de926 ni se opera sobre ella.

Evidencia nueva: focal94 PASS, PostgreSQL completo986 PASS sin FAIL/SKIP;
runtime no propietario34 PASS por harness E2E; backend987 PASS/195 omisiones;
frontend completo1306 PASS y tipos/arquitectura/builds PASS. Chromium44 PASS.
WebKit FAIL:23 PASS/1 FAIL/20 no ejecutadas, indicador de challenge lento ya
registrado; no se debilita3DS ni se omite el caso. Informe canónico:
backend/docs/ALGOBACK_BILLING_FINAL.md, sección reconciliación tras expiración.
PARTIALLY COMPLETED en producción: falta confirmar evidencia real y contratos
externos de tarjetas/nueva alta. Financial Core y database/ sin cambios.
No READY FOR PRODUCTION, migraciones, precios, versiones, bases persistentes,
cargos/cancelaciones reales, commit/push/tag/deploy.

## Recuperación de billing y ciclo de vida — parcial

Revisión posterior solicitada: se preservó código funcional y se reforzaron
pruebas del orden crear/cobrar/consultar pagos y rechazo backend post-CANCELADA.
Las cuatro dependencias contractuales siguen abiertas; CANCELADA → nueva alta
BLOCKED. Preguntas técnicas preparadas, sin envío a terceros: sección
«Revisión posterior al Prompt1» de backend/docs/ALGOBACK_BILLING_FINAL.md.
Ejecuciones nuevas de esta revisión se registran allí por separado:
PostgreSQL focal89 PASS; backend987 PASS/195 omisiones; frontend focal145 y
checks PASS; Chromium44 PASS. WebKit móvil FAIL: primer intento indicador de
challenge ausente (23 PASS/1 FAIL/20 no ejecutadas); repetición muestra acción
de cancelar en el caso CANCELADA (38 PASS/1 FAIL/5 no ejecutadas). Causa no
aislada; no se atribuye a código nuevo ni se declara validación global PASS.

Producto detectado 1.3.28, schema del repositorio153, entrada main/8664bbc
limpia. Se preserva el estado histórico: sin cambios sobre suscripción926,
precios temporales/comerciales, fechas reales ni bases persistentes.

Cancelación perdida: #4 reconcilia intención probada sin repetir #5. La
operación terminal permanece inmutable y se anexa resolución en auditoría.
Intención histórica desconocida conserva bloqueo. CANCELADA se muestra como
final, y un corte pasado no promete acceso futuro. La proyección de estado
se aplica antes de #8, incluso si falla su consulta posterior.

El gate monetario ahora incluye contratos comerciales históricos/importados;
ACTIVE no concede features/escrituras sin operación APPROVED y mismo pago
completado #8. Altas nuevas mantienen correlación. La exención interna utiliza
el snapshot vigente, evitando heredar un plan antiguo del vínculo. Lectura y
cancelación autorizada por RBAC conservan rutas de recuperación.

Cuentas vinculadas abren billing/#21 sin sesiones de tarjetas automáticas.
#21 muestra solo método seleccionado/aptitud, no lista completa o verificación.
La máscara histórica se distingue; capacidades backend bloquean setup terminal
sin bucles. DELETE vinculado permanece protegido porque falta contrato por ID
y obligaciones; marcar predeterminada no sustituye una suscripción.

PARTIALLY COMPLETED: lectura/gestión completa tras cancelar y nueva contratación
requieren transición y garantías remotas verificables. No se crea otro vínculo,
no se elimina historia ni se prometen acciones no soportadas. Diagnóstico exacto
del 502 productivo requiere respuesta/log sanitizados. Propuesta segura para926
y evidencia local final: sección Billing recovery de
backend/docs/ALGOBACK_BILLING_FINAL.md. No READY FOR PRODUCTION.

Evidencia final local: PostgreSQL completo981 PASS, 0 FAIL/0 SKIP; focal89;
frontend completo1306/focal145 PASS; backend987 PASS, 0 FAIL/195 omisiones
(PostgreSQL condicional + Dart ausente). Billing E2E Chromium44/WebKit móvil44,
con proveedor simulado; PG runtime no propietario20 por harness. Contratos,
integridad y arquitectura backend57 PASS; tipos/builds/arquitectura y diff PASS.
Ningún path del inventario financiero protegido ni database/ cambió.

## Contratación pagada: cobro inicial y gate de acceso

Contrato operativo confirmado por el usuario: #2 solo crea; alta pagada exige
#7 con clave estable y #4/#8. Se omite fecha_primer_cobro para altas inmediatas,
sin reutilizar trialEndsAt. Plan/ciclo/precio base/método se reconfirman antes
del comando y el consentimiento autoriza explícitamente el cobro inicial.

La nueva operación monetaria se persiste con la correlación del alta. Acceso
backend permanece protegido hasta APPROVED y el mismo pago completado en #8,
aunque el snapshot remoto diga activa. Declinado solicita cancelación y
verifica #4; unknown consulta, no cancela ni crea otro cargo. Recuperación
explícita conserva operación/key; YA_SUSCRITO queda en revisión sin cobrar.
Contratos anteriores/importados y el incidente real no se regularizan
automáticamente. Su revisión queda separada. No cambian 3DS, precios comerciales,
Financial Core, schema/version, permisos/RLS ni bases persistentes.

PARTIALLY COMPLETED: el contrato aún no proporciona cotización final DOP/FX
previa ni condiciones verificables de cambio/prorrateo. Evidencia final y límites
en el addendum de cobro inicial de backend/docs/ALGOBACK_BILLING_FINAL.md.
Evidencia final local: PostgreSQL completo972 PASS, 0 FAIL/0 SKIP y focal54;
frontend completo1300 y focal139 PASS; backend987 PASS, 0 FAIL/194 omisiones
explicadas (PostgreSQL condicional + Dart ausente); E2E Chrome44 y WebKit móvil44
PASS con simulador, runtime PostgreSQL20/20 por harness. Tipos, arquitectura,
builds, contratos/integridad52 y diff PASS. Ningún path del inventario financiero
protegido ni database/ cambió respecto a la entrada de esta tarea.

No se declara READY FOR PRODUCTION. La política de fecha inicial descrita en
la revisión anterior queda sustituida para nuevas altas inmediatas.

## Revisión crítica de contratación y cobros — parcial

Producto detectado 1.3.27/schema 153, entrada limpia bac7bf6. Contratación web
consulta resumen backend, congela plan/ciclo, pide consentimiento explícito y
revalida precio base, fecha y método al ejecutar. No solicita un cargo al abrir
el resumen. Activa, tarjeta verificada y pago/liquidación se presentan separados.
Alta con primera fecha pasada se rechaza; no se reprograma ni extiende prueba.
Respuesta inicial de otro plan/ciclo/fecha requiere reconciliación. Un tenant
explícito incorrecto en #4 se rechaza sin modificar la proyección confirmada.

Plan actual y Cambiar de plan se distinguen. Cambio web de un vínculo vigente
se bloquea también en API hasta disponer de condiciones previas verificables.
Pago pendiente o fecha automática ya debida/ausente bloquean un nuevo primer
cargo manual; recuperación durable conserva su clave. Precio anual del período
y monto informado por facturación se muestran separados; fechas pasadas no se
anuncian como próximas. No se corrigen datos reales.

PARTIALLY COMPLETED: el contrato no ofrece cotización final previa de impuestos,
DOP/FX/prorrateo ni evidencia de captura/liquidación o política para primera
fecha tras prueba vencida. No se certifican efectos reales de #2 ni scheduler.
Ausencia total de confirmación en producción no se reprodujo en la fuente de
entrada; sí la confirmación incompleta y los defectos locales documentados.
La UI/API nuevas deben integrarse juntas: el POST exige expectedSelection.

Evidencia final local: frontend focal136 y completo1297 PASS; backend987 PASS,
0 FAIL, 193 omisiones documentadas; PostgreSQL focal43 y completo961 PASS,
0 FAIL/0 SKIP. Billing E2E44/44 en Chrome/WebKit móvil y PG runtime19/19 por
harness. Tipos, arquitectura, builds y diff PASS. Solo simulador, no banco real.

Fuente y límites: addendum de revisión crítica de
backend/docs/ALGOBACK_BILLING_FINAL.md. Sin cambio de Financial Core, 3DS,
precios, versión/schema, migraciones, permisos/RLS, base persistente,
commit/push/tag/deploy. Los resultados finales se registran en ese addendum;
no se declara READY FOR PRODUCTION.

## Selección automática de planes y tarjetas — parcial

Producto detectado 1.3.25/schema 153; se preserva el pulido previo sin commit.
Suscripciones consulta automáticamente métodos, exige verificación explícita
de la lista y aptitud fresca de la tarjeta seleccionada por #21. Errores,
metadata insuficiente y tarjetas no aptas mantienen selección protegida;
Reintentar vuelve a leer, sin registro/cargo. Backend reutiliza la guarda #21
antes de alta y cambio de plan. Lectura opcional en billing añade solo
chargeable/methodId, con tenant de sesión y sin persistir esa respuesta.

El rechazo de eliminación conserva los métodos y bloquea solo el ID rechazado
en UI; #22 sigue siendo autoridad externa. Marcar predeterminada no se presenta
como cambio de vínculo. Estado PARTIALLY COMPLETED: #21 no prueba verificación
server-side, #4 no identifica por ID la tarjeta vinculada y no hay contrato
verificable de sustitución. El usuario confirmó que no posee más documentación.
No se certifica enforcement remoto de titularidad/dependencias/cobros pendientes
ni atomicidad del proveedor; no se simulan esas garantías.

Financial Core sin cambio semántico; sin versión, migración, base persistente,
permisos/RLS, Nginx/CSP/CORS, commit/push/tag/deploy. Alcance y evidencia en
TESTING y backend/docs/ALGOBACK_BILLING_P3.md, selección automática y protección
de tarjetas. La validación local no declara READY FOR PRODUCTION.

Resultados finales: frontend focal130/130 y completo1291/1291; backend987
PASS/0 FAIL/193 omisiones explicadas; PostgreSQL completo950/950 sin omisiones.
Billing E2E38/38 en Chrome, WebKit escritorio/móvil y Firefox; PG billing13/13
en cada entorno efímero. Tipos, arquitectura, builds y diff PASS. Estos verdes
locales no cierran verificación server-side, sustitución ni enforcement del
proveedor; PARTIALLY COMPLETED permanece.

## Presentación del registro de tarjetas

Producto detectado 1.3.25/schema 153, entrada limpia 1672311. Se reutiliza el
registro existente: progreso y confirmación compactos, tarjeta enmascarada,
Listo y acceso a planes únicamente para cuentas elegibles sin suscripción
vinculada. Elegir plan navega y mueve el foco; no contrata ni activa. Se
precisa el aviso de privacidad y se reutiliza el control de foco del diálogo.
No cambia la verificación 3DS, confirmación remota, reintentos, antifraude,
API, backend productivo, Financial Core, versión ni schema. Evidencia y límites
en TESTING y la sección de pulido UX de backend/docs/ALGOBACK_BILLING_P3.md.
Sin base persistente, Nginx, CSP/CORS, commit/push/tag/deploy.

Validación final local: focal118/118 y frontend1279/1279 PASS; tipos,
arquitectura y build PASS. E2E35/35 en Chrome, WebKit escritorio, WebKit móvil y
Firefox; PG billing12/12 sin skips en cada base efímera. Capturas sintéticas
revisadas y diff check PASS. COMPLETED para presentación; no certifica Safari
instalado, dispositivos físicos ni challenge bancario/productivo real.

## Reconciliación final de tarjetas AlgoBack

Producto detectado 1.3.24/schema 153, entrada limpia ce96346. Se reproduce el
falso error por leer estado fuera de data y rechazar metadata verificado, más
la conversión de fallos posteriores de sincronización en error terminal. La
finalización conserva aprobación, distingue sincronizando/pendiente y ofrece
consulta con sesión nueva; registro y continuar no se repiten. Resumen de
Tarjetas y pagos se actualiza desde la lista autorizada. COMPLETED en alcance
del falso error: focal115/115, frontend1276/1276, E2E loopback34/34 y PG
billing12/12 PASS; tipos/arquitectura/build/diff PASS. Evidencia en TESTING y
addendum de backend/docs/ALGOBACK_BILLING_P3.md.

Financial Core intacto; sin migración, modificación de versión, base persistente,
Nginx, commit/push/tag/deploy. El registro real previo fue confirmado por el
usuario; esta tarea valida el consumidor en entornos aislados, no producción.

## Hotfix de tarjetas AlgoBack / 3DS — parcial local

Producto 1.3.23/schema 153, sin cambio de versión o migración. Se reprodujo y
corrigió el rechazo de paso=method + methodFormUrl por el lector que exigía
iframes.method/challenge. Se reutiliza la continuación y consulta de estado
existentes; no se inventan URLs ni se aprueba por HTTP 200. Registro exige
confirmación de método presente en la lista remota. Cancelación/expiración
descartan respuestas tardías; POST incierto no se reintenta automáticamente.

Se corrigió también el modal oculto por la sección details cerrada al entrar
desde contratación. Los originales contractuales citados por la documentación
no están en el checkout; el payload vigente de challenge después de methodFormUrl
y su validación real en Safari siguen pendientes. PARTIALLY COMPLETED;
la validación simulada no significa READY FOR PRODUCTION. Frontend final
1258/1258, focal97/97, backend relacionado112/112, E2E loopback32/32 y PG
billing12/12 PASS, tipos/arquitectura/builds/render CSP/diff PASS. Evidencia en
TESTING y backend/docs/ALGOBACK_BILLING_P3.md. Financial Core sin cambio
semántico; bases persistentes intactas; sin commit/push/tag/deploy.

## Gestión de cobranza y seguimiento

La cartera incorpora filtro Vencen hoy basado en cuotas pendientes y fecha
operativa del tenant, indicadores del resumen diario existente y acceso a
historial/compromisos desde sus tres vistas. El historial comparte presentación
con operaciones del préstamo y conserva sus formularios y permisos originales.
Mis tareas sigue siendo la autoridad de la cola operativa existente.

Se corrigió la pérdida de total al consultar una página vacía reutilizando la
misma query autorizada. PostgreSQL completo final: 948 PASS/0 FAIL/0 SKIP;
backend 987 PASS/0 FAIL/193 omisiones documentadas; frontend 1251/1251,
35/35 dirigidas, tipos/arquitectura/builds y diff check PASS. Evidencia en
TESTING y addendum de
`backend/docs/COLLECTIONS_OPERATIONS_AUDIT_1_3_16.md`.

El usuario decidió definir cierre explícito del seguimiento en una fase posterior.
Próxima fecha visible no implica estado pendiente/resuelto ni cumplimiento de
promesa. Financial Core sin cambio semántico; schema 153, sin nueva versión,
migración, modificación de base persistente, commit, push, tag ni deploy.

## Compatibilidad del baseline v153

PR16-10 quedó actualizado y certificado localmente contra el esquema 153. La
causa del bloqueo del empaquetador era evidencia aún vinculada al target 152 y
al inventario SQL previo a la migración de nómina 153. Los baselines 140–152
pasaron el upgrade oficial a 153; las historias canónicas 1 y 2, la instalación
limpia y el no-op del baseline actual también pasaron. El recorrido directo de
historia 152 hacia 153 continúa NOT VERIFIED; el origen soportado 152 está
certificado como baseline mediante su prueba específica.

El test de migración 152→153 preservó nóminas y conceptos históricos, bonos,
snapshots nulos legados, RLS/FORCE RLS y aislamiento entre empresas. Las suites
completas locales terminaron PostgreSQL 947/947, backend 987 PASS/0 FAIL/193
SKIP documentados, frontend verify:full PASS, typechecks/builds y contratos de
deployment PASS. Evidencia estructurada:
`deployment/reports/baseline-compatibility-evidence.json`. Estos resultados no
certifican producción ni implican que se haya consultado una base del servidor.

## Bonos de nómina y bases de deducción — implementación local

El cambio solicitado permite configurar bonos puntuales como conceptos de
ingreso manual y asignarlos a personas durante el cálculo de una nómina. Cada
deducción porcentual/progresiva admite una lista propia de ingresos para su
base: `NULL` conserva el comportamiento anterior, una lista limita los
ingresos incluidos y `[]` define base cero. No se codifican supuestos legales
sobre los bonos; la empresa debe configurar las bases con su asesoría.
El cálculo guarda un snapshot de los ingresos y montos usados por cada
deducción para dar contexto al resultado. Schema 153 agrega la configuración y
el snapshot; la migración es nueva y las anteriores permanecen intactas.
El baseline v153 se generó recorriendo la historia canónica en PostgreSQL
efímero; la restauración limpia y las rutas compatibles ya están certificadas
mediante pruebas oficiales locales.

La funcionalidad es una autorización concreta sobre reglas de nómina. No
modifica préstamos, cobros, caja ni contabilidad. No se aplicó la migración a
una base persistente. Financial Core permanece protegido y READY/PROTECTED no
significa READY FOR PRODUCTION.

## Hotfix — rechazo de migration 152 por el validador SQL

Producto detectado 1.3.20 / schema 152. El rechazo de `CREATE TRIGGER ... BEFORE
TRUNCATE ON` fue un falso positivo: el patrón confundía un evento protector y
un fragmento del nombre del trigger con TRUNCATE real. Corrección exclusivamente
en migration-policy.sh; SQL, preflight, verify, permisos y Financial Core intactos.
Upgrade normal 151→152, contrato SQL anterior, snapshots, RLS y runtime distintos
PASS. PostgreSQL 947/947 PASS sin skips; backend 985 PASS/193 omisiones explicadas;
policy+integrity 13/13, matriz, deployment, types/build y rollback de fixture PASS.
Regresiones finales y límites de rollback en el
[informe canónico](../backend/docs/PRODUCTION_READINESS_AUDIT.md#aa-hotfix--migration-152--reconocimiento-sql-del-validador).
No commit/push/tag/deploy ni bases persistentes modificadas. No nueva migración.
Los estados previos de Audit16.4 abajo son evidencia de ese ciclo, no estado Git
actual: el usuario integró después los cambios en el release 1.3.20.

## Audit16.4 — Release candidate / PR16-01

**PR16-01: BLOCKED — COMMIT AUTHORIZATION REQUIRED.** Explicit-any legado de
Financial Reporting corregido exclusivamente con tipos de las respuestas ya
existentes; Financial Core semánticamente intacto. Código final: PostgreSQL
947 PASS/0 FAIL/0 SKIP; backend 983 PASS/0 FAIL/193 skips (192 PostgreSQL, 1 Dart sin proyecto Mobile);
frontend verify:full 1231 PASS, tipos/arquitectura/build PASS. Auditorías npm de
producción sin vulnerabilidades; Braces sigue FAIL en tooling de desarrollo.

Dos builds oficiales de cada componente verifican contenido equivalente;
backend/frontend tarballs difieren solo por builtAt, database/deployment con
epoch fijo son iguales. Son componentes gitDirty, no release final. El packager
real rechazó el árbol sucio. Propuesta exacta de 72 paths, pruebas, exclusiones,
comandos y siguiente autorización en el
[addendum canónico](../backend/docs/PRODUCTION_READINESS_AUDIT.md#z-audit164--release-candidate--reproducible-packaging-pr16-01).
Backup/restore, permisos runtime y upgrade históricos PASS. Test update/rollback
local FAIL por caché heredada copiada al fixture; PASS en copia aislada sin caché,
sin eliminar ni corregir archivos ajenos. Suite build-artifact con commits de
fixture NO EJECUTADA bajo la prohibición de commits temporales.
No commit/add/push/tag/deploy ni bases persistentes modificadas. NO-GO global,
Billing DEFERRED y controles operacionales excluidos permanecen separados.

## Audit16.3 — Compatibilidad de baselines históricos (PR16-10)

**PR16-10: RESOLVED en desarrollo.** Producto 1.3.19, schema de repositorio 152. El catálogo de compatibilidad separa
original verificable, reconstrucción equivalente y upgrade demostrado. Solo se
habilitan las rutas originales/reproducibles 140–152 y las historias canónicas 1/2
al destino 152. Las demás quedan NOT VERIFIED/BLOCKED antes de escribir. Los
originales locales del registro existen; no se promete que estén en un checkout
limpio. No se modificaron migraciones, fingerprints, reglas financieras ni bases
persistentes. Evidencia definitiva y alcance en el addendum Audit16.3 del
[informe canónico](../backend/docs/PRODUCTION_READINESS_AUDIT.md#y-audit163--historical-baseline-compatibility-pr16-10).

Regresiones actuales: backend 983 PASS/ 0 FAIL/ 193 skips explicados; PostgreSQL
947/947 PASS, cero skips; frontend 1224/1224 PASS. Compatibilidad focal, migration
matrix, integrity, fresh/upgrade, deployment contract sin omisiones, typechecks,
builds y diff check PASS. Originales:51/51 SHA y schema fingerprints verificados.
Financial Core PROTECTED; ninguna autoridad financiera de entrada cambió.

El gate global de producción continúa NO-GO y Billing E2E DEFERRED. La
compatibilidad de desarrollo no declara READY FOR PRODUCTION.

## Actualización Audit16.1 — PR16-05

Los advisories de dependencias de producción de Audit16 fueron remediados:
backend `proxy-addr` 2.0.8 y toolchain Angular 22.2.2. Los audits de
dependencias de producción para backend y frontend reportan 0 vulnerabilidades.
El audit completo backend también está limpio. El audit completo frontend
conserva un advisory High de `braces` en la cadena de Karma/Chokidar, sin versión
corregida publicada; requiere aceptación de riesgo o parche upstream. Por ello
PR16-05 queda **PARTIALLY RESOLVED**, y el gate global permanece **FAIL / NO-GO**.
Billing browser E2E permanece **DEFERRED**, con su FAIL histórico 1/30 y 29
NOT RUN; no se reetiqueta como PASS. Financial Core **PROTECTED**, sin cambios
semánticos ni modificación de pruebas P0. Ver el [addendum PR16-05](../backend/docs/PRODUCTION_READINESS_AUDIT.md#v-audit161--dependency-security-remediation-pr16-05).

## Audit16 — Production Readiness Assessment (2026-10-10)

**FINAL PRODUCTION READINESS VERDICT: NO-GO.** Producto **1.3.19**, repositorio
schema **152**, base local152 comprobada READ ONLY; HEAD y paquete existente151.
Financial Core **PROTECTED**, semántica sin cambios. Se preservan44 paths
pendientes de entrada; no migraciones, cambios de runtime, bases persistentes,
commit, push, tag ni deploy durante esta auditoría.

Ejecución nueva: PostgreSQL **947/947 PASS,0 FAIL,0 SKIP**; backend **982 PASS,
0 FAIL,193 SKIP JUSTIFICADO** (192 raíces PG ejecutadas aparte y1 Dart ausente);
frontend **1224 PASS**. Financial E2E31/31 y P0 existentes verdes. Types/builds,
roles no propietarios, runtime HTTP82/82 y pagos10/10, restore real sintético,
migration matrix, fresh/upgrade151→ 152 y Nginx/TLS/headers HTTP locales PASS.
Browser MFA/Passkeys **4/4 PASS**, refresh tras305s y authenticators virtuales;
no certificación de YubiKey física. Cuatro correcciones pequeñas de tests:
baselines de launchers, selector existente y margen del caso503 de rollback;
producto y suites P0 intactos.

**GATE GLOBAL: FAIL**: billing E2E local1 FAIL/30 NOT RUN (diálogo ausente tras
payment-session201, causa pendiente), npm audit prod backend1 critical/frontend1
high; vectores publicados no demostrados aplicables al proxy loopback/SPA actual.
No se actualizaron dependencias ni se aceptó riesgo automáticamente.

Bloqueos de producción: paquete actual152 requiere revisión/commit autorizado;
Debian12/13 no arrancaron por prerrequisitos host ausentes; falta restore
operativo integral DB/files/secrets, configuración efectiva del destino,
monitorización externa y decisiones RPO/RTO/capacidad/roles. Integraciones
habilitadas y compatibilidad YubiKey Safari necesitan evidencia independiente.
Restore sintético y builds no sustituyen estos controles. Baselines140–152
reconstruidos individualmente PASS; versiones antiguas indicadas en informe
necesitan originales. No downgrade151 después de migrar a 152.

[Informe canónico A–U](../backend/docs/PRODUCTION_READINESS_AUDIT.md),
[evidencia resumida](../deployment/reports/production-readiness-audit.json) y
[runbook vigente](../deployment/PRODUCTION_READINESS.md#audit16--procedimiento-de-release-y-recuperación).

## Audit15.2 — Rondas históricas de cierre y snapshots inmutables (2026-10-10)

**H15-02: PASS — RESOLVED.** **HISTORICAL DATA INTEGRITY & FINANCIAL
CONSISTENCY — REMEDIATIONS COMPLETED.** Financial Core **PROTECTED WITH NARROW
H15-02 EXCEPTION**; fórmulas, productores/asientos/saldos, Payments/Allocations,
H15-01/H15-03 y suites P0 preservados. No READY FOR PRODUCTION.

Producto 1.3.19 permanece. Schema repositorio/expected/baseline **151 → 152**;
base local persistente **151** durante la auditoría; el 2026-10-10 se
aplicó 152 a pedido del usuario (preflight, upgrade, verify y checksum PASS).
Migración152 aditiva: ronda UUID/ordinal y snapshot exacto inmutable, reapertura
separada, FK/RLS/FORCE RLS y captura en la misma transacción/lock149 existentes.
La tabla vigente mantiene CLOSED/REOPENED y proyección empresarial. API history
conserva default y añade opt-in/cursor; Operations permite consultar rondas sin
rediseño ni agregar importes. Runtime historia SELECT-only, owner separado.

El snapshot previo sobreviviente se conserva LEGACY/ 0 (ordinal original
desconocido); las rondas ya sobrescritas no se reconstruyen. Baseline152 generado
por historia, fresh/upgrade151→ 152/backup/restore real sintético PASS;151 intacto.
No downgrade destructivo ni reparación de datos reales.

Recertificación nueva: **PostgreSQL 947/947 PASS,0 FAIL,0 SKIP** después del
último cambio funcional; backend **982 PASS,0 FAIL,193 SKIP JUSTIFICADO**
(192 raíces PG ejecutadas aparte y1 Dart sin proyecto); frontend **1224 PASS**.
Runtime no propietario, Dashboard/H15-01/H15-02 **82/82 PASS**; H15-02 focal20,
H15-01/histórico19, H15-03 semanal6, Financial E2E31. P0-1/P0-2/P0-3 PASS.
Typechecks/builds/migration integrity11/11/role-access/matrix/deployment
contract/git diff --check: **PASS**. Sin fallos globales pendientes observados.

20 paths pendientes preservados; ampliaciones autorizadas de test histórico,
launcher runtime y documentos. SQL hasta151 y productores financieros intactos.
Sin modificaciones a base persistente, commit, push, tag ni deploy.
[InformeA–N y matriz38](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#x-audit152--historical-closing-rounds--immutable-snapshot-preservation).

## Audit15.1 — Remediación focalizada del mayor y prueba semanal (2026-10-10)

**FINANCIAL CORE: PROTECTED WITH NARROW H15-01 EXCEPTION.** Autorización
humana limitada a lectura del mayor paginado y la prueba H15-03. No cambios
de posting, asientos, saldos persistidos, períodos, cierres, snapshots ni otras
semánticas financieras; schema 151 → 151 y producto 1.3.19 permanecen.

Mayor: apertura/acumulación/window antes de paginar en un statement autorizado,
orden canónico y metadatos/moneda/API/exportación conservados. Solo devuelve la
página, sin carga completa en Node ni índices/migraciones. Focal runtime no
propietario **19/19 PASS**; prueba semanal con cinco relojes JS/SQL controlados
**6/6 PASS**, repetida. Mantiene redondeo acumulado por cuota y avance de uno/dos
días, sin tolerancias ni modificación del motor de mora.

Validación final: **PostgreSQL 927/927 PASS, 0 FAIL, 0 SKIP**; backend
**980 PASS, 0 FAIL, 192 SKIP JUSTIFICADO** (191 raíces PG ejecutadas aparte y
1 Dart sin proyecto Mobile); frontend **1218/1218 PASS**. P0-1/P0-2/P0-3 y
Financial E2E **31/31 PASS** en el gate completo. Runtime HTTP/ACL/restore
sintético **10/10 PASS**; tipos backend/frontend app/spec y pruebas nuevas,
builds de producción, migration integrity **9/9**, deployment contract y
`git diff --check`: **PASS**. H15-01 y H15-03: **CORREGIDOS**.

Al corte histórico Audit15.1, H15-02 estaba **ABIERTO, P2** y la auditoría en
REMEDIATION IN PROGRESS. Audit15.2 (arriba) lo resuelve con autorización específica;
la evidencia de esta sección describe la ejecución anterior, no el estado actual.
Se preservan los 16 paths pendientes al inicio salvo extensiones documentales
expresas; ninguna modificación de bases persistentes, commit, push, tag o deploy.

[Informe A–I, matrices GL/WT y autorización](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#w-audit-151--remediation-report).

## Audit15 — Evidencia original de integridad histórica (2026-10-10)

Este corte precede a Audit15.1: sus FAIL/solicitud de autorización se conservan
como historia; H15-01/H15-02/H15-03 están corregidos en el estado actual de arriba.

**HISTORICAL FINANCIAL INTEGRITY — PROTECTED CORE AUTHORIZATION REQUIRED.**
Auditoría de lectura y operaciones sintéticas solo en PostgreSQL desechable;
producto 1.3.19 y schema 151 permanecen. Financial Core **PROTECTED**,
semántica modificada **NO**; migrations, productores y pruebas P0 intactos.
Se preservan los 14 paths de Audit14.1 pendientes al inicio, ampliando únicamente
PROJECT_STATE/TESTING para registrar esta evidencia nueva.

H15-01 **P1 abierto**: Financial Reporting GENERAL_LEDGER reinicia acumulado
desde apertura del rango en cada página. Mismas líneas dan 150/250/350 en vez
de 150/350/650 DOP; mayor canónico y XLSX completo son correctos. La corrección
requiere autorización específica para ese reader protegido; no se implementó.
H15-02 P2: segundo cierre tras reapertura sustituye el snapshot anterior y
audit no archiva su copia; definir conservación de todas las rondas.
H15-03 P2: expectativa semanal dependiente de hora no contempla otra cuota
vencida ni redondeo acumulado cuando UTC-12 → UTC+14 avanza dos días; los
lectores financieros coinciden, pero la prueba permanece FAIL sin modificación.

Ejecución final: PostgreSQL **910 PASS / 3 FAIL / 0 SKIP**, 913 casos en 133
archivos (H15-01 + su contenedor, y H15-03). Focal no propietario **8 PASS /
2 FAIL / 0 SKIP**; semanal focal **1 FAIL / 0 SKIP**. P0-1/P0-2/P0-3 y
Financial E2E **31/31 PASS** en el gate completo. Backend **980 PASS / 0 FAIL /
192 SKIP JUSTIFICADO** (191 raíces PG aparte + 1 Dart sin proyecto); frontend
**1218/1218 PASS**. Typechecks, builds, migration integrity **9/9** y runtime
HTTP/restore sintético **10/10 PASS**. No certificar PostgreSQL global PASS ni
datos históricos productivos; no READY FOR PRODUCTION.

[Informe canónico, matriz de 50 escenarios y límites](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md).

## Audit14.1 — Capital amortizado del Dashboard (2026-10-10)

Política aprobada: capital amortizado confirmado / capital original. Inicio
reutiliza el snapshot financiero canónico sin locks; DTO aditivo, backend
proyecta el ratio en centavos, Angular presenta **Capital amortizado**. Sin
intereses/mora/cargos; abonos y VOIDED respetan la autoridad existente. No
cerrado = 100%; workout origen mantiene su porcentaje y resultante su base propia.
Sin base/desembolso: No disponible. Anomalías explícitas, sin clamp y sin
redondear parcial a 100. Resuelve la decisión de progreso pendiente de Audit14.

Producto detectado 1.3.19; schema/expected/baseline/local 151, sin modificaciones.
Entrada limpia en HEAD `43a17b3`. Financial Core **PROTECTED**, semántica modificada
**NO**; fuentes financieras, migrations y pruebas P0 intactas.

Evidencia nueva: Dashboard unit 6, PG capital 16, runtime separado 43, UI 22;
PostgreSQL completo ejecutado dos veces: 903/903 en 132 archivos
(0 FAIL/ 0 SKIP en ambas ejecuciones);
backend 980 PASS/ 0 FAIL/191 SKIP justificados (190 raíces PG aparte + 1 Dart
sin proyecto), frontend 1218/1218. Typechecks, builds y migration integrity 9
PASS. Backend inicial 2 fallos temporales worker bajo carga; repetición global
secuencial PASS sin alterar worker. PDF históricos no fallaron aquí.

[Política, escenarios, RED/GREEN, comandos y límites](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md#u-loan-capital-repayment-progress--functional-policy-finalization).
**LOAN CAPITAL REPAYMENT PROGRESS FINALIZED**.
No commit/push/tag/deploy ni READY FOR PRODUCTION.



Este documento es fuente autoritativa del presente y estado validado. Actualízalo
solo cuando estado real cambie; no conserva explicación histórica extensa.

## Línea estable


Dashboard / métricas operativas (Audit14, corte histórico 2026-10-09):
**DASHBOARD & OPERATIONAL METRICS ASSESSED**. La decisión económica del
progreso entonces pendiente quedó resuelta en Audit14.1 (arriba). Se corrigieron exposición de detalle/archivo,
scope de pendientes, lectura monetaria inconsistente entre tarjeta y gráfico,
loading/error/respuestas obsoletas y etiquetas de resúmenes de página en Pagos.
Solo read-model/autorización/presentación: Financial Core semánticamente intacto;
schema151 permanece. PostgreSQL887/887 (0 FAIL/SKIP,131 archivos), runtime
no propietario27/27, frontend1213/1213, typechecks/builds y deployment contract
PASS. Backend global971 PASS/3 FAIL PDF conocidos/190 SKIP; gate arquitectura
frontend aún falla por explicit-any preexistente de Financial Reporting. No
es READY FOR PRODUCTION. [Informe y límites](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md).


- Financial Core: **FINANCIAL CORE PROTECTED** (SOFT PROTECTED BASELINE).
  [Política y recertificación](FINANCIAL_CORE_PROTECTED_BASELINE.md);
  [inventario de paths/dominios](FINANCIAL_CORE_SCOPE.json).
  Conserva la evidencia histórica FINANCIAL CORE READY de P0-4.1; la auditoría
  actual de cierres está **OPERATIONAL CLOSINGS & RECONCILIATION ASSESSED**:
  OCL-01/ 02/ 03/ 04 corregidos con autorización explícita, sin P0/P1 demostrado
  abierto de cierres. No significa READY FOR PRODUCTION ni backend global PASS.

- Producto / objetivo estable: **1.6.6**.
- PostgreSQL schema del repositorio: **153**. Base local: **153** (149–151
  aplicadas el 2026-10-09, 152 el 2026-10-10 y 153 el 2026-10-11, con
  preflight, verify y checksum sellado).
- Baseline: `database/algocredito_baseline_v151.backup`. El archivo no se
  versiona: se reconstruye desde la historia y se acepta por su huella
  (`schemaSha256` y `dataSha256`). Ver DEPLOY-02.
- Manifiesto baseline: `database/algocredito_baseline.json`.
- `EXPECTED_SCHEMA_VERSION`: **151**.

Baselines desde un checkout limpio (2026-10-09, DEPLOY-02, opción 3 aprobada):
**DEPLOY-02 PASS para el baseline vigente y los históricos 140–151.**
- El empaquetado acepta un baseline reconstruido desde la historia solo si
  su huella de esquema y de datos coincide con el manifiesto. El paquete
  sella el SHA-256 regenerado y el repositorio no cambia. Un `.backup`
  presente con otro SHA-256 sigue fallando.
- La huella está en `algocredito_baseline_fingerprints.json`, con la de los
  50 baselines publicados.
- Desde un checkout limpio: el componente database PASS; su instalación con
  el `migrate.sh` oficial y fresh-install PASS; upgrades 149→150 y 150→151,
  backup/restore y accounting-role-access PASS sobre baselines regenerados.
- `package-release.sh` completo se detiene en las pruebas backend por los 3
  fallos PDF conocidos (BLOCKED, ajeno a DEPLOY-02).
- Los baselines 105–137 no son reproducibles; sus pruebas de upgrade
  necesitan el artefacto original.
- Base local: ya estaba en 151 (vigente), sin migraciones pendientes ni
  actividad concurrente. Verify 149–151, RLS y EXECUTE comprobados.
  Respaldo: BLOCKED, porque `algocredito` no puede volcar tablas con FORCE
  RLS y no hay rol de backup local. No hizo falta, porque no se aplicó nada.

[Detalle](../database/README.md#baselines-reproducibles-desde-un-checkout-limpio-deploy-02).

Push y poda heredada (2026-10-09, auditoría 13.4, autorización limitada):
**NOTIFICATIONS & ALERTS FINAL REMEDIATION — ADDITIONAL APPROVAL REQUIRED**
(solo por DEPLOY-02).
- **PUSH-01, corregido:** una entrega push vence a los 7 días
  (`NOTIFICATION_PUSH_TTL_DAYS`) como SKIPPED con `DELIVERY_EXPIRED`, también
  sin FCM configurado.
- **PUSH-02, corregido:** el mantenimiento resume el atraso por empresa y
  emite una advertencia diaria agregada con lo que lleva más de 24 h.
- **PUSH-03, corregido:** la migración 151 hace segura
  `prune_notifications_075`, que vuelve a ser la única autoridad de la poda,
  y le retira EXECUTE a PUBLIC.
- **DEPLOY-01:** accounting-role-access ejecutada, PASS.
- **DEPLOY-02:** el esquema del baseline es reproducible, pero el archivo no
  está versionado y su SHA-256 cambia al regenerarlo. Desde un clon limpio
  el empaquetado queda bloqueado (**BASELINE DISTRIBUTION BLOCKED**).

Pruebas:
- push: 7/7 (RED en 6);
- **PostgreSQL completo sobre el código final: 860/860 en 130 archivos**;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1209/1209;
- upgrade 150→151, instalación limpia, matriz y backup/restore: PASS.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#push-delivery-expiration--legacy-pruning-hardening-auditoría-134-2026-10-09).

Bandeja, outbox y push (2026-10-09, auditoría 13.3, autorización limitada):
**NOTIFICATION RETENTION & PUSH DELIVERY SAFETY COMPLETED**.
- **RET-01 (P2), corregido:** la bandeja retenía para siempre los eventos
  vencidos del outbox (FK RESTRICT). La migración 150 los desacopla con ON
  DELETE SET NULL y la retención los purga. El aviso se conserva sin evento,
  con sus permisos de siempre; nulo no concede nada.
- **RET-02 (P2), corregido:** la poda de la bandeja borraba en cascada
  entregas push pendientes o reintentables. Ahora `pruneInbox` las protege.
  La bandeja puede superar los 100 avisos mientras queden entregas por
  terminar; se informa como desborde.
- **Pendiente de negocio:** si una entrega que nunca llega a enviarse debe
  caducar.
- La 13.2 queda superada en su pendiente de bajo volumen.

Sin tablas, índices, permisos ni cambios financieros; DRY_RUN sigue por
defecto. Schema y baseline 150, y `EXPECTED_SCHEMA_VERSION` 150. Upgrade
149→150, instalación limpia, matriz y backup/restore PASS. Pruebas:
- desacople: 7/7 (RED en 6);
- **PostgreSQL completo sobre el código final: 853/853 en 129 archivos**;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1209/1209.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#notification-retention-referential-decoupling--push-delivery-safety-auditoría-133-2026-10-09).

Retención de notificaciones (2026-10-08, auditoría 13.2): **NOTIFICATION
RETENTION INTEGRITY & SAFE CLEANUP ASSESSED**. Cumplimiento completo de la
retención: **RETENTION FULL ENFORCEMENT — ADDITIONAL APPROVAL REQUIRED**.
- **Dependencias:** solo la bandeja referencia al outbox (FK RESTRICT); las
  entregas push cuelgan de la bandeja en cascada.
- **Clasificación:** cada fila vencida cae en una sola categoría,
  compartida por la simulación y el borrado: bloqueada por la bandeja,
  protegida por deduplicación, por reintento o en proceso, o eliminable. Con
  50 000 eventos, lo simulado coincidió con lo borrado.
- **Resumen:** por empresa, con duración, errores y antigüedad del evento
  retenido más viejo. Un error en una empresa ya no detiene a las demás.
- **Deduplicación:** RI-01 (P2) reproducido. Un cambio de anticipación o de
  búsqueda hacia atrás recreaba recordatorios purgados. Ahora la protección
  usa la fecha de la clave dentro de `NOTIFICATION_REMINDER_DEDUP_DAYS` (90),
  y el planificador no mira más atrás que ese horizonte. Lo ya purgado no se
  recupera (DEDUPLICATION — HISTORICAL LIMITATION DOCUMENTED).
- **Pendiente de negocio:** un usuario de bajo volumen conserva avisos de más
  de 90 días, que retienen su evento. Las alternativas están en el informe.

DRY_RUN sigue por defecto. Sin schema, FK, índices, permisos ni cambios
financieros. Pruebas:
- retención: 10/10 (RED en 7 subcasos);
- **PostgreSQL completo sobre el código final: 846/846 en 128 archivos**;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1209/1209.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#notification-retention-integrity--safe-cleanup-auditoría-132-2026-10-08).

Ciclo de vida de notificaciones (2026-10-08, políticas aprobadas):
**NOTIFICATION LIFECYCLE & RELIABILITY COMPLETED**.
- **Retención:** outbox PROCESSED y push SENT, 90 días; fallos definitivos,
  180. Nunca se purgan pendientes, reintentables, eventos con avisos en la
  bandeja ni recordatorios dentro de la ventana de deduplicación. Lotes con
  `SKIP LOCKED`, sin solaparse. El modo por defecto es `DRY_RUN`; borrar
  exige `NOTIFICATION_RETENTION_MODE=DELETE`.
- **Recordatorios:** se revalidan al entregar (cuota con saldo, promesa
  OPEN, seguimiento sin reprogramar) y van al gestor vigente.
- **Bandeja:** oculta el contenido de los avisos operativos sin acceso
  vigente; los de seguridad propios no se ocultan.
- **Correo de seguridad:** se guarda como intención en el outbox y el worker
  lo envía después del COMMIT, con reintentos y recuperación por vencimiento
  del reclamo.

Sin schema, permisos ni cambios financieros. Pruebas:
- ciclo de vida: 9/9 (RED en 8);
- **PostgreSQL completo sobre el código final: 836/836 en 127 archivos**;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1209/1209.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md#notification-lifecycle--reliability-remediation-auditoría-131-2026-10-08).

Notificaciones y alertas (2026-10-08): **NOTIFICATIONS & ALERTS ASSESSED —
BUSINESS DECISIONS PENDING**. Outbox transaccional (nace en `audit()`; un
rollback no deja aviso), worker por empresa con `SKIP LOCKED`, in-app y push
FCM. El correo solo cubre el aviso de restablecimiento de contraseña. No hay
tiempo real, SMS, WhatsApp ni webhooks salientes. Corregidos:
- NOT-01 (P1): la bandeja exponía la metadata de la auditoría, con la
  ubicación GPS exacta, la clave de idempotencia y la caja;
- NOT-02 (P1): los avisos llegaban sin verificar permiso, sucursal ni cartera
  (un ADMIN de una sucursal veía cobros de otra);
- NOT-03 (P2): los recordatorios de promesas nunca se generaban (filtraban un
  estado que no existe);
- NOT-04 (P2): un evento defectuoso bloqueaba la cola de su empresa;
- NOT-05 (P3): el abono a capital se nombraba «pago».

Sin schema ni permisos nuevos. Pruebas:
- notificaciones: 10/10 (RED en 5);
- **PostgreSQL completo sobre el código final: 827/827 en 126 archivos**;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1209/1209.

Pendientes de decisión: retención del outbox, revalidación de los
recordatorios y avisos ya entregados tras una reasignación.
[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

Políticas de autorización (2026-10-08, aprobadas por el usuario):
**AUTHORIZATION POLICY FINALIZATION COMPLETED**.
- Reportes de clientes identificables (CLIENTS, ACTIVE_CLIENTS,
  DELINQUENT_CLIENTS, el ranking de morosos del resumen, la lista de clientes
  de los filtros y el filtro por cliente) exigen `reports.view` y
  `clients.view`.
- La lista de clientes aplica la regla de archivados y la cartera asignada.
- `sensitive.export` sigue aparte.
- CASH_OFFICER pierde esos reportes; ningún rol recibió permisos.
- La nómina por período deja `REPORT_EXPORTED` (entrega autorizada, sin
  importes ni nombres) y falla cerrada si la bitácora falla.
- Las exportaciones sensibles de clientes ya auditaban, sin duplicados.
- RRHH: alcance de empresa con permisos específicos verificados.
- RBAC-01 y RBAC-02 se conservan. Las denegaciones quedan como propuesta.

Sin schema ni permisos nuevos. Pruebas:
- PG de políticas: 10/10 (RED en 6);
- spec del resumen: 2/2 (RED en 1);
- **PostgreSQL completo sobre el código final: 817/817 en 125 archivos**;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1209/1209.

Pendiente de decisión: si las filas con nombre de cliente en los reportes de
préstamos y cobros exigen `clients.view`.
[Informe](../backend/docs/RBAC_AUTHORIZATION_SECURITY_AUDIT.md#x-remediación-de-políticas-auditoría-121-2026-10-08).

RBAC y autorización (2026-10-08): **RBAC & AUTHORIZATION SECURITY ASSESSED —
BUSINESS DECISIONS PENDING**. Se revisaron 571 rutas.
- Los permisos efectivos se leen de la base en cada petición, y la
  revocación es inmediata.
- Los roles personalizados no aceptan claves inexistentes, permisos solo del
  propietario ni permisos que el actor no tenga.
- No hay auto-edición ni asignación del rol propietario.
- RLS con FORCE en todas las tablas de empresa, salvo 3 exenciones
  documentadas.
Corregidos:
- RBAC-01 (P1): los hallazgos de conciliación no respetaban la sucursal; un
  usuario de una sucursal revisaba por ID un hallazgo de otra;
- RBAC-02 (P2): tampoco respetaban la cartera asignada, ni en pantalla, ni en
  la revisión, ni en la exportación.
Decisiones pendientes:
- `reports.view` frente a `clients.view` (hay una matriz propuesta);
- auditoría de descargas;
- alcance de sucursal en nómina y empleados.
Sin schema, permisos ni semántica financiera nuevos. Pruebas:
- RBAC: 10/10 (RED en 4 subcasos de alcance);
- PostgreSQL: 807/807 en 124 archivos;
- backend: 971 PASS y 3 FAIL de PDF;
- frontend: 1207/1207.
[Informe](../backend/docs/RBAC_AUTHORIZATION_SECURITY_AUDIT.md).

Intercambio de datos (2026-10-08): **IMPORT / EXPORT & BULK DATA INTEGRITY
ASSESSED**. No existe importación tabular (CSV/XLSX), y no se creó. La subida
de documentos valida bytes, MIME, extensión, tamaño, nombre y antivirus.
Corregidos:
- EXP-01 (P1): los reportes de clientes en XLSX/PDF sacaban cédula y teléfono
  sin `sensitive.export`;
- EXP-02: incluían clientes archivados sin el permiso de la ficha;
- EXP-03: `/exports` daba el capital actual en vez del importe del desembolso;
- EXP-04: vencidas, promesas e inconsistencias salían sin moneda;
- EXP-05: Libro diario y Libro mayor exportaban solo 1000 líneas, sin aviso;
- EXP-06: un carácter de control dejaba el XLSX inservible;
- EXP-07: una diferencia negativa salía como texto en el CSV.
Sin schema, permisos ni semántica financiera nuevos. Pruebas: focal PG 9/9
(RED 6) y unitaria 4/4 (RED 2); PostgreSQL 797/797 en 123 archivos; backend
971 PASS / 3 FAIL (PDF paralelos); frontend 1207/1207 y build PASS.
[Informe](../backend/docs/IMPORT_EXPORT_BULK_DATA_AUDIT.md).

Cierres/conciliación (2026-10-08): **OCL-04 CORRECTED** tras autorización
humana limitada. Permiso efectivo + alcance empresarial en consulta/historial/
close/reopen; transacción ALL conserva tenant/RLS y no depende de la selección
visual. Snapshot y pendientes abarcan la empresa. Capacidades backend guían
UX; no concesión de permisos ni modificación de otros motores financieros.
OCL-01/ 02/ 03 y barrera149 preservados, sin migración adicional:149→149.
C14 original RED pasó GREEN sin relajar su aserción. Focal20/20, runtime HTTP
separado4/4 + seis controles SQL; PostgreSQL completo788/788,0 fail/skip.
P0-1 21/21, P0-2 canónico149/149, P0-3 200/200 y Financial E2E31/31 PASS.
Frontend1207/1207; typechecks/builds, upgrade/matrix/fresh/roles y backup/
restore oficial149 PASS. Backend967 PASS/3 FAIL PDF/181 SKIP JUSTIFICADO;
selección ampliada163 conserva162 PASS/1 FAIL PDF. No fuentes ni expectativas
PDF/P0 modificadas. 233 entradas previas de working tree preservadas; base
local148 consultada solo READ ONLY. Core PROTECTED, sin declaración de
producción READY. [Informe y evidencia](../backend/docs/OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md#ocl-04-enterprise-wide-closing-remediation).

Regresión de privilegios de pagos (2026-10-08 UTC): corrección aislada PASS;
**cierre operacional local BLOQUEADO POR ENTORNO**. Backend local conecta como
algocredito, también dueño del período y su SECURITY DEFINER; SELECT existe,
UPDATE falta para FOR SHARE. SQL canónico ahora rechaza owner/herencia runtime
y restablece el derecho de bloqueo únicamente al dueño dedicado. No se
modificó la base del usuario: falta conexión administrativa/migrador para
separar ownership. No se afirma que el POST local ya funcione. La UI solicita
denominaciones solo cuando contexto backend exige CASH físico;409
CASH_MODULE_DISABLED permanece válido. Focal runtime10/10 con HTTP y restore
147, PG721/721 sin skips, frontend1182/1182, typechecks/builds y deployment
PASS. Backend967 PASS/3 FAIL PDF/175 SKIP (PG ejecutado aparte y Dart sin
proyecto); no PASS global. Schema147, fuentes financieras y suites P0 intactas.
[Informe canónico](../backend/docs/PAYMENT_REGISTRATION_PERMISSION_REGRESSION.md).

Experiencia de cobro (2026-10-08): **PAYMENT EXPERIENCE IMPROVED**. Pagar
cuotas ofrece cuota más antigua (predeterminada), varias, todo lo vencido u
otro importe; Abonar a capital sin cambios. Cada importe es el acumulado que el
contexto de cuota exigible suma en centavos en el orden del repartidor
(`cumulativeSettlementAmount`, campo aditivo de lectura); la previsualización
confirma lo que completa y un importe desactualizado no se confirma. Fuera
«Importe calculado por el servidor»; saldos con/sin mora rotulados; la
amortización separa «Pendiente de cuota» y «Mora pendiente». La diferencia
mora causada 77.03 vs formulario 45.31 es de presentación (historia frente a
pendiente), no defecto. Sin schema, reparto, mora, Caja ni Contabilidad
nuevos. Validación final: la fecha del cobro dice «Se establecerá
automáticamente al registrar el pago» (aserción protegida actualizada con
autorización limitada al texto); **PAYMENT EXPERIENCE FULLY VALIDATED**.
Frontend1195/1195, PostgreSQL con aserciones finales725/726 (único FAIL la
mora semanal horaria, PASS al reejecutarla a las12:00 UTC), backend967 PASS/3
FAIL PDF paralelos. [Informe](../backend/docs/PAYMENT_UX_AUDIT.md).

Número comercial de préstamos (2026-10-08): **SEQUENTIAL LOAN NUMBERING
IMPLEMENTED**. Préstamos nuevos (alta y resultante de workout) reciben
`PRE-AAAA-NNNNNN` por empresa y año de la zona de la empresa en `loan_number`;
UUID, relaciones e históricos aleatorios intactos, sin backfill ni migración
(candado consultivo + UNIQUE existente, patrón D-023). Transferencias no
renumeran; búsqueda, contrato, recibo y bitácora lo muestran; el número no
autoriza. Focal PG13/13 (RED13/13), PostgreSQL738/739 en118 archivos (mismo
FAIL horario, PASS a las12:00 UTC), backend967 PASS/3 FAIL PDF, frontend
1195/1195, upgrade146→147, restore, instalación limpia y matriz PASS.

Remediación final de SoD (2026-10-08, autorización específica, schema148):
**FINAL SOD REMEDIATION COMPLETED**. ACCOUNTING MANUAL REVERSAL SOD HARDENED:
el reverso de un asiento manual es una solicitud que otra persona aprueba
(ejecuta el reverso canónico en la misma transacción) o rechaza; nadie decide
lo suyo, tampoco OWNER; la ruta anterior ya no ejecuta. LOAN APPROVAL SOD
RETENTION SAFE: `loan_term_edits` guarda quién produjo cada revisión, fuera de
la bitácora purgable; sin constancia solo aprueba OWNER. APPROVAL INBOX SOD
ALIGNED: ficha y bandejas muestran el motivo que aplica la revisión. Migración
148 aditiva; baseline v148; upgrade147→148, instalación limpia, matriz,
restore y privilegios runtime PASS. PostgreSQL768/768 en121 archivos,
backend967 PASS/3 FAIL PDF paralelos, frontend1203/1203. Una aserción de
texto protegida actualizada («Solicitar reversión»).
[Informe](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md#h-remediación-final-de-segregación-2026-10-08-schema-148).

Controles y SoD (2026-10-08, autorización limitada): **PARTIALLY COMPLETED —
ACCOUNTING REVERSAL WORKFLOW AUTHORIZATION REQUIRED**. LOAN APPROVAL SOD
HARDENED: quien cambió condiciones materiales en el ciclo vigente no las
aprueba (403 `LOAN_EDITOR_REVIEW_FORBIDDEN`), evidencia en `LOAN_UPDATED`.
WAIVER IDEMPOTENCY ERROR CORRECTED (`IDEMPOTENCY_CONFLICT`). Corregido NUM-01
(P1): la serie de números de préstamo se calculaba bajo el alcance de
sucursal y repetía número (500); ahora lee toda la empresa. Doble control del
reverso de asiento manual: diseñado, requiere migración y autorización; el
reverso actual sin cambios. PostgreSQL755/755, backend967 PASS/3 FAIL PDF,
frontend1196/1196. [Informe](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md#g-endurecimiento-de-controles-2026-10-08).

Correcciones y reversos (2026-10-08): **OPERATIONAL REVERSALS — BUSINESS
DECISIONS PENDING**. Inventario existing-first de cancelaciones, anulaciones,
reversos y compensaciones en 12 dominios; sin P0/P1 técnicos. Probados sin
defecto: anulación fuera de alcance, doble y simultánea, abono a capital
REDUCE_TERM, condonación con tope y concurrencia, edición tras desembolso.
Corregido REV-01 (P2): la bitácora leía en la moneda de la empresa importes de
eventos en otra moneda; `PAYMENT_VOIDED`/`LOAN_LATE_FEE_WAIVED` registran la
moneda. Pendientes de negocio: cancelar solicitudes/DEFAULTED, revertir
workout/condonación/cambio de tasa, ciclo de promesas, devoluciones, SoD de
reverso contable y de reaprobación tras edición. PostgreSQL745/745,
backend967 PASS/3 FAIL PDF, frontend1196/1196.
[Informe](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md).

Garantes / garantías (2026-10-06): **GUARANTORS / COLLATERAL ASSESSED**.
Scope contextual/cartera/sucursal y privacidad de archivados aplicados a rutas
auxiliares; validación global no afecta préstamos activos ajenos. Corregidos
payload personal/vínculo, versiones concurrentes, cache privado, precisión de
valor estimado y snapshot desactualizado de validación al vincular. Focal PG29,
contrato/HTTP3, PostgreSQL587, backend966 y frontend1176 PASS; P0 protegido
verde sin cambios financieros. Schema146 permanece. Codeudor, persona reutilizable
entre prestatarios, tasación/moneda y liberación requieren definición de negocio.
[Informe canónico](../backend/docs/GUARANTORS_COLLATERAL_AUDIT_1_3_16.md).

Collections operations (2026-10-07): **COLLECTIONS OPERATIONS ASSESSED** en alcance
local probado. En mora consume cuotas activas con saldo vencido y fecha del tenant;
DEFAULTED sigue siendo estado formal. Corregidos scopes de cinco exports e
historiales, permiso Collections en timeline, privacidad de archivados, replay
offline cruzado, CSV cartera y conteos de promesas/dashboard. Focal PG24/24,
frontend dirigido28/28, authorization/integridad15/15 (91 negativas HTTP), PG
completo611/611 y frontend1178/1178. Backend global964 PASS/3 FAIL PDF paralelos;
no se afirma PASS global. Schema146, migraciones y suites P0 intactas. Financial
Core semánticamente NO modificado. Gaps de resolución/promesas y reglas comerciales
quedan documentados, sin crear workflows nuevos.
[Informe canónico](../backend/docs/COLLECTIONS_OPERATIONS_AUDIT_1_3_16.md).

## Stack

| Componente | Versión |
| --- | --- |
| PostgreSQL | 17 |
| Node.js | 24.18 |
| Express | 5 |
| pg | 8.23 |
| TypeScript | 6.0.3 |
| Angular | 22.1.7 |
| RxJS | 7.8.2 |
| Playwright | 1.62 |

## Estado validado

| Área | Estado | Evidencia |
| --- | --- | --- |
| Database / cierres | OCL-04 CORRECTED / ASSESSED | Schema149 sin cambio; PostgreSQL788/788 PASS,0 FAIL/SKIP; focal20/20 y HTTP runtime separado4/4. Empresa consolidada independiente de selección, permiso+scope server-side. P0-1 21/21, P0-2 149/149, P0-3 200/200, E2E31/31 PASS; fragilidad UTC/EXPLAIN registrada aparte, sin fallo actual |
| Backend performance | GATE GLOBAL FAIL | Última ejecución967 PASS/3 FAIL de assertions PDF en amortización/nómina, ya presentes en entrada.181 SKIP JUSTIFICADO:180 nodos PostgreSQL habilitados separadamente y1 revisión Dart sin proyecto. Typecheck/build PASS. No se modificaron fuentes ni expectativas PDF |
| Frontend | READY | Suite1207/1207 PASS, typecheck app/spec y build producción PASS; incluye monedas y capacidades de acciones diarias del backend. Architecture gate explicit-any heredado no reejecutado ni corregido aquí |
| Integración | PENDING | Respuesta oficial AlgoBack 2026-10-02: antes de crear suscripción el backend consulta el GET firmado `/api/w/clientes/:tenant_id/metodo-pago` (#21) y solo envía #2 con `apta_para_cobro=true`; no persiste el resultado. Son llamadas separadas, no atómicas. Browser #13 lista métodos activos (lista vacía válida); agregar usa `agregar_tarjeta`; eliminar usa sesión nueva `eliminar_tarjeta` y DELETE directo Browser→AlgoBack #22, con restricciones remotas. `tarjeta_recurrente` procede del GET de detalle. E2E local aislado 31/31; falta E2E real en sandbox. |
| Deployment | BLOCKED | Paquete 1.3.12 schema 145 íntegro instalado realmente en Debian 13.7 arm64: install/reboot/rerun idempotente, PostgreSQL 17, Node 24, Nginx/systemd/ClamAV y headers HTTPS sin duplicaciones. El gate incluido falló por acceso a fixtures ClamAV; corrección actual probada aisladamente: 68 PASS. Falta backup operativo con checksum para restore y paquete desde commit limpio que incorpore/probe esta corrección; sin deploy a producción |
| Sistema AlgoCrédito | VALIDACIÓN GLOBAL PENDIENTE | Core PROTECTED; cierres OCL-01/ 02/ 03/ 04 ASSESSED con autorización explícita y regresiones financieras verdes. Gate backend conserva3 assertions PDF preexistentes. Producción permanece BLOCKED por dependencias operacionales separadas |

Authentication/MFA1.3.16 (2026-10-05): corregidos401 de factor tratados como
logout/retry, refresh429/503 que destruía sesión/clave y quotas compartidas
entre login/MFA/passkeys/refresh. Límites/TTLs/UV/rk/schema146 se conservan.
Contexto username visible y autocomplete estándar separan password/OTP.
Backend960, frontend1158 y PostgreSQL524 PASS; auth/autorización dirigida33,
P0-1 21, P0-2 149, P0-3 200, P0-4 31 y4 E2E Chrome/API/PG PASS, incluyendo
espera real305s, cookie/sesión y autenticadores virtuales USB/internal.
**Certificación MFA/AutoFill integral: BLOCKED por validación manual Safari**
(permisos Computer Use ausentes); YubiKey5 NFC física pendiente, con PIN FIDO2
confirmado por el usuario. No se declara resultado físico ni AutoFill real a
partir de DOM/virtuales. [Informe y evidencia](../backend/docs/MFA_PASSKEY_SESSION_AUDIT_1_3_16.md).

Device-bound YubiKey1.3.16 (2026-10-06): usuario reproduce registration FAIL
en Safari/localhost con YubiKey C NFC y PIN FIDO2 ya configurado; foto y logs
confirman options200 sin verify posterior en los logs aportados. Synced
registration/login siguen PASS según usuario. **BLOCKED**, causa no aislada:
Computer Use sin permisos; captura manual segura preparada a petición del
usuario; A/B manual de una sola llamada sin transports, conservando exclusiones.
Transformación de bibliotecas PASS4 fixtures, unit passkeys PASS3,
observador PASS9; no prueban hardware. Sin fix funcional, migración ni cambios
al core protegido. [Diagnóstico y captura](../backend/docs/YUBIKEY_DEVICE_BOUND_1_3_16.md).

Ciclo de vida del préstamo (2026-10-06): auditoría E2E sin cambios de código.
PostgreSQL524/524 y backend960 PASS sobre las suites existentes. Sin P0/P1
demostrados. Gaps: DEFAULTED y cancelación de solicitudes sin operación (P2,
**BLOCKED BY PROTECTED FINANCIAL CORE** hasta autorización), filtro «En mora»
siempre vacío (P2 UX), sin evaluación crediticia ni constancia de saldo cero
(P2). [Matriz y evidencia](../backend/docs/LOAN_LIFECYCLE_E2E_ASSESSMENT_1_3_16.md).

Aprobaciones/segregación de funciones (2026-10-06): corregido P1, el creador
no propietario de un préstamo ya no lo aprueba ni rechaza (403
`LOAN_SELF_REVIEW_FORBIDDEN`), igual que clientes/workouts; OWNER conserva
`ownerAutoApproveLoans`. Sin schema ni semántica financiera nueva. Prueba RED
→ GREEN 4/4; PostgreSQL528/528 y backend960 PASS. P2: reautenticación del
catálogo no aplicada en reverso de desembolso y reapertura de fecha operativa.
Pendientes de decisión de negocio (anulación, condonación, reverso de caja,
nómina, desembolso, cambio de tasa): [matriz](../backend/docs/APPROVALS_SOD_AUDIT_1_3_16.md).
Seguimiento técnico (2026-10-06): **APPROVALS / SOD TECHNICAL GAPS CLOSED**.
Reverso de desembolso exige reautenticación (verificación MFA existente, ruta
posterior al permiso; servicio sin cambios); catálogo alineado a
`financial.disbursements.reverse`; reapertura de fecha operativa sin
reautenticación según su política canónica. Centro de aprobaciones, bandeja,
ficha de préstamo y workouts no ofrecen revisar lo propio; el backend sigue
rechazando. Credencial rechazada en operaciones sensibles no cierra sesión.
PostgreSQL536/536 (P0-4 31/31, P0-2 18/18, P0-3 15/15, P0-1 19 raíces),
backend963, frontend1169 PASS; sin schema ni semántica financiera nueva.

Operación de desembolso (2026-10-07): **DISBURSEMENT OPERATIONS ASSESSED**.
Readiness revalidada en backend, Caja/Contabilidad/auditoría coherentes,
idempotencia y concurrencia sin efectos dobles, reverso con permiso propio,
reautenticación y compensación. Corregido DIS-02: día operativo cerrado ya no
responde 500 sino 409 `CASH_OPERATIONAL_DAY_CLOSED` (manejador de errores).
DIS-01 (misma clave con otro método se responde como replay) **BLOCKED BY
PROTECTED FINANCIAL CORE**, P2 sin efecto doble; DIS-03 total del reporte
mezcla monedas/reversados (P2). Aprobador≠desembolsador, datos de
transferencia/cheque y comprobante: decisión de negocio. PostgreSQL631/631
(106 archivos), frontend1178/1178; backend964 PASS/3 FAIL de PDF de la tarea
visual paralela, no tocados. [Informe](../backend/docs/DISBURSEMENT_OPERATIONS_AUDIT_1_3_16.md).
DIS-01 (2026-10-07, autorización explícita limitada): **DIS-01 CORRECTED AND
FINANCIAL CORE RECERTIFIED**. La misma clave con otra operación responde 409
`IDEMPOTENCY_CONFLICT` sin efectos; replay legítimo intacto; sin schema.
P0-1 19 raíces PG+unitarios, P0-2 18/18, P0-3 15/15, P0-4 31/31,
PostgreSQL638/638, frontend1178/1178; backend964 PASS/3 FAIL PDF paralelos.
Reporting (2026-10-07): **REPORTING ASSESSED**. 33 reportes, resumen,
8 exportaciones, dashboards y estados financieros inventariados. Corregidos:
totales que sumaban monedas (ahora por moneda del resultado completo), préstamo
de origen de reestructuración contado como vencido/aging/proyección/capital
pendiente y en el panel (solo deuda viva), «Cartera vencida» sin moneda, CSV
sin neutralizar fórmulas y conteo de página fuera de rango; PDF/XLSX con moneda
por fila cuando hace falta. DIS-03: moneda corregida; población del total
(reversados/internos) BUSINESS DECISION PENDING, igual que el neto de
CASH_MOVEMENTS. Solo lectura/presentación; DIS-01 y Financial Core intactos.
PostgreSQL646/646, frontend1178/1178, backend966 PASS/3 FAIL PDF paralelos.
[Informe](../backend/docs/REPORTING_AUDIT_1_3_16.md).
DIS-03 (2026-10-07, opción C aprobada): **DIS-03 CORRECTED — OPTION C**. El
reporte de desembolsos conserva todas las filas (externas, internas y
reversadas) con origen, método y el importe del hecho; su resumen, por moneda
del resultado completo, muestra bruto externo, reversos externos, neto externo
y reestructuración interna aparte. External net excludes internal workout
disbursements. Clasificación desde `loan_disbursements.origin`/`status`; sin
schema ni cambios del core. PostgreSQL656 en108 archivos: 655 PASS y 1 FAIL
horario conocido (mora semanal antes de12:00 UTC, 1162n vs 1010n), que pasa al
reejecutarlo después de12:00 UTC sin cambios; frontend1178/1178, backend966
PASS/3 FAIL PDF paralelos.
Cierre final DIS-03: **DIS-03 FULLY CLOSED**. PDF validado semánticamente
(mismo resumen y filas que pantalla/Excel); PostgreSQL657/657 en108 archivos,
0 FAIL/ 0 SKIP; DIS-01 27/27; sin cambios de producción ni Financial Core.
REP-06 (2026-10-07, decisión aprobada): **REP-06 CORRECTED**. CASH_MOVEMENTS es
un libro histórico de eventos: el original conserva su efecto en su fecha y el
reverso (movimiento REVERSED o cobro VOIDED) entra como evento compensatorio
en la fecha en que Caja lo registró; sin doble ajuste con reversos que ya son
fila propia. Neto firmado por moneda del resultado completo. Solo lectura en
`reports.repository`/catálogo; Cash, Payments, Accounting, DIS-01/DIS-03 y
schema146 sin cambios. Focal14/14, PostgreSQL671/671 en109 archivos, backend966
PASS/3 FAIL PDF paralelos, frontend reportes21/21 y build PASS.
REP-07 (2026-10-07): **REP-07 CORRECTED**, defecto técnico. Cartera por cobrador
informa una fila por cobrador y moneda real (cartera, cobrado y vencido) y
total vencido por moneda; antes perdía el vencido de una moneda distinta a la
cobrada. Autoridad de vencido, préstamos vivos y alcance sin cambios; sin FX ni
schema. Focal11/11, PostgreSQL682/682 en110 archivos, backend966 PASS/3 FAIL
PDF paralelos, frontend reportes21/21 y build PASS.
CSV del resumen diario de Caja (2026-10-07): **DAILY CASH CSV INJECTION
CORRECTED**. Los textos pasan por el formateador canónico de exportaciones
(`csvReportCell`: cifras tal cual, texto con neutralización de fórmulas);
solo codificación de salida, sin cambios de Caja. Backend967 PASS/3 FAIL PDF
paralelos, PostgreSQL682/682.
CSV de exportación contable (2026-10-07, autorización limitada a la
serialización): **ACCOUNTING CSV INJECTION CORRECTED**. `downloadExport` usa
`csvReportCell` en lugar de su `csvEscape` local; mismas filas, columnas e
importes. Sin cambios de asientos, saldos, consultas ni permisos. Focal3/3,
PostgreSQL685/685 (P0-3 15/15, P0-4 31/31), backend967 PASS/3 FAIL PDF
paralelos.
REP-08 (2026-10-07): **REP-08 CORRECTED**, defecto del read model. El «Saldo»
de los reportes de préstamos usa la regla del módulo de préstamos: saldo solo
con dinero fuera (DISBURSED/ACTIVE/PAID/DEFAULTED), 0 en otro estado; el
vencido de la fila solo de préstamos vivos. Antes un no desembolsado mostraba
su total pagadero y el origen CANCELED su remanente. Cálculo de saldo sin
cambios; sin schema. Focal7/7, PostgreSQL692/692, backend967 PASS/3 FAIL PDF
paralelos, frontend reportes21/21 y build PASS.
REP-09 (2026-10-07): **REP-09 CORRECTED**, defecto del read model. En el
reporte de clientes la moneda es la de sus préstamos (fila por moneda); un
cliente sin préstamos ya no recibe DOP ni importes 0: moneda, saldo y vencido
nulos («—») y fuera de los totales. Sin cambios de clientes, préstamos ni
schema. Focal8/8, PostgreSQL700/700, backend967 PASS/3 FAIL PDF paralelos,
frontend reportes21/21 y build PASS.
REP-07.1 y REP-10 (2026-10-08): **REPORTING TECHNICAL DEFECTS CLOSED**. Un
cobrador sin actividad ya no recibe la moneda de la empresa (moneda e importes
nulos, fuera de totales). Los filtros de fecha de creación de préstamos usan
el día local de `organizations.timezone`, no la zona de la sesión de
PostgreSQL (reproducido con sesión UTC; corregido, incluido cambio de
horario). Solo lectura; sin schema ni cambios financieros. PostgreSQL707/707,
backend967 PASS/3 FAIL PDF paralelos, frontend reportes21/21 y builds PASS.
Audit trail (2026-10-08): **AUDIT TRAIL / TRACEABILITY ASSESSED**. Autoridades
inventariadas (audit_logs vía `audit()` en la misma transacción, historia de
entidad, hechos financieros, decisiones y eventos de seguridad); matriz
transversal sin P0/P1. Corregidos AUD-01/ 02/ 03: cambios de permisos de rol y
roles adicionales de un miembro ahora registran qué se concedió y retiró.
Decisión pendiente: retención de 30 días de la bitácora no contable,
append-only técnico de `audit_logs` y cartera asignada en la bitácora global.
PostgreSQL713/713, frontend1178/1178, backend967 PASS/3 FAIL PDF paralelos.
[Informe](../backend/docs/AUDIT_TRAIL_TRACEABILITY_AUDIT_1_3_16.md).
Endurecimiento de auditoría (2026-10-08, decisiones aprobadas por el usuario):
**AUDIT TRAIL SECURITY HARDENING COMPLETED**. Schema147 (`audit_append_only`),
baseline v147 desde historia canónica. AUD-08.1: bitácora no contable 24 meses
(antes 30 días), consultable en todo ese período; contable/fiscal/castigos 10
años sin cambios. AUD-08.2: el rol runtime ya no puede UPDATE/DELETE/TRUNCATE
`audit_logs`; purga y supresión por anonimización solo por funciones acotadas
del dueño. AUD-08.3: `audit.view` con cartera asignada solo ve eventos de
préstamos/clientes/cobros de su cartera; administrativos y seguridad conservan
su sección. PostgreSQL721/721 en116 archivos, backend967 PASS/3 FAIL PDF
paralelos, frontend1178/1178, upgrade146→147 con rol runtime real, instalación
limpia, matriz, restore y contratos de despliegue PASS.

Empleados (2026-10-04): máscaras de documento e importes compartidas,
vistas tabla/tarjetas/lista con edición según permiso y ficha con estilos
canónicos. En la evidencia de ese corte, las altas usaban `EMP-AAAA-0001`,
consecutivo por empresa/año; el formato vigente se actualiza abajo. Códigos
anteriores se conservan.
Schema y baseline continúan en 145. PostgreSQL cubre altas simultáneas, tenant,
legacy numérico, rollback, bajas, otros años, crecimiento y agotamiento del rango.
E2E empleados/nómina: 13/13 contra API real y PostgreSQL desechable con rol
runtime sin BYPASSRLS; alta, edición, tres vistas, escritorio/móvil, ficha,
historial y salario. La edición ya no exige remuneración en el PATCH; los
campos salariales se rechazan allí y conservan su acción específica. El
formulario refleja fallos de API y permite reintentar.

Ajuste de presentación de identificadores (2026-10-11): las altas nuevas de
empleados pasan a `EMP-00001` (secuencia permanente por empresa); los períodos
nuevos de nómina usan `NOM-AAAAMM-NN`, según el mes de inicio (`NOM-202610-01`).
Los códigos existentes, nóminas históricas, recibos y snapshots quedan intactos;
no hay migración ni cambios en cálculos o contabilización. Los tests existentes
se actualizaron para la nueva numeración; no se ejecutaron en este ajuste.

Schemas 139–140 pasaron backend unit, PostgreSQL real, frontend unit, build
de producción y deployment (fresh install, upgrades 136→137 y 137→140, matriz).
Integración y E2E no se reejecutaron para estos schemas.
Schema 141 pasó backend build y 48 pruebas unitarias dirigidas, 43 pruebas de
PostgreSQL (incluidos gastos/Caja/nómina/conciliación) con rol sin BYPASSRLS,
frontend typecheck/build y 13 pruebas dirigidas,
baseline canónico, instalación limpia, upgrade 140→141 y matriz histórica.
No se reejecutó la suite E2E completa.
Schema 142 (capa fiscal) pasó 12 casos PostgreSQL propios, lógica y contrato
fiscal, suite PostgreSQL completa, frontend completo y build, baseline v142 y
deployment. E2E no se reejecutó. Las 6 fallas de backend unit heredadas de
1.3.5 están resueltas (traducciones de auditoría, `PAYROLL_ALREADY_PAID`,
mínimos de `operational-accounting.schemas`, ruta AlgoBack de cargo; la
repetibilidad de la 141 se resuelve conservando el archivo publicado, exento
solo mientras mantenga su huella), igual que `fresh-install-pgss`,
`upgrade-137-140` y 127–131.
Schema 143 (estados financieros) pasó 13 casos PostgreSQL propios (ecuación,
comparativos, períodos, contracuentas, saldos cero, reversos, multisucursal,
filtros, drill-down, redondeo, flujo, patrimonio, exportación), lógica y
contrato, suite PostgreSQL completa, frontend completo y build, baseline v143 y
deployment.
Schema 144 (cierre anual, adopción, conciliación, auditoría y retención) pasó
20 casos PostgreSQL propios (cierre por sucursal, ejercicio cerrado, reapertura
excepcional, reversión, soportes, adopción por apertura con doble firma y
detección de cambios, hechos sustituidos en el cierre de período, anulación
bloqueada, reconstrucción por lotes, tablero, salud, retención), lógica y
contrato, suite PostgreSQL completa, frontend completo y build, baseline v144,
upgrade 143→144 y matriz. E2E no se reejecutó.
Schema 145 (plan interno AlgoBack) pasó 9 casos PostgreSQL con privilegios
runtime reales y RLS, 24 casos existentes de catálogo/lifecycle con rol sin
BYPASSRLS, backend completo, specs de suscripciones y build frontend, baseline canónico v145, instalación
limpia, upgrade 144→145 repetible y matriz histórica. Las respuestas AlgoBack
son fixtures: falta creación/asignación real y E2E contra ese servidor.
Detalle de alcance y controles externos pendientes:
[algoback-internal-plan-design.md](../backend/docs/integrations/algoback-internal-plan-design.md).
La centralización de entitlements no cambia schema: publica el contrato aditivo
`subscription.entitlements`, un resolver backend y un store UX. Pasó backend
completo y frontend completo/build, más 16 casos PostgreSQL runtime y 44 de
regresión (RLS, HTTP directo, estados, cupos, originación/concurrencia y DEV).
No se reejecutó E2E real con AlgoBack. Modelo y deuda de compatibilidad:
[effective-entitlements.md](../backend/docs/integrations/effective-entitlements.md).
Billing pasó validación exclusivamente local con Angular/Express/DPoP reales,
PostgreSQL efímero y simulador contractual AlgoBack/3DS: 31 casos navegador,
12 de la matriz PostgreSQL, 16 runtime de interno/entitlements y 46 de regresión.
Se corrigieron pérdida de trial por precheck rechazado, mensajes sensibles,
aptitud inconsistente, tarjeta recurrente desactualizada y bloqueo de reactivación
tras cancelación confirmada. Render Nginx/CSP verificado; no se contactó AlgoBack
ni se cobró realmente. TOCTOU, browserInfo/issuer y validación externa siguen
pendientes. Matriz A–V, prioridades y deuda UX/DTO:
[billing-e2e-matrix.md](../backend/docs/integrations/billing-e2e-matrix.md).
El cierre operacional del 2026-10-03 no modifica billing ni SQL. Pasó la suite
PostgreSQL completa, backend/frontend, build/typechecks, restore oficial aislado
con runtime/RLS/ownership y Nginx real con ambos layouts. El seguimiento de los
cuatro P1 verificó el paquete existente 1.3.12 del commit `3d9e2a76f7f7`, schema
145 (4146 = 4056 runtime + 86 deployment + 4 otros), y lo instaló en una VM
Debian 13.7 arm64 desde ISO oficial firmada. Pasaron instalación, reboot,
segunda instalación idempotente, servicios y headers HTTPS reales. El gate
incluido falló dos probes ClamAV por permisos del directorio temporal; el gate
actual separa fixtures privados y usa streaming, como el backend. Probado contra
los servicios reales en una copia aislada: 68 PASS antes/después del rerun; el
paquete original no fue alterado y aún contiene el gate anterior. La corrección
necesita release commit autorizado, paquete nuevo y su E2E. Falta dump operativo
reciente con checksum: los backups de la VM vacía no certifican ese restore.
Producción no fue modificada. Informes y dependencias exactas:
[p1-operational-closure-2026-10-03.md](../deployment/reports/p1-operational-closure-2026-10-03.md)
y [auditoría inicial](../deployment/reports/production-operational-closure.md).
La migración 141 conserva exactamente su contenido publicado. No se modifica
una migración ya distribuida para resolver cambios posteriores; esos cambios
requieren una migración nueva. El árbol local debe preservar su checksum para
que el instalador no la rechace en bases que ya la registraron.
Pendiente operativo: se reportó checksum `ca727bcd…` en la base local para la
141, mientras el archivo de la versión rastreada es `88235c75…`. El SQL
original que produjo el primero no aparece en Git ni en los paquetes locales;
no se debe conciliar el checksum ni ejecutar la migración 141 en esa base
hasta recuperar ese archivo original.
Las pruebas de upgrade 140→141 y 141→142 parten de commits fijos (no de tags,
que pueden moverse), validan el baseline contra su huella versionada y no
dependen del directorio de ejecución.
El flujo de despliegue reconoce v1 original por firma estructural antes de
crear el ledger; bases sin ledger que no coinciden se rechazan. El upgrade
v1/v2 a v140 se comprobó en PostgreSQL temporal con rol migrador. Datos
particulares de producción siguen sujetos a preflight y backup previo.

Expediente del cliente1.3.16 (2026-10-06): auditado existing-first y corregidos
P1 de búsqueda/conteo, scope por préstamo en directorio/timeline, preview de
pasaporte con país, metadata de duplicados restringidos, ficha sin loans.view,
parámetros/scope de exportación CLIENTS y acceso auxiliar a clientes archivados
(aprobación/documentos/timeline/CSV). Regla de archivo reutilizada desde la ficha;
sin SQL nuevo ni semántica financiera modificada. Focalizado PostgreSQL22/22,
frontend7/7; PostgreSQL completo558/558 (0 FAIL/ 0 SKIP), backend963 y
frontend1176 PASS; typechecks/builds/migration integrity PASS.667 archivos
financieros/core tests comparados con entrada:0 cambios. Capacidades ausentes
que requieren contrato: cliente jurídico, ingresos propios, empleo detallado y
referencias estructuradas; no se duplicó ningún módulo. P2/privacy y límites
probados: [matriz canónica](../backend/docs/CUSTOMER_CREDIT_FILE_AUDIT_1_3_16.md).

## Decisiones funcionales vigentes

- Frecuencias soportadas: `WEEKLY`, `BIWEEKLY`, `MONTHLY`.
- `MONTHLY` parte de fecha ya ajustada al último día válido: `2026-01-31`,
  `2026-02-28`, `2026-03-28`.
- Waterfall de pago: mora, interés, cargos, capital.
- Función operativa efectiva: exactamente una por usuario:
  `GENERAL`, `CASHIER`, `CASH_OFFICER`, `BUSINESS_OFFICER`.
- Maker-checker y segregación de funciones son invariantes.
- Frontend no es fuente financiera ni contable.

## Últimos cambios estructurales relevantes

- Schema 132: función operativa, vigencia excluyente e identidad permanente de
  Cajero por tenant.
- Schema 134: segregación Cajero/Oficial de caja reforzada en PostgreSQL.
- Schemas 135–136: RLS/index hygiene y bloqueo compartido de período contable.
- Schema 137: precio anual AlgoBack admite el equivalente mensual redondeado
  (`anual/12` a céntimos) además de `equivalente×12`.
- Schema 138: configuración contable por empresa y plan de cuentas jerárquico
  (perfil `RD_LENDING_SME` 2026.1, 94 cuentas; `CUSTOM` y `RD_SB_SUPERVISED`
  previstos en el modelo, sin plantilla).
- Schema 139: diario general sobre el mayor existente: períodos por ejercicio
  con cierre blando, asientos numerados POSTED/REVERSED inmutables, asientos
  manuales y de apertura como borrador con maker-checker, Libro Diario, Mayor
  y Balance de Comprobación con drill-down; permiso `accounting.period.manage`.
- Schema 140: la cartera alimenta el mayor por posiciones (devengo de interés
  y mora, cargos por tratamiento, amortización por interés efectivo,
  provisión, castigo con maker-checker, recuperación), roles contables
  semánticos, plantilla `RD_LENDING_SME` 2026.2 (97 cuentas), política
  contable versionada por empresa y conciliación cartera vs mayor.
- Schema 141: gastos y cuentas por pagar, pagos bancarios de gastos y nómina,
  mapeo de bancos a cuentas reales, dimensiones operativas y conciliación
  bancaria sobre el mayor. Caja integra gasto autorizado y traslado a banco
  sin reconocer ingreso o gasto por la transferencia.
- Schema 142: capa fiscal dominicana sobre el mayor (perfil tributario, códigos
  y tratamientos versionados, secuencias y comprobantes NCF/e-CF E31–E47 sin
  transmisión, formatos 606/607/608/609 con huella y presentación registrada,
  IR-2 con mapeo A1/B1 o A2/B2 y ajustes fiscales, conciliaciones fiscal ↔
  contable). No escribe en el mayor ni presenta a la DGII.
- Schema 143: estados financieros desde el diario asentado (situación,
  resultados, patrimonio, flujo directo, comprobación, diario, mayor y auxiliar
  de cartera) con comparativos, acumulado, dimensiones y drill-down hasta la
  operación original; presentación por mapeos de línea y reglas de flujo
  configurables por empresa; exportación PDF/XLSX.
- Schema 144: cierre anual por sucursal con traslado a resultados acumulados y
  ejercicio cerrado a hechos y asientos; reapertura de período con permiso
  excepcional; adopción de la contabilidad por saldos de apertura o
  reconstrucción histórica con integridad comprobada y doble firma; tablero de
  conciliación y salud contable; soportes de asiento; conservación mínima de 10
  años protegida en la base.
- La liquidación automática de nómina con adelantos queda bloqueada hasta
  disponer de un desembolso contable de adelantos y su compensación.
- Schema 145: referencia técnica oculta `INTERNAL_FULL` / `internal_full`,
  precio cero, seis módulos y cinco límites ilimitados; exige suscripción
  confirmada AlgoBack, impide alta local/tiendas y excluye controles comerciales.
  El catálogo y el entitlement usan las rutas existentes; un endpoint interno
  firmado vincula una suscripción ya asignada remotamente, con motivo y auditoría.
- Baseline v148 se genera desde historia canónica, no desde DB de trabajo, y
  conserva las plantillas del plan de cuentas.
- Layout canónico único: `backend/`, `frontend/`, `database/`, `deployment/` en
  raíz del repositorio; layout `outputs/` retirado sin compatibilidad.
- Distribución por paquete único (`package-release.sh`): compilado y probado en
  el equipo del desarrollador, identificado por contenido (`RELEASE.json`,
  `SHA256SUMS`); firma opcional para organizaciones con gestión de claves. El
  servidor no compila; `install.sh`,
  `update.sh` y `rollback.sh` operan sobre `/opt/<slug>/releases/<id>` con
  `current`/`previous`. Retirados `deploy.sh`, `build-release.sh`,
  `build-source-package.sh`, staging y usuario de build.

## Dependencias externas para pago web en producción

- Los orígenes de API S2S y de pago del navegador son
  `https://api-dgii.algoback.com`; no deben apuntar al frontend
  `https://credito.algoback.com`, que puede devolver el fallback SPA para
  `/pago-externo/*`. Deployment persiste ambos valores en el entorno backend y
  permite explícitamente esos orígenes en la CSP de AlgoCrédito.
- AlgoBack sirve `/pagos-3ds/challenge/*`; su propio documento debe permitir
  `https://authentication.cardinalcommerce.com` en `frame-src`. Este
  repositorio no administra la configuración de `api-dgii.algoback.com`, por
  lo que esa directiva es una dependencia externa.
- Confirmar el origen HTTPS de la web de AlgoCrédito (`WEB_URL`), autorizarlo
  en CORS de AlgoBack y completar prueba end to end con aprobación para
  cualquier cobro real.

## Pendientes conocidos no bloqueantes

- Registro público sin RNC ni cédula sigue sujeto al contrato de identidad
  `PERSON/CEDULA` o `COMPANY/RNC`; requiere decisión de producto y nueva
  migración si se desea abrirlo a extranjeros.

- Adopción por apertura: comisiones diferidas y provisión no se abren (la
  primera corrida de provisión asienta la provisión completa); lo capitalizado
  por realizar no se abre; no admite hechos posteriores al corte; una operación
  anterior al corte ya no se anula. La depuración de registros vencidos no está
  automatizada y la base legal de conservación debe validarla un asesor.

- `GET /reports` devuelve catálogo grande de clientes (~20k / 1.6 MB).
- Banco de mora sin paginación.
- Búsqueda global usa `ILIKE`.
- Rate limiter por proceso.
- `CURRENT_DATE` en vigencias de asignaciones.

No abordarlos salvo petición explícita o umbral documentado superado.


## Cierre funcional P0-1 — core de préstamos (2026-10-04)

**READY FOR P0-2** para el alcance local ejecutado; producto 1.3.12,
schema/baseline 145 sin cambios. Se conserva el core existente. Corregidos
redondeo flat, cierre con mora, conservación de método/cargos, workout stale,
reversos dependientes/orden de aplicación, alcance de cartera, estado DEFAULTED,
lectura de amortización y mora/condonación de préstamos cerrados.

Resultados actuales del cierre: backend 952 PASS (154 skips explicados),
PostgreSQL completo 429/429 sin skips, frontend 1106/1106, typechecks y builds
PASS. Verificador de arquitectura frontend FAIL heredado por explicit-any en
reportes contables; P2 separado, tests/build ejecutados independientemente.
No se reejecutó E2E navegador completo ni se validó producción.

Los 52 archivos dirty de entrada se verificaron íntegros antes de añadir
este cierre documental; los cinco docs globales reciben contenido aditivo.
Sin commit/push/tag/deploy. Los bloqueos operacionales y externos vigentes
no quedan cerrados por esta validación funcional. Matriz, contratos, archivos
y riesgos: [P0-1](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## Cierre funcional P0-2 — Cobros / Caja (2026-10-04)

**READY FOR P0-3** dentro del alcance local probado. Producto 1.3.12 y
schema/baseline 145 permanecen. Sin nuevas tablas, motores, endpoints ni
migraciones. Se conserva íntegro el core endurecido P0-1.

Corregidos: método desactivado omitido de cuadre, reverso manual y de cobro con unidades
insuficientes, replay monetario distinto, retry de submit, auditoría de
apertura duplicada, alcance del detalle de transferencia, reportes de
anulaciones/diferencias y elegibilidad CASH contradictoria.

Backend 952 PASS; PostgreSQL completo 447/447 PASS, cero skips; frontend
1106/1106; focalizadas 149/149 y 131/131; P0-1 dirigido 21/21; typechecks y
builds PASS. Los 155 skips del runner unitario backend se explican en
TESTING (154 PG ejecutados aparte y uno Dart sin proyecto).

El contenido de los 76 archivos de entrada se preserva. Los cinco documentos
globales solo reciben adiciones; una guarda física se añade a payment-void
tras reproducir un reverso con billetes gastados. El fuente original P0-1
permanece íntegro, comprobado al excluir esa adición; los otros 70 archivos
son idénticos por SHA-256.
Sin commit/push/tag/deploy. Pendientes operacionales anteriores, E2E externo
y P2 P0-1 no se cierran por esta validación. Reporte universal de otros
movimientos y comprobante PDF no préstamo siguen parciales; no se añadieron
features para completarlos. Inventario, evidencia y límite contable:
[P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## Cierre funcional P0-3 — core contable (2026-10-04)

**READY FOR P0-4** dentro del alcance local ejecutado. Producto 1.3.12 y
schema/baseline 145 permanecen; ninguna migración, tabla, motor o endpoint
nuevo. Se reutilizó el mayor y se preservaron todos los productores P0-1/P0-2.

Corregidos: mezcla de DOP/USD en Mayor y Diario (incluyendo apertura, saldo
corrido y paginación), total ambiguo de exportación multimoneda y replay de
asiento manual con contenido diferente. También se corrigió la carrera
entre apertura y movimientos del Mayor mediante una única consulta. Consultas legacy aceptan moneda
opcional resuelta en backend; frontend conserva/rotula la moneda efectiva.

Accounting focalizado 200/200; P0-1 21/21; P0-2 149/149; backend 953 PASS;
PostgreSQL completo 462/462 en 97 archivos, cero skips; frontend 1108/1108.
HTTP Accounting: 52 acciones críticas bloqueadas. Roles contables runtime/
migrator/backup reales, restore sintético oficial, upgrade144→145, deployment,
typechecks y builds PASS. Skips unitarios: 155 raíces PG ejecutadas aparte
y una revisión Dart sin proyecto. ShellCheck y E2E externos no ejecutados.

Los 89 archivos de entrada se preservan: cinco documentos globales solo
reciben adiciones; otros 84 conservan SHA-256. No se tocó fuente financiero
protegido, HEAD ni schema. Sin commit/push/tag/deploy. Certificación
operacional de producción y dependencias externas siguen abiertas según su
evidencia previa, sin reauditoría ni PASS inferido. Informe y límites:
[P0-3](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

## Cierre transversal P0-4 — 2026-10-04

**BLOCKED** por un P1 reproducido: Caja permite cobro CASH100 y cierre
operativo nominal100 del propietario sin cajero asignado, pero inventario
físico0/control100 impide cierre contable con
`ACCOUNTING_PERIOD_CLOSE_BLOCKED` / `CASH_RECONCILIATION_MISMATCH`. No se
relajó esa guarda ni se presentó el nominal como evidencia de billetes.

Corregidos un P0 (abono PRINCIPAL parcial sin allocations persistidas) y un
P1 (gaveta de cajero asignado con conteo0 no podía cerrar). Cambios mínimos
en registro de pagos, su lectura histórica y submit Caja; se reutiliza el
modelo existente.
Producto1.3.12/schema145 permanecen, sin migración ni frontend nuevo.

P0-1 21/21, P0-2 149/149, P0-3 200/200 PASS. Backend953 PASS con157 skips
explicados (156 raíces PG habilitadas aparte +1 Dart ausente); frontend1108
PASS; typechecks/builds/migration integrity/diff check PASS. PostgreSQL
completo489 tests/98 archivos:487 PASS,2 FAIL,0 SKIP. Ambos FAIL corresponden
al único escenario P1 y a su contenedor. Financial E2E25 PASS/2 FAIL,0 SKIP.
No afirmar FINANCIAL CORE READY ni certificación productiva.

Entrada104 archivos dirty preservada; tres fuentes modificadas localmente,
cinco documentos globales solo reciben adiciones; resto byte idéntico.
HEAD permanece, sin commit/push/tag/deploy. Historia productiva no auditada
ni backfilleada. Evidencia, matriz A–Z, pendientes y riesgo eventual:
[P0-4 canónico](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md).

## Cierre F04-03 — P0-4.1 — 2026-10-04

**FINANCIAL CORE READY** en alcance local probado; **no significa READY FOR
PRODUCTION**. Reemplaza el BLOCKED financiero del corte P0-4 anterior.
F04-03 CORREGIDO; P0/P1 financieros demostrados abiertos0/ 0.

Owner opera su gaveta existente con responsible como custodio inmutable.
Recibido/cambio real obligatorio para CASH de toda sesión; sin desglose
422 antes del payment. Movimientos/desembolsos/conteos aplican el mismo
contrato y void compensa billetes originales disponibles también después
de cierre, conservando snapshot. Accounting y su reconciliación estricta,
historia inconsistente, TRANSFER/BANK y core P0 previos se preservan.
ADR-015 sustituye únicamente la excepción nominal de ADR-002 punto5.
Frontend reutiliza catálogo/cuadrícula de denominaciones en FULL/QUICK.

P0-1 21/21, P0-2 149/149, P0-3 200/200, Financial E2E31/31 PASS.
PostgreSQL493/493 en98 archivos,0 FAIL/ 0 SKIP. Backend953 PASS/157 SKIP
justificados (156 raíces PG ejecutadas aparte +1 Dart sin proyecto);
frontend1109/1109. Authorization Loans12/Cash18/Accounting52, typechecks,
builds producción, migration integrity y git diff --check PASS.
Arquitectura frontend adicional FAIL heredado explicit-any en reporting
models (fuente idéntica a HEAD); permanece P2, no se afirma verify PASS.

Producto1.3.12/schema145/HEAD intactos; sin migración ni cambios Accounting,
workouts o infraestructura.106 archivos de entrada preservados; cambios
localizados y documentación en auditoría canónica, resto SHA-256 idéntico.
Historia productiva no auditada ni auto-regularizada. Certificación
operacional/artefacto limpio/backup real/VM/ClamAV y E2E externos continúan
pendientes con su evidencia previa. Sin commit/push/tag/deploy.
[Contrato, cambios y resultados vigentes](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md#v-cierre-f04-03--p0-41).

## Protección documental del Financial Core — 2026-10-04

**FINANCIAL CORE PROTECTED**, por solicitud explícita del usuario. Se conserva
el corte financiero certificado P0-4.1 y su evidencia; no se modificó código
financiero, pruebas, SQL ni auditorías P0. Producto1.3.12/schema145 permanecen.
No se crearon guard scripts, hashes obligatorios ni bloqueos CI/release.

Inventario de archivos/dominios y política canónica enlazados en Línea estable.
Core y pruebas son NO TOCAR ante prompts genéricos; un cambio necesita
autorización humana específica, reproducción, cambio mínimo, regresiones
P0-1/P0-2/P0-3/P0-4 y PostgreSQL completo, documentación y recertificación.
Los resultados de la sección P0-4.1 son evidencia previa, no suites reejecutadas
por esta tarea documental. Validación de esta tarea: coherencia del inventario,
paths/enlaces, preservación de fuentes y `git diff --check`.
Release commit aún no creado; pendientes operacionales y P2 previos continúan.
Sin commit/push/tag/deploy; esta política no certifica producción.

## Passkeys WebAuthn — implementación completada — 2026-10-05

**PASSKEY AUTHENTICATION READY** en alcance local probado. Schema146 autorizado
exclusivamente para autenticación: credenciales globales por users, challenges
de un uso ligados a DPoP y provenance fuerte persistida en sesiones existentes.
Primera passkey requiere password+TOTP reciente; login passkey+UV no pide otro
factor. Selección inicial multiempresa conserva prueba verificada. Máximo4
bajo lock, reauth para gestión y revocación con invalidación global de sesiones.

Evidencia:3 unit criptográficos,25 casos PostgreSQL/HTTP reales; Chrome154 en
macOS27 con autenticador virtual CTAP2.1 discoverable/UV: enrolamiento,
passwordless, renombre, refresh y revocación PASS. PostgreSQL tuvo518/518 PASS;
última ejecución517 PASS/1 FAIL/ 0 SKIP por test semanal de mora dependiente de
hora UTC ya documentado (expected1010n vs actual1162n, sin cambio financiero).
Backend956 PASS/158 skips justificados, frontend1118/1118, typechecks/builds,
upgrade145→146 repetido, runtime grants, baseline y migration matrix PASS.

Financial Core **PROTECTED, semántica NO MODIFICADA**: P0-1 21/21, P0-2 149/149,
P0-3 200/200 y P0-4 31/31 PASS; estructuras preexistentes preservadas
salvo extensión de auth_sessions. Migrations históricas
intactas; baseline146 generado de historia canónica. Producto1.3.13 permanece.
No se repitió la auditoría inicial ni se sustituyó el sistema de sesiones/RBAC.

Pendientes: fragilidad temporal de esa prueba financiera (no se relaja ni
modifica sin autorización específica), dispositivos físicos y otros navegadores,
smoke del RP/origin en producción, Conditional UI opcional y deudas de seguridad preexistentes.
Gate architecture/audit frontend no se presentan como PASS; detalles y límites
están en el [informe canónico Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).
No significa READY FOR PRODUCTION; bloqueadores operacionales previos continúan.
Sin commit/push/tag/deploy.

UX de gestión de passkeys (2026-10-05): progressive disclosure en Mi perfil;
confirmación de identidad reutilizable solo al ejecutar una acción; el
interceptor ya no cierra la sesión por contraseña/TOTP/passkey rechazados al
confirmar identidad. Sin cambios backend, schema ni Financial Core. Frontend
1142/1142, backend956 PASS/158 skips justificados, PostgreSQL518/518 PASS
(0 FAIL/ 0 SKIP), E2E navegador passkeys PASS con inspección visual de estados.
[Detalle](../backend/docs/PASSKEYS_WEBAUTHN.md#j1-experiencia-de-gestión-2026-10-05).

## Audit16.2 — performance PR16-09 (2026-10-10)

Se optimizó únicamente la lectura del resumen/facetas del registro de auditoría:
7 consultas por solicitud pasan a4, con p50/p95/p99 local reducidos
aproximadamente48.5%/47.7%/43.1% en el dataset grande. No se modificaron
semántica financiera, datos, índices ni migraciones. Mora, Aging y Reporting
requieren autorización específica antes de tocar sus consultas protegidas.
Estado PR16-09: **PARTIALLY RESOLVED**; medición y límites están en
[Production Readiness Audit, sección W](../backend/docs/PRODUCTION_READINESS_AUDIT.md#w-audit162--performance--query-optimization-pr16-09).
Las suites/build/typechecks ejecutados se registran en `docs/TESTING.md`;
el chequeo de arquitectura de `verify:full` continúa fallando por un
`explicit-any` concurrente en Financial Reporting. Esto no significa READY FOR
PRODUCTION. Sin commit/push/tag/deploy.

## Audit16.2.1 — PR16-09, lectura financiera (2026-10-11)

Se optimizó el query por lotes de mora: pagos confirmados, mora pagada,
condonaciones y calendario se agrupan por cuota sin alterar fórmulas. SQL viejo
y nuevo dieron filas idénticas en datasets sintéticos small/medium/large; la
medición grande comparable mejoró p50/p95/p99 de 1851/2172/2296 ms a
1474/1567/1828 ms. PostgreSQL completo **947/947 PASS**, backend **983 PASS**,
frontend **1224/1224 PASS**, builds y typechecks PASS. RLS/runtime no propietario
se conservaron.

Aging y Financial Reporting quedaron sin cambios retenidos: los experimentos
de Aging no mostraron mejora uniforme y uno produjo un plan regresivo; Reporting
no mostró una optimización segura medible. Concurrencia queda inconclusa para
atribuir el p99 a Audit Trail; temporales y variabilidad están documentados.
**PR16-09 PARTIALLY RESOLVED**, Financial Core PROTECTED; no implica READY FOR
PRODUCTION. Frontend architecture check mantiene el `explicit-any` concurrente.
Detalles en [Audit16.2.1](../backend/docs/PRODUCTION_READINESS_AUDIT.md#x-audit-1621--financial-read-only-performance-pr16-09).


## Contrato de conexión Admin —2026-11-03

El checkout hermano Admin incorpora configuración para una instalación activa,
con cambio cifrado/auditado y activación controlada. En este checkout solo se
extiende `deployment/scripts/lib/admin-integration-privileges.sql` con SELECT de
las columnas singleton/installation_id de platform_installation_identity, para
verificar el destino del puente. Sin nuevo acceso financiero ni cambios en SQL
certificado185/Admin004. Con autorización expresa del propietario se aplicó el
GRANT exclusivamente en la Mac y se respaldaron los permisos. Una autorización
adicional permitió inicializar el identificador de instalación ausente mediante
la función oficial161; no se sustituyó una identidad existente. Admin reiniciado
y sano200; público sin reinicio. No se tocaron .env, producción ni trabajos paralelos. PostgreSQL/HTTP real desechable22/22 y navegadores20/20 en
Admin; contrato y evidencia en el proyecto hermano:
`../algocredito-admin/docs/ADMIN_CONNECTION_SETTINGS.md` y `docs/TESTING.md` de Admin.
