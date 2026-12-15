# Testing — validación proporcional

## Caja · certificación integral de cierre guiado

El [expediente de certificación](../backend/docs/cash/CASH_INTEGRAL_CERTIFICATION_2026-12-13.md)
contiene resultados focales, el procedimiento reproducible en PostgreSQL
desechable, P0/Financial E2E, Karma y perfiles Chromium/WebKit, además
de los casos de integración y navegador que requieren cobertura nueva.
El dictamen vigente se mantiene en [PROJECT_STATE](PROJECT_STATE.md).
La integración 237 se registra en §8; incorpora el escenario de dos cajeros
y las nuevas guardas de elegibilidad. Los comandos se mantienen, pero
requieren PostgreSQL y navegadores utilizables.

El cierre del candidato 238 está en §11. El runner completo se ejecutó
en PostgreSQL 17 desechable con UTF-8 y los perfiles de runtime, intereses,
reportes, membresías y SoD activos. Registró 1903/1903, cero fallos,
omisiones y cancelaciones. La restauración limpia se probó por separado.

## Membresías de roles · esquema 237

`bash deployment/tests/permission-audit-local.test.sh` restaura 234 en
PostgreSQL desechable, siembra una asignación incompleta y otra con un vínculo
de propiedad obsoleto, ejecuta dos veces 235–237 y prueba la API con un rol
sin BYPASSRLS. `PERMISSION_AUDIT_USE_DOCKER=1` permite correr el mismo ensayo
con PostgreSQL 17 en un contenedor local. La evidencia de WebApp, Mobile y
Admin004 se registra en [el cierre de la intervención](ROLE_MEMBERSHIP_237.md).


## Integración final de los reportes · Candidato 230

En el checkout principal aprobaron 94 pruebas focalizadas, los tipos y los
chequeos de frontend. La copia de revisión de Admin004 pasó seis pruebas
estáticas o de contrato y sus tipos. Los 39 archivos de la cadena coinciden
con el candidato. Las pruebas transaccionales, navegadores y certificación
siguen aplazadas. [Expediente](REPORTS_R4_INTEGRATION_230.md).

## Candidato 230 · Cierre de metas y mapeos

Aprobaron 94 pruebas focalizadas de backend con cero fallos y cero omisiones.
También aprobaron tipos, contratos y plantillas de frontend. Admin004 aprobó
la prueba de rango y cinco pruebas estáticas de preflight.
No se ejecutaron las suites conocidas de PostgreSQL ni navegador. Quedan
aplazadas la ejecución de 230, las carreras reales de revisión y el ensayo
vivo con Admin004. La validación focal no equivale a certificación integral.

## Validación focal del candidato 229

Aprobaron 90 pruebas focalizadas de backend, con cero fallos y cero
omisiones en esas suites. Cubren reglas de entrada, composición de consultas,
permisos, programación y PDF, XLSX y CSV con resultados sintéticos. Los tipos
de backend y frontend, el chequeo de arquitectura y las plantillas se
validan sin generar builds. Admin004 valida el rango 184–229 con una prueba de contrato y cinco
pruebas de preflight estático. PostgreSQL y navegadores quedan sin ejecutar en este
cierre. La ejecución del SQL 229 y las carreras de aprobación siguen sin
evidencia transaccional.

## Candidato 228 · Verificación focal de reportes

76 pruebas aprobadas, cero fallos y cero omisiones. Incluyen apertura de
adopción, ROA/ROE, clasificación por tramos aprobados, guardas de las consultas,
historia de sucursales, concentración, atribución, captura conjunta y
renderizado de reportes. Pasaron tipos de backend y frontend, compilación
de plantillas sin emitir y sintaxis de los arneses modificados. Angular
conserva ocho advertencias fuera de los componentes modificados.

Admin004 aprobó cinco comprobaciones de preflight y una de contrato de rango.
Se verificaron 884 huellas históricas y el contenido del candidato 227.
La validación de 228 es focal y estática, con fixtures sintéticos. El SQL
de la migración y el flujo de escritura permanecen sin ejecutar en PostgreSQL.

## R4 · Cierre funcional de reportes

65 pruebas focalizadas aprobadas, cero fallos y cero omisiones. Se cubrieron
el catálogo, renderizado, permisos y programación, cortes por fecha, alta
de clientes, distribución de saldos, conciliación de auxiliares y contrato
de las consultas. Tipos de backend y de aplicación frontend aprobados.
Angular compiló las plantillas sin emitir y registró ocho advertencias en
pantallas ajenas al cambio. La revisión verificó las huellas de los tres
SQL de 227 y del registro de alcance financiero.

## R4.1-B · Regresiones de remediación

64 PASS, 0 FAIL y 0 SKIP en la ejecución focal de reportes, exportaciones,
programación, política de migraciones y referencias SQL. La regresión de
límite histórico confirmó antes de la corrección que el inicio efectivo
quedaba después del corte. Con la corrección se verificaron la fila y el
importe sintéticos en PDF, XLSX y CSV, y el rechazo de rango efectivo
invertido. La consulta usó un fixture de lectura. Tipos de backend sin emitir,
sintaxis del sondeo de entorno y `git diff --check` aprobados.

El informe de macOS identificó el punto del aborto de WebKit. La solicitud
de acceso puntual a Docker Desktop fue rechazada por la política de la
sesión. PostgreSQL completo, los nueve resultados del control 220, E2E,
volumen y recertificación siguen pendientes. El inventario existente
clasifica individualmente las 282 omisiones del backend.
[Evidencia y comando de reanudación](R41B_CERTIFICATION.md#remediación-del-2-de-diciembre-de-2026).

## R4.1-B · Resultados de certificación

| Suite | Resultado de esta revisión |
| --- | --- |
| Focal backend | 69 PASS, 0 FAIL, 1 SKIP PostgreSQL 224 |
| Regresiones HTTP | 89 PASS, 0 FAIL, 0 SKIP. P0 de Contabilidad y Préstamos con fixtures HTTP |
| Cotejo de los 64 | 62 pruebas PASS y cierre del archivo M2M confirmado. Caso 53: socket Unix `EPERM` |
| Tipos y análisis estático | Backend, Admin y frontend PASS. Plantillas compiladas sin emitir, con ocho advertencias |
| Admin004 | Cinco pruebas de preflight y una de contrato 184–227 PASS. PostgreSQL real pendiente |
| Archivos SQL y baseline de partida | Inventario 217–227 y 884 huellas históricas PASS. Digest e índice del baseline limpio 217 verificados |
| PostgreSQL, control 220, verify 135, baseline 227, restore y par Admin | No ejecutados. Bootstrap PostgreSQL bloqueado en `shmget: ENOSPC` |
| P0 sobre PostgreSQL y Financial E2E | No ejecutados |
| Karma, Chromium y WebKit | No ejecutados. Arranque de Playwright bloqueado en ambos motores |
| Volumen y reconciliación poblada de 150 formatos | No ejecutados |

[Controles, perfiles reproducibles y compuertas](R41B_CERTIFICATION.md).
[Detalle de los 282 SKIP de la corrida ampliada previa](R41B_BACKEND_SKIPS.md).

## R4.2-A.3 · Liquidación bancaria simulada

| Verificación | Resultado |
| --- | --- |
| Backend focal | 71 aprobadas, 0 fallidas y 2 raíces PostgreSQL omitidas. Incluye contrato del simulador, aplicación repetida sin contabilizar, reserva y reporte 27, rutas, errores, catálogo y guardas de migración. |
| Backend ampliado | 1,285 aprobadas, 1 fallida y 282 omitidas. El único fallo fue `listen EPERM` en el socket Unix del transporte de evidencias. El analizador SQL de Caja pasó con un caso de regresión que acepta CTE con columnas y conserva la detección de relaciones ausentes. |
| Frontend y Admin004 | Tipos de aplicación y pruebas, arquitectura y compilación de plantillas sin emitir. Cinco pruebas de preflight y una de rango 184–227 en Admin, además de tipos y sintaxis. La separación efectiva en PostgreSQL queda pendiente. |
| Historia de migraciones | Coinciden las huellas de 884 archivos históricos y los candidatos 221–226 comprobados. `git diff --check` y política estática del candidato sin hallazgos. |
| PostgreSQL desechable | `initdb` falló en el arranque de bootstrap con `shmget: ENOSPC`. No se aplicó 227. No se contabilizan como aprobadas las pruebas con base de datos ni se registra recertificación. |
| Ciclo integrado pendiente | Caso sintético preparado en el arnés de Ahorros con reserva, resultado incierto, confirmación tardía, duplicación de orden y de evidencia, prohibición de cancelar una orden incierta y devolución. Falta ejecutarlo y cotejar extractos 221 y reporte 27 poblados. También quedan pendientes rechazo definitivo en un ciclo independiente, recuperación después de un fallo intermedio, P0, Financial E2E y E2E de navegador. |

El escenario del candidato usa
`RUN_POSTGRES_TESTS=1 APP_TEST_DISPOSABLE_DATABASE=1 EXTERNAL_INTEREST_227_TEST=1`
con `postgres-customer-accounts-savings-interest.test.ts`, sobre 227 instalado
en una base desechable. Las evidencias del simulador de prueba son locales.

## R4.2-A.2.1 · Liquidación en efectivo

| Verificación | Resultado |
| --- | --- |
| Backend focal y validación de tipos | 98 aprobadas, 0 fallidas, 4 raíces PostgreSQL omitidas. Las pruebas sintéticas incluyen ausencia de esquema, autorización institucional, tasas inválidas, importes suministrados por el usuario y conciliación del reporte 27. |
| Backend ampliado | 1,278 aprobadas, 2 fallidas y 282 omitidas. Falló el transporte de evidencias por `listen EPERM` en socket Unix. El analizador estático SQL de Caja no reconoce el CTE existente `control_roles(custody, role_code)`; ese lector y su prueba quedaron fuera del cambio. Los contratos de rutas, traducciones de auditoría y catálogo de errores de intereses aprobaron después de incorporar 226. |
| Frontend | `npm run verify` y `ngc -p tsconfig.app.json --noEmit` aprobados. El compilador conservó advertencias en plantillas ajenas al cambio. |
| Admin004 | 5 pruebas de preflight y 1 de compatibilidad con 184–226 aprobadas. Tipos y sintaxis de scripts aprobados. La prueba del puente en PostgreSQL sigue pendiente. |
| Integridad de migraciones | Una falla estática detectó dos restricciones nuevas sin guarda aditiva. Se corrigieron en 226 y la prueba pasó. Los fragmentos que extienden guardas canónicas tienen una coincidencia literal por reemplazo. Coinciden las huellas de 884 archivos históricos y de los candidatos anteriores comprobados. |
| PostgreSQL desechable | Bloqueado en el arranque de `initdb`, con `shmget: ENOSPC`. El socket local de Docker denegó acceso. La migración no llegó a ejecutarse. |
| Validación monetaria | El caso PostgreSQL opcional prepara devengos, reglas y efectivo sintéticos. Cubre reserva, exclusión de capitalización, actor SQL no autorizado, falta de denominaciones, rollback de ese intento, reintento concurrente, monto retenido, restitución y saldo de Ahorros. Sigue pendiente de ejecución. |
| E2E, conciliación y certificación | Pendientes el ensayo con base 226, E2E de navegador, casos realistas de períodos cerrados, carreras cruzadas y recuperación, cotejo poblado de los formatos, instalación y restauración, P0 y Financial E2E. Financial Core pendiente de recertificación. |

En la base desechable con el candidato aplicado, ejecutar la suite
`postgres-customer-accounts-savings-interest.test.ts` con
`RUN_POSTGRES_TESTS=1 APP_TEST_DISPOSABLE_DATABASE=1 EXTERNAL_INTEREST_226_TEST=1`.
El escenario se agregó al arnés canónico de Ahorros y no sustituye casos previos.

## R4.2-A.2 · Guarda de reservas y reporte 27

| Verificación | Resultado |
| --- | --- |
| Backend focal | 102 aprobadas, 0 fallidas y 4 PostgreSQL omitidas. Incluye Ahorros, Caja, autorización contable, migraciones y exportaciones. El caso sintético comprueba monto y moneda de la reserva en CSV, Excel y PDF. |
| Frontend | Tipos de aplicación y pruebas, arquitectura y permisos del catálogo con `npm run verify`. Plantillas de aplicación con `ngc -p tsconfig.app.json --noEmit`, con advertencias ajenas al cambio. |
| Admin004 | Cinco casos de preflight y uno de compatibilidad de contrato, incluido principal 225. Sintaxis de scripts y tipos. Separación efectiva con roles de PostgreSQL pendiente. |
| Inmutabilidad | Coinciden las huellas de 884 archivos de base previos a 224 y los tres SQL de 224. `git diff --check` y política estática de la migración 225 sin hallazgos. |
| PostgreSQL desechable | `initdb` falló durante el arranque de bootstrap. `shmget` devolvió `ENOSPC`. El ensayo no llegó a aplicar 225. El nuevo caso SQL de privilegios aparece omitido en la corrida sin base. |
| E2E y Financial Core | Pendientes PostgreSQL focal y completo, P0, Financial E2E, Chromium y WebKit. Faltan concurrencia efectiva contra 173, reintentos, vencimientos, reversos, rollback, arqueo y conciliación poblada con el mayor. El alcance 225 permanece pendiente de recertificación. |

Para el caso focal de privilegios, usar una base desechable con 225 y los
privilegios efectivos del runtime. Ejecutar
`APP_TEST_DISPOSABLE_DATABASE=1 EXTERNAL_INTEREST_225_TEST=1 node --import tsx --test test/postgres-external-interest-reservations.test.ts`
desde `backend`, pasando la conexión desechable por
`APP_TEST_RUNTIME_DATABASE_URL`. La prueba valida el permiso de consulta y
el rechazo de escrituras SQL directas. No sustituye el ensayo de carrera ni
el flujo de liquidación.

## R4.2-A.1 · Fundamentos administrativos

- Backend focal, formatos, regresiones R4.2-B y política de migración:
  45 aprobadas, 0 fallos y 1 omitida condicionada a PostgreSQL 224.
- TypeScript del backend, `npm run verify` del frontend y plantillas Angular
  sin emisión aprobados. Admin004 aprobó cinco casos estáticos de preflight y
  su prueba TypeScript de rango 184–224.
- `initdb` se detuvo al crear memoria compartida (`shmget`, ENOSPC). La
  comprobación PostgreSQL de RLS, segregación y guardas, el puente Admin real
  y el E2E integrado quedan pendientes. El caso PostgreSQL se ejecuta en una
  base desechable provisionada en 224, con el rol de pruebas sin superusuario,
  `EXTERNAL_INTEREST_224_TEST=1`, `APP_TEST_DISPOSABLE_DATABASE=1` y
  `APP_TEST_DATABASE_URL` explícita.
- La base persistente sigue en 217 y la cadena congelada hasta 223 conserva
  su contenido. La certificación integral sigue pendiente.

## R4.2-B · Integración y verificación

- En el consolidado, 57 pruebas focales sin base aprobadas, cero fallos
  y cuatro suites PostgreSQL omitidas en esa ejecución. TypeScript de
  backend y `npm run verify` de frontend aprobados.
- El cambio original de mora trae evidencia de 15 casos PostgreSQL aprobados
  sobre un 217 desechable separado. Incluye ambas direcciones de observación
  única, capital por moneda, permisos, paginación y las tres exportaciones.
- Se prepararon reejecuciones desechables del focal 217 y de la cadena
  candidata 217–223. Ambas se detuvieron en `initdb` por `shmget:
  Operation not permitted`, antes de restaurar o probar datos. Ninguna cuenta
  como aprobada en el consolidado.
- Los tests de lectura nuevos confirman contratos de consulta con datos
  sintéticos. Quedan pendientes PostgreSQL poblado para auxiliares, cohortes,
  metas, captaciones y provisiones, y la conciliación 221. No se certificó
  la cadena ni el Financial Core.
- La verificación final compara los archivos contra el punto de partida
  del worktree y confirma que los esquemas, candidatos, baselines y
  verificadores conservan sus bytes.

## R4.1-A · Pruebas focales

- Backend sin base. 52 aprobadas, 0 fallos y 2 omitidas condicionadas a
  PostgreSQL. Cubre permisos del resumen, cobertura, cortes, contratos de
  consulta, programación, formatos y conservación de los lectores.
- TypeScript backend y `npm run verify` frontend aprobados. Compilación de
  plantillas Angular con `ngc --noEmit` aprobada, con advertencias previas
  en componentes ajenos al cambio. El spec de selección múltiple compila.
- La proyección sintética del corte de auxiliares coincide en pantalla,
  PDF, XLSX y CSV. La ejecución cruzada con libros poblados queda pendiente.
- Admin004. Cinco casos de preflight y un contrato TypeScript aprobados para
  184–223. R4.1-A reutiliza 223 sin alterar SQL, privilegios ni esquema Admin.
- PostgreSQL por sucursal, lotes concurrentes, revocaciones y conciliación
  221 poblada preparados en los arneses existentes. Pendientes junto con E2E
  en Chromium y WebKit y la reconciliación exhaustiva de las 150 combinaciones.
  Se conserva evidencia del bloqueo de memoria compartida y navegador de R4.
- Las pruebas locales usan datos sintéticos y conexión inerte cuando no
  necesitan PostgreSQL. No actualizar 217 desde este corte.

## R4 · Validación coordinada de 217–223

El generador por historial admite `BASELINE_TARGET_VERSION=223` y una ruta
nueva mediante `CLEAN_INSTALL_BACKUP_PATH`; el verificador original 135 sigue
en el recorrido. `R4_POSTGRES_TEST=1` en `postgres-complete.test.sh`, con
`POSTGRES_TEST_BASELINE_DIRECTORY` apuntando al artefacto verificado 217,
aplica preflight, upgrade y verify 218–223 en una base desechable. Con un
baseline 223 recién generado, el mismo perfil ensaya restauración y pruebas.
El arnés ejecuta el caso de programación bajo el rol runtime. Para repetir el
control 220 debe usarse la composición correspondiente a 220, aparte de 223.
Para Admin, usar `ALGOCREDITO_SOURCE_ROOT` con el árbol R4 y el harness de
separación del árbol Admin R4.

El resultado del compilador y de las pruebas sin base no acredita el esquema
consolidado. El entorno actual permite HTTP TCP en loopback y bloquea memoria
compartida, escucha Unix y arranque de Chromium/WebKit. Backend registró
1.260 aprobadas, un fallo de escucha Unix y 280 omitidas. De los 64 casos
previos, se resolvieron 63, incluidos P0 HTTP de Contabilidad y Préstamos.
[Matriz de validación](REPORTS_R4_INSTITUTIONAL_CATALOG.md#validación-de-r4).

## Reportes programados · R3.1-C

- Backend: typecheck y 23/23 pruebas unitarias focales de Reportes y
  exportaciones.
- Frontend: `npm run verify`, compilación de plantillas sin emisión y 13/13
  pruebas en Chromium Headless de la interfaz programada y el visor actual.
- PostgreSQL 17 desechable, restaurado desde el artefacto 217 verificado:
  `deployment/tests/report-schedules-223.test.sh` pasó 5/5 de programación y
  distribución con rol de runtime sin `BYPASSRLS`. Cubre casos de calendario,
  meses cortos y DST, concurrencia, idempotencia, las tres extensiones,
  sucursal y cartera, revocación, expiración, cancelación y avisos privados.
  El script usa `REPORT_SCHEDULE_BASELINE_DIRECTORY` si el respaldo verificado
  vive en el worktree principal. Ejecuta el script real de privilegios de
  Admin cuando el proyecto hermano está presente y verifica que ambos roles
  administrativos carezcan de acceso a programación, entregas y archivos.
- Regresiones PostgreSQL: catálogo paginado 1/1 con runtime y exportaciones
  14/14 con propietario de fixtures desechables, incluido el caso de 5.001
  filas en cada formato. El intento con runtime pasó las comprobaciones
  funcionales y falló en el borrado de fixtures sobre
  `account_enablement_documents`. La repetición usó propietario para esa
  suite sin ampliar los privilegios del rol de aplicación.
- Preflight y upgrade 223 rechazaron el salto desde 217. Se aplicaron dos
  veces solo las estructuras nuevas en el ensayo, con el ledger en 217.
  El upgrade oficial 222→223, el verificador sobre el esquema final y la
  compatibilidad del par Admin004/principal223 quedan pendientes de la
  cadena consolidada. El artefacto y el baseline persistente de 217
  conservaron su referencia.

## R3.1-A · Conciliación, fiscal y auditoría

Para R3.1-A, el focal sin red es `backend/test/r31-native-reports.test.ts`. Con infraestructura autorizada, agregar pruebas contra el baseline desechable 217 y ejecutar `postgres-accounting-authorization.test.ts`, `postgres-cash-reconciliation.test.ts`, `postgres-fiscal-layer.test.ts` y `postgres-sod-supervision.test.ts`. Cotejar pantalla, PDF, Excel y CSV en Chromium y WebKit.
[Matriz y fuentes](REPORTS_R3_INSTITUTIONAL_MATRIX.md#r31-a--fuentes-verificadas-y-límites).

## R3 · Validación de reportes sobre 217

La validación focal usa TypeScript sin emisión, `npm run verify` y
`ngc --noEmit` en frontend, y `node --import tsx --test` en backend
con una URL sintética sin credenciales reales. Ejecutar directamente los
archivos de prueba evita los ganchos de limpieza de base del paquete.

En un entorno autorizado, restaurar el baseline verificado 217 en una base
desechable con el rol runtime. Ejecutar `postgres-financial-reporting.test.ts`,
`postgres-accounting-authorization.test.ts`, las suites fiscales y C2–C8
aplicables, incluyendo `postgres-compliance-program.test.ts`, y añadir
cobertura focal de las rutas R3. Validar tenant, sucursal, cartera, revocación,
contexto C7, ausencia de metadatos de C5/C6 en el Centro, respuestas sin caché
y auditoría de descargas. Ensayar cortes, diferencias, cierres, moneda y rechazo
al superar el límite con datos sintéticos. En Chromium y WebKit, cotejar
los filtros aplicados y las filas y valores de pantalla, PDF, XLSX y CSV
contra el conjunto original. Medir volumen representativo antes de certificar.

La ejecución PostgreSQL y la de navegadores requieren un entorno autorizado.
Los pendientes de R2.4-E.1 se conservan separados. Consultar la
[evidencia R3](REPORTS_R3_INSTITUTIONAL_MATRIX.md#validación-de-este-corte).

## R2.4-E.1 · Pruebas de integración 218–222 aplazadas

El recorrido usa un PostgreSQL desechable. Para reconstruir por historial,
usar `BASELINE_TARGET_VERSION=222` con `build-baseline-from-history.sh` y una
salida nueva en el worktree. El perfil `REPORT_OBLIGATION_222_TEST=1`
en `postgres-complete.test.sh` restaura 219 y aplica 220, 221 y 222 antes de
las pruebas de Reportes, Conciliación y Core. Indicar las rutas con
`POSTGRES_TEST_BASELINE_DIRECTORY`. El E2E de desarrollo usa
`LOCAL_UI_BASELINE_DIRECTORY`, el mismo perfil y `VISUAL_BROWSER`.
Los intentos de base y navegador se detuvieron en `initdb`. Karma se
detuvo al abrir su puerto de prueba. Reanudar la certificación cuando una
sesión local autorizada admita PostgreSQL desechable y HTTP en loopback.
El checklist de reanudación conserva las pruebas pendientes.
[Resultados y arneses](REPORTS_R24E_INTEGRATION.md).


## Pruebas focales R2.4-B

El [harness de Garantías 219](../database/staged/r24b-219/README.md#validación-local) comprueba la repetición, las guardas de tasación y la reconciliación de cobertura. El recorrido en dos navegadores utiliza el servidor local y PostgreSQL desechable.

## Pruebas focales de Grupos económicos y exposición

El [harness 218](../database/staged/r24a-218/README.md#validación-local-reproducible) restaura 217 y 218 en PostgreSQL desechable, valida las guardas y el cálculo, y reusa el servidor local para Chromium y WebKit.

## Pruebas focales de Reportes R2.3

Restaurar el artefacto 215 en una base desechable, aplicar preflight, upgrade y
verify del candidato 216, y conceder los privilegios del runtime. Ejecutar
`postgres-report-portfolio-capture.test.ts` y `postgres-report-methodology.test.ts`
con `RUN_POSTGRES_TESTS=1`, `APP_TEST_DISPOSABLE_DATABASE=1`,
`REPORT_PORTFOLIO_CAPTURE_TEST=1` y `REPORT_METHODOLOGY_TEST=1`. Las
observaciones y las metodologías decididas son inmutables. El arnés elimina
la base completa al finalizar, sin permisos adicionales para los tests.

Para navegador, usar el arnés local de Onboarding con
`LOCAL_UI_BASELINE_DIRECTORY="$PWD/database/staged/r23-216"`,
`EXPECTED_SCHEMA_VERSION=216`, `LOCAL_UI_DEVELOPMENT=1`, `ACCOUNTS_UI_E2E=1`,
`REPORT_PORTFOLIO_UI_E2E=1` y `LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.reports-modernization.config.ts`.
Usar `VISUAL_BROWSER=chromium` o `VISUAL_BROWSER=webkit` y el filtro
`--grep 'R2.3|R2.2-A'`. [Resultados](REPORTS_R2_INSTITUTIONAL_MATRIX.md#validación-local-r23).

## Pruebas focales de Reportes R2.2-A

El arnés local de Reportes acepta `LOCAL_UI_BASELINE_DIRECTORY` y
`EXPECTED_SCHEMA_VERSION=214` para el candidato reservado, sin cambiar la
base vigente. La prueba `postgres-report-methodology.test.ts` se habilita
con `REPORT_METHODOLOGY_TEST=1` exclusivamente en una base desechable 214.
Las suites de normalización de Reportes y estados de cuenta verifican los
cortes persistidos, el PDF oficial y las descargas complementarias.
[Resultados](REPORTS_R2_INSTITUTIONAL_MATRIX.md#validación-local-r22-a).

## Pruebas focales de Reportes R2.1

El arnés de Onboarding acepta `REPORT_EXPORT_UI_E2E=1` con `LOCAL_UI_DEVELOPMENT=1` y la configuración `playwright.reports-modernization.config.ts`. Ejecuta con PostgreSQL desechable el visor, la cola de más de 5.000 filas y la descarga autenticada. `postgres-data-export-integrity.test.ts` comprueba los tres formatos, revocación de sesión y de acceso a filas, alcance restringido, caducidad, cancelación, logotipo y avisos privados deduplicados. Incluye también un caso de PAR que distingue capital expuesto de cuota vencida. El arnés del custodio de Linux verifica que solo el lector de reportes pueda abrir el logotipo en su espacio privado. [Evidencia y límites](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

## K6.1 · Recertificación del esquema 212

PostgreSQL completo sobre 212: **1850 aprobadas, 0 fallidas y 10 omitidas**, cubiertas en perfiles separados de Ahorros y SoD. La repetición ejecutó exactamente los 212 archivos del runner habitual en seis clústeres aislados, con las aserciones intactas. La frontera de autoridad y el cobro canónico pasaron 25/25. El [registro K6.1](customers/K61_BUSINESS_AUTHORIZATION.md) distingue las ejecuciones sobre 212 de la evidencia histórica de 211. Usar el arnés de PostgreSQL completo sobre el baseline vigente y ejecutar por separado el perfil extendido de Ahorros y el de volumen SoD. La prueba focal de operaciones empresariales incluye HTTP con sesión DPoP persistida, verificación negativa de lectores SQL, consumo indebido, concurrencia y arranque del trabajador canónico con su rol runtime.

Para el esquema se comprobaron la reconstrucción desde historia, instalación limpia, compatibilidad focal 209–212, actualización desde ledger histórico, verificación de modo solo lectura y restauración con runtime sin propiedad ni BYPASSRLS. Los informes del panel registran su restauración independiente y la comprobación de privilegios del puente.

## K6 · cobro automático empresarial y verificaciones focales

`postgres-business-savings-operations.test.ts` ejecuta K6 desde la originación y el desembolso canónicos hasta el asiento del débito, con fondos insuficientes, reintento, vencimiento, revocación y fallo inducido. Usar el arnés `postgres-complete.test.sh` sobre el baseline 211. Para las nueve omisiones condicionadas de Ahorros ejecutar el perfil `POSTGRES_ACCOUNTS_EXTENDED=1`. Para volumen SoD ejecutar `postgres-sod-supervision.test.ts` con `SOD_PERF_ROWS=10000` y `SECURITY_SWEEP_ADMIN_URL` del PostgreSQL desechable. [Evidencia y límites](customers/K6_BUSINESS_CUSTOMERS_CONSOLIDATION.md).

## Operaciones de ahorro de empresas v211 (K5-B)

PostgreSQL focal `backend/test/postgres-business-savings-operations.test.ts`: prepara el expediente por los servicios de
K1–K4 (como K4-B) y opera retiros, transferencias, cierres y mandatos con los servicios canónicos de Ahorros y Caja sobre
211. Los préstamos sintéticos del mandato se insertan con el superusuario desechable (`COMPLIANCE_TEST_SUPER_URL`).
`purge-tenant` fija la identidad de cumplimiento del propietario y la lectura de guardas de 211: sin ellas las tablas K5
no son visibles y la limpieza se detiene. E2E: `e2e/business-savings/operations.e2e.ts` con `ACCOUNTS_UI_E2E=1` y
`playwright.business-savings.config.ts`. [Resultados](customers/K5B_BUSINESS_SAVINGS_OPERATIONS.md#pruebas-bases-desechables-datos-sintéticos).

## Preparación de ahorro empresarial v210

Cobertura focal en `backend/test/postgres-business-savings.test.ts`; la prueba de navegador usa `frontend/playwright.business-savings.config.ts` con el arnés local de Onboarding en modo de desarrollo. El [registro K5-A](customers/K5A_BUSINESS_SAVINGS_FOUNDATIONS.md) enlaza evidencia de migración y restauración.

## K4-B · Puertas del financiamiento empresarial (209)

PostgreSQL focal `postgres-business-lending-gates.test.ts`: recorre estructura, KYB, riesgo, screening, poderes
mancomunados, análisis, política apagada y habilitada, originación, firmas, desembolso y aval corporativo con los
servicios reales. Las pruebas de SQL directo verifican las guardas de 209. Recertificación del Financial Core con
`bash deployment/tests/postgres-complete.test.sh`. E2E: el mismo `financing.e2e.ts` comprueba que, apagado, la empresa
no se ofrece como solicitante. [Resultados](customers/K4B_BUSINESS_LENDING_GATES.md#pruebas-bases-desechables-datos-sintéticos).

## K4-A · Financiamiento empresarial (208)

PostgreSQL focal `postgres-business-lending-foundations.test.ts` aplicando 208 sobre el baseline v207 en una base
desechable. E2E: `LOCAL_UI_DEVELOPMENT=1 BUSINESS_STRUCTURE_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.business-structure.config.ts
bash deployment/tests/onboarding-local-e2e.test.sh financing.e2e.ts` (con `UI_E2E_BROWSER=webkit` para WebKit); usa el
inquilino `k4-*`. Admin: `CFG_MAIN_SCHEMA=208 bash deployment/tests/admin-settings-connections.test.sh` en el proyecto
hermano. [Resultados](customers/K4A_BUSINESS_LENDING_FOUNDATIONS.md#pruebas-bases-desechables-datos-sintéticos).

## Cumplimiento C8: regresión integrada y ejecución histórica

Usar PostgreSQL desechable con las ACL reales del runtime para C5–C7. El backend unitario mantiene los casos PostgreSQL desactivados en su propia ejecución. Para incluir ROS y RTE en PostgreSQL configurar `RUN_C6_POSTGRES_TESTS=1`. Las E2E de Cumplimiento separan las semillas C5, C6 y C7, y las E2E empresariales separan K2 de K3. El ejecutor de shell y el de reconstrucción comparten el catálogo por SHA-256 para clasificar verificadores inmutables. [Evidencia C8](compliance/COMPLIANCE_C8_CONSOLIDATION.md).


## K3 · KYB de clientes empresa

PostgreSQL focal con `postgres-business-client-kyb.test.ts`, en un runner desechable sobre el baseline v207:
- identidad entre sucursales mediante el contexto de sucursal restringido;
- screening de contrapartes y su guarda en la base;
- PEP y matriz KYB.

El oficial no verifica un cliente contraparte de una sucursal no asignada (161); el lote completo lo ejecuta la
propietaria.

E2E: `LOCAL_UI_DEVELOPMENT=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.business-structure.config.ts
bash deployment/tests/onboarding-local-e2e.test.sh kyb.e2e.ts`.
- Con `UI_E2E_BROWSER=webkit` se ejecuta WebKit.
- Ejecuta K2 (`structure.e2e.ts`) por separado: la empresa de prueba gratuita admite un solo cliente.

[Resultados y omisiones](customers/K3_BUSINESS_KYB.md#pruebas-bases-desechables-datos-sintéticos).

## Programa institucional C7

PostgreSQL focal con `bash deployment/tests/compliance-program-local.test.sh`. E2E con `playwright.compliance.config.ts`, `COMPLIANCE_UI_E2E=1`, `C7_UI_E2E=1` y baseline desechable.
[Resultados](compliance/COMPLIANCE_C7_PROGRAM.md#pruebas-y-límites).

## Reportes regulatorios C6

Focal PostgreSQL con `bash deployment/tests/compliance-regulatory-reporting-local.test.sh`.
E2E con `playwright.compliance.config.ts`, semilla `C6_UI_E2E=1` y configuración
de desarrollo y base desechable del arnés de Cumplimiento.
[Validaciones](compliance/COMPLIANCE_C6_REGULATORY_REPORTING.md#pruebas-locales).

## Investigaciones C5

`deployment/tests/compliance-investigations-local.test.sh` prueba 200 → 201 → 202
en PostgreSQL desechable y con un rol runtime restringido. Mientras K1 esté en
otro árbol, `K1_DATABASE_DIRECTORY` apunta a su directorio `database`. El E2E
usa `playwright.compliance.config.ts` y la semilla `C5_UI_E2E=1`.
[Pruebas y límites](compliance/COMPLIANCE_INVESTIGATIONS.md#evidencia-local).

## C4 · Monitoreo transaccional

Contrato de configuración en `compliance-monitoring.test.ts`. SQL,
alcance y lotes en `postgres-compliance-monitoring.test.ts`. Para probar el
worker por navegador, el harness local de Cumplimiento acepta `AML_UI_E2E=1`.
[Resultados y límites](compliance/COMPLIANCE_C4_MONITORING.md).

## Screening C3 · schema199

Pruebas de parsing y coincidencias en `compliance-screening.test.ts`; pruebas
PostgreSQL en `postgres-compliance-screening.test.ts`. Los E2E C1–C3 comparten
`playwright.compliance.config.ts` y un servidor local con PostgreSQL desechable.
[Resultados, rutas de migración y límites](compliance/COMPLIANCE_C3_SCREENING.md).

## Nombre visible del cliente (K0) — 2026-11-25

`backend/test/client-display-name.test.ts` recorre `src/modules` y falla si un módulo compone el nombre del cliente
con `first_name`/`last_name` fuera de `clientNameSql`/`clientDisplayName`. Las excepciones son explícitas: empleados,
nómina, compliance en curso y alias que no son clientes. `postgres-client-display-name.test.ts` (security-sweep) compara
la expresión nueva con las variantes anteriores. Frontend: `shared/format/client-name.spec.ts`. Una spec que reemplaza
los `imports` de un componente (`overrideComponent`) debe incluir `ClientNamePipe`.
[Resultados](customers/K0_CLIENT_DISPLAY_NAME.md#pruebas).

## Compliance C2

- PostgreSQL focal 28/28, sin omisiones, sobre rol restringido. Incluye C2, C1,
  revisión KYC y filtros de su cola. El escenario C2 comprueba configuración
  inválida o en borrador, concurrencia, idempotencia, cálculo, revisión
  independiente, historial, revocación de la matriz y aislamiento.
- Backend 1.193 PASS, 0 FAIL y 259 omisiones condicionales de pruebas PostgreSQL
  fuera de ese arnés. TypeScript sin emitir y frontend `verify` aprobados.
  Frontend unitario 1.995/1.995.
- PostgreSQL 198 aprueba instalación limpia, respaldo y restauración, rutas
  históricas desde 1 y 2 y los 57 baselines de origen del catálogo. Las rutas
  negativas se validaron sin escrituras.
  [Evidencia de rutas](../deployment/reports/baseline-compatibility-evidence-v198.json).
- Admin004 contra 198 aprueba 32/32 comprobaciones PostgreSQL, HTTP y CLI,
  preflight 5/5, validaciones de manifiestos 15/15 y restauración. La conexión
  rechaza 199 y permisos por columna sobre KYC.
- Chromium 6/6 (escritorio, tableta y móvil) y WebKit 2/2 (móvil), incluidos
  C1 y el recorrido C2 de configuración, aprobación independiente, captura
  de la evaluación y revisión en Cliente 360°. Se usa
  `LOCAL_UI_DEVELOPMENT=1 COMPLIANCE_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.compliance.config.ts`
  con `deployment/tests/onboarding-local-e2e.test.sh`. Los límites
  `AUTH_RATE_LIMIT_MAX=200` y `API_RATE_LIMIT_MAX=1500` se fijaron solo en el
  proceso desechable que reúne los escenarios desde una misma IP.

[Alcance y hallazgos](compliance/COMPLIANCE_C2_DUE_DILIGENCE.md).

## Confirmación de designaciones C1 · esquema 213

- `SECURITY_TEST_FILES='test/compliance-foundation.test.ts test/postgres-compliance-foundation.test.ts' bash deployment/tests/security-sweep-local.test.sh` usa el runtime restringido. La validación focal restauró v212, ejecutó preflight, upgrade, verify y repitió upgrade/verify antes de las pruebas, para comprobar la vía de actualización.
- `BASELINE_COMPATIBILITY_SOURCES=212,213 bash deployment/tests/baseline-compatibility.test.sh` cubre los baselines originales, idempotencia, integridad y RLS. [Evidencia focal](../deployment/reports/baseline-compatibility-evidence-v213.json). `migrate-empty-database.test.sh` cubre instalación vacía y repetición.
- La prueba C1 en `playwright.compliance.config.ts` comprueba en navegador que el proponente puede confirmar para otra persona y que el designado sigue excluido.

## Compliance C1 — 2026-11-25

Pruebas:
- `SECURITY_TEST_FILES=test/postgres-compliance-foundation.test.ts bash deployment/tests/security-sweep-local.test.sh`
  usa el rol runtime real. Los casos con dueño o superusuario usan `SECURITY_SWEEP_OWNER_URL` y
  `SECURITY_SWEEP_ADMIN_URL`.
- `bash deployment/tests/upgrade-196-197-compliance-foundation.test.sh` compara las 299 tablas previas y restaura el resultado.
- `bash deployment/tests/postgres-complete.test.sh` aísla las pruebas C1 en el runtime real. La suite C1 utiliza las
  conexiones de dueño y de superusuario únicamente para fixtures, comprobaciones del límite y limpieza.
  Las omisiones condicionales se cubrieron con `POSTGRES_ACCOUNTS_EXTENDED=1` y con el barrido SoD de 200.000
  cobros sintéticos (`SOD_PERF_ROWS=200000`).
- `migration-matrix.test.sh`, `migrate-empty-database.test.sh` y `fresh-install.test.sh` cubren el artefacto sellado,
  los rechazos e instalación limpia. `baseline-compatibility.test.sh` admite lotes por `BASELINE_COMPATIBILITY_SOURCES`.
- E2E: `LOCAL_UI_DEVELOPMENT=1 COMPLIANCE_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.compliance.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`.
  La semilla pasa la empresa a ESSENTIAL porque la prueba gratuita admite una sola persona.

Notas:
- `purgeTenant` quita `FORCE RLS` temporalmente, como dueño, a las tablas con política confidencial.
- Al añadir catálogos que publica una migración, agrégalos a `KEEP_DATA_TABLES` del generador de baselines.

[Resultados](compliance/COMPLIANCE_C1_FOUNDATION.md#cierre-de-validación).

## Consolidación WebApp y Admin196 — 2026-11-23

[Resultados sobre el mismo árbol y omisiones](WEBAPP_SCHEMA196_INTEGRATION_2026-11-23.md).
Usar `LOCAL_UI_DEVELOPMENT=1` con el arnés desechable de Playwright.

## RLS de Reportes 217 y analizador de migraciones

`bash deployment/tests/reporting-rls-initplan.test.sh` reproduce el alcance de
empresa y sucursal de las dos políticas sobre baseline 216 y vuelve a probar
tras cada aplicación de 217. Ejecuta con un rol sin BYPASSRLS y comprueba
los dos InitPlans, permisos de escritura, conservación de filas y ledger.
El generador de historia completa ejecuta verify 135 original sobre 217.
El analizador tiene casos negativos para nombres, destinos, variables y orden
distintos. [Contrato de la corrección](../database/staged/rls-217/README.md).

## Integración principal 214–216 y Admin004

La matriz real genera y restaura el esquema 216 y verifica la equivalencia con
el linaje histórico. El migrador de base vacía comprueba la restauración única,
checksum, runtime y repetición. El arnés Admin verifica las fronteras de base,
tabla, columna y rutina, además de restaurar el par. El recorrido R2.3 de
Chromium y WebKit valida el histórico y sus exportaciones. El generador que
repite el verificador 135 al final presenta el fallo conocido descrito en
[estado local](PROJECT_STATE.md#integración-local-214216--r23--2026-11-30).

## Sueldo del cliente o socio · candidato 215

El arnés local valida previsualización, permisos, versionado, aislamiento y el
histórico mediante PostgreSQL desechable y Chromium/WebKit.
[Comando y alcance](../database/staged/client-income-215/README.md).

## Evaluación crediticia 196 — 2026-11-23

[Pruebas focales y evidencia de compatibilidad](../frontend/docs/CREDIT_ASSESSMENT.md#validación-local).
La ruta de alta y el expediente se probaron sobre el baseline 196 restaurado
en PostgreSQL desechable.

## Excepciones de conciliación —2026-11-23

`backend/test/postgres-reconciliation-exceptions.test.ts` registra cobros reales con `postPayments`
y anula uno con `postPaymentVoid`. Los hallazgos se insertan directamente, como en la prueba de
RBAC. Los ZodError llegan sin traducir: el manejador global no se monta.

E2E: `RECONCILIATION_UI_E2E=1 LOCAL_UI_DEVELOPMENT=1
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.reconciliation.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`,
con `UI_E2E_BROWSER=webkit` para WebKit. El seed da al tenant un plan sintético `ADVANCED`, porque
la prueba gratuita no incluye escritura de conciliación.

Si un clic falla en móvil con «otro elemento intercepta», mide `window.innerWidth`. Un elemento
`position: absolute` dentro de una tabla con desplazamiento, sin contenedor posicionado, ensancha el
viewport de diseño y desplaza las coordenadas.

## Cierres con arqueos activos (195) —2026-11-22

`backend/test/postgres-cash-audit-closure-guard.test.ts` recorre los cinco cierres por los servicios.
Comprueba que libros, asientos y diferencias no cambian tras cada rechazo. La carrera usa dos conexiones y
`pg_blocking_pids`: no la sustituyas por esperas fijas. El SQL directo se prueba con el rol de la
aplicación dentro de `BEGIN`/`ROLLBACK`. Llamar a `blocked()` con una función, no con una promesa ya
lanzada: si no, el rechazo queda sin manejar.

E2E: `CASH158_UI_E2E=1 CASH_AUDITS_UI_E2E=1 LOCAL_UI_DEVELOPMENT=1
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-audits.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`,
con `UI_E2E_BROWSER=webkit` para WebKit. El seed añade un arqueo de bóveda en curso. La bóveda está en
«Bóveda y efectivo» (`/caja?grupo=boveda`), no en las pestañas de «Caja». Abrir el día exige
observaciones de al menos 5 caracteres. `npm run verify:full` incluye el build de producción: si no está
autorizado, usa `npm run verify` y `npm test`. [Resultados](../backend/docs/cash/AUDIT_CLOSURE_GUARD_2026-11-22.md#pruebas).

## Titulares distintos entre sucursales194 —2026-11-14

PG completo1651PASS/0FAIL/10SKIP;transferencias focal27/27 (incluye concurrencia,
aprobación y RLS entre sucursales), Panel/reportes runtime22/22;backend1177PASS/
249SKIP;frontend `npm run verify` y unitarias1837/1837. No `verify:full`, porque
incluye build productivo no autorizado. Navegadores: `ACCOUNTS_UI_E2E=1
ACCOUNTS_INTEGRATION_UI_E2E=1 BRANCH_TRANSFER_E2E=1 LOCAL_UI_FRONTEND_DIST=<build-desarrollo>
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.branch-transfer.config.ts VISUAL_BROWSER=<chromium|webkit>
bash deployment/tests/onboarding-local-e2e.test.sh`;6/6 por navegador. Migración194,
preflight, baseline, upgrade193→194/restore298 tablas intactas y54 rutasPASS.
[Detalle de fixtures, RED/GREEN, capturas y omisiones](../deployment/reports/holder-branch-transfers-194-2026-11-14.md).

## Conciliación asistida de extractos190 —2026-11-11

`SECURITY_TEST_FILES=test/postgres-customer-accounts-bank-deposits.test.ts bash deployment/tests/security-sweep-local.test.sh`:
11/11 con rol runtime y PG desechable. Importación no monetaria, reimportaciones
concurrentes, payload alterado, errores/moneda/importe, fila ya utilizada, RLS por
empresa/sucursal, permiso insuficiente, SoD y auditoría fallida sin efectos.
`bank-statement.test.ts`: parser canónico, contenido activo, controles, fechas,
moneda/importe, límites y duplicados. PostgreSQL completo1634/0/8SKIP (superusuario
sintético o volumen), P0/Financial E2E incluidos; backend1175PASS/247SKIP; frontend
verify:full1790/1790 y build de producciónPASS. Cuatro unitarias nuevas del componente.

E2E con `BANK_STATEMENT_E2E=1 ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1
VISUAL_BROWSER=chromium LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.bank-statement.config.ts
bash deployment/tests/onboarding-local-e2e.test.sh` (igual con webkit):3+3PASS,
escritorio/tableta/móvil, backend y PG reales, sin envíos o consultas bancarias externas.
El flag agrega accounting.view **solo al revisor sintético**; no cambia roles productivos.

Generación190 canónica/restore, fresh/empty idempotente, baselines140–190(50 rutas),
historia1/2→190 y matriz completasPASS. Catálogo SQL reconoce bloques de políticas
condicionados con negativas y sin excepciones por versión;190 permanece inmutable.
Logs/capturas: `artifacts/bank-statement-assistance/`. [Detalle y fallos corregidos](../backend/docs/accounts/BANK_STATEMENT_ASSISTANCE.md).


## Depósitos por transferencia y cheque (189) —2026-11-10

`SECURITY_TEST_FILES=test/postgres-customer-accounts-bank-deposits.test.ts bash deployment/tests/security-sweep-local.test.sh`
(rol runtime). El vencimiento necesita un `expires_at` pasado que la guarda no deja escribir: lo pone el superusuario
desechable (`SECURITY_SWEEP_ADMIN_URL`); sin él esa parte se omite. `bash deployment/tests/upgrade-188-189-customer-account-bank-deposits.test.sh`.
Una migración que amplía una restricción que otra migración antigua vuelve a crear rompe la repetición de esa SQL
antigua (`upgrade-numbering-current`): por eso 189 usa familias de movimiento existentes. E2E: `playwright.accounts-report.config.ts`
registra una transferencia como la titular y la confirma la aprobadora del arnés desde la bandeja; la semilla integral
liga la cuenta 1120 como banco de la sucursal.

## Reporte consolidado de movimientos —2026-11-10

La suite del reporte (`postgres-customer-accounts-movements-report.test.ts`) compara una huella de movimientos, cuentas,
asientos, Caja y bitácora antes y después de consultar. Su analizador CSV usa `JSON.parse` por celda: un valor con
comillas dobles no se puede leer así; usa textos sin comillas para probar fórmulas. La marca de cierre se prueba en la
suite de cierres, que ya produce cierres reales. En el E2E, el filtro por tipo incluye los reversos del mismo tipo.

## Comisión de mantenimiento (188) —2026-11-10

`SECURITY_TEST_FILES=test/postgres-customer-accounts-fees.test.ts bash deployment/tests/security-sweep-local.test.sh`
(rol runtime). Los meses cerrados con historia (activación, tarifa vigente y saldos en fechas pasadas) los escribe el
superusuario desechable (`SECURITY_SWEEP_ADMIN_URL`, `session_replication_role = replica`); sin él, esas partes se
omiten. `bash deployment/tests/upgrade-187-188-customer-account-fees.test.sh`. E2E: `playwright.accounts-report.config.ts`
solicita una tarifa desde el producto. El analizador de repetición de `migration-integrity.test.ts` tolera espacios en la
guarda del ledger desde 188; no edites una migración probada para adaptarla a una herramienta.

## Cierre con saldo en un paso (187) —2026-11-10

`SECURITY_TEST_FILES=test/postgres-customer-accounts-closing.test.ts bash deployment/tests/security-sweep-local.test.sh`
(rol runtime; la preparación regulatoria usa `SECURITY_SWEEP_OWNER_URL`). La aplicación no tiene DELETE sobre los
cierres: el intento falla con 42501. `bash deployment/tests/upgrade-186-187-customer-account-closings.test.sh`.
`upgrade-numbering-current.test.sh` solo admite orígenes 153–172 (otro valor sale con 64 sin ejecutar nada); su origen
por defecto recorre la historia hasta 187. E2E: `playwright.accounts-report.config.ts` prepara el cierre y lo cancela
sin escribir. Tras una migración nueva: `build-baseline-from-history.sh`, archivar la política anterior y actualizar el
catálogo de compatibilidad antes de la batería.

## Reporte de movimientos de cuentas —2026-11-10

`SECURITY_TEST_FILES=test/postgres-customer-accounts-movements-report.test.ts bash deployment/tests/security-sweep-local.test.sh`.
La historia con fechas pasadas y el volumen (10 001 filas con `generate_series`) los escribe el superusuario
desechable; sin él esas dos subpruebas se omiten (así corre en `postgres-complete`). E2E: `playwright.accounts-report.config.ts`
con la semilla 2H; compara el saldo final con el del listado. Los campos de fecha se llenan con `fill`, que no abre el
calendario propio. [Resultados](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#8-reporte-de-movimientos-por-período-2026-11-10).

## Versión nueva de producto —2026-11-10

`SECURITY_TEST_FILES=test/postgres-customer-accounts-product-versions.test.ts bash deployment/tests/security-sweep-local.test.sh`
(HTTP real, rol runtime). Prueba la concurrencia con dos POST simultáneos desde la misma versión y que cuentas y
solicitudes previas conservan su versión. No necesita el superusuario desechable, así que corre en `postgres-complete`.
E2E: `playwright.accounts-report.config.ts` publica la versión 2 del producto que crea. [Resultados](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#7-versión-nueva-de-producto-2026-11-10).

## Inactividad de cuentas —2026-11-09

`SECURITY_TEST_FILES=test/postgres-customer-accounts-dormancy.test.ts bash deployment/tests/security-sweep-local.test.sh`.
Necesita `SECURITY_SWEEP_ADMIN_URL` (superusuario del clúster desechable) solo para escribir historia con fechas
pasadas con `session_replication_role = replica`; sin ella se omite, así que `postgres-complete` la cuenta como omitida.
Una fila `EXECUTED` de `customer_account_loan_payments` exige todos sus campos de ejecución a la vez (CHECK de 170),
aunque las claves foráneas estén apagadas. El planificador no encola inactividad anterior a su búsqueda hacia atrás.
E2E: el mismo `playwright.accounts-report.config.ts`, ahora a 1440, 768 y 390.

## Reporte de saldos de cuentas —2026-11-09

`SECURITY_TEST_FILES=test/postgres-customer-accounts-report.test.ts bash deployment/tests/security-sweep-local.test.sh`:
rol runtime real; la conexión del dueño (`SECURITY_SWEEP_OWNER_URL`) solo crea los tipos `TEST_*`, importa la
autorización regulatoria y concede la elegibilidad de plataforma, que el runtime no puede. Sin ella la suite usa
`DATABASE_URL`, así también corre en `postgres-complete`. Los saldos se crean con `postMovement` real.
Navegador: `ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounts-report.config.ts
bash deployment/tests/onboarding-local-e2e.test.sh`, con `VISUAL_BROWSER` y `ACCOUNTS_REPORT_DIR` para capturas; necesita
la semilla integral 2H (cuentas con depósitos). Un `doesNotMatch` sobre nombres de titulares no puede usar palabras de
los estados («Pendiente de aprobación»). Resultados en
[el informe](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#3-pruebas).

## Seguimiento de funciones operativas y Principal —2026-11-09

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.roles-followup.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
recorre6 casos en Chromium/WebKit/Firefox: catálogo completo con Caja apagada, menú/teclado,
cuatro cambios autorizados, SQL/auditoría y ausencia de modificaciones en roles/custodias;
contraste y distribución de Principal en ambos extremos, cinco anchos y dos temas.
Ejecutar por separado del grupo `playwright.roles-design.config.ts` (12 casos): la tanda
combinada alcanza el rate limit real de refresh desde una misma IP. No desactivar límites.
GREEN6/6 + regresiones12/12 y membresías3/3; verify:full1725/1725 y build PASS.
Extensión visual del control inline: grupo completo9/9 en los tres motores,90 combinaciones
de vista/ancho/tema y recorrido Tab/Shift+Tab, Enter/Escape y foco restaurado; verify:full
del árbol actual1727/1727 y build PASS. `ROLES_FUNCTION_VISUAL_ONLY=1` es solo un filtro
para el ensayo visual; no se usó al certificar9/9. Detalle y comparativas en el mismo informe.
[Diagnóstico RED/GREEN, capturas y límites](../frontend/docs/ROLES_UX_REDESIGN.md#seguimiento-funciones-de-caja-y-etiqueta-principal-2026-11-09).


## Rediseño de Roles y función operativa —2026-11-09

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.roles-design.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
ejecuta12 casos en Chromium/WebKit/Firefox: tres vistas, cero/uno/varios miembros,
contador, teclado/foco, selección y descarte, error, doble envío, alta/baja y solo lectura.
Incluye cambio operativo con comprobación SQL de roles inalterados, ausencia del PATCH
general y creación explícita de la plantilla revisable de Oficial de negocios.
Cinco anchos320/375/768/1024/1440, claro/oscuro, zoom CSS100/200%; no zoom nativo certificado.
Solo loopback, PostgreSQL desechable y suscripción sintética ACTIVE/LOCAL_LEGACY para el
segundo usuario, sin relajar el límite comercial TRIAL. No ejecutar arneses UI simultáneamente.
GREEN12/12; membresías3/3; editor con `VISUAL_BROWSER=chromium|webkit|firefox`6/6 cada uno;
runtime/RLS29/29; frontend verify:full1720/1720 y build final PASS. Nueve unitarias nuevas.
[Informe y comandos completos](../frontend/docs/ROLES_UX_REDESIGN.md).


## Membresías de roles —2026-11-08

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-memberships.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
recorre altas y bajas en ambos sentidos (Roles/Usuarios), conteos, búsqueda, principal y OWNER,
en Chromium/WebKit/Firefox con backend real y PostgreSQL desechable. `MEMBERSHIP_RED=1` solo
acorta timeouts; no omite assertions. Capturas de escritorio y375px en `artifacts/role-memberships/`.
`SECURITY_TEST_FILES='test/postgres-role-memberships-management.test.ts test/postgres-membership-roles.test.ts test/postgres-rbac-authorization.test.ts test/postgres-team-roster.test.ts' bash deployment/tests/security-sweep-local.test.sh`
prueba runtime/RLS, concurrencia, reintentos, UUID, payload, autorización, rollback de auditoría
y sesiones aisladas. Limpieza administrativa reutiliza purgeAsOwner, sin elevar runtime de las aserciones.
`npm run test:build --prefix backend`, build backend y frontend verify:full completan la regresión.
[Resultados, cambios de expectativas justificados y límites](../frontend/docs/ROLE_MEMBERSHIPS.md).

## Cabecera y tablas accesibles UX fase 2 —2026-11-08

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-p2.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
ejecuta seis pruebas en Chromium/WebKit/Firefox con PostgreSQL desechable y bloqueo de peticiones externas.
Ocho anchos320/375/768/960/1024/1200/1280/1440, claro/oscuro, zoom CSS100/200%, nombres largos,
controles dentro de pantalla, encabezados sin solapamiento y nombres accesibles completos.
Tab entra en tablas desbordadas, flechas desplazan, Tab sale; una tabla que se ajusta deja de añadir
paradas de teclado. Cinco unitarias de `accessible-tables.directive.spec.ts` cubren observación y limpieza.
Verify:full1703/1703 y build PASS. Regresiones P1 con su config propia9/9 y familias aisladas44/44.
No equivale a zoom de la barra del navegador, Windows/Edge o certificación de lector de pantalla.
[Evidencias RED/GREEN y cobertura](UX_UI_TRANSVERSAL_AUDIT_2026-11-08.md#cierre-de-remediación-fase-2--ux-03-y-ux-05).

## Accesibilidad UX P1 —2026-11-08

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-p1.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
reproduce foco/Tab/Escape, cambios pendientes,400 real,201 retenido, alta/edición y etiquetas en tres motores.
`npm run verify:full` incluye cuatro nuevas unitarias. Regresiones por familia/motor con
`playwright.ux-p1-regression.config.ts`, `UX_P1_REGRESSION=receipt|loan|portfolio`, `UX_P1_BROWSER=chromium|webkit`;
cada ejecución necesita su propio PostgreSQL desechable. Para recibos usar `E2E_EDGE_HEADERS=1` y `PYTHON`
con Jinja2. No mezclar las semillas existentes entre familias/motores ni relajar el límite de autenticación.
[Resultados RED/GREEN y evidencia](UX_UI_TRANSVERSAL_AUDIT_2026-11-08.md#cierre-de-remediación-p1--ux-01-y-ux-02).

## Gestión de cartera —2026-11-08

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.portfolio-ux.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
usa PostgreSQL desechable y backend real. Chromium/WebKit recorren criterios con teclado, guardan una vista, seleccionan,
confirman una asignación, ejecutan el worker oficial y comprueban historial persistido. Verifican cuatro etapas en cinco
anchos320–1440, claro/oscuro, desbordes y límites de botones. El seed prepara tramos y cobrador mediante helpers oficiales;
las suites afectadas del servidor corren con `onboarding_runtime` sin BYPASSRLS, no como superusuario.
`npm run verify:full` y específicas `**/portfolio-management*.spec.ts`. [Resultados y límites](../frontend/docs/PORTFOLIO_MANAGEMENT_UX.md).

## Supervisión de funciones (C-07, fase 3) —2026-11-09

`SECURITY_TEST_FILES=test/postgres-sod-supervision.test.ts bash deployment/tests/security-sweep-local.test.sh`, rol runtime
real y operaciones creadas por los servicios. Volumen opcional: `SOD_PERF_ROWS=200000` (copia filas como superusuario
del clúster desechable, `session_replication_role=replica`, solo dentro de la prueba). Una prueba fija los motivos de
aprobación automática de `loans.service`: si cambian, el informe los clasificaría mal. Navegador:
`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.sod-supervision.config.ts bash deployment/tests/onboarding-local-e2e.test.sh` con
`VISUAL_BROWSER` y `SOD_DIR` para capturas; la siembra de Préstamos aporta un desembolso «sin evidencia». Seguridad no
puede importar de Caja (ciclo de features): lo compartido va a `shared`.
[Resultados](SOD_C07_AUDIT.md#regresiones).

## SoD C-07 —2026-11-09

`SECURITY_TEST_FILES="test/postgres-sod-c07.test.ts test/postgres-cash-self-adjustment.test.ts" bash deployment/tests/security-sweep-local.test.sh`,
con el rol runtime real; la limpieza usa `purgeAsOwner`. Los usuarios usan permisos concretos (`PREPARER`, `PAYER`), no `*`: con `*` ninguna separación se ve. Los casos
«vigente por decisión de negocio» documentan lo actual; si cambia la política, deben cambiar con ella.
[Resultados](SOD_C07_AUDIT.md#regresiones).

## Editor de roles y selector por fila —2026-11-08

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-editor.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`, con
`VISUAL_BROWSER` y `ROLE_EDITOR_DIR`. La semilla de Préstamos solo trae el rol propietario: la prueba crea un rol editable
y un miembro. Para saber si algo de un diálogo es alcanzable, desplaza al final cada contenedor con scroll y compara con el
pie y con cada contenedor que recorta. [Resultados](../frontend/docs/VISUAL_MODERNIZATION.md#selector-por-fila-y-editor-de-roles-2026-11-08).

## Expediente del préstamo reorganizado —2026-11-07

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.loan-file.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`, con
`VISUAL_BROWSER` (chromium, webkit, firefox), `VISUAL_REVIEW_STRICT=1`, `LOAN_FILE_DIR` para capturas y
`LOAN_FILE_STAGE=before` para capturar sin comprobar. Siembra un préstamo sin desembolsar y una segunda sucursal; mide
desbordes a 360/768/1280/1440, recorre pestañas con teclado, `?vista=`, acciones rápidas y un traslado real de sucursal.
En WebKit, un diálogo abierto con clic necesita que su botón tome el foco. Las pruebas que buscan algo del expediente
deben abrir su pestaña primero (los débitos automáticos están en Pagos). El recorrido también adjunta un anexo real tras
cambiar de pestaña y comprueba la confirmación al salir. Coherencia de saldos con cobros reales:
`SECURITY_TEST_FILES=test/postgres-loan-overview-consistency.test.ts bash deployment/tests/security-sweep-local.test.sh`.
La semilla E2E de Préstamos aplica su pago a la cuota 1; un pago sin asignación hace que la ficha se contradiga.
[Resultados](../frontend/docs/LOAN_FILE_REDESIGN.md).

## Modal de creación de metas —2026-11-07

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.goal-modal.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
prueba Chromium/WebKit con backend real y PostgreSQL desechable: 201 retenido tras persistir, doble clic y submit repetido,
409 real, reintento, refresco, acceso al detalle y cancelación/foco por teclado. También verifica formato numérico sin modificar
el POST y contención de las acciones en tarjetas activas a cinco anchos320–1440px, en claro/oscuro. Sin cambiar reglas o límites para la prueba.
[Resultados y comandos](../frontend/docs/COLLECTION_GOAL_MODAL.md).


## Revisión visual a cuatro anchos —2026-11-07

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.visual-review.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`, con `VISUAL_BROWSER` (chromium, webkit, firefox), `VISUAL_REVIEW_STRICT=1` para fallar ante cualquier
problema medido y `VISUAL_REVIEW_DIR`/`VISUAL_REVIEW_STAGE` para capturas. Usa el seed de Préstamos y añade el estado más largo, un nombre largo y un préstamo `DISBURSED`: el formulario de cobro solo lista esos.
[Resultados](../frontend/docs/VISUAL_MODERNIZATION.md#revisión-de-tarjetas-cobro-expediente-y-clientes-2026-11-07).

## CSP de producción en E2E —2026-11-07

`E2E_EDGE_HEADERS=1` en `onboarding-local-e2e.test.sh` (y sus derivados, como `loans-ui-local`) envía a la página la CSP que pone Nginx, generada desde `app.conf.j2`; necesita Jinja2 en `PYTHON`.
Sin ella, un bloqueo del navegador no aparece en local. `e2e/receipt.e2e.ts` falla con cualquier mensaje de CSP en consola, y `RECEIPT_CAPTURE_DIR` guarda capturas del visor.
Si una prueba añade peticiones a esa tanda, espera la renovación del límite de la API como hace `receipt.e2e.ts`, sin elevarlo. [Resultados](../frontend/docs/RECEIPT_VIEWER.md).

## Privacidad del navegador (R-03) —2026-11-06

`frontend/playwright.drafts.config.ts` usa el arnés `onboarding-local-e2e.test.sh` con
PostgreSQL desechable y backend real. Configurar `DRAFT_BROWSER=webkit` para WebKit;
Chromium es el predeterminado. `playwright.drafts-company.config.ts` corre aparte: añade una
empresa y necesita su propia cuota de autenticación. Pruebas unitarias del almacén, borradores,
listas, caché, nonce y confirmaciones más `frontend verify:full`. Tras tocar nonce, renovación o
interceptor, repetir también `loans-ui-local` y `passkeys-browser`; este último exige Chrome
instalado o una copia temporal de su configuración sin `channel`. Para diagnosticar nonces, registrar
en `context.on('response')` el nonce enviado y recibido; una suposición no sustituye esa traza.
Las esperas del borrador deben superar su retardo de 500 ms.
[Comandos y evidencia](../frontend/docs/BROWSER_DATA_PRIVACY.md).


## Caja, cartera y sucursales — 2026-11-06

Matriz por roles reales al final de `postgres-customer-accounts-integration`; cada fila queda en la salida (`OK`/`XXX`). `postgres-cash-portfolio-runtime` corre con `security-sweep-local`, con el rol de ejecución real.
Navegador: `LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-scope.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`, con `DRAFT_BROWSER=webkit` para WebKit. Una fila que pasa con 400 no prueba autorización:
el cuerpo debe ser válido. [Resultados](CASH_PORTFOLIO_BRANCH_AUDIT.md).

`postgres-cash-foreign-drawer` prueba D-6: efectivo en caja ajena por servicio y API, y que las correcciones siguen. En esta shell `status` es de solo lectura: guarda el código de salida en otra variable. No lances `verify:full` junto a un navegador: sus pruebas de `BroadcastChannel` dependen del reloj.

## Cierres contables (C-12) — 2026-11-06

`SECURITY_TEST_FILES=test/postgres-accounting-closing-privacy.test.ts bash deployment/tests/security-sweep-local.test.sh`, con rol no propietario. Un usuario dedicado cierra, reabre y hace el cierre anual con motivos marcados, y un barrido
los busca en todas las rutas GET; una ruta nueva entra sola. Un actor pedido por su id devuelve su ficha: el barrido la excluye. `playwright.accounting-scope.config.ts` comprueba las columnas. `verify:full` necesita `CHROME_BIN` si no hay Chrome instalado.
`test/user-audit.test.ts` exige que cada acción y entidad escrita con `audit()` pase el filtro de la bitácora. `e2e/accounting-scope/audit-filters.e2e.ts` lo prueba en navegador. Alterar la URL con `route.fetch` da 401 por DPoP: para forzar un filtro, añade la opción al formulario. La base exige que el actor de un evento sea miembro de la empresa. En un E2E, filtra la respuesta por `r.frame().url()` y lee su cuerpo al llegar: la pantalla anterior puede dejar otra en vuelo. [Resultados](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md#c-12-información-de-cierres-contables-2026-11-06).

## Autorización contable — 2026-11-06

`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounting-scope.config.ts bash deployment/tests/onboarding-local-e2e.test.sh` (con `DRAFT_BROWSER=webkit` para WebKit) prueba las acciones con un usuario
limitado real, y la entrada de un rol sin `dashboard.view`. Para limitarlo hay que quitar también `membership_roles`, porque los permisos unen todos los roles.
`core/landing-route.spec.ts` recorre la tabla real de rutas y sus guardas, sin descargar pantallas; un tope de consultas hace fallar un bucle en lugar de colgar el navegador.
`SECURITY_TEST_FILES=test/postgres-accounting-authorization.test.ts bash deployment/tests/security-sweep-local.test.sh`, con rol no propietario:
incluye la no interferencia de C-11 (todas las rutas GET antes y después de operar en una sucursal ajena) y recorre las 140 rutas de los cuatro routers, y prueba exposición, sucursal, empresa, segregación, cierre y reapertura de período por HTTP. Va al final porque cambia el período. La limpieza corre como dueño mediante `SECURITY_SWEEP_OWNER_URL`. Las rutas con escritura exigen `Idempotency-Key`: sin ella responden 400 antes de llegar al alcance. [Resultados](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md).

## Barrido de seguridad — 2026-11-05

`bash deployment/tests/security-sweep-local.test.sh`, con rol no propietario: barrido de todas las rutas, alcance de
cartera y límite de login. Usar `SECURITY_TEST_FILES` para otros archivos. Las pruebas usan el rol real; la limpieza, `purgeAsOwner`, usa al dueño y antes comprueba que el rol de las pruebas no tenga más privilegios.
Los archivos corren en serie, como el runner canónico: la limpieza toma cerrojos DDL. [Resultados](SECURITY_HARDENING_AUDIT_2026_11.md).
Cartera en Cuentas: `postgres-customer-accounts-integration` recorre las rutas del router; el reverso de intereses se prueba
en `postgres-customer-accounts-savings-interest`. Para asignar cartera en una prueba, el usuario debe ser gestor elegible.
El recorrido integral de Cuentas pide Chrome instalado; sin él, usar una copia temporal de su configuración sin `channel`.

## Selectores y calendarios propios — 2026-11-05

Unitarias `shared/ui/popup/native-control-popup.spec.ts` (16): ngValue, change, opción deshabilitada, teclado,
búsqueda aislada del formulario, modal, retirada del select, calendario con rango y alternativa nativa.
Recorrido real en PG desechable, repetir con `VISUAL_BROWSER=webkit` y `firefox`:

```bash
ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 CASH158_UI_E2E=1 \
  LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.native-controls.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

Resultados: 4/4 por motor. Regresión: accounts3 y WebKit1, opening6/2, configuration15, integration
Chromium2/WebKit1, loans39/39, numbering3, cash3, onboarding3, foundation15, visual-consistency9,
billing44/44 (Chromium/WebKit móvil), matriz450×3, galería60. Integration y billing Chromium usaron una
copia temporal de su configuración sin `channel: chrome`, por no estar instalado; restaurada. `selectOption`
de Playwright sigue funcionando porque el select real permanece. Dos E2E esperaban textos retirados antes
de esta tarea (`Habilitado`, `Configurar y habilitar un tipo de cuenta`) y se actualizaron al texto vigente.
No hay axe-core en el proyecto: contraste y estructura ARIA se comprueban en las pruebas, sin auditoría WCAG.
PostgreSQL y P0 no se repitieron: el cambio es solo de frontend, sin efecto financiero.

## PDF de contratos — 2026-11-04

Frecuencia en español: un caso unitario y `postgres-numbering` (generación real: texto MENSUAL, `loan.frequency` MONTHLY, contrato
anterior idéntico). PostgreSQL completo tras el cambio 1481/0/0; backend1167 PASS/228 SKIP, arquitectura5/5.

`backend/test/contract-pdf-layout.test.ts` (9): lee las posiciones reales del PDF y falla si dos
textos se pisan o salen de márgenes. El diseño2 conserva huella fija y demuestra el solape (RED
«No indicado.»); el diseño3 no solapa, conserva las palabras y su orden, respeta saltos cortos y
listas, firmas en columnas, títulos y textos largos, 60 cuotas con encabezado repetido. Revisión
visual de páginas renderizadas. Backend1166 PASS/228 SKIP, build y arquitectura5/5; PostgreSQL
completo ejecuta el contrato real por su API (resultado en PROJECT_STATE).

## Comunicaciones a clientes — 2026-11-03

`postgres-client-communications.test.ts` (13+raíz): cobros y anulaciones reales, worker real, transporte
inyectado: sin correo o inválido, fallo y reintento, dos workers, reclamo, rechazo definitivo, correo
apagado, preferencia, anulación, COMMIT fallido, plantillas, recordatorio, manual, cartera, empresa/RLS,
historial y tope por hora. `postgres-client-communications-accounts.test.ts`: depósito, retiro, transferencia
y apertura reales (fixture copiada de 2H); débito automático con auditoría sintética. Sin base:
`client-communications.test.ts` (plantillas, SSRF) y `platform-mail-recovery.test.ts` (PDF y conexión por TLS
real local). `bash deployment/tests/upgrade-185-186-client-communications.test.sh`. Frontend:
`communications.page.spec.ts`, `payment-receipt-email.component.spec.ts`; navegador:
`bash deployment/tests/loans-ui-local.test.sh` y con `UI_E2E_BROWSER=webkit`. No correr `postgres-complete`
junto a otras suites pesadas. Certificados de prueba: sujetos distintos, o OpenSSL elige uno al azar.
Función nueva: sin RED previo salvo el defecto de titular hallado por la suite de ahorro; sin mutaciones.

## Excepciones de débitos automáticos — 2026-11-03

`backend/test/postgres-customer-accounts-autodebit-exceptions.test.ts` (8+raíz, fixtures de
la suite172, worker real): vistas vacías/validación, fondos agotados, 55P03/40P01 por el
camino real de registro (falla inducida con SQLSTATE solo en la base desechable) sin
códigos en la respuesta ni dinero, recuperación con un solo cobro, cobro canónico tras
reintentos agotados (ejecución sigue FAILED, cuota PAID, alerta confirmada con
`obligationState`), observaciones idempotentes/concurrentes con worker, permisos/conflicto/
cartera/sucursal/empresa, caída antes del COMMIT y runtime no dueño. Focal9/9.
RED: sin ocultar el detalle técnico falla03; sin el cerrojo de idempotencia la prueba05
**no** falló (carrera no determinista). Unitarias `account-autodebit-exceptions.test.ts`3;
inventario de rutas140. Frontend `account-autodebit-exceptions.spec.ts`9 y alertas ampliada.
E2E `accounts-integration`: alerta real → seguimiento → observación; la configuración
exige Chrome de escritorio (no instalado), se ejecutó con una copia temporal sin
`channel` (Chromium de Playwright), borrada al terminar: Chromium2/2, WebKit1/1.
Completo: PostgreSQL1460/0/0, backend1150 PASS/226 SKIP, frontend1580/1580, build PASS.
`verify:full` se detenía en typecheck por un parámetro sin usar en `compliance-reviews.page.ts`
(1.5.0); corregido después (solo el parámetro del manejador de error, mismo mensaje y lógica):
`verify:full` completo PASS, tipos app/spec, entitlements, arquitectura, 1581/1581 y build. Ver
[contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_EXCEPTIONS.md).

Corrección posterior autorizada (nombre del titular en consultas171): la prueba06 añade
mandatos, ejecuciones y detalle del mandato sin `clients.view` (sin nombre) y con él (con
nombre). RED contra el servicio anterior7 PASS/2 FAIL; GREEN focal9/9. PostgreSQL completo
1460/1460 0 FAIL/0 SKIP; backend1150 PASS/226 SKIP, build y arquitectura5/5; specs de
cuentas157/157 y build de producción del frontend PASS.

## Cumplimiento/UUID y errores de bandeja —2026-11-02

Chromium6/6, WebKit2/2 con harness accounts-opening-ui-local y PostgreSQL
desechable, API/frontend reales; nombre, sin filtros, vacío real, HTTP500 sin
falso contador, reintento, cliente inválido, OWNER y aprobación independiente.
PostgreSQL focal24/24, backend1147 PASS/225 PG SKIP, build PASS; dos tests HTTP
con orden de routers invertido preservan403 y validación GUID400. Sin Financial
Core ni migraciones. La fuente inicial ya respondía200: GO de las mejoras,
NO-GO de atribución exacta del400 original no capturado. Logs/capturas en
`artifacts/compliance-uuid`; informe `backend/docs/accounts/COMPLIANCE_QUEUE_UUID.md`.

## Corrección171/172 autorizada —2026-11-02

`bash deployment/diagnostics/autodebit-25p02.sh` ahora exige recuperación:9/9 PASS,
0 FAIL/0 SKIP. Reproducción anterior conservada en `artifacts/autodebit-25p02/red-authorized.log`.
Registra TECHNICAL_ERROR para55P03/40P01 sin25P02, cooldown y límite3; tres scanners
omiten ejecución ocupada sin ciclo; SIGKILL antes/después de COMMIT,3 procesos
nuevos, pago único, snapshots REC/MOV, auditoría y conciliación.
Se actualizaron expectativas diagnósticas conforme al defecto autorizado; no se
eliminó ninguna aserción de las suites protegidas existentes. Backend test:build
1145 PASS/225 PG SKIP, build PASS, arquitectura5/5 PASS. **PostgreSQL completo1451/1451
PASS,0 FAIL/0 SKIP**, P0 y Financial E2E incluidos. Repetición final9/9 añade auditoría
durable de fallos. GO técnico local del incidente, sin GO productivo.
Logs finales: `fix-final.log`, `fix-postgres-full.log`, `fix-backend.log`,
`fix-build.log`, `fix-architecture.log` dentro de `artifacts/autodebit-25p02`.
Informe vigente: `backend/docs/accounts/AUTODEBIT_25P02_INVESTIGATION.md`.

Las secciones siguientes conservan los resultados históricos de investigación.

## Investigación reproducible25P02 del worker171 —2026-11-02

`bash deployment/diagnostics/autodebit-25p02.sh`: cluster PostgreSQL17 nuevo en
loopback, baseline185 verificado, servicios reales, sin .env ni bases persistentes.
Modo controlado **7/7 PASS/0 FAIL/0 SKIP**: reproduce55P03→25P02 y40P01→25P02,
comprueba rollback/reutilización de conexión, pérdida de confirmación, terminación
de backend y SIGKILL antes/después de COMMIT con3 procesos independientes nuevos.
Verifica un pago/REC/MOV/auditoría, snapshots, conciliación y recuperación de fecha
ya planificada fuera del margen de planificación. **PASS significa reproducción
del defecto, no corrección**; el script queda fuera de las suites normales.

`INVESTIGATION_SUITE=canonical INVESTIGATION_RUN=12 bash deployment/diagnostics/autodebit-25p02.sh`
ejecuta únicamente el archivo171 original, sin cambiar sus aserciones ni timeouts.
Once ejecuciones originales21/21; dos registraron deadlocks naturales en scanner.
El modo controlado cambia solo la elección de víctima del detector en su cluster;
no falsea errores, locks ni resultados SQL. Código runtime/tests existentes y
schemas185/004 intactos:1695 hashes previos sin diferencias. No nueva ejecución
P0/global/frontend/Admin ni nueva certificación financiera. Evidencia ignorada:
`artifacts/autodebit-25p02`. **NO-GO cierre del incidente**, propuesta no aplicada.
[Hallazgos, límites y comandos](../backend/docs/accounts/AUTODEBIT_25P02_INVESTIGATION.md).

## Socios/KYC/apertura185 —2026-11-02

PG completo1451 PASS/0 FAIL/0 SKIP (P0 y Financial E2E); focal24/24 con concurrentes
entre clientes/actores, replay y referencia histórica. Backend1145 PASS/225 PG SKIP
cubiertos por el runner PG, build PASS. Frontend verify:full1571/1571 y producción
PASS. Chromium6/6, WebKit2/2; mismos backend/API/roles/PG, sin mocks de decisión.

Comandos: `bash deployment/tests/upgrade-184-185-member-numbering.test.sh` (282 tablas
históricas, migrador, replay literal y restore); `bash deployment/tests/postgres-complete.test.sh`;
`bash deployment/tests/accounts-opening-ui-local.test.sh`; anteponer
`UI_E2E_BROWSER=webkit` para WebKit. Baseline canónico/instalación vacía/matriz y
compatibilidad184,185 PASS; rutas anteriores compuestas con evidencia184 archivada.
Admin: harness oficial `admin-panel-local.test.sh` Linux64/64 sobre principal185;
contrato184/1851/1, verificador del par7/7, build/sintaxis PASS.

El primer ensayo PG falló por cronología de la fixture180 (declaración creada antes
de cambiar a UTC−12); se aisló la empresa y ordenó su preparación, conservando las
aserciones. Otra pasada reprodujo el incidente previo25P02 del worker171; final
1451/1451 PASS, motor/tests171 intactos, causa no declarada resuelta. No se cuentan
esas pasadas como PASS. Tablet encontró429: se espera el presupuesto API, no se
amplía ni se desactiva. Suite Admin nativa falló por exigir fixture Linux; se ejecutó
la oficial Linux sin omisiones. Informe/capturas y límites en
[clientes/socios](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).

## Clientes/socios/apertura —2026-11-01

`deployment/tests/postgres-complete.test.sh`:1449 PASS/0 FAIL/0 SKIP, P0 y Financial
E2E incluidos; cuentas focal22/22. Nuevas pruebas en postgres-customer-accounts:
alta sin afiliación, preflight negativo/positivo, baja, duplicados concurrentes,
replay sin número pendiente y serie canónica compartida por productos/sucursales.
No se reemplazaron aserciones previas. Afiliación PENDING es un negativo de contrato,
no una funcionalidad implementada; vigencia temporal automática no añadida.
Backend1143 PASS/225 PG SKIP; frontend verify:full1568/1568; builds PASS.
`deployment/tests/accounts-opening-ui-local.test.sh`:6 Chromium/2 WebKit con
`UI_E2E_BROWSER=webkit`, datos/API/roles reales, membresía, documento, retorno,
solicitud y aprobación independiente. Capturas claras/oscuras, foco y overflow
local en `artifacts/client-lifecycle`.
Un ensayo inicial produjo25P02 en la prueba concurrente existente de débitos171;
no se reprodujo en tres pasadas posteriores y no se alteró el motor. No se presenta
ese incidente como corregido. Ver informe del módulo para los ensayos fallidos y límites.

## Habilitación de ahorro en revisión —2026-11-01

`backend/test/postgres-account-enablement-review.test.ts` (8+raíz, runtime no dueño):
overview `request`, reenvío/edición/borrador409 sin escritura, replay, concurrencia,
IN_REVIEW informativo, NEEDS_INFO→versión nueva con historial y documentos, retiro
como suspensión, concesión solo por Admin y renovación editable. Focal con la suite
174:27/27. `account-enablement-review-state.test.ts` cubre la regla pura. Specs del
componente32/32 (estados, solo lectura, retiro, subsanación,409, sondeo). Nuevo E2E
`e2e/accounts-configuration/enablement-states.e2e.ts` con estados SINTÉTICOS
interceptados y capturas (`ENABLEMENT_CAPTURE_DIR`); `enablement.e2e.ts` adaptado al
retiro. Un primer intento bloqueaba también RENEWAL_REVIEW y rompió la suite174:
se acotó la regla, sin relajar aserciones. Resultados en PROJECT_STATE.

## Lectura confinada macOS/Linux —2026-11-01

Desde el proyecto público:

```bash
(cd backend && node --import tsx --test test/institution-evidence-reader.portable.test.ts)
bash deployment/tests/institution-evidence-primitives.test.sh
```

macOS8/8 PASS sin mocks de filesystem: PDF/PNG/JPEG, traversal/tenant, symlinks,
hardlinks/permisos, integridad/tamaño, firma/MIME, FIFO y escritura concurrente.
Linux5/5 PASS conservando el archivo/aserciones originales; protocolo3/3 PASS.
Backend1142 PASS/224 PG SKIP; builds PASS. Integración en el checkout Admin:
`bash deployment/tests/savings-flow-local.test.sh`:2/2 Chromium/WebKit y11/11 Unix
PASS, incluida operación100DOP desechable. UI12/12 PASS con respuestas sintéticas.
Mac persistente: handshake firmado true y lectura/hash correctos de3 documentos
registrados (solo lectura técnica; sin constancia humana ni decisión automática).
No se ejecutan migraciones ni PG/P0 global por adaptación exclusiva de almacenamiento.

## Validación de experiencia de ahorro —2026-10-31

**NO-GO integral**, aunque las correcciones implementadas pasan regresión.
PostgreSQL principal completo1438 PASS/0 FAIL/0 SKIP (P0/Financial E2E incluidos);
Admin48/48, incluidos filtros antes de paginar, total con página vacía, inputs
inválidos, concurrencia/idempotencia de solicitudes y filtro de revisiones por
empresa. Backend público1132 PASS/0 FAIL/224 SKIP condicionales; Admin unitarias
8 PASS/3 SKIP PG ejecutados aparte. Builds backend público/Admin y frontend
público/Admin PASS; público verify:full1548/1548. Tras el último ajuste de texto
histórico público, typecheck/build PASS; no se repite la batería financiera por
ese cambio de presentación. E2E público Chromium12/12 y WebKit4/4; Admin16/16
incluye búsqueda «a», selección por nombre sin enviar UUID inválido y la cola de
ahorro, escritorio/tablet/móvil, temas y MFA. Los E2E UI preceden únicamente al
filtro tenantId del listado de solicitudes, cubierto después por PG48/48 y tipos.
No se presenta ninguna suite como el recorrido único OWNER→Admin→operación.

Capturas sintéticas Admin: `artifacts/savings-ux-final-e2e/`; públicas:
`algocredito/artifacts/savings-ux-public/`. Logs copiados a
`artifacts/savings-ux-evidence/` en Admin. Fuente de diagnósticos y pendientes:
[SAVINGS_UX_CLOSURE](../../algocredito-admin/docs/SAVINGS_UX_CLOSURE.md). Conservación byte a byte comprobada de
754 componentes DB originales; sin cambios a bases persistentes ni SQL certificado.

## Pruebas después del traslado Admin —2026-10-31

Resultado local: backend build PASS y **1132 PASS/0 FAIL/224 SKIP** condicionales;
frontend build PASS (avisos de presupuestos existentes). La única regresión
reproducida fue la ruta retirada `database/admin` en sql-references; se ajustó
el inventario al SQL principal, conservando todas sus aserciones. Runner
completo repetido PASS. Verificación byte a byte de los754 componentes DB
originales conservados en su propietario y de todo backend/src:PASS.

Backend/frontend públicos se verifican aquí. Las suites específicas del panel
se ejecutan desde `/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
Ver [evidencia y comandos Admin](../../algocredito-admin/docs/TESTING.md).
Las entradas históricas de integración177→178,178→179 y canal documental
redirigen al proyecto Admin; componen ambos checkouts en una copia temporal,
sin cargar .env ni modificar originales. Las rutas Admin de secciones históricas
inferiores pertenecen al monorepo anterior, no deben recrearse aquí.

El verificador estático SQL público ahora lee solo SQL principal; el SQL/Admin
se verifica en el proyecto propio y en la prueba cruzada. Se mantienen sus
aserciones y el recorrido completo de consultas del fuente público.

## Control de inmutabilidad desde la validación local

Antes de editar baselines/upgrades o aprobar otra versión, aplicar el
[control obligatorio](DATABASE_HISTORY_IMMUTABILITY.md). Una versión probada
localmente y todos sus componentes quedan congelados, con o sin commit.
Registrar evidencia de instalación limpia, rutas de upgrade e idempotencia de
la versión **nueva**, sin recalcular referencias históricas para obtener PASS.
Principal y Admin mantienen historias independientes. Esta obligación reutiliza
las suites y verificadores oficiales; no autoriza conectarse a producción.

Validación de esta regla documental (2026-10-31): integridad/política SQL
**13/13 PASS**, sin PostgreSQL. Instalaciones y upgrades **NO EJECUTADOS** en
esta tarea: no hay nueva migración ni cambio de ejecutores. No se certifican
los cambios paralelos existentes mediante esta revisión documental.


## Elegibilidad de ahorro decidida por Admin —2026-10-31

Solo clústeres desechables y datos sintéticos; sin `.env`, bases persistentes ni producción.
[Contrato, matriz y riesgos](SAVINGS_PLATFORM_ELIGIBILITY.md).

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/admin-panel-local.test.sh
bash deployment/tests/upgrade-179-180-savings-eligibility.test.sh
bash deployment/tests/admin-passkeys-migration.test.sh
bash deployment/tests/admin-history-prefix-upgrades.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
```

- `postgres-savings-platform-eligibility.test.ts` (12, runtime no dueño): ver el contrato §10.
  Focal con las suites de habilitación, seguridad161 e instituciones: 60/60.
- `postgres-admin-savings-eligibility.test.ts` (8) dentro del arnés Admin: **46/46**.
- `upgrade-179-180-savings-eligibility.test.sh`: siembra un estado179 con los servicios reales
  del commit `35ca74f` (`git archive`, `node_modules` enlazado; helper
  `backend/test/helpers/savings-eligibility-legacy-seed-179.ts`), inventario READ ONLY antes y
  después, rechazo sin ventana, upgrade oficial, huella de todas las tablas anteriores idéntica,
  clasificación A (transición) / B (pendiente) / C (sin solicitud), repetición idempotente,
  transición cerrada y runtime sin privilegios de decisión. PASS.
- Ajustes de pruebas existentes, sin relajar aserciones: las suites de cuentas conceden la
  elegibilidad con `test/helpers/platform-eligibility.ts` justo después de importar la firma o
  declarar; las de habilitación/seguridad/instituciones comprueban además que **antes** de la
  decisión no hay admisión (`PLATFORM_REVIEW_PENDING`). `admin-passkeys-migration` verifica
  ledger 1,2,3 y usa la versión futura 4 para el negativo de downgrade. El test de prefijos
  históricos deriva el destino del manifiesto en vez de fijar 179. El E2E de habilitación espera
  «pendiente de aprobación de AlgoCrédito».
- Defecto encontrado y corregido durante la implementación: `expectedSequence` nulo omitía la
  comprobación de concurrencia (RED con la prueba de secuencia nula).
- Orden de privilegios: `deployment/tests/restore-privileges-order.test.sh` crea una base con180
  aplicada por migración, la vuelca y restaura con `--no-privileges` (PUBLIC recupera EXECUTE),
  comprueba que `lib/effective-privileges-check.sql` lo rechaza, pasa `migrate.sh` (repone
  privilegios y luego verifica: verify180 certificado PASS) y detecta concesiones indebidas al
  runtime. RED con una copia del migrador en el orden anterior (verify180 falla sobre un esquema
  correcto); GREEN 4/4. El arnés de restauración repone privilegios antes de verificar, como
  `restore.sh`. **180 y Admin003 no se modificaron** para obtener estos resultados.
- Backend 1140 PASS/0 FAIL/228 SKIP (raíces PG aparte), typecheck, build, arquitectura 5/5;
  frontend `verify:full` 1547/1547 + spec180 nueva (habilitación 22/22); Admin tipos/build PASS;
  E2E configuración de cuentas Chromium 12/12 y WebKit 4/4; compatibilidad 40 rutas
  140–180 + negativos PASS (catálogo candidato, publicado después).
- Cierre seguro, sobre la 180 certificada restaurada y el migrador corregido: compatibilidad,
  instalación limpia, base vacía, historia v1/v2, matriz, prefijos 153–179, 179→180, 178→179,
  177→179, 175→176, orden de privilegios, backup/restore, `accounts-recovery-local`
  (`restore.sh --into-env`), Admin 1→2→3, Admin 46/46, PostgreSQL completo 1438/0/4, contratos,
  par de releases, flujo/empaquetado Admin: PASS. Debian (contenedor local, bash5):
  `role-separation-local`, `update-rollback`, `failure-paths` 31 y `install-flow` 9: PASS
  (`role-separation-local` no arranca en macOS: bash3.2). Ensayo `admin-deploy-local` 37/37 con
  paquete de ensayo; con el `algocredito-admin-1.4.9` publicado falla en `restore-rehearsal`
  (Admin3 no admitido, corregido en `admin-deploy.sh`). Ajustes de arneses sin relajar
  aserciones: destino derivado del manifiesto (`admin-deploy-local`, prefijos), huella solo de
  tablas previas al upgrade, revisión Admin simulada tras declaración renovada en la
  recuperación.

## Parche de seguridad sobre 1.4.8 —2026-10-31

Patch aplicado sobre HEAD `35ca74f` en un worktree desacoplado (sin commits; `node_modules`
enlazados porque los lockfiles coinciden; baselines no versionados copiados del repositorio).
PostgreSQL completo 1414 PASS/0 FAIL/1 SKIP; Admin 25/25; backend 1130/0/223, typecheck,
build y arquitectura; frontend `verify:full` 1534/1534. `package-admin.sh --allow-dirty` (con
pruebas) + `admin-deploy-local` 32/32 con `ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=1`; `update-rollback`,
`install-flow` y `failure-paths` en el contenedor Debian sobre una copia sin `.git`;
`mvp-release-pair` y `deployment-contract` PASS. `package-release.sh` público no se ejecutó:
rechaza árboles con cambios y no se permite commit. Árbol principal: Admin 38/38 tras añadir el
caso de cambio de roles. [Informe](../deployment/reports/security-patch-1.4.8-2026-10-31.md).

## Auditoría de autoridad administrativa —2026-10-31

Solo clústeres desechables, roles reales separados y datos sintéticos; sin `.env`, bases
persistentes ni producción. [Informe, matriz y riesgos](ADMIN_SECURITY_AUTHORITY_AUDIT.md).

- `backend/test/postgres-platform-authority-boundary.test.ts` (runtime real del arnés): sin
  dueño/BYPASSRLS/membresías, sin EXECUTE del contrato179 aun con GUC falsificados, sin UPDATE de
  columnas de revisión de plataforma, sin escritura de autorizaciones firmadas/catálogos/
  instalación, sin puente Admin, inventario de SECURITY DEFINER con `search_path` fijo y ninguno
  ejecutable por PUBLIC. 7/7; RED con los privilegios anteriores (`reviewed_by_platform`).
- `backend/test/postgres-member-identity-takeover.test.ts`: membresía desactivada en otra
  empresa bloquea correo/usuario/contraseña (409); cambio legítimo invalida enlaces y deja
  `MEMBER_LOGIN_IDENTITY_CHANGED` sin correos; cambio de nombre no. 3/3; RED 3/3 con el servicio
  anterior. RED previo en SQL: el runtime aprobó una institución (`APPROVED|2`).
- `postgres-admin-panel.test.ts`: cinco escenarios nuevos (cabeceras/cookies/asignación masiva,
  borrado de solicitudes y auditoría, cuenta propia, enfriamiento, caducidad + aprobador
  desactivado + enlaces invalidados + huella financiera intacta + repetición sin efecto, rol
  concedido por el solicitante). Usan un servidor Admin propio con límite de ingresos 200 y
  administradores nuevos: pruebas anteriores revocan roles/sesiones y el límite real (20) ya
  está consumido; el límite real no cambia. Admin + passkeys **37/37**. RED con salvaguardas
  neutralizadas: 4 fallos (cuenta propia, enfriamiento, segregación, raíz) y 2 (caducidad, raíz).
- `internal-platform.test.ts` 11/11 (rutas institucionales 410 sin efecto, servicio sin
  escrituras). `postgres-account-institution-links.test.ts` decide por el contrato179 con la
  comprobación de integridad del custodio; las aserciones de SQL directo exigen el error de
  privilegio y conservan la de la guarda con más privilegios.
  `upgrade-175-176-account-operating-institution.test.sh` exige UPDATE por columnas y que el
  runtime no escriba la revisión de plataforma: PASS.

```bash
bash deployment/tests/admin-panel-local.test.sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-175-176-account-operating-institution.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/role-separation-local.test.sh   # bash 4+: se ejecutó en el contenedor Debian local
```

Resultados: PostgreSQL completo **1425 PASS/0 FAIL/3 SKIP** (raíces Admin y Linux, ejecutadas
aparte), P0-2/P0-3/P0-4 y 176 incluidos. Una primera corrida dio 1424/1 FAIL en
`postgres-frequency-regression` MONTHLY (fixture dependiente de la fecha, corregido abajo). Backend 1140 PASS/0 FAIL/226 SKIP, typecheck/build y
arquitectura 5/5 PASS; frontend utilidades 63/63 y typecheck PASS; backup/restore runtime PASS;
separación de roles PASS en Debian. `institution-evidence-integrated` (Linux) y E2E del panel no
se repitieron: el camino de aprobación no cambió y el arnés Admin lo cubre. Producción NOT RUN.

### Fixture MONTHLY dependiente del día —2026-10-31

`postgres-frequency-regression` exige que la cuota #3 venza hoy (UTC-12). Con la regla MONTHLY
vigente, que conserva el día ya ajustado (31 ago → 30 sep → 30 oct), ninguna cadena de dos
cuotas mensuales llega a ciertos días: 73 entre 2024 y 2030 (p. ej. 31 oct, 29–31 mar, 31 dic).
El fixture lanzaba antes de tocar la base. Corrección autorizada por el propietario, solo en
la prueba: esos días el reloj de la prueba (`postgres-test-clock`: JS y `CURRENT_TIMESTAMP`
de pg.Client, como la prueba semanal) se fija en el día alcanzable anterior más cercano (≤3
días) a las 11:00 de UTC-12. Aserciones, importes, regla de calendario y servicios intactos;
WEEKLY/BIWEEKLY y los días alcanzables siguen usando la fecha real. RED: FAIL el 31/10/2026.
GREEN: 3/3 ese día; MONTHLY también 1/1 simulando como hoy 31/03/2027 y 31/12/2026 (reloj fijado
a meses de la fecha real, lo que confirma que los servicios del flujo lo respetan); cobertura
2024–2030 sin días sin fecha alcanzable a ≤7 días; PostgreSQL completo 1425/0/3.

## Revisión documental y aprobación institucional integrada —2026-10-31

Entorno nuevo/desechable Linux Node24/PostgreSQL17 con procesos reales bajo UIDs distintos,
roles SCRAM y dos bases segregadas. No .env/expedientes/bases persistentes. El E2E aprueba
una representación176/177 válida por la función179; no invoca un sustituto ni relaja P0.

```bash
EVIDENCE_BROWSER_TEST=1 bash deployment/tests/institution-evidence-integrated.test.sh
bash deployment/tests/institution-evidence-primitives.test.sh
bash deployment/tests/admin-panel-local.test.sh
```

Integrado12/12, sin skips; Chromium2/2 y WebKit2/2 descargan bytes, registran constancia
y confirman APPROVED/version2 en PostgreSQL. Casos: otro tenant/documento/institución,
archivo ausente/alterado/symlink, solicitud obsoleta, RBAC, sesión revocada, actor inactivo,
reauth vencida, conflicto, HMAC incorrecto/alterado/vencido, replay antes/después de reinicio,
SIGKILL/socket obsoleto, caída/recuperación, constancias obsoletas/correcciones, invalidación
persistente aun restaurando bytes, nuevas descargas obligatorias, auditoría fallida con
rollback, aprobación concurrente sin doble transición, rechazo/revocación, audit append-only,
CONNECT cruzado/SELECT financiero denegados y TCP público404. Transporte: clave vencida y
rotación, concurrencia limitada, respuesta parcial/MAC incorrecta rechazadas. Lector Linux
5/5 y protocolo3/3 complementarios; no sustituyen el E2E integrado.

Backend1138 PASS/0 FAIL/224 SKIP, build PASS; regresión principal1414 PASS/0 FAIL/3 SKIP
(raíces Admin/Linux separadas), P0 y Financial E2E
incluidos; Admin32/32 y UI existente16/16. Ensayo oficial de paquete/release37/37 sobre clúster
nuevo: preflight, schemas, backup/restore, update/rollback, identidad y permisos. Sin cambios
de asserts financieros ni migraciones. El preparador real se prueba en contenedor con
systemctl simulado; no acredita un reboot real. Producción/VPN/Internet reales NOT RUN.
[Componentes, resultados detallados y contrato de compatibilidad](ADMIN_INSTITUTION_EVIDENCE_REVIEW.md).

## Recuperación pública de contraseña —2026-10-31

Solo recursos desechables: PostgreSQL de clúster nuevo, SMTP local con TLS y certificado
efímero (openssl, `tls.setDefaultCACertificates` solo en el proceso de prueba), sin `.env`,
sin cuentas ni correo reales. [Contrato](../backend/docs/PASSWORD_RECOVERY.md).

- `backend/test/platform-mail-recovery.test.ts` (5, sin base): multipart/alternative y RFC 2047,
  texto anterior intacto, plantillas sin datos sensibles/recursos remotos y con nombre escapado,
  origen canónico del enlace, entrega TLS real, un reintento ante saludo rechazado, `FAILED`
  sin reintento ante certificado no confiable y con puerto cerrado.
- `backend/test/postgres-password-recovery.test.ts` (10+raíz, API real/DPoP): respuesta idéntica
  y sin esperar al SMTP (retraso 800 ms) para correo existente/inexistente, solo hash, auditoría
  sin token, `no-store`/`no-referrer`; enlace válido/manipulado/reemplazado/vencido/usado; dos
  `complete` simultáneos → un 204 y un `USED`; sesión anterior 401, contraseña anterior 401,
  nueva 200; usuario en dos empresas (política más estricta, sesiones/auditoría en ambas,
  aislamiento); MFA exigido tras recuperar; cuenta desactivada; solicitudes simultáneas y tope
  3/h; fallo SMTP → `FAILED`; tope 10/h por IP; 429 del limitador; ningún token en registros.
  Ejecutado focal 11/11 y dentro de la suite completa.
- `mvp-public-availability`: `/verify` también 503 con correo deshabilitado.
- Frontend: `password-recovery.page.spec.ts` (15, con `RouterTestingHarness` y ubicación
  simulada) y `auth.interceptor.spec.ts` (+1). RED reproducido del interceptor (rutas tratadas
  como protegidas: sin sesión no se enviaba la petición) y del token mal formado.
- E2E `frontend/e2e/password-recovery/recovery.e2e.ts` con el arnés local
  (`RECOVERY_UI_E2E=1`, correo en `spool` privado del arnés): enlace desde el acceso, respuesta
  genérica, enlace manipulado, token retirado de la URL, política, mostrar/ocultar, enlace usado,
  contraseña anterior rechazada y acceso con la nueva. Chromium 3/3 y WebKit 3/3 (escritorio,
  tableta, móvil); capturas claro/oscuro en `/tmp/algocredito-recovery-ux/`. Los primeros
  intentos fallaron por el defecto del interceptor y por el fragmento reescrito por el router;
  ambos corregidos en el producto, no en la prueba.
- Admin `admin-panel-local` 32/32 (recuperación iniciada por soporte, segregación con reset MFA).

```bash
(cd backend && npm run test:build && npm run build && npm run test:architecture)
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/admin-panel-local.test.sh
(cd frontend && npm run verify:full)
RECOVERY_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.recovery.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
UI_E2E_BROWSER=webkit RECOVERY_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.recovery.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Resultados: backend 1137 PASS/0 FAIL/223 SKIP (raíces PostgreSQL ejecutadas aparte), build y
arquitectura 5/5 PASS; frontend `verify:full` 1547/1547 y build PASS; PostgreSQL completo
1414 PASS/0 FAIL/2 SKIP (raíces Admin, ejecutadas aparte 32/32), P0 y Financial E2E incluidos. Entregabilidad SMTP real y producción: NOT RUN.

Instalador (`PLATFORM_*`): `deployment/tests/platform-mail-install.test.sh` ejecuta `install.sh
--dry-run` real y renderiza la sección de correo de `app.env.j2` con el filtro `quote` de Ansible.
Cubre disabled por omisión, SMTP con y sin autenticación, contraseña ausente en no interactivo
(64), modo/servidor/puerto/TLS/remitente inválidos y `spool` (65), contraseña rechazada en
`install.answers`, conservación del SMTP y su contraseña al reinstalar, `disabled` que lo apaga,
contraseña nunca impresa y valores con `;&$` leídos con `source`. Necesita bash ≥4 (este Mac
solo tiene 3.2): se ejecutó en el contenedor Debian local `algocredito-evidence-test-tools`
con Jinja2 añadido por `PYTHONPATH`, todo PASS. Mutaciones (sin conservar el `.env`, contraseña
sin comillas) dan FAIL. Regresiones en el mismo contenedor: `about-links`,
`install-state-machine`, `rebranding-contract`, `nginx-render`, `production-readiness-contract`
PASS; `install-flow` 9 escenarios PASS como uid1000 (como root falla su caso «Ejecuta con sudo»,
igual con los archivos de HEAD); `install-layout` PASS sobre copia sin `__pycache__` (con la
caché local falla, defecto de arnés ya conocido). `deployment-contract` PASS en macOS (45 OK,
Jinja2 en venv temporal); en el contenedor se detiene en `pg_stat_statements` también con HEAD.
`artifact-hygiene` conserva su FAIL previo (`app-supervision.service.j2`).

```bash
bash deployment/tests/platform-mail-install.test.sh   # bash 4+ y, opcional, JINJA_PYTHON con jinja2
```

## Admin: presentación y Passkeys —2026-10-31

Todo PostgreSQL se ejecutó en clústeres nuevos/desechables; sin `.env` público ni bases
persistentes. `postgres-admin-passkeys.test.ts`:11 casos + raíz, firmas ES256 reales con
fixture criptográfica desechable. Junto con la suite Admin previa:32 PASS/0 FAIL/0 SKIP.
Incluye inscripción inicial reciente, CSRF/origen, lista sin claves, desafíos de un uso,
otra cuenta/sesión, vencimiento/versiones, UV/RP/origen/handle/contador inválidos,
login passwordless/permisos, reauth propia, renombre/revocación, límite concurrente,
llaves sincronizadas, cuenta bloqueada/desactivada y sesiones invalidadas. Fallo de
auditoría inducido revierte inscripción, contador y creación de sesión, conservando
el consumo del desafío. Las excepciones sintéticas de auditoría son esperadas.

`admin-passkeys-migration.test.sh`:Admin1 poblado→2 conserva byte a byte usuarios,
campos de sesiones anteriores y ledger1; añade provenance PASSWORD_TOTP, repite sin
cambios y rechaza checksum2/DDL alterados y downgrade. Historia178→179 ensayada con
migrador oficial, copia Admin2 por columnas históricas, bigint y huellas financieras
conservados, MFA original y negativos de recibo/clave PASS. Archivos SQL1 y migraciones
principales sin modificaciones. Admin baseline es su manifiesto DDL/ledger propio.

E2E real:11 PASS, sin mocks del API/DB; Chromium escritorio/tablet/móvil y WebKit
escritorio/móvil. Navegación de todos los módulos, temas, ausencia de desbordamiento,
TOTP, verificación/segregación de solicitudes y reauth preservados. Chromium escritorio
usa CTAP2.1 virtual discoverable+UV para registro, renombre, reauth, nuevo login y
revocación. Una cancelación del navegador se simula con NotAllowedError y se comprueba
que conserva la sesión; el resto de ceremonias usa el autenticador del navegador.
Capturas finales con transiciones desactivadas para inspección clara/oscura.

Ajustes del arnés necesarios: selectores exactos separan «Confirmar» de «Confirmar con
llave de acceso»; auxiliares/fixture compartidos con cuenta Passkey independiente;
solo el servidor E2E usa límite200 para la matriz que supera20 ingresos desde una IP
(el default real sigue20). El test de red espera hasta2s la persistencia de auditoría
asíncrona, manteniendo su assertion original ≥3; se reprodujo su carrera de lectura en
runs iniciales. El intento inicial sobre127.0.0.1 produjo SecurityError real y se
corrigió a localhost/RP configurado, rechazando IP en backend/interfaz. No se relajaron
controles ni pruebas financieras. Los fallos de importación/selectores de los auxiliares
nuevos se corrigieron antes de la matriz final. ChromeHeadless público requirió señalar
CHROME_BIN al Chromium instalado; no hubo cambios de configuración productiva por ello.

Regresiones: backend1129 PASS/0 FAIL/222 SKIP; PG completo1403 PASS/0 FAIL/2 SKIP
(raíces Admin, ejecutadas aparte), incluyendo P0/Financial E2E. Público verify:full,
1534 pruebas y build PASS; Admin tipos/build PASS dentro de su presupuesto. Warnings
CSS previos del frontend público conservados. Paquete oficial generado dirty solo de
ensayo, con pruebas backend, build, manifiesto/checksums y scanner sin secretos.
Ensayo de instalación/backup/restore/update/rollback37/37, huella principal idéntica y
readiness público200; verificadores seleccionan schema1/2 según respaldo. Control de
flujo6/6 y empaquetado/compatibilidad5/5. No se reejecutó red Debian por no cambiar sus
reglas/plantillas. Dispositivo físico y smoke en dominio real: NOT RUN.

```bash
bash deployment/tests/admin-passkeys-migration.test.sh
bash deployment/tests/admin-panel-local.test.sh
ADMIN_UI_E2E=1 ADMIN_E2E_OUTPUT="$PWD/artifacts/admin-visual-passkeys-2026-10-31/browser" bash deployment/tests/admin-panel-local.test.sh
bash deployment/tests/upgrade-178-179-independent-admin.test.sh
bash deployment/tests/postgres-complete.test.sh
# backend: npm run test:build && npm run build
# frontend: CHROME_BIN=<Chromium instalado> npm run verify:full
# frontend/admin: ../node_modules/.bin/ng build
# frontend/admin: ../node_modules/.bin/tsc --noEmit -p tsconfig.app.json --noUnusedLocals --noUnusedParameters
# paquete trial: bash deployment/admin/scripts/package-admin.sh --allow-dirty --output <temporal>
# ADMIN_DEPLOY_PACKAGE=<paquete-trial> bash deployment/tests/admin-deploy-local.test.sh
```

Logs/capturas locales ignorados por Git: `artifacts/admin-visual-passkeys-2026-10-31/`.
Contrato y límites de autorización: [ADMIN_PANEL](ADMIN_PANEL.md). No equivale a
certificación productiva ni aplica migraciones a una instalación existente.

## Instalación integrada y conservación de upgrades Admin —cierre2026-10-31

Pruebas de control de flujo6/6: instalación completa tras salud del API, pendiente sin
publicación, reanudación sin provisión/migración, rechazo de URL insegura antes de
escrituras, fallo de red sin declarar éxito y opciones de red rechazadas por update.
Ensayo oficial de paquete en PostgreSQL desechable37/37: respaldo/restore, update A→B,
NO_CHANGE, update roto recuperado a B, rollback A/B, login/TOTP y segregación reales.
Se comparan contenidos y permisos de env, TLS, Nginx, redes y unidad persistente antes y
después; se verifican los archivos TLS en backups0600/checksums y el bloqueo si faltan.
La huella de todas las tablas principales se conserva; readiness público200 sin rutas Admin.
También se prueba el respaldo TLS de vhosts manuales anteriores, sin crear registros ni
cambiar configuración. Empaquetado/compatibilidad5/5. Red Debian12.15 y13.7:25/25 por
versión,0 fallos. El cierre se ejecutó sobre copia fija de los scripts; un intento previo
del arnés se descartó por editarlo durante su ejecución, sin declararlo PASS.
Logs finales en `artifacts/admin-installation-2026-10-31/` (ignorados por Git).

```bash
python3 deployment/tests/admin-install-flow.test.py
python3 deployment/tests/admin-package-layout.test.py
ADMIN_DEPLOY_PACKAGE=<paquete-de-ensayo> bash deployment/tests/admin-deploy-local.test.sh
bash deployment/tests/admin-network-debian.test.sh
```

El arnés Debian usa Nginx/nft/HTTPS reales en redes de contenedores desechables. Las
llamadas systemctl se sustituyen porque Docker no ejecuta systemd como PID1; las
unidades pasan `systemd-analyze verify`. El backend HTTP de esa prueba es sintético;
el backend Node24 real, PostgreSQL y el upgrade se verifican en el ensayo anterior.
Incluye simulación sin archivos, configuración local con SAN, varias redes sin reemitir
TLS, recuperación ante recarga Nginx o reinicio API fallidos, IP/certificado incompatibles,
frontend esperado, clientes autorizados/denegados y puertos API/PG bloqueados.
No certifica VPN, NAT, IPv6 ni arranque del servidor real.

Los paquetes generados en esta tarea son dirty y únicamente de ensayo, sin saltar las
guardas productivas. No se modifican reglas financieras ni datos persistentes. No se
repite la suite financiera porque el cambio afecta exclusivamente a despliegue Admin.

## Instalador Admin y recuperación local TOTP —2026-10-30

Autorización específica del propietario; solo pruebas locales y bases desechables.
Regresión del SQL temporal privado en Debian13: denegación original reproducida y
lectura por stdin aprobada, manteniendo0700. PostgreSQL Admin20/20 PASS, incluida CLI
interactiva por pseudoterminal con datos sintéticos: factor nuevo, revocación de
ACTIVE/MFA_PENDING, rechazo del factor anterior y anti-replay. Contraseña, roles y
estado conservados. Negativos: contraseña/código incorrectos, bloqueo/deshabilitación,
rollback total al fallar auditoría. CLI sin terminal rechazada antes de emitir secretos.
Backend1129 PASS/0 FAIL/221 SKIP y compilación PASS. Sin modificaciones financieras,
migraciones nuevas ni pruebas sobre bases persistentes. No se repite la batería
financiera porque el cambio está limitado a la herramienta local de seguridad Admin.

```bash
bash deployment/tests/admin-private-sql-input.test.sh
bash deployment/tests/admin-panel-local.test.sh
(cd backend && npm run test:build && npm run build)
python3 deployment/tests/admin-package-layout.test.py
```

El helper `admin-mfa-recovery-pty.py` solo admite
`APP_TEST_DISPOSABLE_DATABASE=1`; su factor sintético se mantiene en memoria.
No utilizar secretos reales ni grabar la recuperación operativa.

Nombres de paquetes: extractor real3/3 PASS (versión sola, formato anterior, negativos
de path traversal/raíz múltiple/sufijo inválido). Ensayo oficial de empaquetado Admin
en `/tmp/algocredito-admin-recovery-packaging`: nombre y carpeta
`algocredito-admin-1.4.8`, SHA externo coherente, `releaseId` interno conservado.
Primer build ejecutó pruebas; regeneración por adaptación del extractor omite repetir
esa suite sin cambios (`--skip-tests` solo en este ensayo). Ambos usan `--allow-dirty`:
**NO son paquetes para desplegar**. La entrega definitiva requiere commit revisado,
árbol limpio y empaquetadores normales sin esas opciones; no se hace commit en esta tarea.

## Cierre definitivo del par1.4.7 —2026-10-30

Autorizados revisión, commit local controlado y empaquetado limpio. Menú vigente aprobado
por shell y tests unitarios; solo se actualiza la expectativa histórica. WebKit36/36 y
Chromium36/36 (incluido accesos rápidos), sin eliminar/omitir aserciones. El launcher usa
Chromium de Playwright, sin depender de Google Chrome instalado. Backend1128/0, frontend1534,
Admin19/19+UI10/10, PostgreSQL1403/0 FAIL/1 SKIP (Admin aparte), P0/Financial E2E incluidos.
Backup/restore, instalación limpia179 y audit fuentes0. Detalle y logs en el informe de preparación.

```bash
UI_E2E_BROWSER=webkit bash deployment/tests/loans-ui-local.test.sh
bash deployment/tests/loans-ui-local.test.sh
python3 deployment/tests/mvp-release-pair.test.py
bash deployment/tests/postgres-complete.test.sh
ADMIN_UI_E2E=1 ADMIN_E2E_DISABLED_MAIL=1 bash deployment/tests/admin-panel-local.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/admin-network-debian.test.sh
```

El arnés de paquetes Admin ahora añade rechazo175 sin retirar177. Su negativo dirty usa
una copia temporal independiente: no presupone que el paquete recibido sea dirty ni cambia
el archivo productivo. Cuando el paquete es limpio, prueba además aceptación sin override
fuera de selftest; el ensayo completo limpio contiene33 comprobaciones. El fallo anterior
se reprodujo antes de corregirlo; no se eliminan ni relajan los dos negativos originales. Para el resultado posterior
al commit, par limpio, reproducibilidad y audit de runtimes extraídos, consultar
`artifacts/final-release-1.4.7-2026-10-30/FINAL-REPORT.json`; nunca sustituir el respaldo o la
VPN productivos con estos ensayos. El empaquetado oficial exige árbol limpio y pruebas;
no se permite allow-dirty/skip-tests para el par definitivo.


## Compatibilidad Zod4 —2026-10-30

Corrección autorizada de validadores, sin cambios económicos ni SQL. Evidencia vigente y
límites en PROJECT_STATE y en el [informe Zod](../deployment/reports/zod-release-closure-2026-10-30.md).

```bash
(cd backend && npm run test:build -- --test-concurrency=2 && npm run build && npm audit --omit=dev)
bash deployment/tests/postgres-complete.test.sh
ADMIN_UI_E2E=1 ADMIN_E2E_DISABLED_MAIL=1 bash deployment/tests/admin-panel-local.test.sh
(cd frontend && npm run verify:full && npm audit --omit=dev)
node backend/scripts/check-zod-equivalence.mjs /tmp/algocredito-zod3-reference.<id>/backend <evidencia>
bash deployment/tests/zod-products-equivalence.test.sh /tmp/algocredito-zod3-reference.<id>/backend
UI_E2E_BROWSER=webkit bash deployment/tests/loans-ui-local.test.sh
bash deployment/tests/accounts-ui-local.test.sh
python3 deployment/tests/mvp-release-pair.test.py
```

La referencia3.25.76 se conserva fuera del producto. El corpus compara resultados y
rechazos, no bytes internos de issues de Zod. Se mantiene el formato de errores de
aplicación y los mensajes personalizados. La prueba PostgreSQL de PATCH verifica todas
las columnas de negocio y los cambios habituales de versión/actor/auditoría por separado.
No usar hooks de npm test contra bases del operador. Los empaquetadores aíslan fuentes;
el componente público y Admin prueban Zod4.6.7 efectivo, audit0 y rechazo acotado de10.000
entradas inválidas. Los paquetes definitivos requieren commit autorizado.
El corte MVP inferior conserva su evidencia histórica; su bloqueo Zod está resuelto.


## Cierre mínimo MVP1.4.7 —2026-10-29

Sin nuevas migraciones ni cambios financieros. Backend1122 PASS/0 FAIL/220 SKIP;
frontend verify:full1534 PASS y build. Admin19/19 sobre dos bases desechables, con
bloqueos API de recuperación sin entrega, archivos privados y aprobación; login/TOTP,
roles, trials y segregación conservados. Diez recorridos Chromium/WebKit en modo correo
spool y diez con correo disabled; el segundo comprueba ausencia de envío en la interfaz
mientras el reset MFA con verificación independiente sigue disponible.

```bash
(cd backend && npm run test:build -- --test-concurrency=2)
ADMIN_UI_E2E=1 ADMIN_E2E_DISABLED_MAIL=1 bash deployment/tests/admin-panel-local.test.sh
python3 deployment/tests/mvp-release-pair.test.py
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/mvp-admin-restore-root.test.sh
ADMIN_DEPLOY_PACKAGE=<candidato> bash deployment/tests/admin-deploy-local.test.sh
bash deployment/tests/admin-network-debian.test.sh
```

El ensayo de despliegue ahora restaura el par principal/Admin, coteja un recibo real
sintético contra su intención, rechaza un par incoherente con SHA válidos y la ausencia
del respaldo principal. Ninguna simulación sustituye el respaldo productivo pendiente.
La prueba de paquetes dirty cubre también el override fuera de selftest. El rollback
público debe ejecutarse en el objetivo Debian/Bash5/Node24: Bash3.2 de este Mac falla
por un array vacío bajo nounset; el mismo test pasa en Debian13/Node24 sin cambiar aserciones.

Segunda ejecución tras los parches compatibles: backend1122/0 y frontend1534/1534;
regresión HTTP con gzip malformado400 y health posterior200. Restore como root en Debian13
PASS con respaldos0700/0600, sin conceder lectura a postgres. Auditoría final frontend0,
backend1 HIGH Zod3.25.76. La prueba aislada sobre `products.schemas.ts` reproduce que4.6.7
materializa defaults omitidos del PATCH y alteraría cargos, rangos y mora en el merge.
No se actualizó Zod3 ni se adaptaron validadores financieros: requiere autorización puntual
bajo la política protegida y recertificación; **NO-GO técnico** hasta resolverlo.

No se repite la suite financiera completa: no cambian los archivos financieros ni SQL
respecto al snapshot de entrada; se conserva evidencia vigente1402/0 del estado anterior.
El scanner de secretos revisa el conjunto pendiente completo y distingue fixtures/ejemplos.
Paquetes definitivos y GO productivo siguen pendientes del commit autorizado y evidencia
real del servidor. [Informe MVP](../deployment/reports/mvp-production-closure-2026-10-29.md).

## Preparación del despliegue productivo (público + Admin) — 2026-10-29

Todo en recursos desechables; nunca producción, `backend/.env` ni bases persistentes.
Guía y GO/NO-GO: [deployment/admin/README.md](../deployment/admin/README.md) ·
[informe](../deployment/reports/production-deployment-preparation-2026-10-29.md).

```bash
deployment/admin/scripts/package-admin.sh --output <dir>            # árbol limpio; --allow-dirty solo para ensayo
ADMIN_DEPLOY_PACKAGE=<dir>/algocredito-admin-*.tar.gz bash deployment/tests/admin-deploy-local.test.sh
bash deployment/tests/admin-network-debian.test.sh                   # Docker: debian:bookworm y debian:trixie
python3 deployment/tests/admin-network-render.test.py                # con Jinja2; nginx/nft reales solo en Linux
(cd backend && node --import tsx --test test/admin-process-role.test.ts)
```

- **`admin-deploy-local`** (29 comprobaciones) necesita PostgreSQL17, Node24, curl, `lsof` y
  Jinja2 en `python3` (en macOS, un venv temporal en `PATH`). Prueba:
  - principal 177→179 con `migrate.sh`;
  - `admin-deploy.sh` real bajo `APP_DEPLOY_SELFTEST=1` y `APP_ROOT_PREFIX`; el servicio es
    el proceso `node` real del release;
  - roles con contraseña SCRAM real;
  - login con TOTP, backup y restauración, update, vuelta automática, rollback, fallos y
    deriva de permisos.

  Ejecutar con un paquete construido por `package-admin.sh`; `gitDirty` se acepta solo ahí
  (`ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=1`).
- **`admin-network-debian`** necesita Docker e imágenes oficiales. Aplica la tabla nftables
  solo en el espacio de red del contenedor, nunca en el host. No prueba systemd como PID 1
  ni IPv6.
- **`update-rollback` del público** copia `deployment/scripts` con su caché Python ignorada.
  Si existe `deployment/scripts/lib/__pycache__`, el primer update falla; ejecutarlo en una
  copia sin cachés (`rsync --exclude __pycache__`). Es un fallo conocido del arnés.
- **`artifact-hygiene`** falla de antemano por `app-supervision.service.j2` sin referencia en
  Ansible (árbol 1.4.7). Pendiente aparte.

Resultados (29/10):

| Suite | Resultado |
|---|---|
| Ensayo Admin con el paquete final | 29/29 PASS |
| Debian 12 y 13 | 15/15 PASS cada uno |
| Paquete | Reproducible (bytes idénticos en dos builds) |
| Backend `test:build` | 1119 PASS / 0 FAIL / 220 SKIP |
| `admin-panel-local` | 18/18 |
| `deployment-contract` | PASS |
| `admin-network-render` | PASS |
| PostgreSQL completo | 1402 PASS / 0 FAIL / 1 SKIP |
| `update-rollback` público (Debian 13, Node 24) | PASS |

## Transición local persistente179/Admin1 — 2026-10-29

Aplicación real a PostgreSQL local, no un arnés. Antes de cambiar nada: respaldo con
SHA-256 y restauración en clúster desechable (285 huellas idénticas). Después: huellas
tabla/secuencia (rol de respaldo, UTC, sin tablas temporales porque el aislamiento retira
TEMP) con solo las diferencias esperadas de179; ledger≤178, RLS/FORCE y políticas
iguales; conexiones cruzadas reales rechazadas; readiness y workers; autocomprobaciones
del API Admin. Los arneses usan `rg`: en macOS sin Homebrew, enlazar el ripgrep de VS Code
en un PATH temporal (sin él `upgrade-178-179` falla por `rg: command not found`, no por la
transición). Resultados en el [informe](../deployment/reports/local-schema179-admin1-applied-2026-10-29.md).

## AlgoCrédito Admin independiente — principal179/Admin1 (2026-10-29)

Todo en clústeres PostgreSQL nuevos/destruidos, loopback, roles dueños/runtime/puente
reales. Nunca backend/.env ni PostgreSQL persistente.

```bash
bash deployment/tests/admin-panel-local.test.sh
ADMIN_UI_E2E=1 bash deployment/tests/admin-panel-local.test.sh
bash deployment/tests/upgrade-178-179-independent-admin.test.sh
ADMIN_TRANSITION_SOURCE_HISTORY=1 bash deployment/tests/upgrade-178-179-independent-admin.test.sh
bash deployment/tests/upgrade-177-179-independent-admin.test.sh
bash deployment/tests/admin-history-prefix-upgrades.test.sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/baseline-compatibility.test.sh
```

El arnés Admin conserva las16 pruebas previas y añade corte de sesiones ACTIVE/MFA_PENDING y fallo de confirmación entre bases:
efecto confirmado, estado administrativo pendiente, cancelación409 y reintento sin duplicado.
Prueba conexiones cruzadas42501, puente sin datos financieros/secrets, sesiones/MFA/CSRF,
RBAC, revisión independiente, trials, suspensión, desbloqueo y bitácora append-only.
El E2E usa el dueño administrativo exclusivamente para envejecer la reautenticación
sintética; mantiene todas las aserciones y cinco proyectos Chromium/WebKit.

El upgrade poblado178→179 usa el migrador oficial en mantenimiento, historia de préstamo
cancelado, token público, MFA cifrado, sesiones antiguas, eventos e ID mayor que2^53.
Comprueba copia exacta/repetición, rechazo de clave MFA incorrecta y recibo alterado,
corte de sesiones incluso con destino preparado antes, ledger178 intacto y huellas de
todas las tablas/secuencias previas no administrativas iguales. La prueba de177→178
histórica usa el helper178 archivado, nunca los privilegios actuales contra principal.

El scanner de referencias SQL ahora descubre también `database/admin/*.sql`; conserva
sus aserciones. No se reducen pruebas financieras. Resultados vigentes: PROJECT_STATE e
informe de separación. Red/SMTP reales y despliegue no se heredan de estos ensayos.

## Upgrade persistente local176→177 — 2026-10-29

Aplicación local expresamente autorizada, no una repetición de la suite financiera.
Preflight177 READ ONLY y verify globales/81 contextos, respaldo RLS con snapshot
único, restauración real (20.275 huellas/22.938 filas idénticas,1.050 FK sin
violaciones), ensayo177, migrador local oficial solo177 y checksums PASS.
177/177 sin huecos/pendientes;20.275 huellas anteriores iguales después de aplicar,
13.536 financieras/comerciales iguales tras reiniciar. ReadinessHTTP200 y cuatro
workers sin fallos. No cambios de roles/.env ni datos para superar preflight.
[Informe y respaldo privado](../deployment/reports/local-schema177-applied-2026-10-29.md).


## Operadora única — 2026-10-28

Contrato y límites: [SINGLE_FINANCIAL_OPERATOR](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).
Usar únicamente los arneses desechables; no cargar backend/.env ni ejecutar los
scripts de limpieza de la base de desarrollo. En esta Mac, añadir Node24 y
PostgreSQL17 al PATH; ChromeHeadless usa el Chromium instalado de Playwright vía
CHROME_BIN. Ningún comando inferior aplica177 a PostgreSQL persistente.

```bash
bash deployment/tests/single-financial-operator-local.test.sh
bash deployment/tests/upgrade-176-177-single-financial-operator.test.sh
OPERATOR_UPGRADE_SOURCE=history bash deployment/tests/upgrade-176-177-single-financial-operator.test.sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
ACCOUNTS_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.operator.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
ACCOUNTS_UI_E2E=1 UI_E2E_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.operator.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

En backend: `npm run build` y `npm run test:build` (entorno ficticio sin .env;
las pruebas PG se ejecutan realmente por separado). En frontend:
`npm run verify:full` y `npm run build`. Durante certificación del candidato,
APP_TEST_DATABASE_DIR apunta a una copia aislada de la política; solo se registran
PASS en la política del repo después de ejecutar las rutas correspondientes.
El174 no tiene archivo baseline original local: no fabricarlo ni dar su ruta por
probada. Las rutas no ejecutadas permanecen NOT VERIFIED.

El informe [de esta ejecución](../deployment/reports/single-financial-operator-2026-10-28.json)
registra totales y límites. P0/Financial E2E conservan sus aserciones; el cambio
está autorizado para identidad y atribución, nunca para importes ni asientos.
La prueba de upgrade compara todas las filas históricas (excepto ledger de schema
y columnas nuevas nulas), verifica checksum/mantenimiento/repetición y runtime
sin ownership/BYPASSRLS. Las pruebas representadas reales comprueban MOV/EDC,
retiro/transferencia/pago/contrato, revocación/devolución y conciliación.
Los escenarios de lectura UI representados son mocks explícitos; no sustituyen
esas pruebas financieras reales. El harness espera el límite compartido de API,
sin aumentarlo ni saltarse restricciones. Capturas en
`artifacts/single-financial-operator-2026-10-28/{chromium,webkit}`.

Los cortes inferiores son evidencia histórica, no resultados de esta ejecución.


## Consistencia visual — 2026-10-28

Pruebas y límites en [VISUAL_FOUNDATION](../frontend/docs/VISUAL_FOUNDATION.md#consistencia-cotidiana--2026-10-28).
La ampliación de espaciado incluye inventario de todas las plantillas y38 rutas de
menú por navegador/viewport. Desde frontend: `node scripts/audit-spacing.mjs`.
Desde raíz, usar `VISUAL_FOCUS=system` (y `UI_E2E_BROWSER=webkit` para WebKit) con
`bash deployment/tests/visual-consistency-ui-local.test.sh`. Cobertura y límites en
[revisión global](../frontend/docs/VISUAL_FOUNDATION.md#revisión-global-de-espaciado--2026-10-28).

El nuevo recorrido reutiliza el arnés local existente y sus fixtures desechables:

```bash
bash deployment/tests/visual-consistency-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/visual-consistency-ui-local.test.sh
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
```

Chromium usa el binario de Playwright instalado con `npx playwright install --no-shell chromium webkit`
desde frontend; no exige Chrome de escritorio. `verify:full` utiliza ese ejecutable
mediante CHROME_BIN en esta Mac. Comparación y logs conservados en artifacts/visual-consistency-2026-10-28,
ignorados por Git. No se conecta a backend/.env ni a producción.

## Onboarding contextual — 2026-10-27

Validación y límites de la auditoría local en
[documento propietario](../backend/docs/onboarding/design.md#auditoría-y-mejora-de-presentación--2026-10-27).
El arnés existente acepta Chromium de Playwright (sin requerir Chrome instalado)
y WebKit, en escritorio/tablet/móvil:

```bash
# PostgreSQL 17 y Node 24 deben estar en PATH.
cd frontend
npx playwright install --no-shell chromium webkit
cd ..
bash deployment/tests/onboarding-local-e2e.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/onboarding-local-e2e.test.sh
```

Restaura exclusivamente clústeres temporales, nunca la conexión de backend/.env.
Las capturas de ambos temas quedan en /tmp/algocredito-onboarding-ux/<browser>/.
El registro contra proveedor externo usa simulación local en sus suites existentes;
no confundirlo con un alta real en AlgoBack.

## Eficiencia de recursos — 2026-10-26

RED focal frontend4 FAIL/22 PASS; GREEN26/26. Backend métricas: RED verificado
contra copia del módulo anterior, GREEN2/2; reloj controlado, mismos percentiles,
sin cambios en pruebas financieras. Tres pares alternados de microbenchmarks:
formato240,19→5,76ms/15.000 llamadas; métricas16,25→5,82ms/snapshot de50 rutas.
Ensayo Angular aislado de tres arranques por variante: caché/prebundle descartados
por156,92→892,09MiB RSS CLI en la ventana de reposo; configuración inicial restaurada.

Ejecutado realmente sobre la configuración final: frontend verify:full1514 PASS,
tipos/arquitectura/contrato de entitlements y build producción. Backend completo
con identidad dummy/puerto1 y concurrencia de pruebas2:1111 PASS/218 SKIP/0 FAIL;
backend build PASS. PostgreSQL completo desechable1392 PASS/0 SKIP/0 FAIL, incluidos
Financial E2E, Caja/contabilidad, concurrencia, idempotencia y runtime RLS no dueño.
Sin relajar assertions ni editar pruebas P0. employee-form-dialog no falla aquí.

Nuevo deployment/tests/resource-efficiency-ui-local.test.sh reutiliza el harness
de onboarding y fixtures sintéticos: Chromium baseline/final1 PASS por ejecución y
WebKit final1 PASS.65s reales visibles y65s ocultos mediante eventos de visibilidad
simulados; contador oculto2→0 GET. E2E financiero existente de Cuentas Chromium
escritorio/tablet2 PASS y WebKit tablet1 PASS. Nginx render y Nginx/TLS real en dos
topologías PASS con Python3.11/Jinja ya instalado. Scripts nuevos comprobados y
observador ejecutado READ ONLY sobre conexión local verificada. git diff--check PASS.

FAIL de regresión final:0. SKIP backend:218 wrappers PG (suite PG ejecutada aparte).
NOT RUN: producción, memoria durante horas, atribución SQL por consulta, carga
monetaria persistente y benchmark masivo (fuera de alcance); no se presentan como PASS.
[Reproducción, mediciones y límites](RESOURCE_EFFICIENCY.md).
[Evidencia](../deployment/reports/resource-efficiency-2026-10-26.json).

## Aplicación local175→176 — 2026-10-25

Migrador local oficial aplicó solo176: exit0, preflight/verify/checksum PASS,
176/176, huecos0 y cero pendientes. Preflight y verify repetidos globalmente y en
81 tenants READ ONLY.20351 huellas anteriores y11426 financieras tras reanudar
idénticas; roles/propietarios/ACL/RLS/.env preservados. Readiness200 y cuatro workers
con ciclos exitosos. Sin repetir pruebas monetarias sobre persistente, sin nuevo
SQL/código de producto ni autorización productiva. No backup por dispensa expresa.
[Informe, límites y checksum](../deployment/reports/local-schema176-applied-2026-10-25.md).

## Coherencia de emisor institucional — 2026-10-25

`ISSUER_EVIDENCE_DIR=/tmp/algocredito-issuer-review bash deployment/tests/accounts-issuer-coherence-local.test.sh`
restaura baseline verificado en un clúster nuevo, prepara runtime no propietario, ejecuta
sondeo READ ONLY y siete suites existentes: vínculos176, depósitos, retiros, estados,
pagos desde cuentas, integración y Financial E2E.146 PASS/0 FAIL/0 SKIP. El sondeo rechaza
sin marca desechable, host ajeno o nombre de base persistente antes de conectar.

Backend focal36 PASS, compilación aislada; frontend verify:full1506 PASS; configuración
Chromium9/WebKit3 PASS; arquitectura/tipos/sintaxis/diff PASS. Una aserción de presentación
falló inicialmente por TS2531 y se corrigió el tipo sin reducirla. Ningún RED/GREEN
financiero declarado: no se implementó el nuevo modo. PostgreSQL/backend completos
nuevos, migración/restore nuevos y operación monetaria representada NOT RUN/BLOCKED.
No confundir146 regresiones monetarias correctas con certificación jurídica por entidad.

[Alcance, reproducción y resultados](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATOR_ISSUER_COHERENCE.md),
[evidencia y SHA](../deployment/reports/accounts-issuer-coherence-2026-10-25.json).

## Institución operadora — schema176 (2026-10-25)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-175-176-account-operating-institution.test.sh
bash deployment/tests/upgrade-173-175-account-enablement.test.sh
NUMBERING_HISTORY_SOURCE=153 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
```

`postgres-account-institution-links.test.ts` (11+raíz, runtime no dueño): persona sin
institución, RNC inválido, sin documento de representación, no propietario, confirmación
y contraseña, idempotencia/conflicto, una vinculación viva, autoaprobación por el
propietario u otro miembro (servicio y SQL directo), identidad inmutable, sin DELETE,
versión desactualizada, otra empresa, rechazo e historia, retiro, aprobación (facturación
intacta, no habilita), 409 del emisor, borrador representado, guarda SQL que acepta la
declaración, revocación que la invalida, suspensión posterior, empresa directa, FORCE
RLS e historia de solo añadir. Unitarias en `account-enablement-identity.test.ts` (6);
specs del componente +3; `identity.e2e.ts` recorre el formulario. Inventarios de rutas
(135 cuentas, 20 internas) y catálogo de errores actualizados sin tocar aserciones
monetarias. `upgrade-173-175` ahora usa una ruta fija hasta175 (antes dependía del destino
del repositorio). `upgrade-numbering-current` repite el SQL histórico en una copia de la
base: los upgrades174–176 se protegen por versión y repetir SQL161/164 revertía sus
funciones (RED: verify176 `Missing174 authorization contracts`); la base principal
conserva la verificación final del destino.

Resultados: PostgreSQL1392/1392 0 FAIL/0 SKIP; backend1110 PASS/218 SKIP, build y
arquitectura5 PASS; frontend verify:full1506 PASS; E2E configuración Chromium9/WebKit3,
apertura3/1, Cuentas3/1, integral2/1 (WebKit configuración e integral: un FAIL cada uno
fuera del alcance —pestaña sin cargar, bandeja de retiros— y PASS al repetir sin
cambios). Batería en raíz candidata y repetición en el repositorio PASS;
`git diff --check` PASS. Persistente y producción NOT RUN.

## Identidad institucional en la habilitación — 2026-10-25

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
bash deployment/tests/accounts-opening-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-opening-ui-local.test.sh
# backend/: test/account-enablement-identity.test.ts dentro del runner unitario
# frontend/: npm run verify:full
```

`account-enablement-identity.test.ts` (4): empresa válida bloqueada sin problemas, persona
física nunca editable ni con indicación de RNC, RNC protegido no editable, RNC sin vincular
y razón social editables. `postgres-account-configuration-presentation.test.ts` añade la
lectura real con runtime no dueño: empresa válida y bloqueada (suscripción ACTIVE) y
suscriptor persona física `SUBSCRIBER_IS_PERSON` no editable. Spec del componente (14):
dato editable con enlace interno y `returnTo`, persona, RNC protegido, válida, API anterior
sin enlace y cierre con cambios. E2E `identity.e2e.ts`: sustituye en tránsito solo la
clasificación `institution` de la lectura real; aviso compacto sin `target`, navegación en
la misma pestaña y regreso, guardia de cambios sin guardar, persona y RNC protegido sin
enlace, temas claro/oscuro sin desbordamiento; espera la ventana del límite general al
empezar y terminar (no se elevan límites).

RED: el E2E nuevo encontró que «Salir sin guardar» no cerraba el editor (falta de
detección de cambios); dos corridas FAIL por expectativas del propio spec (cierre y
detalles ya abiertos) y una con 429 del límite general que afectó al spec siguiente; los
tres corregidos en el spec o el componente. Resultados: PostgreSQL1380 PASS/0 FAIL/0 SKIP;
backend1108 PASS/217 SKIP (raíces PG aparte y Dart), build y arquitectura5 PASS; frontend
verify:full1503 PASS; configuración Chromium9/WebKit3, apertura Chromium3/WebKit1. Solo el
aviso NG8107 previo de my-integrity. Sin migración: upgrade/restore NOT RUN.

## Reorganización de Cuentas — 2026-10-25

Frontend verify:full1498 PASS; backend focal30 PASS y compilación aislada PASS;
PostgreSQL completo1380 PASS/0 FAIL/0 SKIP (incluye nueva comprobación del modelo
administrativo de lectura con runtime restringido y regresión financiera existente).
Chromium11/WebKit5 escenarios únicos PASS: configuración6/2, apertura3/1,
integral2/1 y ciclo completo de cuentas WebKit1. Los cinco harnesses canónicos de
Cuentas usan clústeres desechables; no cargar .env ni usar la base persistente.

Nueva ruta `/configuracion/cuentas?seccion=productos|habilitacion|debitos|nombres`;
marcadores anteriores compatibles. Probar permisos, documentos/borrador, suspensión,
aceptaciones explícitas y guardia de cambios sin guardar también al usar Atrás.
Query params vuelven a ejecutar la guardia Angular. Capturas WebKit usan movimiento
reducido y espera de color acotada; no esperar indefinidamente animation.finished.
No cambiar aserciones monetarias para adaptar navegación/etiquetas.

Sin migración: upgrade/instalación/restore nuevos y backend unitario completo NOT RUN;
se ejecutan los contratos focales y PostgreSQL completo. No benchmarks de capacidad.
Readiness200/175 persistente conservado sin reinicio. [Comandos, archivos y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md),
[evidencia](../deployment/reports/accounts-configuration-reorganization-2026-10-25.json).

## Upgrade local173→175 (2026-10-25)

Migrador local oficial `database/migrate-local.sh`: ROOT corregido al padre de
`database/`, sin modificar SQL ni registro de checksums. RED con URL inerte por
ruta al layout anterior; --check real en READ ONLY GREEN;11 contratos de migración
PASS y build backend PASS. Ejecución local real de174/175, preflight/verify,
checksums,0 pendientes, filas/roles/.env antes/después y readiness200/175.
No repetir este upgrade si ya aparece175. Mantenimiento previo, conexión existente
y autorización local expresa; no tomar la dispensa de backup como regla productiva.
[Informe y límites](../deployment/reports/local-schema175-applied-2026-10-25.md).

## 3D — declaraciones, evidencia y transición regulatoria

Contrato y cierre en
`backend/docs/accounts/CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md`.
Usar exclusivamente PostgreSQL desechable, sin backend/.env. El runner canónico
`bash deployment/tests/postgres-complete.test.sh` crea propietario y runtime
separados y ejecuta la suite completa, incluidos P0/Financial E2E y el nuevo
`postgres-account-enablement.test.ts`. No confundir el harness
accounts-hardening-local (ACL más una prueba de admisión) con la suite completa.

Frontend: `npm run verify:full`; Chromium y WebKit mediante
`deployment/tests/accounts-configuration-ui-local.test.sh`, que ahora cubre lectura
sin escrituras y, por separado, OWNER con carga/activación/suspensión/historial.
`UI_E2E_BROWSER=webkit` selecciona el motor alternativo. Repetir opening/integration
según impacto; operaciones monetarias solo sintéticas y desechables.

El inventario estático de rutas/tablas de customer-accounts incorpora las cuatro
rutas administrativas y tres tablas documentales autorizadas; no cambia asserts
monetarios. Un EXPLAIN falló en una base reutilizada y eligió otro índice válido;
173 y174 recién restauradas pasaron la misma prueba sin editarla. La suite completa
sobre copia nueva175 pasó1379 sin relajar aislamiento ni controles financieros.
Cierre: PostgreSQL1379 PASS/0 FAIL/0 SKIP; backend1104 PASS/216 SKIP;
frontend1488 PASS. Chromium11/WebKit4; compilación/tipos/arquitectura PASS.
No sumar omisiones del runner unitario a los0 SKIP del PostgreSQL completo.

Migraciones/restore/contratos:
```bash
bash deployment/tests/upgrade-173-175-account-enablement.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/accounts-recovery-local.test.sh
bash deployment/tests/verify-readonly.test.sh
```
34 rutas y repetición/instalación limpia PASS. Restore:272 tablas/secuencias,
declaración y2 archivos privados íntegros; workers idempotentes/readiness200/175.
La prueba read-only ahora usa el catálogo histórico165/166 existente con SHA exacto,
rechaza alteraciones/nuevos sin modo y delimita TRUNCATE: antes confundía el nombre
de un trigger158. HEAD reproduce el primer fallo; no se edita SQL histórico ni se
omite la prueba real de12 formas de escritura, todas detenidas por PostgreSQL.
Reporte de PASS/FAIL/SKIP/NOT RUN, RED/GREEN y comandos:
`deployment/reports/accounts-phase3d-2026-10-25.json`. Producción y persistente
NO operados. Advertencias existentes de my-integrity/SCSS de suscripción; Empleados
sin cambios, fallo histórico no reproducido. Sin benchmarks masivos nuevos.

## Fase3C.2 — seguridad y recuperación aisladas (2026-10-24)

Evidencia final PASS/FAIL/SKIP/NOT RUN, comandos y huellas en
`deployment/reports/accounts-phase3c2-2026-10-24.json` y documento propietario
`backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATIONAL_READINESS_PHASE_3C2.md`.
No cargar backend/.env para pruebas. Node24, PostgreSQL17 y Bash5 del entorno
existente. Jinja2 del Python ya disponible; sin instalar dependencias.

```bash
bash deployment/tests/role-separation-local.test.sh
bash deployment/tests/accounts-hardening-local.test.sh
python3 deployment/tests/accounts-readiness-probe.test.py
# Usar el Python canónico que ya contiene Jinja2:
"$PYTHON" deployment/tests/accounts-supervision-config.test.py
"$PYTHON" deployment/tests/database-admission-config.test.py
PYTHON="$PYTHON" bash deployment/tests/nginx-render.test.sh
bash deployment/tests/accounts-recovery-local.test.sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/production-readiness-contract.test.sh
# Desde backend:
npm run test:build
npm run test:architecture
npm run build
# Desde raíz:
git diff --check
```

role-separation reproduce dueño/PUBLIC excesivos, aplica transferencia/repite,
rechaza otra sesión y prueba runtime real, tenant/sucursal, DDL/escalación/setval/
auditoría y respaldo sin EXECUTE. accounts-recovery usa dos clústeres sintéticos y
backup/restore oficiales; compara270 tablas/secuencias/archivos, reintenta un depósito,
reanuda débito e intereses pendientes exactamente una vez y reconcilia ambas pasadas.
Arranca API normal con workers reales y verifica supervisión antes/después de pararlo.
Snapshot unitario cubre escritura privada/atómica, symlinks y descarte de señal vieja.

No se repiten benchmarks masivos ni frontend/Chromium/WebKit: esta fase no cambia UI.
No afirmar PASS nativo de unidades Debian desde macOS; solo render/contrato y proceso
independiente real. Ningún ensayo monetario usa PostgreSQL persistente. Se conserva
el pendiente histórico employee-form-dialog sin modificar Empleados ni fingir una
nueva ejecución de frontend.

## Cierre3C.1 — separar transporte, HTTP y certificación

El control backend/tools/capacity-transport-diagnostic.ts no usa aplicación ni PG;
reproduce resets con nuevas conexiones y los contrasta con conexiones preparadas.
No es un benchmark de negocio. El harness usa prepared por defecto: abre TCP en
lotes16 y luego envía TODO el lote HTTP concurrente, sin reintentar. Preparación y
latencia HTTP separadas. CAPACITY_TRANSPORT=fetch conserva la comparación inicial.
CAPACITY_INCLUDE_TUNED=1 compara off/on/tuned desde el mismo checkpoint, pool20;
tuned20/4/1024/64/2000ms es alternativa medida, no default ni activación autorizada.
Se añadió sostenido4/30s junto al16/5s, ambos con100ms think time; no máximo throughput.
Los rechazos de capacidad y del noisy tenant siguen contabilizados y causan exit2;
no convertir el control de admisión en un PASS de50,000. cap local1000 intacto.

RED del PG completo1359/2 al seleccionar ejecución del mandato sin payment_id.
Diagnóstico en copia temporal conserva todos los asserts y demuestra ejecución real
REVERSED, frente a otra NOTHING_DUE. Con autorización del propietario se limita el
SELECT de postgres-customer-accounts-integration al pago anulado y se verifica su
existencia; no cambiar REVERSED, recobro, balances ni conciliación. GREEN completo
1361 PASS/0 FAIL/0 SKIP; focal14/14 tres veces, con ambos canales de pago.
Recorrido principal accounts-ui-local: Chromium3 y WebKit1 PASS con alternativa
20/4/1024/64/2000; apertura presencial WebKit1 adicional PASS. RED del driver de UI:
sondeo del menú antes del shell y selectores de texto anteriores a UX. Se espera
el montaje y se ancla Productos; se preservan las verificaciones monetarias.
[Resultados, límites y evidencia](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CAPACITY_PHASE_3C1.md).


## Configuración de Cuentas — UX y permisos

`accounts-configuration-ui-local.test.sh` reutiliza el harness desechable canónico
con cuentas sintéticas, runtime no propietario y .env excluido. Chromium3/WebKit1
verifican estados comprensibles, ocho campos, orientación independiente, ausencia
de códigos, claro/oscuro, responsive y cero escrituras desde el recorrido de UI.
UI_E2E_BROWSER=webkit selecciona WebKit. `npm run verify:full` valida todo frontend.
`accounts-configuration-permissions.test.ts` prueba HTTP403 con accounts.view para
nombres/productos/configuración de cobros, sin conexión de base. Complementar con
regulatory-authorization, internal-platform-auth y customer-accounts existentes.
[Diagnóstico y resultados](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md).


## Capacidad3C.1 — HTTP y adquisición, solo entorno desechable

`accounts-capacity-local.test.sh` prepara PostgreSQL propio/runtime no dueño,
reutiliza las semillas canónicas y prueba off/on desde el mismo checkpoint.
Login/DPoP/RBAC/RLS/rate limits reales;20 empresas y250 clientes extra por empresa.
Ráfagas100/500/1,000; sostenido5s con think time100ms; noisy tenant80+20;
monetarias20 por etapa y duplicados. Reconcilia y verifica que aperturas no creen
movimientos/asientos/pagos. Captura éxito/error por separado, causas, CPU/RSS,
pool/locks y reparto por tenant. Mac8GB: cap1000; niveles mayores NOT RUN.
Exit2 significa criterios de capacidad fallidos aunque integridad pase; exit1 es
fallo fatal. Nunca declarar PASS porque terminó de contar solicitudes.

```bash
# macOS: PostgreSQL17 y Bash del entorno existente, sin instalar nada
PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-capacity-local.test.sh
bash deployment/tests/accounts-hardening-local.test.sh
# Regresión con admisión habilitada y presupuesto amplio para barreras deterministas:
DB_ADMISSION_ENABLED=true DB_ADMISSION_MAX_ACTIVE=20 DB_ADMISSION_MAX_PER_TENANT=20 DB_ADMISSION_MAX_QUEUED=256 DB_ADMISSION_MAX_QUEUED_PER_TENANT=256 DB_ADMISSION_WAIT_MS=10000 bash deployment/tests/postgres-complete.test.sh
```

Unitarios database-admission:3 casos RED/GREEN, límites/cola/equidad/timeout/aborto/
liberación idempotente. http-metrics-lifecycle:1 caso de desconexión. El harness
hardening añade helpers/database-admission-runtime.ts con runtime real no dueño,
socket abortado/lease vivo, timeout y contexto transaccional A/B sin fugas.
Render de configuración3 casos usa Jinja2 existente, incluido string false y cola0.
Política piloto de carga/navegador:16/4/128/8/500ms; no intercambiar con la política
más amplia del PG completo. Informe y resultados vigentes en el contrato3C.1.
No ejecutar bench:http/perf sobre la base persistente ni cargar su .env.

## Endurecimiento operativo 3C

`accounts-hardening-local.test.sh` restaura baseline en un clúster temporal local,
crea dueño/runtime separados y rechaza BYPASSRLS, rol elevado heredable mediante
SET ROLE y ownership ajeno. Verifica FORCE RLS, ausencia de DDL/membresía del dueño
y search_path exacto de definers. No lee backend/.env ni cambia la persistente.
`ACCOUNTS_MOV_BENCHMARK=1` agrega microbenchmark MOV; `ACCOUNTS_LOAD_50K=1` agrega
ráfaga500×100. PASS de ese harness mide resultados, **no certifica capacidad**.

`worker-loop.test.ts`: incidencias atendidas, aislamiento de bucles paralelos,
último éxito/duración y ausencia de texto SQL/secretos; RED/GREEN real del
reportador. `postgres-worker-stability`: espera SQLSTATE57014 en vez del texto del
timeout, con comprobaciones de fallo/liberación intactas. La sonda se prueba con
`python3 deployment/tests/accounts-readiness-probe.test.py` (2 casos).

Repetir suites completas, backup-restore-runtime, upgrade172→173, migration-matrix,
compatibilidad, deployment-contract, cuentas integral/apertura por Chromium/WebKit;
backend test:build/build/architecture y frontend verify:full. Nginx render debe usar
Python con Jinja2 existente; salida OMITIDA es SKIP, nunca PASS.
Cierre: PostgreSQL1361 PASS/0 FAIL/0 SKIP. RED1359/2 por fechas UTC en fixture
de intereses corregido con autorización expresa: eventos en día civil de la
empresa, sin cambiar aserciones ni cálculos. Resultados, fuentes y límites en
[contrato 3C](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PRODUCTION_HARDENING_PHASE_3C.md)
y PROJECT_STATE. No relajar la aserción de suspensión ni corregir cálculos para
hacer coincidir un fixture temporal incorrecto. No hay autorización para cambiar
reglas financieras. No ejecutar ensayos monetarios en la base persistente.

## Apertura presencial 3B

Nuevos casos en accounts.spec y opening-client.component.spec; PostgreSQL
postgres-customer-accounts comprueba contexto sin efectos, requisitos, firma,
máximo por titular y aislamiento. Repetir accounts-ui-local.test.sh para flujo
integral y accounts-opening-ui-local.test.sh para formulario/composición responsive;
UI_E2E_BROWSER=webkit selecciona WebKit. Todos usan el harness canónico desechable.
No ejecutar depósitos sintéticos en la persistente. La política de Clientes puede
aprobar al cliente registrado por OWNER: la prueba debe respetar la respuesta real,
sin aprobarlo desde el adaptador; la cuenta requiere aprobación independiente.
Cierre: PostgreSQL1360 PASS/0 FAIL/0 SKIP; backend1086 PASS/214 SKIP;
frontend verify:full1483 PASS; focal UI28 y PostgreSQL20; Chromium integral3,
WebKit1, presencial visual3/1. Matriz, instalación limpia, compatibilidad11,
contratos y builds PASS. Sin cambios financieros ni SQL nuevo.
[Resultados y matriz](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPENING_PHASE_3B.md).

## Cuentas: derecho incluido y cupo (2026-10-23)

Ejecutar postgres-complete.test.sh, cuentas Chromium/WebKit, backend test:build/build/architecture, frontend verify:full, deployment-contract.test.sh y upgrade-172-173-customer-accounts-savings-interest.test.sh en bases desechables. Pruebas comerciales deben usar expiración real, no asumir que retirar un simulador elimina una licencia adicional. Conservar aserciones financieras. Resultado local: PostgreSQL1359 PASS/0 FAIL/0 SKIP; backend1086 PASS/214 SKIP; frontend1473 PASS; Chromium3/WebKit1; contratos/compatibilidad/builds PASS. Evidencia en el contrato de capacidad.

[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_COMMERCIAL_CAPACITY.md).

## Corrección 3A-01: bloqueos financieros (2026-10-23)

[Mapa y resultados](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md).
El runner canónico prepara PostgreSQL desechable, roles y schema vigente; no carga
la conexión persistente. Ejecuta los archivos PostgreSQL en serie para que los
fixtures con DDL no compitan durante la preparación/limpieza. La concurrencia
monetaria se controla **dentro** de cada caso, con conexiones independientes.

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-172-173-customer-accounts-savings-interest.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
bash deployment/tests/loans-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/loans-ui-local.test.sh
# backend/: npm run test:build; npm run build; npm run test:architecture
# frontend/: npm run verify:full
```

Dos suites ampliadas: `postgres-customer-accounts-savings-interest.test.ts` y
`postgres-customer-accounts-autodebit.test.ts`; helper `financial-lock-barrier.ts`.
Veinte casos nuevos: diez pares en ambos órdenes de llegada. Exigir un bloqueo
real adquirido o espera confirmada por `pg_blocking_pids`, nunca asumir 40P01
por un timeout. El baseline anterior produjo 40P01 bajo la barrera retiro/MOV ↔
transferencia/cuenta. GREEN conserva saldos exactos, destino, una allocation,
conciliación y PAYMENT_INTENT_STALE cuando el cobro automático cambia el reparto.
Se devenga el mes por el servicio real antes de las barreras de CREDIT; las
guardas están activas durante las operaciones financieras.

Focal: 54 PASS/0 FAIL/0 SKIP. Backend1086 PASS/0 FAIL/214 SKIP (PG se ejecuta aparte),
frontend verify:full1472 SUCCESS y build; Cuentas Chromium3/WebKit1, Préstamos36
por motor. PostgreSQL completo1358 PASS/0 FAIL/0 SKIP, Financial E2E y P0 incluidos; integral
2H+3A Chromium2/WebKit1 PASS;33 baselines140–172→173, negativos, matriz, instalación
limpia, upgrade oficial172→173 y contratos de despliegue PASS. Render Nginx SKIP
(Jinja2 ausente incluso en el entorno temporal anterior). Producción, upgrade de
persistente172 y readiness persistente NOT RUN por alcance. El fallo antiguo de
employee-form-dialog no se reprodujo. Informe3A-01 contiene logs, límites y GO local.

## Cuentas — fase3A intereses de ahorro / schema173 (2026-10-23)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-172-173-customer-accounts-savings-interest.test.sh
NUMBERING_HISTORY_SOURCE=172 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
```

`postgres-customer-accounts-savings-interest.test.ts` (16+raíz): condiciones (otra persona
decide, OWNER incluido; sin retroactividad; replay y conflicto de clave; inmutables), cálculo
exacto contra un esperado independiente en centavos (saldo al cierre, mismo día, mínimo,
retenciones administrativas, suspensión con pausa, cambio de tasa a mitad de mes, redondeo
único), base 360, bisiesto, cambio de año y zona de la empresa, worker con MOV sin Caja ni
CJ/EG y conciliación, idempotencia (otra pasada, dos workers, reinicio), fallo inducido a mitad
de la acreditación con ROLLBACK, concurrencia con retiro, transferencia, reverso, pago de
préstamo desde cuenta, cierre y cambio de tasa, reversos (aprobación, asientos inversos,
compensación, MOV, `REVIEW_REQUIRED` sin fondos), cierre y liquidación anticipada, cuenta
suspendida, sin remuneración y 0 %, seguridad (inmutabilidad, RLS, permisos, ejecutor oculto,
declaración), licencia y autorización regulatoria, período contable cerrado, schema y consulta
diaria. **Historia**: activaciones, vigencias, movimientos, retenciones y estados pasados se
preparan solo en la base desechable con las guardas deshabilitadas dentro de la transacción de
la preparación; devengo, acreditación y reversos corren después con las guardas activas.
RED sobre172: falla al preparar (`ACCOUNTING_ROLE_ACCOUNT_CLASS_MISMATCH`, roles de 173
inexistentes). `account-interest.test.ts` (5): esquemas, regla fiscal, calendario, tramos y
dinero exacto. Harness 172→173 con `test/helpers/interest-schema-guard-runtime.ts`: código 173
sobre 172 no escribe (próximo xid sin avanzar, sin ejecutor, un aviso); migrador oficial con el
proceso vivo y reanudación; runtime no dueño en 173. RED con la guarda retirada en una copia
aislada: el worker crea el ejecutor sobre 172. Las suites de 162 (subledger) y 164 (retiros)
pasan a esperar `INTEREST_CREDIT` habilitado y la suya rechaza ese movimiento fuera de su
período liquidado. Frontend: `account-interest.spec.ts` (11). E2E integral: la semilla prepara
dos meses de historia de una cuenta remunerada con la conexión administrativa del clúster
desechable (`ACCOUNTS_E2E_ADMIN_DATABASE_URL`, solo con `ACCOUNTS_INTEGRATION_UI_E2E=1`) y el
worker real acredita; la UI muestra tasa, acreditado e historia, reimprime e imprime el MOV, el
propietario no decide sus condiciones y otra persona las aprueba.

Resultados: PostgreSQL1338/1338 0 FAIL/0 SKIP; backend1086 PASS/214 SKIP, tipos, build y
arquitectura5 PASS; frontend `verify:full`1472 SUCCESS con build; E2E Cuentas Chromium3/WebKit1,
integral Chromium2/WebKit1, Préstamos Chromium36/WebKit36, fundación3/1, Numeraciones3/1;
upgrade172→173, 33 baselines140–172→173, historias153/156–172, upgrades158→159…171→172,
instalación limpia/vacía, matriz, backup/restore, roles, contratos PASS; catálogo y evidencia
v173 publicados tras ejecutar. Corridas FAIL conservadas en el
[informe](../deployment/reports/accounts-phase3a-savings-interest-2026-10-23.md#corridas-fail-conservadas).

## Cuentas — estabilización final de interfaz: 2H-04/08/09 (2026-10-22)

```bash
cd frontend && npm run verify:full
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
bash deployment/tests/loans-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/loans-ui-local.test.sh
bash deployment/tests/ui-foundation-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/ui-foundation-local.test.sh
```

Specs: `accounts.spec.ts` (sin aviso extenso ni de licencia con el módulo habilitado; habilitación
pendiente y suscripción no confirmada sin «plan contratado»; restricción regulatoria aparte),
`account-deposit.spec.ts` (2H-04: sin respuesta queda en la confirmación con la misma clave,
cerrar/abrir recupera el mismo depósito; error del servidor vuelve a editar), `payments.page.spec.ts`
y `account-menu.component.spec.ts` (2H-09: RED error HTTP sin manejar y consultas vivas al salir;
GREEN aviso en el menú, reintento al abrir, cancelación al destruir). E2E Cuentas: la barra
superior y el menú de cuenta caben en la ficha del préstamo (desktop también a 1280 y 1024 px,
`.app-frame` recorta, por eso se mide cada elemento) y `/cuentas` no muestra el aviso extenso.
E2E integral: el depósito perdido muestra «protegido contra duplicados» y «Comprobar y reintentar».
`responsive.e2e.ts`: con un error, el mensaje dice qué peticiones abortó el navegador y la URL del
`HttpErrorResponse` (guardada en `localStorage` por un script de prueba, porque WebKit lo registra
al descargar el documento); la aserción no cambia.

Resultados: `verify:full`1461 SUCCESS con build; Cuentas Chromium3/WebKit1; integral Chromium2/
WebKit1; Préstamos Chromium36 ×2 y WebKit6/6 tras corregir (antes 4 FAIL en 10, «ERROR pr» =
`0 /api/auth/organizations`); fundación visual Chromium3/WebKit1; backend1081 PASS/213 SKIP,
build y arquitectura5 PASS; `git diff --check` PASS. FAIL conservados en el informe §17.
PostgreSQL no se repitió (sin cambios de contrato).

## Cuentas — cierre2H-03: alertas de débitos automáticos / schema172 (2026-10-22)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-171-172-customer-accounts-autodebit-alerts.test.sh
NUMBERING_HISTORY_SOURCE=171 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-autodebit-alerts.test.ts` (13+raíz) con worker y barrido reales:
fondos insuficientes (sin incidente hasta agotar reintentos), límite, técnico reiterado y
corregido, resultados esperados sin alertas, atraso con margen (levantar, fuera de ventana,
despejar, reabrir, no regenerar lo atendido), dos barridos y dos workers, reconocer/atender sin
efecto monetario (huella antes/después), permisos/conflicto/cartera/sucursal/empresa, avisos,
guardas de la base y rol runtime no dueño. Préstamos con gestor: la guarda de elegibilidad del
oficial se deshabilita solo dentro de la transacción desechable. RED sobre171: falla al preparar
(sin `overdue_alert_minutes`). Harness171→172 (`test/helpers/autodebit-alerts-schema-guard-runtime.ts`):
código172 sobre171 sigue cobrando sin tocar alertas; migrador oficial con el proceso vivo y
barrido después; runtime no dueño en172. Unitarias `account-autodebit-alerts.test.ts` (5).
Frontend `account-autodebit-alerts.spec.ts` (7). E2E integral: semilla con titular sin fondos y
`runAutoDebits` real (`maxAttempts` 1), bandeja, detalle, atender y vista Atendidas sin
peticiones de cobro (la previsualización de Pagos queda fuera de esa vigilancia). El E2E de
Cuentas reserva 90 peticiones en el tramo 165/166 (dos recargas; `/cuentas` lee el contador de
alertas); no se elevan límites.

Resultados: PostgreSQL1321/1321 0 FAIL/0 SKIP; backend1081 PASS/213 SKIP, tipos, build y
arquitectura5 PASS; frontend `verify:full`1452 SUCCESS con build; E2E integral Chromium2/WebKit1,
Cuentas Chromium3/WebKit1 (corridas FAIL previas: sintaxis del spec, preview tardío en WebKit,
429 en tablet; detalle en el informe §16.7). Batería de migraciones en raíz candidata y
repetición en el repositorio real PASS; `git diff --check` PASS.
[Informe §16](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#16-cierre-de-2h-03-alertas-operativas-de-débitos-automáticos-2026-10-22) ·
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v172.json).

## Cuentas — cierre2H: intención confirmada (2H-01) y aviso de mandato (2H-02) (2026-10-22)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
bash deployment/tests/loans-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/loans-ui-local.test.sh
```

Suite `postgres-customer-accounts-integration.test.ts`, bloque «Cierre 2H» (orden fijo, sin
depender de la carrera): revisión → worker cobra → confirmación con lo revisado (409, nada
escrito, reintento 409, cuota 2 intacta), anticipo confirmado, manual antes del worker,
revocación, dos cajeros a la vez, anulación, parcial, abono a capital, condonación de mora,
cambio de día con `postgres-test-clock` (subprueba propia), solicitud con aprobación (409 al
aprobar, PENDIENTE con reserva, rechazo y nueva solicitud) y sin intención. La regresión de
préstamos sin Cuentas cobra con intención y repite la misma (409). La carrera real pago manual
+ dos workers exige una sola allocation en la cuota 1. Las suites 2F/2G obtienen la intención de
la previsualización (`fromAccount` la fija una vez en el cuerpo para que un reintento reenvíe lo
mismo); sin relajar aserciones. Unitarias: `payment-intent.test.ts` (4) y
`account-loan-payment.test.ts` (esquema y huella). **RED**: la misma suite contra una copia del
backend con la guarda retirada (`registerPayment` y aprobación) — el pago confirmado para la
cuota 1 se ejecutó como adelanto de la cuota 2 y la regresión sin Cuentas cobró la cuota
siguiente; GREEN 14/14 en cuatro corridas.

Frontend: `payment-funding-source.spec.ts` (resumen vigente obligatorio, 409 con «qué cambió»
sin reenvío, aviso del mandato), `account-funding.spec.ts` y `payments.page.spec.ts` (la huella
viaja en el cobro; el simulacro de previsualización devuelve el importe pedido; tras un 409 se
espera el resumen nuevo). E2E: esperan la respuesta de la previsualización del importe antes de
confirmar; el integral 2H altera solo la huella en tránsito para provocar el 409 real del
servidor y verifica el aviso del mandato sembrado (el servidor E2E no ejecuta workers).

Resultados: PostgreSQL1307/1307 0 FAIL/0 SKIP; backend1076 PASS/212 SKIP, tipos, build y
arquitectura5 PASS; frontend `verify:full`1445 SUCCESS con build; Pagos/Cuentas152/152; E2E
Cuentas Chromium3/WebKit1, integral 2H Chromium2/WebKit1, Préstamos Chromium36 y WebKit: una
corrida 24 PASS/1 FAIL/11 no ejecutadas («no hubo errores de consola», respuesta HTTP abortada
al navegar, hallazgo 2H-09) y dos repeticiones sin cambios 36/36; deployment-contract (Jinja2
en venv temporal) y `git diff --check` PASS. Sin migración: batería de migraciones no aplica.
[Informe §15](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#15-cierre-de-2h-01-y-2h-02-2026-10-22).

## Cuentas — fase2H validación integral (2026-10-22)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
bash deployment/tests/loans-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/loans-ui-local.test.sh
bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-integration.test.ts` (11+raíz): una institución sintética
recorre apertura, depósito con aprobación, retiro con reserva y reverso, transferencia con
aprobación y reverso, cuota y abono a capital con la cuenta y su anulación, débito
automático (fondos insuficientes, reintentos, suspensión, revocación) y estado de cuenta;
regresión de préstamos sin Cuentas (cliente sin cuenta y empresa sin el módulo);
seguridad (OWNER, conflicto auditado, otra empresa, otra sucursal, FORCE RLS);
concurrencia en el mundo integrado; revisión del worker. `reconcileAll` concilia tras cada
paso: saldo/retenido/disponible contra lo esperado, subledger↔pasivo del mayor, partida
doble, Caja física↔contable, allocations y cuotas, MOV únicos. La carrera pago manual ×
débito automático (hallazgo 2H-01) se valida como invariante (ninguna cuota cobrada dos
veces) y se imprime `HALLAZGOS 2H` cuando ocurre; tres corridas seguidas sin fallos.
`customer-accounts-rbac-matrix.test.ts` (3): rutas leídas del router; sin permisos todas
salvo `/me/*` dan 403; 35 combinaciones de perfiles.

E2E integral 2H (proceso propio, compilación de producción, semilla gateada con
`ACCOUNTS_INTEGRATION_UI_E2E=1`): respuesta de depósito perdida y reintento idempotente,
recarga de sesión, abono a capital con la cuenta y anulación, retiro desde el umbral con
aprobación y entrega, cliente sin cuenta, usuario sin permisos; escritorio/tablet Chromium,
tablet WebKit. `loans-ui-local` ejecuta la suite E2E de Préstamos por defecto
(acceso, recibo, pantallas a 375/1280 px) contra el harness desechable con
`APP_E2E_DATABASE_TCP=1`; nunca `localhost:3000`. Son pruebas automatizadas; no hubo
verificación visual manual.

Resultados: PostgreSQL1305/1305 0 FAIL/0 SKIP; backend1072 PASS/212 SKIP, tipos, build y
arquitectura5 PASS; frontend `verify:full`1442 SUCCESS con build; E2E Cuentas
Chromium3/WebKit1, integral 2H Chromium2/WebKit1 (dos corridas Chromium), Préstamos
Chromium36/WebKit36, Numeraciones3/1; upgrade170→171, baseline-compatibility,
upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime, unit
de compatibilidad y deployment-contract (Jinja2 en venv temporal, sin omisiones) PASS.
Corridas FAIL previas (expectativas de la suite nueva, botones y presupuesto de la API en el
E2E 2H, cuerpo de respuesta descartado por Chromium, selectores obsoletos y desbordamiento
real de `app-loan-documents` en Préstamos) documentadas en el
[informe](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md).

## Cuentas — fase2G débitos automáticos / schema171 (2026-10-21)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-170-171-customer-accounts-autodebit.test.sh
NUMBERING_HISTORY_SOURCE=170 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
ACCOUNTS_E2E_SCREENSHOTS=<dir> bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-autodebit.test.ts` (16+raíz): registro presencial y
aprobación independiente (OWNER incluido), consentimiento, cuentas/préstamos/empresa
ajenos, cobro al vencer (REC, MOV, pasivo, sin Caja/CJ/EG, ejecutor técnico inactivo
y oculto), cuota pagada/parcial/abono/liquidado, fondos insuficientes con reintentos
limitados, límite, retención, restricción, dos workers y caída, concurrencia con pago
manual/retiro/transferencia/revocación, fallos inducidos con ROLLBACK, reverso
canónico, licencia/autorización regulatoria, zona horaria/ventana/vencimiento/vigencia,
ciclo de vida, permisos y cartera asignada, guardas, RLS, regresión sin débitos.
**Reloj**: el helper de pruebas solo reescribe `CURRENT_TIMESTAMP` del cliente; la
zona de cada empresa se elige para que su hora local sea ~12:00, `asOf` del runner
controla planificación/ventana/reintentos y el vencimiento se simula en la base
desechable (guarda deshabilitada dentro de la transacción de la prueba). RED sobre170:
falla al preparar (sin `loan_autodebit_enabled`). `account-autodebit.test.ts` (5):
fines de semana, ventana, reintentos, consentimiento y configuración.
Frontend: `account-autodebit.spec.ts` (8). E2E Cuentas: además de 160–170, habilitar la
configuración, registrar en la ficha del préstamo una autorización archivada, aprobarla
otra persona desde la bandeja y verla activa en la cuenta; la comprobación de ancho se
limita a la sección 2G y registra lo que desborda fuera de ella. Respuestas: cuerpo
leído al llegar. `upgrade-numbering-current` repite SQL hasta171 y verifica con
verify171 (D-007).

Resultados: PostgreSQL1293/1293 0 FAIL/0 SKIP (tras publicar el catálogo); backend
1067 PASS/211 SKIP, build y arquitectura5 PASS; frontend `verify:full`1442 PASS con
build; E2E Cuentas Chromium3/WebKit1 y Numeraciones Chromium3/WebKit1 PASS (corridas
previas FAIL documentadas en el informe). Upgrade170→171 1 RED+3 PASS; baselines
140–170→171 (31), historias153/156–170 (16), upgrades158→159…169→170 (12),
upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime,
roles contables, clean-install-backup, unit de compatibilidad y deployment-contract
PASS; catálogo y evidencia v171 publicados y contratos dependientes repetidos PASS.
[Informe](../deployment/reports/accounts-phase2g-autodebit-2026-10-21.md) ·
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v171.json).

Guarda de schema del worker (2026-10-22): `upgrade-170-171-customer-accounts-autodebit.test.sh`
ejecuta además `test/helpers/autodebit-schema-guard-runtime.ts`. Fase TRANSITION (dueño
sobre la base 170, autovacuum apagado en ese clúster): tres pasadas de `runAutoDebits` y
una de `processAutoDebits` sin escrituras (el próximo xid no avanza), sin usuario técnico
ni tablas 171, sin `console.error` y un solo aviso; el migrador oficial actualiza la misma
base con el proceso vivo y el worker reanuda (crea solo el ejecutor inactivo, un aviso de
reanudación). Fase RUNTIME: el rol runtime no dueño inicializa el worker en 171 sin
errores ni avisos. RED con la guarda retirada: el worker crea `svc-autodebito-171` sobre
170. `account-autodebit.test.ts` añade clasificación del schema y limitación de avisos
(7/7). Resultados: harness PASS, backend1069 PASS/211 SKIP, build y arquitectura5 PASS,
PostgreSQL completo1293/1293 0 FAIL/0 SKIP; frontend no cambió.
[Aplicación local](../deployment/reports/local-schema171-applied-2026-10-22.md).

## Cuentas — fase2F pagos de préstamos desde cuentas / schema170 (2026-10-21)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-169-170-customer-accounts-loan-payments.test.sh
NUMBERING_HISTORY_SOURCE=169 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
ACCOUNTS_E2E_SCREENSHOTS=<dir> bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-loan-payments.test.ts` (22+raíz, los 35 escenarios):
cuota y abono a capital desde cuenta con el mismo resultado que el cobro canónico,
reparto con interés, cliente sin cuentas y sin módulo, varias cuentas/préstamos,
cuenta ajena/otra empresa, fondos/retención/reserva/estado, préstamo no apto y
producto sin política, llave comercial y autorización regulatoria, autorización
presencial no reutilizable, permisos/declaración/conflicto (también OWNER), doble
clic y reintento, 10,000 con dos de 7,000, fallos inducidos con ROLLBACK completo,
REC y MOV sin CJ/EG, anulación canónica que revierte préstamo y cuenta, conciliación
y estados de cuenta, período cerrado, aprobación independiente y vencimiento,
escrituras directas y RLS, préstamos sin referencia a cuentas. RED sobre169: falla
al preparar (sin `loan_payments_enabled`). `account-loan-payment.test.ts` (5): un
solo motor, operación/control contable y recibo con cuenta debitada.
Frontend: `account-funding.spec.ts` y `payment-funding-source.spec.ts` (selector,
autorización, envío a Cuentas sin método ni Caja, clave estable, REC y MOV).
E2E Cuentas: además de 160–169, pago de una cuota con la cuenta desde Pagos (REC
con «Cuenta debitada» comprobado en `receipt.html`, MOV reimpreso e impreso); el
préstamo lo desembolsa la semilla con el servicio real. `upgrade-numbering-current`
repite SQL hasta170 y verifica con verify170 (D-007).

Resultados: PostgreSQL1276/1276 0 FAIL/0 SKIP (P0-1…P0-4, Financial E2E); backend
1062 PASS/210 SKIP, build y arquitectura5 PASS; frontend `verify:full`1434 PASS con
build; E2E Cuentas Chromium3/WebKit1 y Numeraciones Chromium3/WebKit1 PASS (primera
corrida WebKit FAIL al leer el iframe `blob:` del recibo y una Chromium tablet FAIL
por cuerpo de respuesta leído tarde; corregidos en el spec, repetición PASS).
Upgrade169→170 1 RED+3 PASS; baselines140–169→170 (30), historias153/156–169 (15),
upgrades158→159…168→169, upgrade-001-current, base vacía, instalación limpia, matriz,
backup/restore runtime, roles contables, clean-install-backup, unit de
compatibilidad y deployment-contract PASS; catálogo y evidencia v170 publicados y
contratos dependientes repetidos PASS.
[Informe](../deployment/reports/accounts-phase2f-loan-payments-2026-10-21.md) ·
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v170.json).

## Cuentas — fase2E transferencias / schema169 (2026-10-21)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-168-169-customer-accounts-transfers.test.sh
NUMBERING_HISTORY_SOURCE=168 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
ACCOUNTS_E2E_SCREENSHOTS=<dir> bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-transfers.test.ts` (21+raíz): mismo cliente y clientes
distintos, otra empresa 404, fondos/destino/producto, 10,000 con dos de 7,000,
cruzadas A↔B, doble clic y reintento, umbral con reserva y aprobación independiente,
rechazo/cancelación/vencimiento, límites, permisos, fallos inducidos con ROLLBACK,
sin pasivo, llave comercial y autorización, conflicto, escrituras directas, reverso,
incidencia sin fondos, vencimiento de reverso, estados de cuenta, otra sucursal, RLS.

E2E Cuentas: además de 160–168, transferencia inmediata, transferencia desde el umbral
aprobada por otra persona, reverso aprobado por otra persona, reimpresión e impresión
(`window.print` sustituido solo en la prueba). **Límites compartidos**: el general
(300/min) y el de autenticación (20 por 15 min, `/auth/refresh` incluido) son por
dirección y los proyectos comparten 127.0.0.1. Cada `goto`/`reload` consume un
refresh: el recorrido tiene tope `REFRESH_BUDGET = 6` (falla con mensaje si se
excede); el resto navega por la SPA (`reopenAccount`). Cada proyecto corre en otro
proceso de Playwright: el presupuesto general se consulta al servidor al empezar
(`probeBudget`) y el rastreador ignora `/api/auth/*`. No elevar límites.
RED 2026-10-21: 9 refresh por proyecto y 429 en móvil; tras corregirlo, 429 del
límite general al empezar el móvil (`remaining=Infinity` por proceso). GREEN: 6
refresh por proyecto.

Resultados finales: PostgreSQL1253/1253 0 FAIL/0 SKIP (repetido tras publicar el
catálogo); backend1057 PASS/209 SKIP, build y arquitectura5 PASS; frontend
`verify:full`1422 PASS con build production; E2E Cuentas Chromium3/WebKit1,
Numeraciones Chromium3/WebKit1. Upgrade168→169 1 RED+3 PASS; baselines140–168→169
(29), historias153/156–168 (14; la primera corrida de153 y156–160 falló porque el
harness repetía verify167 sobre169, D-007, corregido y repetido), upgrades158→159…
167→168, upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore
runtime, roles contables, clean-install-backup, unit de compatibilidad y
deployment-contract PASS. Catálogo y evidencia v169 publicados después; contratos
dependientes repetidos PASS.
[Informe](../deployment/reports/accounts-phase2e-transfers-2026-10-20.md) ·
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v169.json).

## Empleados — spec del formulario y salario obligatorio (2026-10-20)

```bash
cd frontend
npx ng test --watch=false --browsers=ChromeHeadless --include='src/app/features/employees/**/*.spec.ts'
npm run verify:full
```

RED reproducido: 4 PASS/1 FAIL (`.form-error` ausente: `save()` retornaba por
salario vacío y `createEmployee` no se llamaba). GREEN: el caso de error de API
usa salario válido y exige una llamada a la API; nuevo caso de salario obligatorio
(null y 0 rechazados sin llamada, mensaje y `aria-invalid`, luego un salario válido
sí se envía). Empleados57/57; `verify:full` 1417 SUCCESS, 0 FAIL, build production
PASS. El log de Karma muestra `TypeError: offline` de `token-refresh.service.spec.ts`:
es el error simulado de esa prueba, que pasa.

## Cuentas — fase2D estados de cuenta / schema168 (2026-10-20)

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-167-168-customer-accounts-statements.test.sh
NUMBERING_HISTORY_SOURCE=167 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
ACCOUNTS_E2E_SCREENSHOTS=<dir> bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-statements.test.ts` (11 + raíz, los 25 escenarios
pedidos): cuenta sin movimientos y período sin actividad; depósitos, retiros y
ambos reversos reales de un día (conceptos, MOV/CJ/EG, enlaces original ↔
compensación, conciliación RECONCILED, filtros sin alterar el resumen); futuro,
cuenta sin activar, licencia comercial (consulta sí, emisión no), idempotencia y
concurrencia de la emisión; período entre años con saldo inicial tras 3,000
movimientos sintéticos; paginación con saldo continuo y tope de 2,000; PDF
multipágina, reimpresión idéntica tras un movimiento posterior, inmutabilidad,
cifras y snapshot falsificados rechazados por la base y corrupción simulada que
no se entrega (409); zona horaria UTC+14; titular con vínculo confirmado (sin notas
ni documento completo), cuenta ajena, vínculo propuesto, otra empresa y RLS sin
contexto; cuenta cerrada; préstamos sin cuentas. Movimientos con fecha pasada usan
tipos TEST_* solo en la base desechable. RED: sobre167 fallan10 de11 (sin tabla);
la consulta pura pasa porque solo lee el subledger existente. `account-statement.test.ts`
(5): aritmética exacta, clasificación y PDF determinista multipágina.
`customer-accounts.test.ts`: 67 rutas, escrituras solo en su tabla, 168 sin tocar
dinero, 403 sin permisos y consultar no concede emitir.

Resultados: PostgreSQL completo1231/1231, 0 FAIL/0 SKIP; backend1055 PASS/208 SKIP
condicionales; build y arquitectura5 PASS; frontend verify (tipos, specs,
entitlements, arquitectura) PASS, unitarias1415 PASS/1 FAIL conocido
`employee-form-dialog` (Empleados sin cambios), build production aparte PASS;
specs Cuentas/Numeraciones67/67. E2E Cuentas Chromium3/WebKit1 (estado de cuenta,
emisión y descarga real del PDF), Numeraciones Chromium3/WebKit1. Upgrade167→168
1 RED+3 PASS; baselines140–167→168 (28), historias153/156–167, upgrades158→159…
166→167, upgrade-001-current, base vacía, instalación limpia, matriz,
backup/restore runtime, roles contables, clean-install-backup, unit de
compatibilidad y deployment-contract PASS en raíz candidata privada; tras publicar
el catálogo v168 se repitieron en el repositorio real upgrade167→168,
upgrade-001-current, base vacía, unit y deployment-contract: PASS.
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v168.json).

## Cuentas — fase2C.1 / schema167 (2026-10-19)

Evidencia ejecutada y límites en [informe](../deployment/reports/accounts-phase2c1-close-2026-10-19.md).
PostgreSQL completo1219 PASS/0 FAIL/0 SKIP; suite nueva19 PASS. Backend1049 PASS/
207 SKIP (raíces PG ejecutadas por runner separado y revisión Dart condicional).
Frontend verify:full **FAIL**:1409 PASS/1 FAIL conocido de Empleados, sin tocar
su test ni implementación; types app/spec y arquitectura PASS, build production
separado PASS. Un fallo temporal de worker-loop bajo carga se conserva; repetición
completa sin cambios1049 PASS. No se relajaron tiempos ni assertions.

Comandos: `npm run test:build`, `npm run build`, `npm run test:architecture` en
backend; `npm run verify:full` y `npm run build -- --configuration production` en
frontend. PostgreSQL: `PATH=/Library/PostgreSQL/17/bin:$PATH /opt/homebrew/bin/bash
deployment/tests/postgres-complete.test.sh` (entorno macOS local). Runner crea su
propio cluster e incluye runtime no dueño para intentos SQL de elusión. No usar
.env de la base persistente para estas operaciones.

Migraciones: upgrade164-165,165-166,166-167, baseline-compatibility, matriz,
fresh-install, migrate-empty, upgrade-001-current, NUMBERING_HISTORY_SOURCE=164
upgrade-numbering-current, backup-restore-runtime, clean-install-backup y
accounting-role-access. Nginx usa el Python canónico con Jinja2 existente;
deployment-contract y baseline-compatibility-unit(11) PASS. No instalar deps globales.

Cuentas y Numeraciones: accounts-ui-local y numbering-local-e2e, primero Chromium
(3 casos cada uno), luego UI_E2E_BROWSER=webkit(1 cada uno), sin builds Angular
concurrentes. Datos y firma regulatoria sintéticos solo en clusters desechables.
No ensayos financieros en persistente ni producción. Conservar RED del pasivo164,
restore166 y fixture de cierre inicial, además de GREEN y logs del informe.

165/166 no tenían verify-mode; SQL inmutable conservado. Clasificación externa
exacta por SHA en database/algocredito_verify_legacy_modes.json; el migrador
mantiene enforcement read-only, y167 reemplaza la dependencia de filas históricas
para restore consolidado. Cualquier archivo desconocido o huella alterada sigue
fallando el contrato de despliegue; no excepción general.


## Cierre2C y migración local163→164 — 2026-10-19

Ejecución nueva, separada de los resultados anteriores:
[Informe](../deployment/reports/accounts-phase2c-close-2026-10-19.md) y
[evidencia JSON](../deployment/reports/accounts-phase2c-close-2026-10-19.json).
PostgreSQL1200 PASS/0 FAIL/0 SKIP (depósitos24, retiros30, P0-1…P0-4 y Financial
E2E incluidos); backend1048 PASS/206 SKIP (205 PG condicionales, ejecutados aparte;
1 Dart); arquitectura backend5 PASS; build/typecheck backend PASS.
Frontend tipos/specs/entitlements/arquitectura y build PASS; unitarios1401 PASS/
1 FAIL: `employee-form-dialog.component.spec.ts:77:71`, mensaje de error de API
undefined en vez de «Revisa los datos enviados.». Empleados sin modificar.
`verify:full` no pasó; build se ejecutó por separado.

Cuentas Chromium3/WebKit1 y Numeraciones Chromium3/WebKit1 PASS.
Upgrade163→1642 RED+4 GREEN; instalación limpia/base vacía/clean-install-backup,
backup-restore-runtime/accounting-role-access/matriz y unit compatibilidad11,
Nginx render y deployment contracts PASS. Nginx con Jinja2 ya disponible en venv;
no instalación global. No ejecución nativa de systemd en macOS.

Respaldo persistente completo:174 archivos SHA-256,244 tablas/80 empresas,
19,651 filas restauradas,17,625 huellas idénticas y868 FK sin violaciones;
ensayo164 con runtime no dueño y RLS positivo/negativo. Aplicación local164 con
SQL oficiales y sello canónico, verifyPASS,0 pendientes y readiness200164/164.
Sin pruebas monetarias en persistente ni cambios de roles/conexión persistentes.

Diagnóstico adicional privado: RED real del control de pasivo (asiento manual
DOP1.00 aceptado; conciliación detecta diferencia):23 PASS/2 FAIL esperados
(caso nuevo y padre), no confundir con PostgreSQL canónico1200 PASS. GREEN y
funciones2C.1 **NOT RUN**, requieren autorización financiera específica.
No se cambiaron ni debilitaron suites existentes. `git diff --check` se registra
al cierre en JSON; los resultados de bloques posteriores son históricos.

## Retiros en efectivo de cuentas164 — 2026-10-19

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-163-164-customer-accounts-withdrawals.test.sh
NUMBERING_HISTORY_SOURCE=163 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-withdrawals.test.ts` (30 nodos, los 35 escenarios
pedidos y extras): retiro directo con EG, billetes, asiento débito pasivo/crédito
caja (nunca gasto), débito, comprobante y auditoría; saldo insuficiente; 10,000
disponibles y dos retiros simultáneos de 7,000 (uno pasa, saldo 3,000); solicitud
con reserva sin efectivo/EG/asiento/débito; retiro directo bajo el umbral y
rechazo del atajo sobre él; aprobación por otra persona y entrega que consume la
reserva; autoaprobación prohibida (también OWNER y en la base) y aprobador que no
entrega; vencimiento (simulado solo en la base desechable deshabilitando y
rehabilitando las guardas en la transacción de la prueba) con evento EXPIRED;
aprobación reutilizada y reserva consumida una vez (tres entregas simultáneas);
rechazo y cancelación con liberación; retención administrativa; cuenta
suspendida, cerrada, restringida y suspendida tras aprobar; jornada cerrada, caja
inhabilitada, caja de otro (también OWNER), sin jornada; denominaciones sin
existencias o que no suman; licencia comercial; autorización regulatoria
suspendida (también al entregar una aprobada); conflicto y OWNER con conflicto;
topes por operación y diario; fallos contables (pasivo inactivo, asiento
inducido), del subledger, de Caja y del comprobante con ROLLBACK total (conteos,
saldo y existencias); reintento tras timeout y conflicto de clave; EG y MOV
únicos (MOV común con depósitos, guarda de número duplicado); egreso o reserva de
retiro huérfanos rechazados al COMMIT; inmutabilidad; aislamiento; conciliación
RECONCILED; reimpresión idéntica; depósitos siguen operando; préstamos intactos y
cliente con préstamo sin cuenta; RLS sin contexto; contexto y bandeja. RED: la
suite sobre163 falla en 28 de 29 subcasos (sin tablas de retiro). Suites de
cuentas 160–163 actualizadas al nuevo estado (`CASH_DEPOSITS_AND_WITHDRAWALS`,
CASH_WITHDRAWAL ENABLED, 49 rutas). El harness 163→164 da 2 RED (sin tablas;
privilegios previos con DELETE/UPDATE) y 4 PASS con runtime no dueño.

`upgrade-numbering-current` admite historia hasta163 y verifica la repetición de
SQL162/163 con verify164 (D-007).

Base local persistente 162→163 (autorizada): respaldo completo sin BYPASSRLS
(snapshot exportado único, volcados por empresa con RLS, 168 archivos con
SHA-256), restaurado en clúster desechable con 17 465 huellas idénticas y 853 FK
sin violaciones; ensayo de 163 en la copia; aplicación con preflight/verify y
sellado. [Informe](../deployment/reports/local-schema163-applied-2026-10-19.md).

Resultados 2026-10-19: PostgreSQL completo1200/1200, 0 FAIL/0 SKIP (P0-1…P0-4 y
Financial E2E incluidos); suite de retiros30/30; backend1048 PASS/206 SKIP
condicionales (205 raíces PG + 1 Dart); backend build y arquitectura5 PASS;
frontend verify (tipos, specs, entitlements, arquitectura) y build PASS, pruebas
1401/1402 (FAIL `employee-form-dialog` preexistente, sin cambios), specs de
cuentas44 (incluye bandeja «Retiros por decidir»); E2E Cuentas Chromium3/WebKit1
(depósito y retiro reales, capturas sintéticas del retiro con
`ACCOUNTS_E2E_SCREENSHOTS`), Numeraciones Chromium3/WebKit1 (primera corrida
WebKit FAIL al abrir el menú lateral móvil, intermitencia ya documentada en156;
repetición sin cambios PASS). Batería de migraciones (raíz candidata privada y
repositorio real): baselines140–163→164 (24 rutas), historias153/156–163,
upgrade-001-current, migrate-empty, fresh-install, migration-matrix,
backup-restore-runtime, accounting-role-access, clean-install-backup, upgrades
158→159 a163→164, unit de compatibilidad y deployment-contract (Jinja2 en venv
temporal) PASS. Primera corrida: upgrade-158-159 en el repositorio real rechazado
por el catálogo v163 aún publicado (inventario distinto, sin cambios en la base);
tras publicar el catálogo y la evidencia v164 repitió PASS, igual que 163→164,
upgrade-001-current, migrate-empty, unit y deployment-contract.
[Evidencia](../deployment/reports/baseline-compatibility-evidence-v164.json).

## Depósitos en efectivo a cuentas163 — 2026-10-19

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-162-163-customer-accounts-deposits.test.sh
NUMBERING_HISTORY_SOURCE=162 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-deposits.test.ts` (24 nodos, los 25 escenarios
pedidos): éxito con asiento débito caja/crédito pasivo y nunca ingreso, duplicado,
concurrencia (misma clave ×3 y claves distintas), fallos de Caja, de Contabilidad
(pasivo sin configurar, rol de caja ausente, asiento inducido), del subledger y del
comprobante con ROLLBACK total (mismos conteos de caja, billetes, CJ/MOV, hechos,
asientos, créditos, depósitos y auditoría), cuenta suspendida/cerrada/restringida,
sin autorización regulatoria, sin licencia comercial, jornada cerrada, caja
inhabilitada, caja de otro (también OWNER), conflicto y declaración ausente,
moneda/denominaciones/cambio sin existencias, depositante no titular, reintento y
conflicto de clave, CJ y asiento únicos, movimiento de depósito sin depósito
rechazado al COMMIT, inmutabilidad, aislamiento, conciliación RECONCILED,
reimpresión idéntica y auditada, contexto del depósito y préstamos sin cuentas.
Los fallos intermedios usan disparadores solo de la base desechable. RED: la
suite sobre162 falla (el rol de pasivo no existe). `customer-accounts.test.ts`
(9): única operación monetaria el depósito, 39 rutas, escrituras del módulo, 163
solo amplía restricciones con su nombre y 403 en todas las rutas. El E2E registra
un depósito real (recibe2000, cambio500), comprueba comprobante MOV, saldo y
disponible, y que en claro/oscuro el botón Buscar quede en la fila de filtros y el
selector use el fondo del tema; con el CSS anterior el botón quedaba 40px abajo
(RED). `ACCOUNTS_E2E_SCREENSHOTS=<dir>` guarda capturas sintéticas de los filtros.

El generador de baseline verifica cada versión ≥137 tras su SQL y al final las
hasta136 y la última (D-007); `upgrade-numbering-current` verifica la repetición
de SQL162 con verify163 y admite historia hasta162.

Resultados 2026-10-19: PostgreSQL completo1170/1170, 0 FAIL/0 SKIP; suite de
depósitos24/24; backend1048 PASS/205 SKIP condicionales; frontend verify y build
PASS, pruebas1393/1394 (FAIL `employee-form-dialog` preexistente, sin cambios);
E2E Cuentas Chromium3/WebKit1, Numeraciones Chromium3/WebKit1; upgrade162→163
2 RED+4 PASS; baselines140–162→163, historias153/156–162, upgrades158→159 a
162→163, upgrade-001-current, migrate-empty, fresh-install, migration-matrix,
backup-restore-runtime, accounting-role-access, clean-install-backup y
deployment-contract (Jinja2 en venv temporal) PASS. Primera corrida de la batería
en la raíz candidata: tres harnesses BLOCKED (necesitan git; repetidos en el
repositorio real, PASS) y upgrade-001-current/migrate-empty FAIL porque el
catálogo candidato no tenía la entrada del baseline vigente163; corregido el
candidato y repetidos, PASS. Catálogo y evidencia v163 publicados después.

## Subledger de Cuentas de Clientes162 — 2026-10-18

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-161-162-customer-accounts-ledger.test.sh
NUMBERING_HISTORY_SOURCE=161 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts-ledger.test.ts` (17): saldo cero, tipos reales
reservados y contabilidad obligatoria, precisión hasta 9999999999999999.99 y saldo
a fecha, historial paginado con saldo corrido y filtros, inmutabilidad (también
dueño), idempotencia (incluido 5 reintentos simultáneos), sin sobregiro y saldo
mínimo, dos débitos simultáneos (uno pasa), 12 créditos simultáneos sin huecos,
retención administrativa (contable intacto, disponible negativo, liberación por
otra persona), vencimiento, reservas (consumo único, liberación, reservas
simultáneas), compensaciones, restricciones/estado/cierre, conflicto de interés,
consulta propia y otra empresa, fecha y moneda, conciliación. Usa tipos `TEST_*`
registrados como dueño solo en el clúster desechable; no crea hechos contables.
RED: la misma suite sobre161 falla (`account_movement_types` no existe). El harness
161→162 da 2 RED (sin subledger; privilegios previos con UPDATE/DELETE en tablas
nuevas) y 4 PASS con runtime no dueño. Los harness160→161 y161→162 toman el
`runtime-privileges.sql` previo del historial de git (antes usaban HEAD, que ya
contiene161).

Hallazgo de prueba: el firmador de pruebas fechaba la vigencia en día UTC y, de
20:00 a 24:00 AST, la autorización aún no regía en el día local de la empresa
(UTC-4). Se corrigió el helper (vigencia desde el día UTC anterior) y un caso de 161
que usaba «ayer» en UTC; el producto evaluaba bien el día local.

Resultados 2026-10-18: PostgreSQL completo1146/1146, 0 FAIL/0 SKIP; backend1048
PASS/204 SKIP condicionales; frontend tipos/arquitectura/entitlements/build PASS y
pruebas1388/1389 (FAIL `employee-form-dialog` preexistente en HEAD065aa02);
specs nuevas del subledger8. E2E Cuentas Chromium3/WebKit1, Numeraciones
Chromium3/WebKit1. Batería de migraciones18/18, clean-install, unit de
compatibilidad y deployment-contract PASS; `git diff --check` PASS.

## Seguridad de Cuentas de Clientes161 — 2026-10-18

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-160-161-customer-accounts-security.test.sh
bash deployment/tests/upgrade-159-160-customer-accounts.test.sh
NUMBERING_HISTORY_SOURCE=160 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`regulatory-authorization.test.ts` (9): JSON canónico, firma Ed25519 válida,
alterada, clave desconocida/fuera de ventana/revocada, documento revocado, vigencia
>13 meses y caché por todos los campos. `postgres-customer-accounts-security.test.ts`
(13): registro160 retirado, fila forjada sin firma válida, rechazos de importación
(instalación, tenant, identidad legal, secuencia, reimportación, vencido), rotación y
revocación, declaración obligatoria, coincidencia documental, descarte por otra
persona, relación declarada, OWNER sin excepción, `/me/accounts`, perfil de
cumplimiento y aislamiento. La suite160 se adaptó a autorizaciones firmadas con un
firmador solo de pruebas (`test/helpers/regulatory-signing.ts`); ninguna clave
privada se guarda. El harness160→161 conserva 2 RED con los privilegios de HEAD
(runtime con EXECUTE/INSERT) y 6 PASS: migrador, runtime sin escritores, rol
regulatorio mínimo, CLI oficial de extremo a extremo, aislamiento y repetición.
El E2E crea `onboarding_regulatory`, firma con una clave efímera y declara en la UI;
espera la ventana del límite de API cuando queda poco presupuesto.

Resultados 2026-10-18: PostgreSQL completo1129/1129, 0 FAIL/0 SKIP (P0 y P0-4
incluidos); backend1047 PASS/0 FAIL/203 SKIP condicionales; frontend tipos,
arquitectura, entitlements y build PASS, pruebas1381/1382: único FAIL
`employee-form-dialog` por trabajo paralelo previo de Empleados (validación de
salario), ajeno a esta fase y no modificado. Specs nuevas de cuentas10 PASS.
E2E Cuentas Chromium3/WebKit1 y Numeraciones Chromium3/WebKit1 PASS. Primeras
corridas E2E móviles FAIL por 429 del límite de API (sin elevarlo); se corrigió el
spec con navegación SPA y espera de ventana. Primera batería de migraciones:
backup-restore-runtime FAIL (verify161 comprobaba EXECUTE de PUBLIC antes de que
restore reaplique privilegios); corregido con autorización expresa y repetida toda
la batería. deployment-contract dentro del directorio candidato falló solo porque
sus archivos eran enlaces simbólicos; se ejecutó en el repositorio real.

## Cuentas de Clientes fase1 (160) — 2026-10-18

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/upgrade-159-160-customer-accounts.test.sh
NUMBERING_HISTORY_SOURCE=159 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/accounts-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
```

`postgres-customer-accounts.test.ts` (18): catálogos, llave comercial, autorización
legal y transiciones, tipos reservados, versiones, idempotencia, titular, afiliación,
cumplimiento con revisión independiente, aprobación propia rechazada (incluido
OWNER y en la base), 20 aprobaciones concurrentes sin duplicados, rollback sin
consumo, número sellado, formato configurable, independencia de CJ/EG/PRE/REC,
estados, límite por cliente, RLS/sucursal, ciclo de vida y retención. Usa el
simulador de desarrollo solo para la llave comercial. `customer-accounts.test.ts`
(8): permisos solo del propietario, llave comercial, numeración, esquemas, ausencia
estática de rutas y escrituras monetarias, 403 en las 24 rutas. El E2E reutiliza
el harness canónico con `ACCOUNTS_UI_E2E=1` y un aprobador sintético; afirma que no
hay peticiones ni botones monetarios y que no hay desbordamiento horizontal.

Resultados 2026-10-18: backend1038 PASS/0 FAIL/202 SKIP; frontend verify:full1372
SUCCESS; E2E Cuentas Chromium3 y WebKit1, Numeraciones Chromium3 y WebKit1;
upgrade159→160, historias153–159, baselines140–159→160, upgrade-001-current,
migrate-empty, fresh-install, migration-matrix, deployment-contract (Jinja2 en venv
temporal) y accounting-role-access (rg de VS Code en PATH temporal) PASS.
Primera corrida: PostgreSQL completo1113 PASS/2 FAIL (repeat159 protegido asumía
ledger159 en el baseline vigente) y backup-restore-runtime FAIL (verify160 no aceptaba
`baseline_v160`). Corregidos con autorización expresa y repetida toda la batería:
PostgreSQL completo1115/1115 0 FAIL/0 SKIP, backup-restore-runtime PASS,
upgrade-158-159 14/14 con ledger real. Las corridas FAIL se conservan como evidencia.

## Concurrencia nativa del actualizador en Debian temporal — 2026-10-17

`deployment/tests/native-updater-concurrency.test.sh` requiere Debian, usuario
no root con sudo y marcador `/etc/algocredito-disposable-ops` creado solo en guest
desechable. Reutiliza el fixture canónico update-rollback, pero retira el doble
de flock: kernel Linux real y dos procesos reales de update.sh. Mantiene DB/API/
Nginx controlados y lo declara. Unidades systemd reales aparte sostienen/liberan
el mismo lock; exit23 y parada verifican liberación y reintento. No instala el
candidato. Nunca ejecutarlo sobre un servidor operativo.

```bash
# Solo dentro del guest Debian marcado desechable, usuario de pruebas no root.
bash deployment/tests/failure-paths.test.sh
bash deployment/tests/update-rollback.test.sh
bash deployment/tests/release-integrity.test.sh
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/native-updater-concurrency.test.sh
NUMBERING_HISTORY_SOURCE=157 bash deployment/tests/upgrade-numbering-current.test.sh
```

Ejecutado Debian13.7 arm64/QEMU-HVF: failure-paths31 PASS, sin SKIP flock; native
update exclusión/una activación/liberación fallo/systemd PASS; PostgreSQL17.11
157→159/RLS/runtime/repeat PASS. El nuevo harness final también se ejecutó tras
ajustar cleanup/default de ROOT. stat BSD-primer-en-GNU dio RED en release-integrity;
GNU -c primero y fallback BSD dio GREEN en ambos SO, sin relajar640/750.

Candidato1.4.1 del commit333dd89 limpio construido dos veces, idéntico y verificado;
no se instaló. E2E instalado12/13/amd64 y producción NOT RUN. Esta evidencia no
reemplaza Financial E2E ni el gate real del release instalado; no se modificó el
Financial Core ni se repitió su auditoría. VM/medio/disco/claves eliminados.
[Informe](../deployment/reports/operational159-debian-2026-10-17.md).


## Guardas de códigos originales159 — 2026-10-17

```bash
bash deployment/tests/upgrade-158-159-cash-identifiers.test.sh
bash deployment/tests/postgres-complete.test.sh
NUMBERING_HISTORY_SOURCE=158 bash deployment/tests/upgrade-numbering-current.test.sh
bash deployment/tests/baseline-compatibility.test.sh
```

Todos usan bases desechables, nunca `.env` ni la DB persistente. El primer runner
restaura158, prueba rechazo del migrador sin maintenance y ejecuta la suite159
con runtime separado no dueño/superusuario/BYPASSRLS.14 PASS: códigos originales,
NULL históricos, asignación inicial, reservas frescas/tipo, savepoints, reintentos,
rollback, entregas y jornadas pendientes, despacho, sello no reabrible, RLS,
privilegios y repetición159. Conservación exacta de campos de negocio antes/después.
RED de las cinco tablas bajo158 conservado; no se debilitan pruebas para159.

El runner completo ejecutado sobre el baseline candidato159 (mismo artefacto SHA256
publicado localmente) obtuvo1097 PASS/0 FAIL/0 SKIP. P0 financieros y R-02 PASS.
Backend1030 PASS/201 SKIP condicionales; frontend1357 SUCCESS. Pruebas del
actualizador conservan un SKIP de concurrencia real sin flock nativo en macOS;
no confundir exit0 del harness con ejecución de ese caso. [Resultados y comandos
reales](../deployment/reports/cash159-recertification-2026-10-17.md).

## Recertificación CJ/EG158 — 2026-10-17

Resultado histórico de schema158 **NO-GO**: regresiones financieras PASS, pero dos controles de
código histórico bajo runtime real no dueño siguen FAIL. Reproducción dirigida:

```bash
CASH158_CHECK_HISTORY=1 bash deployment/tests/upgrade-157-158-cash-sequences.test.sh
bash deployment/tests/cash158-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/cash158-ui-local.test.sh
bash deployment/tests/numbering-local-e2e.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/numbering-local-e2e.test.sh
bash deployment/tests/update-rollback.test.sh
```

El primer comando fija su destino en158 y falla deliberadamente allí: demuestra que el
runtime puede cambiar códigos de movimientos/jornadas, siempre con rollback y
fixtures desechables. No modificar158 ni omitir esa evidencia para declarar GO.
Los demás comandos pasan. El harness Caja/Usuarios es opt-in, usa app/auth/DPoP
reales, actores/plan LOCAL_LEGACY sintéticos y ninguna operación de dinero.
Conserva permisos/rate limits y usa navegación SPA para no saturarlos.

R-02: RED en HEAD aislado con schema156 y158 (6 PASS/2 FAIL cada uno); usuario
autorizó corregir únicamente la expectativa temporal protegida. GREEN: PostgreSQL
completo1083/1083,0 SKIP, P0-4 incluido31/31. Backend1030 PASS/200 SKIP (199 PG
condicionales ejecutados en runner;1 Dart ausente); frontend1357 SUCCESS.
Numeraciones3+1 y Caja/Usuarios3+1 por Chromium/WebKit; Billing51 por motor.
Nginx render y dos configuraciones Nginx reales PASS; Jinja2 solo en venv temporal.
Contratos, tipos/arquitectura/builds, baselines140–157, historias1/2/153/156/157,
fresh/empty/repetición/integridad PASS. Un caso de carrera operacional con flock
nativo SKIP; producción, migración persistente y recuperación real NOT RUN.
Actualizador RED/GREEN adicional: no instala directorios de caché ni reinicia
release anterior después de avance de schema durante mantenimiento.
[Informe, manifest de evidencia y comandos](../deployment/reports/cash158-recertification-2026-10-17.md).

## Lenguaje visual global

`bash deployment/tests/ui-foundation-local.test.sh` ejecuta la app real sobre
PostgreSQL desechable y ocho pantallas, en escritorio/tablet/móvil, claro/oscuro,
sin escrituras de negocio. `UI_E2E_BROWSER=webkit` selecciona la matriz móvil WebKit.
Usa navegación SPA y respeta rate limits; nunca cambia configuración de seguridad.
Frontend completo1351 SUCCESS, tipos/arquitectura/build PASS; visual Chromium3 y
WebKit1 PASS; Billing actualizado12 E2E PASS. Se verifican expansión/teclado,
selección nativa, menú, formulario, tamaños táctiles y alto contraste (Chromium).
Las capturas esperan transiciones finitas y solo contienen datos sintéticos.
[Comandos, archivos y límites](../frontend/docs/VISUAL_FOUNDATION.md).

## Onboarding Cloud154 — pruebas locales

Desde la raíz:

```bash
ONBOARDING_TEST_PG_ONLY=1 bash deployment/tests/onboarding-local-e2e.test.sh
bash deployment/tests/onboarding-local-e2e.test.sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/upgrade-001-current.test.sh
```

Los harnesses crean su propio PostgreSQL desechable, no leen .env ni apuntan a
bases persistentes. El E2E compila frontend, usa app/auth/DPoP reales en loopback y
bloquea fetch externo. Chrome local y PostgreSQL son prerrequisitos. Las capturas
sintéticas se guardan en `/tmp/algocredito-onboarding-ux`; no hay traces/HAR/tokens.
`APP_TEST_DATABASE_DIR` en upgrade-001-current también permite validar un paquete
local, igual que migrate-empty, sin cambiar las guardas de producción.

Backend: `npm run test:build` y `npm run build` desde backend. Frontend: `npm test --
--watch=false --browsers=ChromeHeadless`, `npx tsc -p tsconfig.app.json --noEmit`,
`npx tsc -p tsconfig.spec.json --noEmit` y `npm run build -- --configuration production`.
Resultados: backend1013 PASS/198 SKIP DB/0 FAIL; frontend1345 PASS; PostgreSQL
completo1063 PASS/0 FAIL/0 SKIP; focal onboarding10 PASS; Angular focal42 PASS;
E2E escritorio/tablet/móvil3 PASS. Tipos app/spec sin errores. RED inicial de módulo
inexistente y arquitectura sin controlador corregidos y repetidos en GREEN.
14 rutas oficiales de baseline140–153→154, historia1/2, instalación vacía y negativos
de integridad/ruta: ejecutados. La evidencia153 se conserva; la política154 solo
marca PASS las rutas nuevamente ejecutadas.
[Diseño, alcance y evidencia](../backend/docs/onboarding/design.md).

Las suites y fixtures financieros P0 son evidencia protegida. Su edición
requiere autorización humana específica; cambiar conteos, añadir skips o
relajar assertions no constituye recertificación. Reutilizar estos runners
según el [procedimiento canónico](FINANCIAL_CORE_PROTECTED_BASELINE.md#autorización-cambio-mínimo-y-recertificación)
y el [inventario](FINANCIAL_CORE_SCOPE.json), sin crear otro motor financiero.

Usa primero tests del módulo afectado. Ejecuta suite completa solo para cambio
transversal, release, migration crítica, seguridad, dinero o evidencia de
regresión amplia.

## Comandos reales

### Contrato histórico terminal impagado: comprobación y nueva compra

Intervención sobre main/1cb0f32, producto detectado1.3.36/schema153 sin cambios.
RED real: git archive de HEAD a un directorio temporal aislado con la matriz
nueva, mismas dependencias y PostgreSQL desechable:21 PASS/3 FAIL (elegible,
concurrente y suite contenedora). GREEN final:25 PASS/0 FAIL/0 SKIP. Las primeras
fixtures infringían finished_at/fingerprint; se corrigió la preparación conforme
al schema canónico antes de repetir RED contra HEAD. No se cambiaron migraciones
ni se relajaron comprobaciones del código vigente.

La matriz comprueba fecha antigua conservada, recompra atómica explícita y pago
vigente, RLS, concurrencia, tenant ausente/incorrecto, pagos/ledger parcial/error,
alta_pagada ausente/true, HTTP502, intento en vuelo/no terminado/repetido, fecha
de fin futura, intención desconocida/suspender, otros comandos y generación nueva.
Se conserva la operación original y no se vuelve a emitir #5/#7. Un caso adicional
detectó que una marca de reconciliación no debía excluir un pago aprobado local:
RED23 PASS/2 FAIL y GREEN25 PASS tras conservar siempre ese bloqueo.

Backend completo1010 PASS/197 omisiones condicionales; PostgreSQL completo final1047
PASS/0 FAIL/0 SKIP; frontend1319 PASS; tipos, arquitectura y builds PASS. La prueba
de UI verifica que una fecha histórica OVERDUE no bloquea Elegir plan cuando el
backend autoriza. Las matrices de navegador incluyen un caso independiente con
BILLING_E2E_UPDATED_CONTRACT=1 BILLING_E2E_TERMINAL_RECOVERY=1, manteniendo las
matrices legacy y actualizada completas. Resultados finales en la guía específica.

Resultado navegador: recuperación1 PASS, actualizada6 PASS y legacy44 PASS por
motor Chromium/WebKit móvil. Runtime PostgreSQL no propietario95 PASS sin FAIL/SKIP
por harness final. Integridad de migraciones cubierta por backend y diff-check PASS.

La primera fixture de navegador carecía de snapshot histórico de lectura y el
login devolvió503; se preparó mediante el lector canónico, sin saltar autenticación.
Se observó una intermitencia al cerrar el modal en WebKit actualizado:3 PASS,
1 FAIL/2 no ejecutadas. La repetición completa sin cambios pasó6/6. Se conserva
el fallo en el log; no se modificó 3DS, la prueba ni el gate para superarlo.
Logs de esta fase: /tmp/billing-terminal-*.log. Proveedor simulado y DB desechable;
no se ejecutó recuperación ni cobro reales para926. Guía:
backend/docs/integrations/billing-terminal-unpaid-recovery.md.

### Cliente de recuperación auditada SaaS

Nueva intervención sobre ce3cdfe, sin cambios de frontend ni contratos HTTP.
`backend/test/billing-recovery-cli.test.ts`: RED por ausencia del ejecutable;
GREEN8 PASS. Firma canónica reutilizada, GET, preparación sin HTTP, consentimiento
explícito, misma clave/cuerpo ante pérdida de respuesta, evidencia/fecha/actor,
permisos/origen, sobrescritura rechazada y ausencia de secretos en salidas.
Un simulador inicial devolvía otro proposalId en APPROVE; se corrigió el eco
contractual sin relajar la comprobación de identidad del cliente.

`postgres-billing-recovery.test.ts` ahora ejecuta el cliente contra HTTP firmado
real y PostgreSQL desechable: otro actor aprueba, replay idempotente, auditoría
conservada y canContract=true con canWrite=false. Focal84 PASS sin FAIL/SKIP.
Backend completo1010 PASS/196 omisiones condicionales; arquitectura5 PASS y build
PASS. PostgreSQL completo1022 PASS/0 FAIL/0 SKIP. git diff --check PASS. Integridad de migraciones
está cubierta por la suite backend; no hay archivos database modificados.
No se reejecutó frontend ni Billing E2E de navegador en esta intervención;
sus resultados de la fase anterior no se presentan como una ejecución nueva.
Logs: /tmp/billing-recovery-cli-{red,green,backend-final,build-final,architecture-final,
postgres-final,postgres-complete}.log. Proveedor simulado, sin operación sobre926.
Procedimiento: backend/docs/integrations/billing-cancellation-recovery-operator.md.

### Comandos del proyecto

```bash
# Backend: unit/contrato sin DB real
cd backend
npm run test:build
npm run build

# Backend/PostgreSQL real: aislado, obligatorio para RLS/concurrencia/migrations
# APP_TEST_DATABASE_URL debe apuntar solo a algocredito_test y ser distinta a DATABASE_URL.
APP_TEST_DATABASE_URL='postgresql://…/algocredito_test' npm run test:postgres

# Frontend
cd ../frontend
npm run typecheck
npm run typecheck:spec
npm run check:entitlements
npm test -- --watch=false --browsers=ChromeHeadless
npm run build -- --configuration production
npm run e2e

# Deployment / baseline
cd ../../
./deployment/scripts/package-release.sh   # pruebas backend/frontend + build + paquete
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/nginx-render.test.sh
bash deployment/tests/nginx-operational.test.sh
bash deployment/tests/health-contract.test.sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/install-flow.test.sh
bash deployment/tests/production-readiness-contract.test.sh
bash deployment/tests/update-rollback.test.sh
bash deployment/tests/failure-paths.test.sh
bash deployment/tests/build-artifact.test.sh
bash deployment/tests/install-package.test.sh
bash deployment/tests/ansible-collections.test.sh
bash deployment/tests/about-links.test.sh
bash deployment/tests/clean-install-backup.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/upgrade-136-137.test.sh
bash deployment/tests/upgrade-137-140.test.sh
bash deployment/tests/upgrade-140-141.test.sh
bash deployment/tests/upgrade-141-142.test.sh
bash deployment/tests/upgrade-142-143.test.sh
bash deployment/tests/upgrade-143-144.test.sh
bash deployment/tests/upgrade-144-145.test.sh
bash deployment/tests/fresh-install-pgss.test.sh
bash deployment/tests/restore-extensions.test.sh
bash deployment/tests/migration-matrix.test.sh
```

E2E requiere API `localhost:3000`, Angular `localhost:4200` y DB controlada.
Detalle: [e2e/README.md](../frontend/e2e/README.md).

## Matriz

| Cambio | Mínimo |
| --- | --- |
| Visual Angular | specs afectadas, typecheck, build |
| API/contrato | backend unit/contrato, build, frontend afectado |
| DB/migración | PostgreSQL, preflight/verify, fresh-install o matriz según alcance |
| Financiero/Caja/Contabilidad | tests de dominio, PostgreSQL real, integración relacionada, concurrencia si aplica |
| Tenant/RLS/permisos | PostgreSQL real multi-tenant/RLS + HTTP/servicio afectado |
| Transversal/release | backend, PostgreSQL, frontend, E2E, deployment, fresh install y matriz |

## Reglas

- No usar DB de desarrollo para tests PostgreSQL.
- `APP_TEST_DATABASE_URL` es obligatoria y distinta de `DATABASE_URL`.
- Para invariante PostgreSQL, mocks/unit tests no son evidencia suficiente.
- No ejecutar toda la matriz por cambio trivial sin dependencia transversal.
- Documentar resultado real; no convertir suites no ejecutadas en PASS.

## Collections operations 1.3.16

`test/postgres-collections-operations-audit.test.ts` usa fixtures existentes,
servicios/queries y PostgreSQL real: filtro mora, scopes, cliente compartido,
historiales, privacidad, promesas/acuerdos sin efecto financiero, replay concurrente,
CSV, pagos reales y recuperación. Forma parte del runner PostgreSQL canónico.
`test/collections-operations-authorization.test.ts` prueba15 negativas HTTP contra
routers reales, con identidad sintética; no sustituye login/DPoP E2E.

Para PG, el camino recomendado es el runner aislado, que incluye este spec y
redirige tanto el pool de fixtures como el de servicios a la misma base temporal:

```bash
# desde la raíz, no usa .env ni una base existente
bash deployment/tests/postgres-complete.test.sh
# autorización HTTP: desde backend, con configuración sintética de test:build
node --import tsx --test test/collections-operations-authorization.test.ts
```

No ejecutar directamente el spec PG habilitando solo `RUN_POSTGRES_TESTS`:
su pool de fixtures y los servicios deben apuntar al mismo entorno aislado.

Resultado local2026-10-07: focal24/24; frontend dirigido28/28; PG completo611/611
(105 archivos,0 FAIL/0 SKIP); frontend1178/1178. Backend global964 PASS/3 FAIL/164
skips: fallos de assertions PDF en tarea visual paralela; no se afirma PASS global.
163 raíces PG se habilitan en runner aislado; el restante skip Dart no tiene sujeto
Mobile en este checkout. Typechecks/builds y migration integrity9/9 PASS. Suites
financieras P0 intactas y verdes dentro del runner completo; E2E financiero31/31.
[Matriz y límites de evidencia](../backend/docs/COLLECTIONS_OPERATIONS_AUDIT_1_3_16.md).

El harness 144→145 crea un clúster PostgreSQL temporal: preflight, upgrade,
verify y repetibilidad; prueba HTTP M2M, rechazo a clientes/otro tenant, guards,
límites, RLS, prohibición de asignación local/tiendas y revocación con privilegios
runtime reales. Reejecuta catálogo/lifecycle con fixtures y dueño de objetos sin
BYPASSRLS para su limpieza. Solo utiliza respuestas AlgoBack sintéticas;
no verifica asignación ni controles del servidor externo. Las specs de billing
verifican DOM sin ofertas/controles comerciales y retorno al plan comercial.
Incluye también el resolver canónico con HTTP directo, estados y fuentes;
regresión de cupos/módulos, originación y simulador DEV. Después de modificar
`backend/src/shared/entitlements.contract.ts`, genera su vista con
`node frontend/scripts/sync-entitlements-contract.mjs`; no edites la copia.

## Billing: E2E local aislado

`bash deployment/tests/billing-local-e2e.test.sh` crea PostgreSQL temporal desde
baseline verificado, usa runtime sin BYPASSRLS y ejecuta Angular/Express reales
con login/rotación/DPoP. AlgoBack/3DS son un simulador de loopback: no hay tráfico
ni cobros reales. Requiere Node 24, PostgreSQL 17, OpenSSL, sha256sum y Chrome.
El certificado autofirmado y la excepción TLS viven solo en la suite dedicada.
No persiste tokens/tarjetas en traces, HAR o storage y no eleva rate limits.
La suite PostgreSQL `postgres-billing-matrix` solo admite este entorno efímero.
Matriz A–V, fallos, resultados y gaps externos:
[billing-e2e-matrix.md](../backend/docs/integrations/billing-e2e-matrix.md).

## Cierre operacional aislado

`postgres-complete.test.sh` crea clúster loopback, verifica baseline vigente y
ejecuta el runner canónico con `APP_TEST_DISPOSABLE_DATABASE=1`; no usa `.env` ni
DB existente. Requiere CLI PostgreSQL 17, Node 24/dependencias backend, Python y
sha256sum. Resultado actual: 95 archivos, 408 PASS, cero skips. Los 133 skips de
backend unit son 132 raíces DB (subtests se expanden al habilitarlas) y una
revisión Dart sin sujeto en este checkout.

`backup-restore-runtime.test.sh` usa backup/restore oficiales reales con datos
sintéticos, catálogos/RLS/constraints/ownership/grants/secuencias/runtime; sella
sólo estado temporal. No certifica backup operativo. En macOS puede requerir
`PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5` para el clúster local efímero.

`nginx-operational.test.sh` necesita Nginx (`NGINX_TEST_BINARY` permite binario
temporal) y Python/Jinja2 (`PYTHON`); prueba template canónico, nginx -t, TLS,
ambos layouts, headers, SPA/API, caché y gzip. `health-contract.test.sh` usa
HTTP/curl reales en loopback. Dependencias faltantes producen OMITIDA, nunca
PASS. Las suites de VM siguen requiriendo Debian marcado desechable y root;
contratos locales con comandos controlados no prueban systemd/ClamAV real.

El E2E de VM exige `--package <artefacto.tar.gz>` y su `.sha256`: verifica el
release sellado antes de transferirlo e instalarlo; no construye ni instala
fuentes de un árbol dirty. Comandos y alternativa con ISO oficial firmada:
[PRODUCTION_READINESS.md](../deployment/PRODUCTION_READINESS.md). El seguimiento
P1 documenta Debian 13.7 arm64 real, idempotencia, headers HTTPS y el gate
corregido; no equivale a validar un paquete nuevo que aún requiere commit:
[p1-operational-closure-2026-10-03.md](../deployment/reports/p1-operational-closure-2026-10-03.md).

Resultados por script, diferencia local/servidor y veredicto BLOCKED:
[production-operational-closure.md](../deployment/reports/production-operational-closure.md).


## Privilegios runtime de registro de pagos

Regresión de privilegios runtime (2026-10-08):
`bash deployment/tests/payment-runtime-permissions.test.sh` crea cluster
loopback desechable y restaura el baseline dinámico con checksum. Reproduce
POST500/42501 con owner=runtime; prueba separación de roles explícita,
reconciliación canónica idempotente, pagos TRANSFER/CASH físicos, rollback,
período cerrado, append-only, RLS/cartera/RBAC y POST real tras dump/restore
sin owner/ACL. PASS10/10; no lee .env ni toca bases existentes. Requiere
PostgreSQL CLI, Node/dependencias backend, Python3 y sha256sum; faltantes fallan
como BLOQUEADO, no como PASS. Es complementaria a accounting-role-access.
Frontend: payments-cash-context.spec.ts cubre CASH directo sin Caja, CASH
físico, TRANSFER y respuesta superada. Informe y límites del ambiente:
[Payment permission regression](../backend/docs/PAYMENT_REGISTRATION_PERMISSION_REGRESSION.md).

## Core de préstamos P0-1 (2026-10-04)

Ejecutado sobre cluster PostgreSQL efímero creado/restaurado/limpiado por
`bash deployment/tests/postgres-complete.test.sh`, sin .env ni DB productiva.
Suite completa: 429 PASS, 0 FAIL, 0 SKIP; 19 escenarios adicionales sobre las
410 de entrada, en el archivo de concurrencia existente.

Backend `npm run test:build`: 952 PASS, 154 SKIP JUSTIFICADO (153 raíces PG
sin habilitar en esa ejecución y 1 revisión Dart sin proyecto); las primeras
se ejecutan en el runner PostgreSQL y expanden subtests. No sumar esos skips
como pruebas no ejecutadas del runner completo.

Dirigidos: 21/21 (2 unitarios, incluido barrido de 54 fixtures flat, y 19 PG).
`test/loan-core-authorization.test.ts` añade una prueba HTTP local de 12 rutas
críticas reales con permisos de consulta. Aísla RBAC, no certifica login/DPoP.
Frontend ChromeHeadless 1106/1106, typecheck app/spec y production build PASS;
backend build PASS. `git diff --check` PASS.

`npm run verify:full` abortó por explicit-any heredado en
`frontend/src/app/features/accounting/models/financial-reporting.models.ts:36`,
confirmado en HEAD. Typechecks pasaron; tests/build se ejecutaron por separado.
No afirmar que el verificador de arquitectura pasó. No se ejecutó E2E de
navegador del ciclo completo ni E2E bancario/producción.

Matriz y límites: [LOAN_CORE_P0_AUDIT](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## Cierre P0-2 — Cobros / Caja (2026-10-04)

Validación sobre schema/baseline 145, sin migración nueva ni producción:

- `bash deployment/tests/postgres-complete.test.sh`: 447/447 PASS, cero skips;
  429 previos más 18 nuevos en `postgres-cash-p0.test.ts` (17 subcasos y raíz).
  El runner oficial crea y elimina su cluster local aislado; no usa `.env`.
- Backend `npm run test:build`: 952 PASS; 155 SKIP JUSTIFICADO en esta ejecución:
  154 raíces PostgreSQL se ejecutaron en el runner completo anterior y una
  prueba Dart carece de proyecto. No sumar contadores de suites superpuestas.
- Selección Cash/Payments/recibos/P0-1: 149/149; ejecución adicional:
  131/131; selección dirigida P0-1 independiente: 21/21. Todas PASS. Los 149, el runner completo, backend y P0-1 se repitieron
  tras la última guarda de inventario del void.
- Frontend `npm test -- --watch=false --browsers=ChromeHeadless`: 1106/1106 PASS.
- Typechecks backend y Angular app/spec; builds producción backend y Angular:
  PASS. Integrity de migraciones incluida en backend: nueve casos PASS.
- HTTP real de cashRouter y middleware con PostgreSQL y auth sintética:
  18 acciones críticas denegadas. Pruebas P0-1 mantienen sus 12 acciones.
- `git diff --check`: PASS al cierre documental.

No se ejecutó E2E completo de navegador/bancos. El verificador de arquitectura
frontend no se reejecutó: conserva el P2 explicit-any documentado en P0-1;
no confundirlo con typechecks/build. Matriz, comandos/evidencia y límites:
[P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## Cierre P0-3 — Accounting (2026-10-04)

Backend `npm run test:build`: 953 PASS; 156 skips (155 raíces PG, habilitadas
aparte, y 1 revisión Dart sin proyecto). Runner aislado canónico
`bash deployment/tests/postgres-complete.test.sh`: 97 archivos, 462/462 PASS,
cero skip; incorpora `postgres-accounting-p0.test.ts` (15 contando raíz).

Focalizadas contables: 200/200, reutilizando core/chart/journal/close/coverage/
source-integrity/period-lock/year-close/adoption/LA/OA/FR/fiscal/Cash y nuevas
pruebas P0-3. Regresión P0-1 21/21, P0-2 149/149.
`accounting-core-authorization.test.ts` prueba 52 acciones HTTP sobre routers
reales con sesión sintética consultiva. Frontend1108/1108, Libros3/3,
typechecks app/spec y builds PASS. Migration integrity/upgrade144→145 PASS.

Nuevo `bash deployment/tests/accounting-role-access.test.sh`: clúster
loopback desechable, baseline/grants canónicos, roles separados; verifica
RLS por tenant, ownership, rechazo DDL/TRUNCATE y backup solo lectura.
Dependencias: CLI PostgreSQL, Python3, sha256sum, rg. No lee .env ni DB
instalada. Backup-role-access y restore-runtime oficiales también PASS
con datos sintéticos, sin certificar backup operativo real.

Pruebas nuevas reproducen cinco defectos (red antes de fuente), precisión
200 líneas, rollback a mitad de borrador, retry concurrente, posting/reversal,
ajustes concurrentes, close/unmatch y doble cierre. EXPLAIN ANALYZE de cinco
consultas reales usa fixture pequeña; no es un benchmark productivo.
Shell syntax y git diff --check PASS; ShellCheck SKIP (ausente); E2E
navegador/bancos/DGII no ejecutado. No ampliar PASS a producción.
[Informe canónico](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

La regresión adicional de registro retroactivo entre lecturas del Mayor
falló antes de la corrección (apertura10 y saldo corrido3). Consulta única
conserva apertura0/saldo3 y la siguiente lectura muestra apertura10/saldo13.

## P0-4 financiero transversal — 2026-10-04

`backend/test/postgres-financial-e2e.test.ts` reutiliza servicios reales de
Loans/Payments/Cash/Accounting/Reporting y el modelo de recibos/auditoría.
Clúster local desechable, baseline145 verificado y rol NOBYPASSRLS. Triggers
solo de prueba inducen errores DB/pérdida de allocation y se retiran al
finalizar; nunca aplicar a una DB instalada ni producción.

Comando canónico: `bash deployment/tests/postgres-complete.test.sh`.
Ejecuta98 archivos,489 tests:487 PASS/2 FAIL/0 SKIP. Un escenario P1 falla
porque una jornada CASH nominal100 cierra operativamente pero no concilia
inventario físico0 con control100 y bloquea cierre contable; el otro FAIL
es su raíz. Esta aceptación permanece habilitada, sin skip ni expectativa
relajada, hasta resolver el contrato. El comando debe seguir fallando.

Focalizado nuevo:27 tests,25 PASS/2 FAIL/0 SKIP. Regresiones P0-1 21/21,
P0-2 149/149, P0-3 200/200 PASS. Backend953 PASS/157 SKIP (156 raíces PG
se ejecutan aparte;1 Dart ausente), frontend1108/1108; tsc backend/frontend,
builds y migration integrity PASS. No sumar pruebas solapadas. El backend
unitario tuvo un fallo temporal worker-loop bajo carga; repetición completa
PASS sin cambiar ese código. E2E navegador/bancos externos no ejecutado.

Informe con invariantes, cifras, failures y BLOCKED:
[P0-4](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md).

## P0-4.1 — aceptación vigente F04-03 — 2026-10-04

Sustituye los resultados RED del corte P0-4 previo; no borra esa evidencia.
Runner canónico `bash deployment/tests/postgres-complete.test.sh`:98 archivos,
493/493 PASS,0 FAIL,0 SKIP. Financial E2E31/31:30 subcasos+raíz; mantiene
F04-03 y añade cambio/assignment/movimiento concurrente e historia nominal
negativa. Precondiciones físicas explícitas desde catálogo real; DOP cents
no representables se prueban por método bancario, sin redondear dinero.
No se mockean productores/libro/reconciliación. Baseline145 verificado,
clúster loopback desechable NOBYPASSRLS, sin .env/DB instalada, cleanup final.

P0-1 21/21, P0-2 149/149, P0-3 200/200 PASS. Backend953 PASS/157 SKIP
justificados156 raíces PG aparte +1 Dart ausente; frontend1109/1109.
Typechecks app/spec/backend, builds producción, migration integrity9,
Authorization Loans12/Cash18/Accounting52 y git diff --check PASS.
Check arquitectura frontend adicional FAIL heredado explicit-any de reportes
contables: archivo sin cambios frente a HEAD; no se afirma npm verify PASS.

Evidencia final en `/tmp/algocredito-p04-1-evidence/`; resumen duradero,
comandos, resultados y límites en [P0-4 secciónV](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md#v-cierre-f04-03--p0-41).
No sumar suites focalizadas solapadas al total DB. No producción/E2E externos.

## Passkeys / WebAuthn — schema146 (2026-10-05)

Continúa la auditoría inicial, sin repetirla. Validación actual:3 unit
criptográficos reales,25 casos PostgreSQL (raíz+24 subcasos) y1 E2E en Chrome154
con autenticador virtual CTAP2.1 discoverable/UV, API real y PostgreSQL aislado.
Enrolamiento inicial password+TOTP, login passkey sin otro factor, renombre,
refresh, revocación/logout, replay, negativos, máximo4 concurrente y
emisión/revocación concurrente. No mockear verificador ni DB para invariantes.

```sh
(cd backend && npm run test:build && npm run build)
bash deployment/tests/postgres-complete.test.sh
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
bash deployment/tests/passkeys-browser.test.sh
bash deployment/tests/upgrade-145-146.test.sh
```

Runner navegador requiere Chrome instalado, Node24, CLI PostgreSQL17,
Python3/sha256sum, dependencias backend/frontend y build frontend. Usa nuevo
cluster localhost y rol NOSUPERUSER/NOBYPASSRLS; no lee .env ni DB existente y
limpia recursos. Harness test-only restringido a APP_PASSKEY_E2E=1,
localhost y algocredito_test, sin traces/storageState persistiendo tokens.
`PASSKEY_E2E_SCREENSHOTS=<dir>` guarda capturas de los estados de la UX de
gestión (vacío, una y cuatro passkeys, diálogos de alta, confirmación por
passkey y alternativa, menú, eliminación y móvil); solo imágenes. La vista de
cuatro passkeys usa una lista simulada en el navegador; el resto es real.

Evidencia global: PostgreSQL previo518/518 PASS; último517 PASS/1 FAIL/0 SKIP
(99 archivos) por test semanal de mora antes de12:00 UTC, con motor/test sin
cambios; no se presenta como PASS global. Backend956 PASS
con158 skips justificados (157 raíces PG ejecutadas por runner y1 Dart ausente),
frontend1118/1118, typechecks y builds PASS. Upgrade145→1462x, grants runtime,
baseline146 canónico, fresh-install DB y matriz histórica PASS. Schema snapshot
preexistente equivalente excepto auth_sessions extendida; P0-1 21/21, P0-2
149/149, P0-3 200/200 y P0-4 31/31 PASS sin editar fuentes/assertions financieras.

No confundir con resultados de gates separados: frontend architecture FAIL
por explicit-any heredado; audit frontend FAIL por advisory router SSR
(la SPA cliente actual no está afectada según advisory oficial). No afirmar
pruebas en hardware físico, Safari/Firefox/iOS/Android ni RP productivo;
no ejecutadas. [Reporte canónico y límites](../backend/docs/PASSKEYS_WEBAUTHN.md).


## MFA/session/rate/autofill — corrección1.3.16 (2026-10-05)

Reutiliza el runner passkeys anterior: nuevos casos de enrollment incorrecto,
espera real305s y autenticador virtual internal, además del USB anterior. No
se eleva AUTH_RATE_LIMIT_MAX: default20. El harness controla únicamente estado
sintético de algocredito_test; no es API de producción. Guardar traces/HAR,
cookies, claves o tokens está prohibido. Reproducir con los comandos del
[reporte canónico](../backend/docs/MFA_PASSKEY_SESSION_AUDIT_1_3_16.md).

Pruebas nuevas PostgreSQL ejercen401 enrollment, cookie/sesión intacta,
reintento correcto, recent-auth403, challenge401 y brute force429 real. Unit
cubre single-flight, token rechazado con TTL local vigente, renovación
transitoria y bootstrap429/503, ventana/Retry-After, key por operación/usuario
y proxy loopback con XFF prefijado. DOM verifica username/current-password/
one-time-code; no sustituye AutoFill real de Safari ni YubiKey física.
P0-1/P0-2/P0-3/P0-4 se ejecutaron sin editar sus fuentes ni assertions.

## Segregación de aprobación de préstamos (2026-10-06)

`backend/test/postgres-loan-review-segregation.test.ts` (raíz + 3 subcasos)
invoca `postLoanReview` con PostgreSQL real: el creador no propietario recibe
403 en APPROVE/REJECT sin decisión ni cambio de estado; otro aprobador y el
propietario sí revisan. Falló antes de la corrección. Runner completo
528/528 PASS en 101 archivos; backend 960 PASS/160 skips justificados.
[Matriz SoD](../backend/docs/APPROVALS_SOD_AUDIT_1_3_16.md).

Seguimiento: la misma prueba añade centro de aprobaciones, bandeja y revisión
por HTTP real; `postgres-disbursement-reversal-reauth.test.ts` (raíz + 6) cubre
permiso propio, reautenticación ausente/incorrecta/válida, MFA con fallo
persistido y otra empresa sobre la ruta real; `approvals-sod.test.ts` cubre
`ownerAutoApproveLoans`. Ambas PostgreSQL fallaron antes (8/12) y pasan.
Runner completo 536/536 en 102 archivos; backend 963 PASS/161 skips
justificados; frontend 1169/1169. Ninguna suite P0 se editó; el reverso P0 se
invoca por el servicio, cuyo contrato no cambió.

## Garantes / collateral1.3.16 — 2026-10-06

`postgres-guarantors-collateral-audit.test.ts`:29/29 PASS (raíz+28), PostgreSQL
real desechable sin BYPASSRLS; archivos sintéticos en storage temporal eliminado.
Cubre negativas cartera/sucursal/tenant/archivados, documentos, vínculos,
validación global compartida, duplicados/cargas/vínculos concurrentes y carrera
validación-vínculo que antes copiaba VALIDATED después de REJECTED.
`guarantors-collateral-contract.test.ts`:3/3 PASS, mapper frontend real contra
DTO backend estricto, precisión del valor y 12 rutas HTTP reales denegadas.
Focal frontend12/12; backend966 PASS/0 FAIL/163 skips justificados (162 raíces
PG ejecutadas por separado +1 revisión Dart sin proyecto móvil).

Runner canónico `bash deployment/tests/postgres-complete.test.sh`:104 archivos,
587/587 PASS,0 FAIL/0 SKIP; incluye P0 financiero sin editar fuentes/assertions,
Financial E2E31/31. Suite frontend1176/1176 PASS; tsc backend, frontend app/spec,
builds producción backend/frontend PASS. Autorización+integridad de migraciones
focal14/14; garantiza 76 acciones HTTP denegadas (12 garantías/12 Loans/52
Accounting) con sesión sintética confiable, sin simular routers/permisos.
`git diff --check` PASS. Sin migration, commit, push, tag ni deploy; schema146.

No se declara navegador autenticado/manual ni tasación/aceptación/liberación
jurídica: son pruebas de API/DB/contrato y componentes existentes, con límites
explícitos en [auditoría canónica](../backend/docs/GUARANTORS_COLLATERAL_AUDIT_1_3_16.md).

## Operación de desembolso (2026-10-07)

`backend/test/postgres-disbursement-operations.test.ts` (raíz + 19) recorre el
servicio real de desembolso y la ruta real de reverso con PostgreSQL: relato
coherente préstamo/desembolso/asiento/auditoría, replay, misma clave con otro
método, claves simultáneas, readiness revalidada, importe/cliente no
elegibles, sucursal (RLS), cartera, aprobador que desembolsa, efectivo con
billetes reales y su reverso, reverso sin permiso/reautenticación, repetido y
simultáneo, y día operativo cerrado (RED 500 antes de la corrección).
Runner completo 631/631 en 106 archivos. Backend 964 PASS/3 FAIL: los PDF de
amortización y nómina de la tarea visual paralela. No se declara backend PASS.
[Informe](../backend/docs/DISBURSEMENT_OPERATIONS_AUDIT_1_3_16.md).

DIS-01 (2026-10-07): la misma prueba añade 7 casos —otro método (incluido
CASH), equivalente normalizado, otro motivo/actor, otro préstamo, otra empresa,
simultáneos con distinto método, efectivo con otros billetes u otra caja, y
replay tras el reverso—. RED 5 subcasos antes del cambio; GREEN 27/27.
Recertificación: P0-1/P0-2/P0-3/P0-4 y runner completo 638/638 en 106
archivos; backend 964 PASS/3 FAIL PDF paralelos; frontend 1178/1178.

## Reporting (2026-10-07)

`backend/test/postgres-reporting-integrity.test.ts` (raíz + 7) siembra una
cartera DOP/USD con una reestructuración (origen CANCELED con cuotas activas),
un pendiente, un reversado y un interno; comprueba totales por moneda (también
en página parcial), conteo fuera de rango, vencidos/aging/proyección/clientes
morosos sin deuda sustituida, resumen de operaciones y general, y el panel.
`report-export-csv.test.ts` cubre neutralización de fórmulas y la columna de
moneda en PDF/XLSX. RED antes del cambio. Runner completo 646/646 en 107
archivos; backend 966 PASS/3 FAIL PDF paralelos; frontend 1178/1178.

DIS-03 (2026-10-07): `postgres-disbursement-report.test.ts` (raíz + 10) siembra
desembolsos DOP/USD externos, reversados (con su `financial_reversals`),
reversado y vuelto a desembolsar con otro capital, interno de reestructuración
y otra sucursal; comprueba bruto/reversos/neto externo e interno por moneda,
filas con origen/método/importe del hecho, página parcial, una moneda,
sucursal, estado REVERSED, cartera, otra empresa, Excel, PDF y 403 sin permiso.
RED 7 de 9 subcasos antes del cambio; GREEN 10/10. Cierre final: el caso PDF
lee el texto del documento y comprueba el mismo resumen (página de pantalla y
de exportación) y cada fila con origen, método, estado, importe del hecho y
moneda; 11/11. Runner completo 657/657 en 108 archivos, 0 FAIL/0 SKIP
(14:13 UTC: la mora semanal dependiente de la hora pasó sin cambios).

REP-06 (2026-10-07): `postgres-cash-movements-report.test.ts` (raíz + 13)
siembra jornadas DOP (dos sucursales) y USD, movimientos reversados con
`cashRepository.reverseMovement`, un desembolso con su reverso propio, cobros
anulados con la jornada abierta y después del cierre (ajuste PAYMENT_REVERSAL
del D3) y otra empresa. Comprueba neto por moneda del rango y de cada día,
eventos original/reverso, sin doble ajuste, página parcial, sucursal y caja,
estado, aislamiento y Excel. RED 12 de 13 subcasos; GREEN 14/14. Runner
completo 671/671 en 109 archivos, 0 FAIL/0 SKIP (una corrida previa falló
una vez la aserción EXPLAIN de `postgres-rls-isolation-matrix`; aislada y en
la reejecución completa pasó).

REP-07 (2026-10-07): `postgres-collector-report.test.ts` (raíz + 10) siembra
dos cobradores con préstamos DOP/USD/EUR en dos sucursales, origen CANCELED de
reestructuración, DEFAULTED con y sin vencido, un préstamo sin asignar, un
cobro y otra empresa; comprueba vencido y cobrado por cobrador y moneda, la
autoridad de vencido, resumen por moneda (también desde una página),
sucursal, una moneda, cartera asignada, aislamiento y Excel. RED 6 de 10
subcasos; GREEN 11/11. Runner completo 682/682 en 110 archivos, 0 FAIL/0 SKIP.

CSV del resumen diario de Caja (2026-10-07): `cash-daily-csv.test.ts` ejercita
`dailySummaryCsv` con nombres que empiezan por `=`, `+`, `@`, `-`, TAB y CR,
texto con coma, comillas, salto de línea y unicode, y cifras positivas,
negativas, cero, decimales y vacías. RED antes del cambio; GREEN. Backend 967
PASS/3 FAIL PDF paralelos; PostgreSQL completo 682/682.

Exportación contable CSV (2026-10-07): `postgres-accounting-export-csv.test.ts`
(raíz + 2) crea asientos manuales reales con descripciones `=`, `+`, `-`, `@`,
sucursal y cuenta con TAB/CR iniciales, un lote CSV y su descarga; comprueba
neutralización, mismas filas e importes y CSV estándar. RED antes del cambio;
GREEN 3/3. Runner completo 685/685 en 111 archivos, 0 FAIL/0 SKIP.

REP-08 (2026-10-07): `postgres-loan-report-balance.test.ts` (raíz + 6) siembra
préstamos DRAFT, PENDING_APPROVAL, APPROVED_PENDING_DOCUMENTS,
READY_FOR_DISBURSEMENT, REJECTED, DISBURSED, ACTIVE pagado en parte, PAID,
DEFAULTED, origen CANCELED con cuota activa, uno en USD y otro en otra
sucursal; compara el saldo del reporte LOANS con `loanBalanceSql`, el total
por moneda (también desde una página), filtros, aislamiento y Excel. RED 6 de
6 subcasos dependientes; GREEN 7/7. Runner completo 692/692 en 112 archivos.

REP-09 (2026-10-07): `postgres-client-report-currency.test.ts` (raíz + 7)
siembra clientes sin préstamos (dos sucursales), con préstamos DOP, USD, ambas
monedas, solo PAID y solo sin desembolsar, y otra empresa con solo un cliente
sin préstamos; comprueba moneda/saldo/vencido nulos sin préstamos, filas por
moneda, totales sin grupo ficticio, mora y Excel. RED 3 de 7 subcasos; GREEN
8/8. Runner completo 700/700 en 113 archivos, 0 FAIL/0 SKIP.

REP-07.1 y REP-10 (2026-10-08): `postgres-collector-report.test.ts` (raíz + 12)
añade un cobrador con cartera USD sin cobros ni vencido y comprueba que el
cobrador sin actividad no recibe moneda ni totales; RED 4 subcasos, GREEN
13/13. `postgres-loan-report-timezone.test.ts` (raíz + 4) ejecuta LOANS, cartera
y el resumen general bajo sesiones `UTC`, `America/Santo_Domingo`,
`America/New_York` y `Asia/Tokyo` con préstamos a 30 minutos de la medianoche
local y el día de fin de horario de verano; RED 4/4 con sesión UTC, GREEN 5/5.
Runner completo 707/707 en 114 archivos, 0 FAIL/0 SKIP.

Audit trail 1.3.16 (2026-10-08): `postgres-audit-privilege-changes.test.ts`
(raíz + 5) llama a los handlers reales de roles y miembros: permisos previos,
concedidos y retirados en `ROLE_UPDATED`, roles adicionales en
`MEMBER_UPDATED`, permisos en `ROLE_DELETED`, intento rechazado sin evento,
metadata sin contraseñas/tokens, actor desactivado identificable y otra
empresa sin eventos ajenos. RED 3 de 5; GREEN 6/6. Runner completo 713/713 en
115 archivos, 0 FAIL/0 SKIP; frontend 1178/1178.
[Informe](../backend/docs/AUDIT_TRAIL_TRACEABILITY_AUDIT_1_3_16.md).

Endurecimiento de auditoría (2026-10-08): `postgres-audit-retention-scope.test.ts`
(raíz + 7) usa el handler real de la bitácora: propietario y auditor global ven
todo; `audit.view` con cartera asignada solo su cartera y lo administrativo
(conteo, búsqueda, filtros y opciones sin fugas); sucursal restringida; 403 sin
permiso; otra empresa; plazo de 24 meses igual en base y aplicación; purga real
del job (vencido fuera, vigente y contable dentro) y consulta del período
conservado; funciones acotadas. RED 2 de 7 (fuga de cartera y ventana de 30
días); GREEN 8/8. `deployment/tests/upgrade-146-147.test.sh`: baseline v146 con
rol runtime real (RED: UPDATE/DELETE concedidos), 147 repetible sin cambios de
estructura y runtime sin UPDATE/DELETE/TRUNCATE, INSERT y funciones acotadas
operativas. Runner completo 721/721 en 116 archivos; instalación limpia, matriz,
migrate-empty, backup/restore runtime, backup-role y contratos PASS;
accounting-role-access OMITIDA (falta `rg`).

## Experiencia de cobro (2026-10-08)

`backend/test/postgres-payment-installment-selection.test.ts` (raíz + 4) usa
la cartera semanal con mora de `postgres-weekly-late-fee-flow` (importada, sin
editarla) y los servicios reales: el acumulado de cada cuota exigible es la
suma de sus `settlementAmount`; la previsualización completa N cuotas con ese
importe y N−1 con un centavo menos; un cobro real TRANSFER de la cuota más
antigua la deja PAID con allocations = importe, su mora, recibo y evento
contable; una condonación iguala acumulado y saldo; otra empresa y un cobrador
sin la cartera reciben 404. RED 5/5 sin el campo; GREEN 5/5 (las aserciones
de recibo y evento se añadieron tras la corrida completa y pasan en la focal).

Frontend: `payment-installment-selection.spec.ts` (selección por cifra del
servidor, coincidencia al centavo, fallo cerrado sin acumulado),
`payment-installment-options.spec.ts` (modalidades, importes, emisión, sin
texto técnico, abono a capital sin modalidades), `payments-installment-selection.spec.ts`
(página: modalidad, monto libre, capital ↔ cuotas, importe desactualizado
bloqueado y recargado) y `amortization-late-fee-columns.spec.ts` (mora causada,
mora pendiente y pendiente de cuota). Las specs protegidas de pagos y
amortización no se editaron: la implementación conserva sus aserciones.

Resultado: frontend 1195/1195, typecheck app/spec y build de producción PASS;
runner PostgreSQL 726/726 en 117 archivos, 0 FAIL/0 SKIP (P0-1..P0-4 y
Financial E2E dentro); backend 967 PASS/3 FAIL PDF paralelos/176 skips
(raíces PG ejecutadas aparte y Dart sin proyecto), build PASS, integridad de
migraciones dentro del runner unitario. [Informe](../backend/docs/PAYMENT_UX_AUDIT.md).

Validación final de la experiencia de cobro (2026-10-08): la fecha del cobro
dice «Se establecerá automáticamente al registrar el pago»; la aserción de
`payment-components.spec.ts` se actualizó a ese texto con autorización explícita
limitada al cambio textual. Specs de pagos y préstamos 155/155, frontend
1195/1195. Runner PostgreSQL con todas las aserciones finales: 725/726, único
FAIL la mora semanal dependiente de la hora (1162n frente a 1010n antes de
12:00 UTC, sin cambios); reejecutada aparte después de 12:00 UTC.

## Número comercial consecutivo de préstamos (2026-10-08)

`backend/test/postgres-loan-number-sequence.test.ts` (raíz + 12) usa los
handlers reales (`postLoans`, `getLoans`, `getLoansById`, búsqueda global,
bitácora, contrato con plantilla real, transferencia de sucursal y cobro):
primer y segundo préstamo del año, seis altas simultáneas (números distintos y
consecutivos), serie propia por empresa, año en la zona de la empresa al cruzar
la medianoche del 31 de diciembre, alta revertida que no consume número,
rechazado/cancelado sin reutilización, reintento sin idempotencia (número
siguiente), transferencia sin renumerar, históricos aleatorios (también uno de
solo dígitos) conservados y encontrables, contrato, bitácora y snapshot del
recibo con el número, y 404/sin resultados por otra empresa, sucursal o
cartera. RED 13/13 (números aleatorios) antes de conectar el generador; GREEN
13/13. El préstamo resultante de un workout se ejercita con las suites P0 de
workouts existentes, sin editarlas.

Resultado: runner PostgreSQL 738/739 en 118 archivos, único FAIL la mora
semanal horaria anterior; backend 967 PASS/3 FAIL PDF paralelos/177 skips,
build PASS; frontend 1195/1195, typechecks y build de producción PASS;
`upgrade-146-147`, `backup-restore-runtime`, `fresh-install` y
`migration-matrix` PASS (sin migración nueva).
La mora semanal (`postgres-weekly-late-fee-flow`) se reejecutó sola a las
12:00 UTC sin cambios: PASS 1/1.

## Correcciones y reversos operativos (2026-10-08)

`backend/test/postgres-operational-reversals-audit.test.ts` (raíz + 5) usa los
handlers reales de anulación, condonación, contexto de cobro y edición de
préstamo, con contexto de sucursal: anular fuera de empresa, sucursal o
cartera (404 sin reverso, asiento ni auditoría) y sin motivo (400); dos
anulaciones seguidas y simultáneas (una sola: un `financial_reversals`, como
mucho un reverso contable, una auditoría con la moneda del cobro, recibo
conservado); anular un abono a capital REDUCE_TERM (cronograma y totales
exactos); condonación por encima de lo debido (422), fuera de cartera (404) y
dos simultáneas del total (una pasa, auditoría con moneda); editar un préstamo
desembolsado (409 sin auditoría). RED 2 subcasos (moneda ausente en
`PAYMENT_VOIDED` y `LOAN_LATE_FEE_WAIVED`); GREEN 6/6. `audit.page.spec.ts`
añade la moneda por evento (RED de compilación; GREEN 16/16).

Resultado: runner PostgreSQL 745/745 en 119 archivos, 0 FAIL/0 SKIP (P0-1..P0-4,
Financial E2E, DIS, REP, AUD y numeración dentro; 14:21 UTC); backend 967 PASS/
3 FAIL PDF paralelos/178 skips, build PASS; frontend 1196/1196, typechecks y
build de producción PASS. [Informe](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md).

## Controles de segregación e idempotencia (2026-10-08)

`backend/test/postgres-loan-editor-review-sod.test.ts` (raíz + 7) con
`postLoans`, `patchLoan`, `postLoanReview` y traslado reales: quien cambia el
capital no aprueba (403 `LOAN_EDITOR_REVIEW_FORBIDDEN`, sin decisión ni
cambio) y otra persona sí; el creador sigue con `LOAN_SELF_REVIEW_FORBIDDEN`;
varios editores materiales en un ciclo; una edición sin cambio material no
impide; un ciclo posterior; traslado de sucursal antes de revisar; excepción
del propietario; editor y otro aprobador a la vez (una sola decisión). RED 7
de 8; GREEN 8/8. `postgres-loan-number-sequence.test.ts` añade la alta tras
trasladar el último préstamo a otra sucursal (RED `duplicate key`; GREEN
14/14). `postgres-operational-reversals-audit.test.ts` añade la misma clave de
condonación para otra cuota, importe, préstamo, empresa y a la vez (RED
`REPLAYED`; GREEN 7/7).

Resultado: runner PostgreSQL 755/755 en 120 archivos, 0 FAIL/0 SKIP (14:54
UTC); backend 967 PASS/3 FAIL PDF paralelos/179 skips, build PASS; frontend
1196/1196 y build de producción PASS.

## Remediación final de segregación — schema 148 (2026-10-08)

`backend/test/postgres-accounting-manual-reversal-sod.test.ts` (raíz + 8):
pedir no reversa y otra persona aprueba (reverso canónico enlazado,
auditoría de solicitante y decisor); autoaprobación y autorrechazo denegados
para oficial, propietario y rol combinado, también en la base (CHECK de dos
personas); rechazo sin efecto e inmutable; una solicitud pendiente aun a la
vez; dos aprobadores y aprobar/rechazar a la vez (una decisión, un reverso);
período cerrado (la aprobación falla, la solicitud sigue pendiente; con fecha
abierta procede); otra empresa; HTTP con el router real (la ruta `/reverse`
crea solicitud, decidir exige permiso). RED: con el controlador anterior la
ruta reversaba sola. GREEN 9/9.

`postgres-loan-editor-review-sod.test.ts` (raíz + 11) añade: tres editores,
purga de `LOAN_UPDATED` sin perder la regla, constancia inmutable, histórico
con y sin constancia (`LOAN_REVIEW_EVIDENCE_INCOMPLETE`, OWNER aprueba),
edición rechazada sin fila, otra cartera 404, ficha `reviewRestriction` y
bandejas (centro: solo `REJECT` con `MATERIAL_EDITOR`; «Mis tareas» sin
acción). GREEN 12/12.

`deployment/tests/upgrade-147-148.test.sh`: baseline v147, historia en la
bitácora (completa, sin marca material, sin actor y con hueco), 148 dos veces,
estructura existente intacta, relleno exacto sin inventar, runtime sin
UPDATE/DELETE/TRUNCATE en la constancia ni DELETE en solicitudes, aislamiento.
PASS. Frontend: `manual-journal-reversal.spec.ts` y `loan-review-notice.spec.ts`.

Resultado: runner PostgreSQL 768/768 en 121 archivos, 0 FAIL/0 SKIP; backend
967 PASS/3 FAIL PDF paralelos/180 skips, build PASS (integridad de migraciones
y catálogo de errores de base dentro); frontend 1203/1203, typechecks y build
PASS; deployment-contract, fresh-install, migrate-empty, migration-matrix,
backup-restore-runtime, clean-install-backup, upgrade-146-147,
upgrade-147-148 y payment-runtime-permissions (10/10) PASS.

## Cierres operacionales y reconciliación (149)

Auditoría: [informe canónico](../backend/docs/OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md).
`test/postgres-operational-closings-audit.test.ts` reutiliza servicios y
transacciones reales: Cash vacío, período con borrador, cierre/posting/reverso,
annual/retry/reverse/rollback de auditoría y day close/reopen. C11 reproduce
doble primer cierre, C12 pago en vuelo y C13 multimoneda; corregidos con
autorización explícita. C14 preserva la aserción del snapshot parcial entre
sucursales (OCL-04): RED13 PASS/2 FAIL→GREEN tras autorización específica.
C15–C19 prueban tres sucursales600 y otro tenant900, monedas DOP300/USD50,
pendientes intersucursal, HTTP OWNER/ADMIN/CUSTOM permiso+scope, rollback de
auditoría, escritores intersucursal y cierre. No se modificaron casos P0.

Comandos desde la raíz, en clusters temporales sin .env/producción:

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/operational-day-serialization.test.sh
bash deployment/tests/payment-runtime-permissions.test.sh
bash deployment/tests/accounting-role-access.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/migration-matrix.test.sh
```

El test de serialización comprueba upgrade148→149 repetible, catálogo sin
cambios de tablas/RLS/constraints/triggers, runtime no propietario, dos
writers compartidos, closer esperando ambos, writer revalidando CLOSED y
tenant ajeno rechazado. Ahora también invoca helpers/operational-closing-runtime.ts:
HTTP real con runtime no owner/super/BYPASS, resolver de sucursal canónico,
pagos intersucursal, aislamiento y autorización diaria, historia y retorno
al scope ordinario. Backup/restore usa el artefacto del manifiesto vigente,
no145 fijo; compara catálogo y datos antes/después y exige conexión runtime,
verify actual, permisos canónicos y limpieza antes del sello de prueba.

Frontend `operations-day-currency.spec.ts`: DOM real de OperationsPage con
ruta existente, respuesta del backend, totales DOP/USD, moneda única, vacío y
capabilities que deshabilitan mutaciones aunque la sesión liste permisos.
No convierte moneda ni recalcula importes. Resultados y límites de suites
globales se registran en la remediación OCL-04 del informe (secciónS es histórica).

Resultados actuales: focal20/20, runtime4/4 + seis comprobaciones SQL,
PostgreSQL788/788,0 FAIL/SKIP; P0-1 21/21, P0-2 canónico149/149, P0-3 200/200,
Financial E2E31/31 PASS. Frontend1207/1207, app/spec/backend y tests nuevos
typecheck/build PASS. Upgrade/fresh/matrix/roles/backup/restore149 PASS.
Backend global FAIL:967 PASS/3 FAIL PDF/181 SKIP JUSTIFICADO (180 nodos PG
habilitados en runner separado,1 Dart sin proyecto). Selección ampliada P0-2
añade14 tests de amortización/presentación:162 PASS/1 FAIL PDF de163;
se conserva ese fallo además de la ejecución canónica149, sin excluir casos
P0 ni relajar expectativas. UTC/EXPLAIN no fallaron en esta ejecución.

## Intercambio de datos — exportaciones (2026-10-08)

`backend/test/postgres-data-export-integrity.test.ts` (raíz + 8) usa los
handlers reales de `/exports`, de los reportes detallados y de los estados
financieros. Comprueba:
- máscara de cédula y teléfono sin `sensitive.export` en XLSX/PDF de clientes,
  y `sensitiveIncluded` en la auditoría;
- clientes archivados solo con el permiso de archivo;
- importe y moneda del desembolso reversado y repetido;
- moneda en vencidas, promesas e inconsistencias;
- una diferencia negativa como cifra;
- otra empresa y otra sucursal fuera del archivo, y 403 al pedir otra sucursal;
- 1250 clientes con el mismo nombre sin filas repetidas ni perdidas;
- Libro diario de 1200 líneas y mayor de 1194, completos y con saldo corrido.
RED 6 de 8 subcasos (aislamiento y empates pasaron desde el inicio); GREEN 9/9.

`backend/test/data-export-integrity.test.ts` cubre:
- XLSX sin caracteres inválidos en XML;
- textos XLSX nunca como fórmula;
- cifras negativas en el CSV del catálogo;
- variantes de fórmula (`=`, `+`, `-`, `@`, TAB, CR).
RED 2 de 4; GREEN 4/4. `reporting-suite.test.ts` pasa a 15 parámetros.

Resultados:
- PostgreSQL 797/797 en 123 archivos, 0 FAIL / 0 SKIP;
- backend 971 PASS / 3 FAIL PDF paralelos / 182 SKIP, build PASS;
- frontend 1207/1207, typecheck y build PASS.
Sin migración: upgrade, instalación limpia y restore son NOT APPLICABLE.
[Informe](../backend/docs/IMPORT_EXPORT_BULK_DATA_AUDIT.md).

## RBAC y autorización (2026-10-08)

`backend/test/postgres-rbac-authorization.test.ts` (raíz + 9) usa los
handlers reales de conciliación, exportaciones, roles y usuarios. Cubre:
- hallazgos de otra sucursal: ni en la lista ni en el resumen; el filtro da
  403; la revisión por ID da 404 sin cambios;
- cartera asignada: en la lista, la exportación y la revisión;
- control de empresa;
- roles con claves inexistentes, `*`, permisos solo del propietario y
  permisos que el actor no tiene;
- auto-edición, asignación del rol propietario y destino con más permisos;
- retirar un permiso: revoca la sesión real y el permiso efectivo se
  recalcula;
- otra empresa.

RED: 4 subcasos de alcance; en uno, el hallazgo de otra sucursal llegó a
modificarse. GREEN: 10/10.

Resultados:
- focal: 104/104;
- PostgreSQL: 807/807 en 124 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 183 SKIP;
- frontend: 1207/1207 y build PASS.

Sin migración: upgrade, instalación limpia y restore son NOT APPLICABLE.
[Informe](../backend/docs/RBAC_AUTHORIZATION_SECURITY_AUDIT.md).

## Políticas de autorización — 12.1 (2026-10-08)

`backend/test/postgres-authorization-policy.test.ts` (raíz + 9) usa handlers
reales de reportes, exportaciones, nómina y el middleware de permisos. Cubre:
- usuarios A–E: `reports.view` con y sin `clients.view`, `sensitive.export`
  y sin `reports.view`;
- catálogo, pantalla, archivo, resumen y filtros;
- archivados y cartera asignada;
- nómina por período: evento sin importes, denegación, otra empresa, fallo
  de la bitácora (trigger de prueba en el clúster desechable) y reintento;
- salarios sin permisos genéricos.

RED en 6 subcasos; GREEN 10/10.

`reports-client-permission.spec.ts`: RED 1 de 2; GREEN 2/2.

Resultados:
- PostgreSQL completo sobre el código final: 817/817 en 125 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 184 SKIP;
- frontend: 1209/1209 y build PASS.

[Informe](../backend/docs/RBAC_AUTHORIZATION_SECURITY_AUDIT.md#x-remediación-de-políticas-auditoría-121-2026-10-08).

## Notificaciones y alertas (2026-10-08)

`backend/test/postgres-notifications-security.test.ts` (raíz + 9) usa cobros
reales (`postPayments`), el worker real (`processNotificationOutbox` y
`queueScheduledNotifications`) y los handlers reales de la bandeja. Cubre:
- destinatarios: propietario, ADMIN de una sucursal y rol con cartera
  asignada;
- metadata sin ubicación ni datos técnicos;
- bandeja: dueño, contador, `open` ajeno 404 sin marcar, otra empresa y
  permiso retirado 403;
- cobro rechazado sin aviso;
- evento defectuoso que no bloquea la cola;
- recordatorio de una promesa OPEN.

RED en 5 subcasos; GREEN 10/10. Se ajustaron dos pruebas no protegidas: los
simuladores del canal y la fixture del rol COLLECTOR con `loans.view`.

Resultados:
- PostgreSQL completo sobre el código final: 827/827 en 126 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 185 SKIP;
- frontend: 1209/1209 y build PASS.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

## Ciclo de vida de notificaciones — 13.1 (2026-10-08)

`backend/test/postgres-notification-lifecycle.test.ts` (raíz + 8) cubre:
- cuota pagada y pago parcial;
- promesa cerrada;
- reasignación, permiso retirado, aviso de seguridad propio y acceso
  restaurado;
- correo: sin SMTP antes del COMMIT y con intención persistida; fallo,
  reintento y dos workers; reclamo abandonado; operación revertida;
- retención: plazos, estados excluidos, ventana de deduplicación, simulación,
  dos limpiezas a la vez y otra empresa.

Ningún correo real: un servidor TCP local observa y el transporte del worker
se inyecta. RED en 8 subcasos; GREEN 9/9.

Resultados:
- PostgreSQL completo sobre el código final: 836/836 en 127 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 186 SKIP;
- frontend: 1209/1209.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

## Integridad de la retención de notificaciones — 13.2 (2026-10-08)

`backend/test/postgres-notification-retention-integrity.test.ts` (raíz + 9)
llama a la retención real (`purgeExpiredNotificationDeliveries`) y al
planificador real, en PostgreSQL desechable con un rol sin SUPERUSER ni
BYPASSRLS. Cubre:
- el catálogo de FK y RLS;
- un usuario de bajo volumen;
- la clasificación exacta, una simulación sin mutaciones y un borrado igual a
  lo simulado;
- las entregas push;
- un lote bloqueado por delante de lo eliminable;
- concurrencia: worker, dos limpiezas y una referencia tardía;
- deduplicación: búsqueda hacia atrás, anticipación, reprogramación,
  reasignación y dos empresas;
- aislamiento por empresa y modo por defecto;
- un error en una empresa.

El disparador de R8 se crea y se elimina solo en el clúster desechable.

RED: 7 subcasos con el código de 13.1. GREEN: 10/10.

Pruebas no protegidas ajustadas: las claves de recordatorio de
`postgres-notification-lifecycle.test.ts` y el conteo de ventana de
`notification-scheduling-bounds.test.ts`.

Resultados:
- PostgreSQL completo sobre el código final: 846/846 en 128 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 187 SKIP;
- frontend: 1209/1209; typechecks y build de producción PASS.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

## Bandeja desacoplada y poda sin perder push — 13.3 (2026-10-09)

`backend/test/postgres-notification-referential-decoupling.test.ts`
(raíz + 6) usa la retención real, el canal in-app real (`deliver`, con su
poda) y los handlers reales de la bandeja. Cubre:
- el catálogo de la clave 150;
- bajo volumen: purga, avisos sin evento listados, permisos del recurso y
  lectura;
- protegidos aunque tengan aviso;
- poda por estado de entrega y desborde;
- worker con la entrega reclamada, rollback y otra empresa;
- alto volumen.

RED en 6 subcasos; GREEN 7/7.

```bash
bash deployment/tests/upgrade-149-150.test.sh
```

Restaura v149 y siembra dos empresas. Comprueba:
- el preflight rechaza una referencia entre empresas;
- 150 se aplica dos veces con verify;
- datos y resto de la estructura quedan idénticos;
- con el runtime real, purgar un evento deja su aviso sin evento, sin tocar
  push ni la otra empresa;
- el runtime no tiene DDL.

Resultados:
- PostgreSQL completo sobre el código final: 853/853 en 129 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 188 SKIP;
- frontend: 1209/1209;
- migración: instalación limpia, matriz, upgrade-001-current, backup/restore
  y contratos PASS.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

## Vigencia push y poda heredada — 13.4 (2026-10-09)

`backend/test/postgres-notification-push-expiration.test.ts` (raíz + 6) usa
el worker real con un transporte push inyectado. Cubre:
- vigencia de 7 días: dentro del plazo, vencida, SENT y terminales;
- reclamo en curso;
- fallo transitorio en el borde de la vigencia y token inválido;
- dos workers;
- poda tras vencer;
- atraso: una sola advertencia, sin PII, dos empresas;
- la función SQL heredada llamada directamente.

RED en 6 subcasos; GREEN 7/7.

```bash
bash deployment/tests/upgrade-150-151.test.sh
```

Cubre:
- RED con el runtime real;
- 151 dos veces, con preflight y verify;
- datos, estructura y resto de funciones idénticos;
- EXECUTE: PUBLIC no, runtime sí;
- otra empresa intacta;
- el preflight rechaza una definición ajena.

`accounting-role-access.test.sh` necesita `rg`. Sin él se OMITE y no cuenta
como PASS. En macOS sirve el ripgrep de VS Code enlazado en un PATH temporal
(`.../app/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/darwin-arm64/rg`).

Checkout limpio:
- copiar `git ls-files -co --exclude-standard` a un directorio aparte;
- regenerar el baseline con `build-baseline-from-history.sh`;
- comparar `schemaSha256` con el manifiesto;
- ejecutar `fresh-install` y `migrate-empty-database`.

Las pruebas de upgrade necesitan baselines anteriores que no están
versionados.

Resultados:
- PostgreSQL completo sobre el código final: 860/860 en 130 archivos;
- backend: 971 PASS, 3 FAIL de PDF y 189 SKIP;
- frontend: 1209/1209;
- todas las suites de despliegue y migración PASS, incluida
  accounting-role-access.

[Informe](../backend/docs/NOTIFICATIONS_ALERTS_AUDIT.md).

## Baselines desde un checkout limpio — DEPLOY-02 (2026-10-09)

```bash
deployment/scripts/regenerate-baseline.sh --version 150 --install
APP_TEST_DATABASE_DIR=<paquete>/database bash deployment/tests/fresh-install.test.sh
APP_TEST_DATABASE_DIR=<paquete>/database bash deployment/tests/migrate-empty-database.test.sh
```

**Simulación del checkout limpio:**
- copia de `git ls-files -co --exclude-standard` en un repositorio temporal
  con un commit, sin ningún `.backup`;
- `build-artifact.sh database` reconstruye la 151, comprueba la huella y
  sella el SHA-256; el árbol queda limpio;
- `migrate.sh` (migrate-empty) y fresh-install instalan ese paquete: PASS;
- `regenerate-baseline.sh --install` para 149, 150 y 151, y luego
  upgrade-149-150, upgrade-150-151, backup-restore-runtime y
  accounting-role-access: PASS;
- `package-release.sh` completo: FAIL en las pruebas backend, por los 3 PDF
  conocidos.

Reproducibilidad (huella igual a la publicada):
- 140–151 PASS;
- 120–137 con datos distintos;
- 105–106 sin catálogo para el generador.

Los generadores reconstruyen versiones anteriores con
`BASELINE_TARGET_VERSION`. La comprobación de catálogos ya no rompe al
analizar la consulta en esquemas sin las tablas de la 138–144.

## Dashboard / métricas operativas (Audit14)

`bash deployment/tests/dashboard-runtime.test.sh` crea un cluster desechable
con baseline vigente, migrator propietario y runtime NOSUPERUSER/NOBYPASSRLS,
reaplica `runtime-privileges.sql` y ejecuta `postgres-dashboard-audit.test.ts`.
No lee `.env` ni usa base persistente. Requiere herramientas PostgreSQL, Node,
Python y dependencias backend; dependencia ausente termina BLOQUEADO, no PASS.
La suite se incluye automáticamente en `postgres-complete.test.sh`.
Web: `dashboard.page.spec.ts` y `payments-overview-metrics.spec.ts` prueban
loading/error/cancelación y universo de resúmenes de página. No se modificaron
suites P0. Resultado actual: PG887/887, runtime27/27, Web1213/1213; backend
971 PASS/3 FAIL PDF/190 SKIP; explicit-any preexistente bloquea architecture.
Los skips PG del backend se ejecutan aparte; runner completo tiene0 skips.
Benchmark usa herramientas existentes `perf-explain`/`perf-bench`, con setup
sintético exclusivamente aislado. [Matriz40, comandos y evidencia](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md#q-regression-results).

## Audit14.1 — Capital amortizado de préstamos recientes (2026-10-10)

```sh
bash deployment/tests/dashboard-runtime.test.sh
bash deployment/tests/postgres-complete.test.sh
(cd backend && npm run test:build && npm run build)
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
```

Nuevas pruebas: `dashboard-capital-progress.test.ts` (6 proyecciones),
`postgres-dashboard-capital-progress.test.ts` (16 contando raíz),
DashboardPage 22 (5 nuevas). Runtime no propietario ejecuta Dashboard audit 27
+capital 16 = 43, ACL existente sin modificaciones; setup separado del rol real.
Capital/deuda no se mockean: desembolso, pagos, ambos abonos, void, cambio de
tasa, aprobación por actor distinto y ambos workouts atraviesan servicios
reales en PostgreSQL; valores se contrastan con loanSnapshot canónico.

PostgreSQL completo ejecutado dos veces: 903/903 en 132 archivos,
0 FAIL/0 SKIP en ambas ejecuciones. Backend final980 PASS/0 FAIL/191 SKIP JUSTIFICADO (190 raíces
PG ejecutadas aparte,1 Dart sin proyecto). Primer backend tuvo2 fallos worker
bajo carga; suite completa con `--test-concurrency=1` PASS sin cambiar esas
assertions. Frontend completo1219 PASS, tipos backend/app/spec/tests nuevos,
builds y migration integrity 9 PASS. Sin modificar pruebas P0 ni migrations.

[Informe y matriz de15 casos](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md#u-loan-capital-repayment-progress--functional-policy-finalization).

## Audit15 — Integridad histórica (2026-10-10)

Nueva `backend/test/postgres-historical-data-integrity.test.ts`: 9 subcasos y
raíz, descubierta automáticamente por el runner PostgreSQL existente:

```sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/payment-runtime-permissions.test.sh
```

Siempre cluster nuevo y loopback, baseline verificado, sin `.env`, bases
persistentes ni producción. El test rechaza un ambiente no desechable.
Se ejecutan journal/posting/reverso/cierre/reapertura/caja existentes; no se
mockea el dinero ni se implementa otro reconciliador. La reproducción de
H15-01 se mantiene RED: saldo de cada línea debe conservarse entre páginas.

Resultados finales: PostgreSQL **910 PASS / 3 FAIL / 0 SKIP**, 913 casos y
133 archivos. Dos FAIL son H15-01 y su contenedor; el tercero es la prueba
semanal existente (H15-03), reproducida aislada con **1 FAIL / 0 SKIP**.
No ocultar el FAIL por ejecutar backend sin PostgreSQL. P0-1/P0-2/P0-3 y
Financial E2E **31/31 PASS** en esa misma ejecución.

Focal Audit15 no propietario: **8 PASS / 2 FAIL / 0 SKIP**, usando una copia
temporal del launcher Dashboard con el comando final sustituido por
`node --import tsx --test test/postgres-historical-data-integrity.test.ts`.
Setup separado con `DASHBOARD_TEST_ADMIN_URL`, runtime NOSUPERUSER/NOBYPASSRLS
y ACL canónica; RLS/FORCE RLS sin relajación. La copia cambia ROOT al checkout
y se destruye el cluster al terminar; no nuevo runner/gate en el repositorio.
Para repetir la prueba semanal focal se reutiliza el launcher PG completo,
con ROOT al checkout y su comando final sustituido por
`DATABASE_URL="$APP_TEST_DATABASE_URL" RUN_POSTGRES_TESTS=1 node --import tsx --test test/postgres-weekly-late-fee-flow.test.ts`.
No ejecutar estos comandos con una base persistente.

Backend completo secuencial: **980 PASS / 0 FAIL / 192 SKIP JUSTIFICADO**,
usando el entorno sintético de `test:build` y `--test-concurrency=1`; los
191 roots PG se ejecutan aparte, y el caso Dart carece de proyecto en esta
copia. Frontend ChromeHeadless **1219 PASS**; tipos backend/app/spec y nuevo
test strict, builds y migration integrity **9 PASS**. Runtime payment HTTP,
denegaciones de privilegios y dump/restore sintético: **10/10 PASS**.
`git diff --check`: PASS. No se editaron suites P0 ni fuentes financieras.

La expectativa semanal falla cuando el salto de zona avanza dos días:
otra cuota vence y el redondeo del devengo acumulado no es un incremento
constante. El diagnóstico reutiliza el motor existente; no hay discrepancia
demostrada entre sus lectores, pero el gate global sigue FAIL. La corrección
de esa prueba queda fuera de esta auditoría de lectura.

No se ejecutan `backup-restore-runtime` ni `accounting-role-access` en este
alcance porque crean backup BYPASSRLS. No modificar esas pruebas para obtener
PASS. Upgrade/fresh install completo y restore operativo de producción no
se certifican por estos fixtures.

[Informe, clasificación de invariantes y autorizaciones pendientes](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md).

## Audit15.1 — Remediación autorizada H15-01/H15-03 (2026-10-10)

El mismo runner descubre las pruebas actualizadas, sin cambiar suites P0:

```sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/payment-runtime-permissions.test.sh
bash deployment/tests/deployment-contract.test.sh
(cd backend && npx tsc --noEmit -p tsconfig.json && npm run build)
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
git diff --check
```

Backend completo usa el entorno sintético de `test:build` y ejecución secuencial
`node --import tsx --test --test-concurrency=1 test/*.test.ts`, sin `.env` ni DB
instalada. Las raíces PostgreSQL se ejecutan aparte y sus skips se informan.

La suite histórica amplía GL01–25 en **19 tests contando raíz**: páginas,
apertura, rango vacío, cuenta acreedora, empates UUID, subtree/sucursal,
autorización HTTP, lectura READ ONLY, export y volumen. El benchmark genera
50 journals reales / 10.000 líneas con los productores existentes; EXPLAIN
compara los dos SELECT anteriores con el nuevo statement y sus WindowAgg.
No mock de dinero ni SLA inventado. Runtime no propietario usa la misma copia
temporal del launcher de Audit15, con ACL canónica; no nuevo runner técnico.

La prueba semanal ahora ejecuta cinco instantes controlados: febrero2024,
cambio bisiesto febrero/marzo, diciembre2024/enero2025 y la fecha Audit15 a
11/18 UTC. Son **6 tests contando raíz**, repetidos aisladamente y en el gate
completo. `postgres-test-clock.ts` controla Date y CURRENT_TIMESTAMP enviado
por pg.Client, únicamente en ambiente desechable; no cambia funciones/defaults
DB ni código productivo. No depende de la hora para pasar. Es anual DAILY,
ACTUAL_365, con redondeo por cuota acumulado y expected exacto, sin tolerancias.

Validación final: **PostgreSQL 927/927 PASS, 0 FAIL, 0 SKIP**; backend
**980 PASS, 0 FAIL, 192 SKIP JUSTIFICADO** (191 raíces PG ejecutadas aparte y
1 Dart sin proyecto Mobile); frontend **1218/1218 PASS**. P0-1/P0-2/P0-3 y
Financial E2E **31/31 PASS** en el gate completo. Runtime HTTP/ACL/restore
sintético **10/10 PASS**; tipos backend/frontend app/spec y pruebas nuevas,
builds de producción, migration integrity **9/9**, deployment contract y
`git diff --check`: **PASS**. H15-01 y H15-03: **CORREGIDOS**.

H15-02 permanece abierto; su evidencia no se excluye ni se cambian cierres.
No nueva certificación Debian, hardware o backup productivo en esta tarea.
[Reporte A–I y matrices](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#w-audit-151--remediation-report).

## Audit15.2 — Rondas históricas H15-02 (2026-10-10)

Todo PostgreSQL se ejecuta en cluster loopback desechable; ningún comando
usa la DB persistente. Las pruebas de restore usan rol backup administrativo
solo lectura/BYPASSRLS únicamente en ese cluster, nunca runtime.

```sh
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/dashboard-runtime.test.sh
bash deployment/tests/upgrade-151-152.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/accounting-role-access.test.sh
bash deployment/tests/payment-runtime-permissions.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/deployment-contract.test.sh
(cd backend && DOTENV_CONFIG_PATH=/dev/null \
  DATABASE_URL=postgresql://build:build@127.0.0.1:1/build \
  JWT_SECRET=solo-para-compilar-no-es-un-secreto-real-0001 \
  node --import tsx --test --test-concurrency=1 test/*.test.ts)
(cd backend && node --import tsx --test test/migration-integrity.test.ts)
(cd backend && npx tsc --noEmit -p tsconfig.json && npm run build)
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
git diff --check
```

Para backend se ejecutó la misma selección/entorno sintético de test:build,
con el flag de concurrencia antes de los paths, usando Node directamente.
No `.env`, pre/posttest ni limpieza de DB instalada. El runner runtime existente
ahora añade histórico/rondas a Dashboard sin quitar sus pruebas:82/82 PASS con
roles migrator/runtime separados, runtime no propietario y ACL canónica.

Resultado final: PostgreSQL947/947 PASS,0 FAIL,0 SKIP (342.1 s); backend982 PASS,
0 FAIL,193 SKIP JUSTIFICADO (192 raíces PG aparte y1 Dart sin proyecto); frontend
1224/1224 PASS. H15-02 focal20/20; H15-01/histórico19/19; H15-03 semanal6/6 y
Financial E2E31/31. P0-1/P0-2/P0-3, roles/HTTP/RLS/scope/SoD PASS sin editar P0.
Types backend/app/spec y nuevos tests, builds producción, shell, migration
integrity11/11 y git diff --check PASS. No FAIL global pendiente observado.

El RED H15-02 conserva2 FAIL (caso+raíz) con1 foto en vez de2; GREEN preserva
ambas y una tercera. Negativos: ACL/guardas append-only, FK cruzados/IDs ajenos,
revocación HTTP, usuario sin scope empresarial; concurrencia y tres fallos
reales de persistencia/audit. La lectura tiene cursor ordinal y default actual
compatible. UI6 casos valida snapshot/estado, monedas, legado ausente, error,
paginación y respuesta obsoleta, sin simular un PASS físico/DB.

Upgrade151→152 aplicado dos veces: originales exactos LEGACY/0, no historia
inventada. Restore lógico real --no-owner/--no-privileges preserva identidades,
contenido y ACL, y permite otra ronda. Backup/restore oficial también incluye
rondas sintéticas. Fresh, migración vacía, role-access, runtime payments10/10,
full migration matrix y deployment contract PASS. SQL preparado hasta151 intacto.
La ampliación del verificador estático reconoce guardas de catálogo equivalentes
con negativos; no exigir DROP de una restricción activa ni relajar pruebas P0.

Historia previa perdida es información insuficiente; no reconstrucción ni
recuperación automática. No nuevas certificaciones de producción/infraestructura.
[InformeA–N,38 criterios y benchmark](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#x-audit152--historical-closing-rounds--immutable-snapshot-preservation).

## Audit16 — Production readiness assessment

Auditoría nueva sobre1.3.19/schema 152, sin cambios al runtime o SQL y sin bases
persistentes. [Informe](../backend/docs/PRODUCTION_READINESS_AUDIT.md) y
[evidencia resumida](../deployment/reports/production-readiness-audit.json).
**NO-GO**, gate global FAIL; no transformar bloqueos de entorno en PASS.

Comandos reales reutilizados, desde la raíz salvo los subshells indicados:

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/dashboard-runtime.test.sh
bash deployment/tests/payment-runtime-permissions.test.sh
bash deployment/tests/accounting-role-access.test.sh
bash deployment/tests/backup-role-access.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/upgrade-151-152.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/operational-day-serialization.test.sh
bash deployment/tests/update-rollback.test.sh
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/production-readiness-contract.test.sh
bash deployment/tests/release-integrity.test.sh
bash deployment/tests/artifact-hygiene.test.sh
bash deployment/tests/passkeys-browser.test.sh
bash deployment/tests/billing-local-e2e.test.sh
(cd backend && DOTENV_CONFIG_PATH=/dev/null \
  DATABASE_URL=postgresql://build:build@127.0.0.1:1/build \
  JWT_SECRET=solo-para-compilar-no-es-un-secreto-real-0001 \
  node --import tsx --test --test-concurrency=1 test/*.test.ts)
(cd backend && npx tsc --noEmit -p tsconfig.json && npm run build)
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
git diff --check
```

Nginx render/operational requiere Jinja2 en el Python seleccionado por `PYTHON`.
Al faltar inicialmente los scripts dijeron OMITIDA: no PASS. Se preparó venv
fuera del repo y se ejecutaron nuevamente; nginx-t/TLS/HTTP y headers PASS.
No se instalaron dependencias nuevas del producto. ShellCheck ausente:
SKIP JUSTIFICADO; sintaxis Bash sí verificada.

Resultados: PostgreSQL947/947,0 FAIL,0 SKIP; backend982 PASS,0 FAIL,193 SKIP
JUSTIFICADO (192 raíces PG ejecutadas aparte y1 Dart ausente); frontend1224 PASS;
P0 existentes/Financial E2E31 verdes. Runtime Dashboard82/82, pagos/ACL/restore10/10,
types/builds/migration integrity11 y matrices fresh/upgrade/restore PASS reales
locales. Chromium passkeys4/4 incluye305s de espera para renovación real del
acceso; los authenticators son virtuales, no prueba física YubiKey/Safari.

Correcciones pequeñas de tests, sin cambiar assertions financieras ni casos P0:
- `operational-day-serialization`: conservar barrera149 y usar segunda DB con
  baseline actual para HTTP vigente. El RED era reader actual contra schema149.
- `billing-local-e2e`: fixture145 no tenía `auth_method`; baseline del manifiesto
  actual evita login500. Selector E2E reconoce las tres etiquetas actuales de
  la misma acción. **Sigue FAIL1/30 NOT RUN**: tras payment-session201 no aparece
  diálogo. Causa pendiente de diagnóstico focalizado, no declarar billing PASS.
- `update-rollback`: caso503 con margen5s de prueba en vez de3s para exigir>=3
  probes bajo carga. Fallo original intermitente, rerun original PASS; corregido
  y repetido PASS. Timeout productivo90s intacto y negativa/rollback preservados.

Package-release real BLOCKED por dirtytree; integridad paquete anterior151 PASS,
no prueba candidato152. Cuatro componentes diagnósticos build-artifact PASS,
no release completo final. VM Debian12/13 BLOCKED antes de arrancar por
cloud-localds ausente; llave confiable también pendiente. Restore oficial PASS
con datos sintéticos, no backup operativo de producción. npm audit prod FAIL:
backend1 critical/frontend1 high; no actualización ni aceptación automática.
Regeneración semántica individual140–152 PASS;105/106/120/137 rechazadas según
contrato y requieren originales. No escribir fingerprints para forzar PASS.

## PR16-05 — dependency security regression (2026-10-10)

Node v24.18.0 / npm 11.16.0; producto 1.3.19. Validación focalizada:
`node --import tsx --test test/auth-rate-limit.test.ts` **4/4 PASS**;
`npm audit --omit=dev --audit-level=high` **0 vulnerabilidades** en backend y
frontend; audit completo backend **0**. Audit completo frontend mantiene
**GHSA-vfj7-8cjw-p6xm (braces 3.0.3, High)** por la cadena Karma/Chokidar; no hay
versión corregida publicada y el downgrade sugerido de Karma es incompatible.
No ocultar este riesgo residual.

Regresiones ejecutadas: backend **982 PASS / 0 FAIL / 193 SKIP justificados**;
PostgreSQL **947/947 PASS / 0 FAIL / 0 SKIP**; frontend **1224/1224 PASS**;
typechecks frontend/backend PASS; builds backend y frontend PASS; migration
integrity **11/11**; deployment contract PASS; MFA/Passkeys **4/4 PASS**.
El subtest opcional de render Nginx fue omitido por faltar Jinja2 en el entorno
seleccionado. Billing browser E2E sigue **DEFERRED**: FAIL histórico 1/30,
resto NOT RUN. No declara production readiness. Evidencia detallada y advisories
en [Production Readiness Audit, sección V](../backend/docs/PRODUCTION_READINESS_AUDIT.md#v-audit161--dependency-security-remediation-pr16-05).

## Audit16.2 — performance PR16-09 (2026-10-10)

Validación: test focal de auditoría **5/5**; integración PostgreSQL focal
**9/9**; backend **982 PASS / 0 FAIL / 193 SKIP justificados**; PostgreSQL
completo **947/947 PASS / 0 FAIL / 0 SKIP**; frontend **1224/1224 PASS**.
Typechecks backend/frontend app/spec, builds backend/frontend producción y
deployment contract: **PASS**. El `verify:full` frontend termina en el chequeo
arquitectónico por `explicit-any` en
`src/app/features/financial-reporting/models/financial-reporting.models.ts`,
parte de trabajo concurrente no modificado aquí. Nginx render opcional no
disponible en ese entorno. Billing browser E2E conserva estado **DEFERRED**.

El query de resumen/facetas de auditoría se redujo de7 consultas a4. En dataset
grande p50/p95/p99 pasaron de2292/2600/2618ms a1181/1359/1489ms. La medición
concurrida tuvo p99 peor y unos365MB temporales adicionales; no inferir SLA.
No se midieron contra host de producción. Mora, Aging y Reporting no se
modificaron por Financial Core PROTECTED. No se alteraron pruebas P0 ni DB
persistente. Ver [análisis y límites](../backend/docs/PRODUCTION_READINESS_AUDIT.md#w-audit162--performance--query-optimization-pr16-09).

## Audit16.2.1 — lectura financiera de mora (2026-10-11)

Se optimizó solo la carga por lotes del Delinquency Workbench agrupando pagos
confirmados, importes de mora pagados y condonaciones por cuota. La igualdad
fila por fila contra SQL original se verificó en datasets sintéticos de
3.876/39.780/198.900 cuotas. Focal unit **14/14**, focal PostgreSQL **17/17**;
backend **983 PASS / 0 FAIL / 193 skips justificados**; PostgreSQL completo
aislado **947/947 PASS / 0 FAIL / 0 SKIP**; frontend **1224/1224 PASS**. Builds
y typechecks backend/frontend PASS. Deployment contract PASS. `migration-matrix`
se ejecutó por separado; ver resultado vigente en el informe canónico.

Portfolio Aging se investigó, pero no se retuvo el cambio porque una variante
produjo un plan regresivo. Financial Reporting permaneció sin cambios porque
no se demostró una mejora segura. Tres rondas concurrentes mixtas no permiten
atribuir el p99 a Audit Trail; los temporales PostgreSQL subieron en las
muestras posteriores y quedan documentados. Frontend architecture check sigue
FAIL por un `explicit-any` concurrente en Financial Reporting, ajeno a estos
cambios. Billing continúa DEFERRED. Financial Core PROTECTED; no READY FOR
PRODUCTION. [Resultados completos](../backend/docs/PRODUCTION_READINESS_AUDIT.md#x-audit-1621--financial-read-only-performance-pr16-09).

## Audit16.3 — Baselines históricos y upgrades

Para el salto 1.6.4 → 1.6.5, ejecuta
`UPDATE_COMPATIBILITY_POSTGRES=1 bash deployment/tests/update-rollback.test.sh`.
La prueba restaura el baseline original 144, avanza a 234 con el migrador
oficial y conserva el ledger. Ejecuta `update.sh` con paquetes firmados
de prueba y PostgreSQL 17 real. Comprueba rechazo temprano con el catálogo
anterior, avance a 238, checksum y restauración del respaldo de 234 y
segunda ejecución sin cambios. Los servicios de plataforma y la salud
del API se simulan. El manifiesto y la evidencia que viajan con el
componente de base se comprueban con
`bash deployment/scripts/package-release.sh --check-compatibility`.
La suite estática general de despliegue alcanza estos controles y conserva
un fallo ajeno a esta ruta por nombres de instancia fijos en
`repair-admin-document-scope-v205.sh`.

Pruebas focalizadas, sin bases persistentes:

```bash
python3 deployment/tests/baseline-compatibility-unit.test.py
bash deployment/tests/baseline-compatibility.test.sh
bash deployment/tests/upgrade-001-current.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/upgrade-151-152.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/build-artifact.test.sh
bash deployment/tests/deployment-contract.test.sh
```

El test focal restaura originales desde el catálogo de candidatos, compara
fingerprints de datos, agrega fixtures de dos empresas, ejecuta `migrate.sh`,
comprueba datos de cliente, RLS/FORCE RLS y rol runtime no propietario y repite
el upgrade. Rechaza original sin ruta verificada, checksum de origen incorrecto,
artefacto faltante/alterado, catálogo ausente, fingerprint de destino incorrecto
y downgrade. Los últimos rechazos comparan dump completo antes/después.
La simulación de systemctl prueba la precondición del script, no Debian real.

El unit test usa bytes sintéticos solo para metadata; no certifica backups.
Los fixtures futuros del test de upgrade mantienen sus casos de preflight y
verify: no se publican como baselines auténticos. `migration-matrix` valida
historia SQL directamente; no certifica por sí sola una ruta del migrador oficial.
Los resultados definitivos de este ciclo están en el addendum Audit16.3 del
informe canónico y en `deployment/reports/baseline-compatibility-evidence.json`.
Para PostgreSQL completo aislado: `bash deployment/tests/postgres-complete.test.sh`.
Para backend sin limpieza de bases persistentes: ejecutar directamente Node
con `--import tsx --test --test-concurrency=1 test/*.test.ts`, `DOTENV_CONFIG_PATH`
`/dev/null` y una URL inaccesible de build. Las omisiones PostgreSQL de esa
ejecución se verifican por separado en la suite PostgreSQL completa.

Ejecución final Audit16.3: metadata 11/11 ; 13 upgrades originales; historias 1/2;
rechazos 8; reconstrucciones 140–152 equivalentes; originales 51/51 SHA/schema.
Backend983 PASS/ 0 FAIL/ 193 skips; PostgreSQL 947 PASS/ 0 FAIL/ 0 SKIP; frontend 1224
PASS. Deployment contract se repitió con Jinja2 en venv temporal y terminó sin
omisiones. Fresh/upgrade/packager/typechecks/builds/migration integrity/diff PASS.
P0/E2E incluidos en PostgreSQL completo. Billing browser E2E DEFERRED.

### Refresh de compatibilidad schema 153 (2026-10-12)

La evidencia del catálogo debe regenerarse después de probar todas las rutas;
no se debe editar el digest para ocultar cambios de SQL. Para la migración 153
ejecutar además:

```bash
bash deployment/tests/upgrade-152-153-payroll.test.sh
```

Este caso restaura schema 152 en PostgreSQL temporal, conserva nóminas cerradas,
conceptos/bonos y snapshots históricos, ejecuta `migrate.sh` hasta 153 y valida
RLS/FORCE RLS, runtime no propietario, aislamiento e idempotencia. A fecha
2026-10-12 pasaron upgrades de baselines 140–152, rutas históricas 1/2,
instalación limpia, 152→153, migración matrix, integridad 11/11, PostgreSQL
947/947, backend 987 PASS/193 skips documentados y frontend `verify:full`.
El ledger histórico directo 152→153 permanece NOT VERIFIED; la ruta 152
certificada es la del baseline canónico. Ver la evidencia vigente en
`deployment/reports/baseline-compatibility-evidence.json`.

## Audit16.4 — Release engineering, validación parcial sin commits

Frontend: `npm run verify:full` (1231 PASS; app/spec types, entitlements,
architecture y production build). Backend: runner directo Node con tsx,
`--test --test-concurrency=1 test/*.test.ts`, DOTENV_CONFIG_PATH=/dev/null y
URL inaccesible de build (983 PASS/193 skips: 192 PostgreSQL y 1 Dart sin Mobile); evita hooks sobre bases persistentes.
`bash deployment/tests/postgres-complete.test.sh`: 947 PASS, cero skips, PostgreSQL
nuevo desechable. Backend `test:architecture` 5 PASS, `tsc --noEmit` y build PASS.
Migration integrity incluido en backend; migration-matrix, fresh-install,
upgrade-151-152, baseline-compatibility, deployment-contract, artifact-hygiene,
release-integrity e install-package PASS. No Billing E2E ni Debian real.

`build-artifact.sh` backend/frontend/database/deployment se ejecutó dos veces
por componente; backend/frontend hacen npm ci en copias aisladas. Contenido
idéntico; sus tarballs difieren solo por builtAt. DB/deployment con epoch fijo
son binariamente iguales usando el original actual, no un dump regenerado.
`app_artifact_verify` valida ocho componentes y rechaza alteración de un byte.
La función canónica de instalación de dependencias backend valida el runtime
con npm ci --omit=dev --ignore-scripts; audit producción 0, tooling ausente.

`package-release.sh --output <directorio nuevo>` se ejecutó realmente y salió1
por árbol sucio: **BLOCKED — COMMIT AUTHORIZATION REQUIRED**, no PASS.
`deployment/tests/build-artifact.test.sh` no se ejecutó porque su fixture crea
un commit y el alcance prohíbe incluso commits temporales; no se modificó el
script ni se saltó ese requisito dentro del gate. Full frontend audit sigue
FAIL por Braces de desarrollo. Logs/reproducibilidad/omitidos y alcance exacto
en el addendum Audit16.4 del informe canónico; no usar estos componentes como
release final después del cambio documental o de un commit nuevo.

Backup/restore runtime y Accounting-role PASS; pagos HTTP runtime 10/10 PASS,
exit0; upgrade historia1/2 y escenarios preflight/verify futuros PASS. Test
update-rollback en el árbol local **FAIL**: el harness cp -R copió una caché
Python ignorada a lib y /usr/bin/install rechazó ese directorio. Se preservó la
caché preexistente. Misma prueba en copia aislada de scripts, excluyendo solo
__pycache__ como hace el builder oficial, PASS; no es un release ni se afirma
que el comando del working tree haya pasado. No se cambió el test ni producción.

## Hotfix — validador SQL de migration 152

Pruebas dirigidas: desde backend, `node --import tsx --test test/migration-policy.test.ts test/migration-integrity.test.ts` (DOTENV_CONFIG_PATH=/dev/null y URL sintética de build). RED 0/2; GREEN 13/13 con
integridad, sin skips. Fixtures preservan rechazos TRUNCATE/DROP/rename, incluso
en la misma línea que un trigger válido, además de eventos dinámicos y multilinea.

`bash deployment/tests/upgrade-151-152.test.sh` ahora ejercita `migrate.sh` normal,
sin --maintenance-window, contra el original151 en PostgreSQL desechable. Prueba
formas SQL del runtime anterior, aislamiento, rechazo de TRUNCATE aun como dueño,
snapshots exactos, idempotencia y restore con ACL/RLS. No altera la migración152.
Migration-matrix, deployment-contract, failure-paths y migration-observability
PASS. Update/rollback se ejecuta en copia aislada excluyendo la caché ignorada
como el builder oficial, sin cambiar su script ni crear commits de fixtures.
Resultados globales finales en el addendum canónico del hotfix.

Resultados finales del hotfix: PostgreSQL completo 947 PASS/0 FAIL/0 SKIP;
backend 985 PASS/0 FAIL/193 skips (192 PostgreSQL fuera del modo DB y 1 Dart
sin proyecto Mobile). Policy+integrity 13 PASS sin skips; architecture 5 PASS,
types/build, matriz, deployment, observability, failure paths y update/rollback
PASS. Los P0/Financial E2E permanecen en el runner PostgreSQL, sin cambios.


## Gestión de cobranza y seguimiento

Validación local 2026-10-12 sobre producto detectado 1.3.23/schema 153.

```bash
# Raíz: PostgreSQL desechable, sin .env ni bases persistentes
bash deployment/tests/postgres-complete.test.sh
# Backend: suite completa sin base real, typecheck y build
cd backend
DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=postgresql://build@127.0.0.1:1/build JWT_SECRET=solo-para-compilar-no-es-un-secreto-real-0001 node --import tsx --test --test-concurrency=1 test/*.test.ts
npx tsc --noEmit
npm run build
# Frontend: tipos, contratos, arquitectura, suite completa y producción
cd ../frontend
npm run verify:full
npm test -- --watch=false --browsers=ChromeHeadless --include='src/app/features/collections/**/*.spec.ts'
# Raíz
cd ..
git diff --check
```

PostgreSQL completo: 948 PASS, 0 FAIL, 0 SKIP, incluidos P0 y Financial E2E.
Collections focal PostgreSQL: 25/25 PASS; nueva prueba RED por total perdido
en página vacía y GREEN tras reutilizar la misma query autorizada.
Backend completo: 987 PASS, 0 FAIL, 193 SKIP: 192 raíces PostgreSQL deshabilitadas
en el modo unitario (ejecutadas en el runner real), una revisión Dart sin sujeto
Mobile en este checkout. Autorización HTTP Collections: 15 rutas denegadas,
1 test PASS. Arquitectura backend/migration integrity: 16/16 PASS adicionales.
Typecheck y build backend PASS. Frontend focal 35/35 PASS; verify:full final
1251/1251 PASS, typechecks app/spec, arquitectura (558 archivos) y build
producción PASS. git diff --check PASS. Addendum en la auditoría canónica de Collections.

Las pruebas de historia verifican actor/notas/próxima fecha, estado original,
moneda mediante el formatter canónico y ausencia de escrituras; las de la
página comprueban indicadores desde API, filtro TODAY, las tres vistas y
usuario de consulta sin acceso a creación. No equivalen a validación manual
completa de navegador ni a definición de resolución de seguimientos.


## Hotfix de tarjetas AlgoBack / 3DS

Validación local 2026-10-12, sobre el último código funcional:

```bash
# Frontend, desde frontend/
npm run verify:full
npm test -- --watch=false --browsers=ChromeHeadless --include='src/app/features/subscription/**/*.spec.ts'
# Backend, desde backend/, con configuración sintética sin .env/DB persistente
DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=postgresql://build@127.0.0.1:1/build JWT_SECRET=solo-para-compilar-no-es-un-secreto-real-0001 node --import tsx --test test/algoback*.test.ts test/web-billing-boundary.test.ts test/billing-network-matrix.test.ts test/subscription.test.ts test/architecture.test.ts
npx tsc --noEmit
npm run build
# Raíz: runner oficial, PostgreSQL desechable y proveedor solo loopback
bash deployment/tests/billing-local-e2e.test.sh
# Render requiere Jinja2 en el Python de prueba (no modifica dependencias del producto)
bash deployment/tests/nginx-render.test.sh
git diff --check
```

Frontend focal 97/97; completo 1258/1258, tipos/arquitectura/build PASS. Backend
relacionado 112/112 sin skips, typecheck/build PASS. E2E oficial final 32/32
PASS y matriz PostgreSQL billing 12/12 sin skips. Render CSP PASS tras preparar
Jinja2 en venv exclusivamente temporal; primeros intentos OMITIDOS documentados.
Diff check PASS. No se ejecutaron suites globales backend/PostgreSQL dentro de
este hotfix; el runtime productivo backend no se modificó.

RED: methodFormUrl rechazado por RESPONSE_INVALID; resultado aprobado sin método
en lista; modal oculto por details cerrado; POST incierto conservaba sesión de
alta. GREEN conservó positivos y agregados; el E2E completo mantuvo assertions
y cobertura. El simulador agrega la entrada inicial observada, pero continuación
y resultado son el contrato anterior documentado. Datos de tarjeta exclusivamente
sintéticos, sin tráfico autenticado al proveedor ni cargos reales. No se certifica
Safari real ni la estructura actual del challenge. Informe canónico:
`backend/docs/ALGOBACK_BILLING_P3.md`, addendum del hotfix.


## Reconciliación final de tarjeta aprobada

Validación local 2026-10-12; producto detectado 1.3.24/schema 153, sin cambios de
versión o DB persistente. Comandos reales:

```bash
# Desde frontend
npm test -- --watch=false --browsers=ChromeHeadless --include='src/app/features/subscription/**/*.spec.ts'
npm run verify:full
# Desde raíz: PostgreSQL desechable, app real, proveedor solo loopback
bash deployment/tests/billing-local-e2e.test.sh
git diff --check
```

Focal frontend 115/115 PASS. verify:full final 1276/1276 PASS; tipos app/spec,
arquitectura (558 archivos) y build producción PASS. Gate E2E final 34/34 PASS;
matriz PostgreSQL billing 12/12 sin skips. Diff check PASS. No se ejecutaron
backend completo ni PostgreSQL global en esta tarea: el backend productivo y
Financial Core no cambiaron.

RED: data.estado rechazado por RESPONSE_INVALID y lista ausente convertida
en error (2 FAIL/96 PASS); lectura de estado perdida tras POST verificado
(1 FAIL/22 PASS). GREEN incluye listas demoradas, red/timeouts, pendiente,
recuperación con token nuevo, ID validado, rechazo, cancelación/expiración,
una sola alta/continuación/selección y recarga. Las expectativas error→pendiente
cambian por la política explícita del usuario, sin relajar verificaciones.

Primera matriz E2E ampliada 31 PASS/1 FAIL/2 NOT RUN por agotamiento del límite
de API durante pruebas consecutivas. El test espera la ventana anunciada cuando
queda poco presupuesto; no aumenta rate limits, no salta casos ni reenvía
mutaciones. Recorrido final completo PASS. No tráfico autenticado al proveedor,
tarjetas/cargos reales ni nueva validación de Safari/producción. Informe
canónico: backend/docs/ALGOBACK_BILLING_P3.md, addendum de reconciliación final.

## Presentación del registro de tarjetas

Pulido UX local, 2026-10-12; entrada limpia 1672311, producto detectado
1.3.25/schema 153. La API, estados, verificación 3DS y lectura de confirmación
conservan su comportamiento. Comandos desde frontend:

```bash
npm test -- --watch=false --browsers=ChromeHeadless --include='src/app/features/subscription/**/*.spec.ts'
npm run verify:full
# Solo herramientas de prueba; no modifica dependencias del producto.
npx playwright install webkit firefox
```

Desde la raíz, ejecutar secuencialmente: cada gate utiliza app real, proveedor
simulado exclusivamente loopback y PostgreSQL desechable. No ejecutar dos gates
a la vez: comparten la salida del build frontend.

```bash
bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=webkit bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1 bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=firefox bash deployment/tests/billing-local-e2e.test.sh
git diff --check
```

Chromium usa Chrome instalado, el comportamiento predeterminado previo. Móvil
emula viewport 390×844 y touch; no certifica un dispositivo físico. WebKit es
el motor automatizado, no Safari instalado. Firefox no admite isMobile en
Playwright y se prueba en escritorio; la configuración rechaza esa combinación.

Capturas manuales opcionales: crear un directorio bajo
`/tmp/algocredito-card-ux/` y pasarlo mediante `BILLING_E2E_VISUAL_DIR` al mismo
gate. Solo captura el modal en etapas sin campos de tarjeta, con datos
sintéticos; conserva traces/HAR/video/capturas automáticas deshabilitados.
No usar esta opción con un proveedor real. Informe y resultados:
`backend/docs/ALGOBACK_BILLING_P3.md`, sección de pulido UX.

Resultado final: focal118/118, frontend1279/1279, tipos app/spec, arquitectura
(558 archivos), build y diff check PASS. El gate completo pasó 35/35 en cada
uno de los cuatro perfiles; su matriz PostgreSQL billing pasó 12/12 con cero
skips en cada base desechable. Se revisaron capturas de verificación,
sincronización, éxito y pendiente. Los intentos diagnósticos fallidos de
menú móvil y selector de login Firefox están documentados en el informe;
se corrigió el fixture, sin alterar sidebar/autenticación ni omitir casos.
Backend completo/PostgreSQL global y banco real no se ejecutaron en esta
tarea de presentación; no declarar producción/Safari físico aprobados.

## Selección automática y protección de tarjetas — alcance parcial

Se reutilizan comandos anteriores de frontend y billing loopback. El gate
agrega aptitud GET firmada y los fixtures incorporan verificado=true solo para
las tarjetas sintéticas que representan verificación; falso/ausente tienen
casos negativos. No se relajan asserts, eliminan casos ni saltan P0.

Desde backend, sin leer .env ni usar una base persistente:

```bash
npm run test:build
npx tsc --noEmit
npm run build
```

Desde la raíz:

```bash
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=webkit bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1 bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=firefox bash deployment/tests/billing-local-e2e.test.sh
git diff --check
```

Ejecutar gates de navegador secuencialmente porque comparten dist frontend.
Focused PostgreSQL de lifecycle se ejecutó en un clúster desechable usando
el mismo setup del runner canónico y solo ese archivo: RED sin rechazo #21
en cambio de plan; GREEN19/19. Frontend RED3 FAIL/118 PASS. Primera ejecución
global PG947 PASS/3 FAIL/0 SKIP: fixture nuevo sin suscripción local (y su
contenedor), más aserción intermitente de índice EXPLAIN/RLS no modificada.
Se completó el fixture nuevo y se repitió el runner íntegro:950/950 PASS,
0 FAIL/0 SKIP. Backend completo987 PASS/0 FAIL/193 SKIP (raíces PG ejecutadas
aparte y Dart sin proyecto Mobile); no se declara que los skips sean PASS.

Frontend final130/130 focal y1291/1291 completo, tipos app/spec, arquitectura,
entitlements y build PASS. El recorrido detectó foco perdido por restauración
del diálogo y navegación inmediata; afterNextRender conserva el foco de planes
después de destruir el modal. El assert de foco se mantuvo. Los fallos de
selectores antiguos y expectativas sin metadata verificado de fixtures se
corrigieron para el flujo nuevo, sin omitir escenarios.

Resultados finales de cada navegador y matriz PostgreSQL billing en el informe
canónico ALGOBACK_BILLING_P3. PASS loopback verifica al consumidor, no reglas
internas ni cobros reales de AlgoBack. Sustitución, verificación server-side,
eliminación por vínculos/dependencias y Safari físico requieren evidencia
externa; no figuran como PASS por pasar mocks.

Billing E2E final38/38 por motor (Chrome, WebKit escritorio, WebKit móvil y
Firefox); matriz PostgreSQL billing13/13 en cada gate con runtime no propietario.
El fixture móvil espera fin de la comprobación, toca el summary y exige atributo
open; no utiliza force ni cambia el sidebar/producto para superar la prueba.
Tipos/backend build finales, arquitectura frontend y git diff --check PASS.
Sigue PARTIALLY COMPLETED por los contratos/garantías externas pendientes.

## Revisión crítica de contratación y cobro de suscripciones

Validar desde frontend con verify:full y specs de subscription; desde backend
con test:build, test:architecture, build y tsc --noEmit. PostgreSQL completo:
bash deployment/tests/postgres-complete.test.sh. E2E oficial aislado:
bash deployment/tests/billing-local-e2e.test.sh; repetir con
BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1 para el viewport móvil.
No usar npm test:postgres contra una DB del operador. Los harnesses restauran
baseline dinámico únicamente en clústeres efímeros y omiten .env.

La matriz billing incluye fecha de primera cuota pasada, precio/método cambiado,
respuesta inicial de plan/ciclo/fecha incompatible, consentimiento anual y alta
concurrente sin cargo. Lifecycle comprueba tenant #4 incorrecto, pago pendiente,
fecha automática vencida/ausente, protección web de cambio y recuperación
idempotente. E2E cancela el resumen anual sin comando y manipula proyecciones
UI, conservando autenticación/DPoP reales para demostrar rechazo backend.
Registro/3DS permanecen dentro de la regresión existente.

RED: primer cobro pasado enviaba #2; diálogo original carecía de resumen; GET
#4 aceptaba un tenant explícito incorrecto. La revisión de primer cobro se
reprodujo con el método de entrada en copia aislada y contexto correcto: tarjeta
recurrente y fecha futura. Un fixture inicialmente sin tarjeta no probaba ese
riesgo y se corrigió su contexto, sin alterar Financial Core ni pruebas P0.
Las respuestas de alta del fixture lifecycle tenían fecha fija pasada: ahora
usan la fecha del request, conservando el contrato comprobado. Un runner focal
con archivos concurrentes provocó deadlock; el definitivo respeta la concurrencia
1 del runner canónico. No se relajan asserts ni se cuentan esos intentos PASS.

Resultados y límites finales: addendum de revisión crítica en
backend/docs/ALGOBACK_BILLING_FINAL.md. Los pagos/suscripciones son simulados;
WebKit no equivale a Safari físico. No se certifican total fiscal/FX, captura,
liquidación, política de prueba vencida ni scheduler/quote atómico de AlgoBack.

## Cobro inicial SaaS — contrato confirmado

Caso específico: backend/test/postgres-billing-initial-charge.test.ts, incluido
en deployment/tests/postgres-complete.test.sh. Solo admite el harness con
APP_TEST_DISPOSABLE_DATABASE=1. Provider fetch es simulado, sin credenciales
reales; cubre mensual/anual, prueba vencida, APPROVED previo al gate, DECLINED
y compensación, unknown, recuperación con misma clave, demora/fallo de #8,
paymentId ajeno, pago anulado, cancelación perdida y YA_SUSCRITO sin cargo.

La matriz previa conserva prechecks #21, identidad/términos/precios y concurrencia
#2/#7. La expectativa antigua de cero #7 después de contratar se reemplaza por
un solo #7 conforme al contrato autorizado; abrir/cancelar resumen sigue sin
comandos. 3DS y sus recursos no cambian. Billing E2E usa el runtime no propietario
en PostgreSQL efímero y un proveedor TLS loopback. No prueba banco/pasarela real.

Comandos pertinentes: backend npm run test:build, npx tsc --noEmit, npm run build;
frontend npm run verify:full; bash deployment/tests/postgres-complete.test.sh;
bash deployment/tests/billing-local-e2e.test.sh; para WebKit móvil el mismo
harness con BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1. No utilizar npm test
backend con los hooks de limpieza apuntando a una base persistente.

Resultados y límites finales de esta ejecución: addendum de cobro inicial
en backend/docs/ALGOBACK_BILLING_FINAL.md. No reutilizar conteos históricos.


## Billing recovery & subscription lifecycle

Nuevas pruebas PostgreSQL: postgres-billing-recovery.test.ts (requiere
APP_TEST_DISPOSABLE_DATABASE=1). RED: histórico ACTIVE sin pago concedía acceso;
502→409 no se resolvía; faltaban capacidades; vínculo internal_full antiguo
eximía un snapshot comercial. GREEN focal89, sin omisiones. Los fixtures pagados
de catálogo y cambio interno/comercial registran operación APPROVED simulada y
mirror #8 auténtico de contrato, en lugar de asumir pago desde ACTIVE.

Se verifica operación incierta inmutable + audit de resolución, fingerprint
conocido/desconocido, no replay, tenant equivocado, estado cancelado y token
rechazado. Matrices oficiales existentes conservan RBAC, DPoP, RLS y concurrencia. La cancelación confirmada también retira acceso de una
cuenta pagada cuando falla después #8; se verifica en PostgreSQL real.
Specs frontend diferencian histórico/lista, bloqueo409 sin bucle, fecha pasada,
CANCELADA final y apertura vinculada sin sesión. 3DS no cambia.

Comandos finales: backend npm run test:build y npm run build; contratos con
DOTENV_CONFIG_PATH=/dev/null y DATABASE_URL de loopback inalcanzable; frontend
npm run verify:full; bash deployment/tests/postgres-complete.test.sh;
bash deployment/tests/billing-local-e2e.test.sh y el mismo harness con
BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1. Solo PostgreSQL efímero/proveedor
loopback. No npm test backend con hooks de limpieza sobre una base persistente.
Resultados finales/omisiones/incidencias: informe canónico ALGOBACK_BILLING_FINAL,
sección Billing recovery. Prueba simulada no certifica banco real, Safari físico,
contrato de lista terminal, vinculación por ID o nueva alta después de cancelar.


### Revisión posterior al Prompt 1

Se amplían las matrices existentes, sin cambio funcional: initial-charge exige
#2 antes de #7 y #8 después; recovery comprueba que CANCELADA rechaza preview/
confirmación pública, conserva vínculo y no provoca POST remoto aunque #21 sea
apto. PostgreSQL focal reutiliza el setup efímero canónico; no toca DB persistente.
Se repiten test:build/backend architecture, verify/frontend focal y los44 casos
Billing E2E por Chromium/WebKit móvil con DPoP/runtime reales y proveedor simulado.
Resultados nuevos y límites: sección de revisión posterior del informe canónico.
No se presentan la suite PostgreSQL completa ni frontend completo de la etapa
anterior como ejecuciones nuevas. No hubo cambio de código funcional que
requiera reconstrucción o recertificación financiera; pruebas P0 intactas.


## Reconciliación cancelada confirmada seguida de expirada

postgres-billing-recovery reproduce el lock perdido durante #4cancelada y
posterior expiración; verifica la resolución con prueba posterior enlazada por
correlación, tenant, snapshot y externalSubscriptionId. Sin prueba, programada,
anterior a solicitud u otro tenant, el estado permanece pendiente. La operación
terminal se conserva, y no hay sesiones/POST adicionales ni acceso sin pago.

El harness canónico billing-local-e2e incorpora ese archivo junto a billing-matrix
con concurrencia1 y rol no propietario, usando los privilegios oficiales sin
cambiar GRANT. Matriz runtime34/focal94 PASS; PostgreSQL completo986 PASS.
Backend test:build987 PASS/195 omisiones explicadas; frontend verify:full1306,
tipos/arquitectura/builds PASS. Chromium44 PASS. WebKit FAIL en challenge-loading:
23 PASS/1 FAIL/20 no ejecutadas; no se oculta ni se modifica3DS por esa prueba.
Resultados/límites y procedimiento seguro en el informe canónico. Solo simulador,
PostgreSQL efímero y .env deshabilitado; no bases/productos reales.


## Recuperación integral SaaS: resultado y presentación

postgres-billing-recovery conserva el caso de cancelación perdida seguido de
expirada con evidencia final, sin evidencia, programada, anterior u otro tenant.
Añade status COMPLETED/BLOCKED y PENDING con prueba suficiente retenida por lock,
sin eliminar operaciones ni ampliar permisos. Los tests de SubscriptionPage
reproducen HTTP200 pendiente sin toast de éxito, bloqueo explícito, plan histórico
y monto remoto sin periodicidad inferida. Matrices existentes conservan pago
APPROVED + #8, negativas, idempotencia y límites contractuales.

Usar PostgreSQL completo canónico y billing-local-e2e (Chromium, WebKit móvil)
con proveedores simulados; nunca npm test backend contra una base persistente.
test:build utiliza el ambiente seguro de compilación y sus omisiones se reportan.
El E2E añade diagnóstico de etapa del iframe sin URLs/IDs/secretos y comprueba
que el simulador conserve el estado terminal solicitado antes de evaluar la UI.
No se cambia3DS para ocultar un fallo intermitente. Resultados finales separados
en backend/docs/ALGOBACK_BILLING_FINAL.md, recuperación integral local.


## Diagnóstico de recuperación y guía productiva manual

postgres-billing-recovery distingue REQUEST_INTENT, FINAL_CANCELLATION_CONFIRMATION
y STATE_CONFIRMATION; incluye activar histórico seguido de EXPIRADA sin resolución
ni acceso. SubscriptionPage prueba cada explicación y pago sin confirmación,
con fallback compatible. Se mantienen las pruebas previas de #2/#7/#4/#8,
idempotencia, rechazo/UNKNOWN, pagos anulados, aislamiento y locks.

Ejecutar focal PostgreSQL en cluster desechable, test:build backend con su
ambiente seguro, verify:full frontend y el harness billing-local-e2e secuencial
por Chromium y WebKit móvil. PostgreSQL completo y migration-integrity se
registran sobre el código final. No se cambia3DS para conseguir PASS; una
capacidad bloqueada por contrato no se marca como probada.

Guía de lectura, revisión histórica y contratación productiva autorizada:
backend/docs/ALGOBACK_BILLING_FINAL.md, recuperación y preparación. Es una guía
para el propietario, no instrucciones ejecutadas por el agente ni un gate
READY FOR PRODUCTION. Resultados nuevos se separan de evidencia histórica.


## Recibo final SaaS #5 seguido inmediatamente de expiración

postgres-billing-recovery reproduce #5 final aceptado/SUCCEEDED → #4 expirada,
HTTP200 incompatible → expirada, y un recibo final viejo seguido de cancelación
programada nueva. Solo el primero cierra su indicación pendiente; los restantes
conservan protección. Sin pago no se concede acceso y #5 nunca se repite.
algoback-client distingue JSON inválido de fallo de schema y comprueba que logs
no contienen valores privados ni credenciales. Usar el setup efímero canónico de
postgres-complete y billing-local-e2e; test:build deshabilita .env/DB persistente.
No existe fixture productivo926 ni operación real. Evidencia final en el informe
canónico ALGOBACK_BILLING_FINAL; los simuladores no prueban el contrato productivo.

La prueba del componente de métodos de pago exige una instancia de iframe distinta
por etapa Method/Challenge. RED:1 FAIL/52 PASS; GREEN:53 PASS, sin relajar las
aserciones. Mantener el challenge retenido de Billing E2E para comprobar carga,
visibilidad, interacción y ausencia de aprobación por load. Registrar por separado
el fallo WebKit inicial y la ejecución final; no afirmar prueba bancaria real.

WebKit móvil mostró también load inicial about:blank en Challenge; test del
componente reproduce RED y exige conservar el indicador antes del documento
bancario. El callback solo cambia presentación, no continuación/aprobación.
El helper E2E close exige ausencia de dialog antes de la navegación siguiente;
no se fuerza click ni se omite un modal persistente. Conservar las ejecuciones
fallidas y las matrices incompletas en el informe, aunque una final pase.

Resultado final de esta etapa: PostgreSQL focal52/global990 PASS sin omisiones,
backend989 PASS/195 omisiones condicionales documentadas, contratos/arquitectura/
integridad54 PASS, frontend53 focal/1312 global PASS con tipos/arquitectura/builds,
Billing runtime38 PASS y Chromium/WebKit móvil44 PASS por motor. Se conservan
los tres FAIL WebKit previos y matrices incompletas; no equivalen a PASS. No
se ejecutó Firefox ni integración bancaria real en esta etapa.


## Recuperación administrativa Billing — 2026-10-14

RED: recuperación administrativa inexistente y consulta de método seleccionado
bloqueada. GREEN: PostgreSQL focal recovery/initial-charge/lifecycle59 PASS,
componente54 PASS, frontend completo1313 PASS; backend989 PASS/195 omisiones
condicionales (no se declaran como pruebas ejecutadas).

Comandos seguros: `npm run test:build` backend (sin base real), `npm run build`,
`npm run test:architecture`; `npm run verify:full` frontend;
`bash deployment/tests/postgres-complete.test.sh` y
`bash deployment/tests/billing-local-e2e.test.sh`; WebKit móvil mediante
`BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1` en ese mismo harness.
No usar hooks de `npm test`/`test:postgres` que limpian bases persistentes.
Las pruebas HTTP ejercitan firmas y rechazo al cliente, consulta interna,
propuesta/aprobación independiente y replay; las PostgreSQL prueban identidad,
fecha, estado contradictorio y ausencia de acceso sin pago.

Primer Chromium:38 PASS/1 FAIL/5 no ejecutadas; selector nuevo de summary ambiguo,
corregido hacia el hijo directo sin relajar assertions. Evidencia final en
backend/docs/ALGOBACK_BILLING_FINAL.md. Proveedor simulado, clusters desechables;
no es validación bancaria real ni certificación productiva.

PostgreSQL completo997 PASS sin FAIL/SKIP; Chromium final44 PASS y matriz runtime
no propietario45 PASS. Tipos, arquitectura y builds PASS. El resultado de WebKit
móvil y diff-check se registra en el addendum de Billing tras su ejecución.

WebKit móvil inicial38 PASS/1 FAIL/5 no ejecutadas: respuesta de reactivación
pendiente sobrescribía el estado inyectado por la prueba siguiente. El test espera
ambos POST y comprueba HTTP200 antes de continuar; assertions y 3DS intactos.

WebKit móvil final44 PASS sin FAIL/omisiones; matriz runtime45 PASS. Los fallos
anteriores se conservan en el informe. Simulación local, no validación bancaria.

## API W actualizada — validación contractual local

Suite nueva algoback-updated-contract reproduce RED de #2/#4/#10; valida clave
estable, clasificación de errores, HTTP201 y timeout130s con reloj simulado.
postgres-billing-updated-contract reutiliza un cluster desechable y comprueba
recontratación con mismo ID, pago de alta vigente, prorrateo/estado en curso,
programación, borrado y carrera con token vivo, escalamiento y aislamiento.
No se modifica ninguna suite financiera P0.

La matriz anterior de navegador sigue ejecutándose con el modo legacy; la nueva
se ejecuta con BILLING_E2E_UPDATED_CONTRACT=1. Ambas en Chromium y WebKit móvil.
Los tests no contactan al proveedor real. Mantener trace/screenshot/video apagados
para no conservar entradas de tarjeta o sesiones. Nginx se verifica con templates
canónicos y runtime loopback; esto no certifica infraestructura productiva.

Informe, comandos, fallos y resultados finales:
backend/docs/integrations/algoback-api-w-updated-contract.md.

Resultados finales de esta intervención: PostgreSQL focal84/completo1022 PASS
sin FAIL/SKIP; backend1002 PASS/196 omisiones condicionales; frontend1319 PASS;
matrices Chromium y WebKit móvil44 anteriores+6 actualizadas por motor, runtime
no propietario70 PASS por harness. Tipos/arquitectura/builds/integridad/diff-check
PASS; deployment-contract y Nginx real en loopback PASS. Proveedor simulado.

RED adicional: #4 confirma cancelada y la lectura posterior falla; la proyección
previa seguía mostrando activa. GREEN conserva cancelada, conserva la evidencia
histórica de pago y deniega escritura. Se cubren también operaciones PAYMENT
pendientes y la recomendación de precio desde el catálogo backend disponible.

## Modernización visual de Suscripción (2026-10-14)

Solo presentación. Specs de suscripción 161/161 (las dos de historial abren el
detalle antes de comprobar origen/tasa/método; la columna e-CF sin comprobante
muestra «—»); helpers nuevos de fecha/tono probados. `npm run verify:full`
1322/1322, tipos app/spec, arquitectura y build PASS. Billing E2E oficial
Chromium 44/44 y WebKit móvil 44/44 PASS, proveedor simulado y PostgreSQL
efímero. `BILLING_E2E_VISUAL_DIR` captura además la página (`page-*.png`) con
datos sintéticos y sin campos de tarjeta. No se ejecutaron backend ni
PostgreSQL global: no hubo cambios fuera del frontend.


## Renovación y gracia SaaS — 2026-10-15

Validación sin AlgoBack real y exclusivamente sobre PostgreSQL desechable:
`bash deployment/tests/postgres-complete.test.sh` dio1052 PASS sin FAIL/SKIP.
El harness `deployment/tests/billing-local-e2e.test.sh` ejecutó101 pruebas SaaS,
incluida la prueba de caída añadida tras iniciar el completo, sin FAIL/SKIP.
Con BILLING_E2E_UPDATED_CONTRACT=1:6 E2E Chromium y6 WebKit móvil (variables
BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1). Sin esa opción:44 E2E Chromium.
Backend `npm run test:build`:1011 PASS/197 omisiones condicionales; build y
arquitectura5 PASS. Frontend:1332 PASS, types app/spec, arquitectura y build PASS.
Sin cambio de schema/migraciones; integridad incluida en test:build.
`git diff --check` PASS. Los avisos CSS de presupuesto previos no impiden build.

RED de confirmación de cancelación:1 FAIL/68 PASS; RED de confusión días/intentos:
1 FAIL/69 PASS. GREEN final frontend completo1332 PASS. La primera nueva fixture
PostgreSQL intentó envejecer un snapshot y fue rechazada por su inmutabilidad;
se corrigió la fixture con MockTimers(Date), sin deshabilitar triggers ni cambiar
snapshots. El caso de contador también necesitó pagos_recientes en la respuesta
simulada; no fue un fallo demostrado del backend. Las matrices finales pasan.

Archivos de pruebas: backend/test/algoback-catalog.test.ts,
backend/test/postgres-billing-recovery.test.ts y pruebas SubscriptionPage/Billing E2E.
No se añaden contadores de gracia, cargos o políticas locales. Para límites,
lecturas post-deploy y preguntas al proveedor consultar
backend/docs/integrations/billing-renewal-grace-validation.md.


## Referencias de recibo — 2026-10-16 (local)

`backend/test/receipt-number.test.ts`: serie numérica, año local, crecimiento,
colisión exclusiva del UNIQUE de recibos, propagación de otros errores y
límites de reintentos/serie. RED inicial: no existía withReceiptNumber;
GREEN focal4 PASS. `postgres-loan-number-sequence.test.ts` amplía el caso
existente: recibo/snapshot coinciden, reintento conserva identidad y el pago
siguiente recibe000002. Se conserva C19 sin modificar sus aserciones.

Validación final: focal4 PASS; tipos y build backend PASS;
backend1017 PASS/198 SKIP condicionales sin DB; frontend1351 SUCCESS.
PG dirigido34 PASS/0 FAIL/0 SKIP (C19 conserva los dos escritores en vuelo
ante cierre, incluida colisión de numeración). PG completo1061 PASS/2 FAIL,
0 SKIP. Único caso fallido R-02 del panel y su suite raíz: fechas fijas con
sucesor venciendo15/oct/2026 frente a fecha real (DOP1540 vs máximo1100).
Ese caso no usa registro de pagos ni el generador. No se altera Reporting ni
se relajan sus assertions. No se declara recertificación global.
Logs /tmp/receipt-numeric-{green,types,build-final,backend-final,frontend,
focused-postgres,postgres-final}.log. Clústeres desechables, sin DB persistente.
SQL y parámetros financieros del INSERT comparados contra HEAD (ignorando
espacios): idénticos. Solo asignación de número y reintento de su UNIQUE.


## Numeraciones comerciales Cloud — 2026-10-16

- RED: import de withCommercialNumber antes de implementación; matriz de
  arquitectura, traducción de auditoría, fixture transaccional y validación de
  la primera migración detectaron faltantes durante desarrollo. Se corrigieron
  sin quitar casos ni bajar assertions. La primera reconstrucción de155 detectó
  una política sin initplan; se corrigió en el borrador antes de sellar baseline.
- GREEN focal8: formatos/tokens/seguridad/límites, orden de reserva respecto
  al registro, colisiones y propagación de errores ajenos.
- PG nuevo10 PASS/0 FAIL/0 SKIP: concurrencia, tenant, resets, cambio de formato,
  idempotencia, preview, rollback, registro inmutable, HTTP/RBAC, agotamiento
  recuperable e integración de los cuatro helpers comerciales.
- PG dirigido previo42 PASS con préstamos y cierre C19. La llamada directa de
  prueba al helper de préstamo ahora usa BEGIN/ROLLBACK, como las altas reales;
  conserva todas las expectativas y no reserva números fuera de una transacción.
- PG completo1071 PASS/2 FAIL/0 SKIP: único caso R-02 previo de Reporting y su
  raíz. Compara fecha real contra fixtures del15/oct y obtiene DOP1540 en lugar
  del máximo1100 esperado. No se cambia Financial Core ni se relaja el test.
- Backend1021 PASS/199 omisiones condicionales de PG; frontend1355 SUCCESS;
  tipos, arquitectura y builds PASS. Un timeout de transporte SaaS aislado de
  la primera corrida no se reprodujo en la repetición completa, sin editarlo.
- UI E2E local: Chromium escritorio/tablet/móvil3 PASS y WebKit móvil1 PASS;
  screenshots claro/oscuro. Preview repetido no consume y reload conserva formato.
- Migración/baseline155: reconstrucción canónica, restore, verify; migrador oficial
  desde140–154, rutas históricas1/2, fresh y reejecución idempotente PASS. Política
  candidata aislada solo durante el bootstrap de prueba; evidencia publicada
  después de ejecución. Históricos inmutables y runtime no dueño conservados.

Comandos: `npm run test:build`, `npm run build` en backend;
`npm run verify`, `npm test -- --watch=false --browsers=ChromeHeadless` y build
production en frontend; `bash deployment/tests/postgres-complete.test.sh`;
`bash deployment/tests/numbering-local-e2e.test.sh`, con `UI_E2E_BROWSER=webkit`
para móvil WebKit. Matriz en deployment/reports/baseline-compatibility-evidence-v155.json.
Logs /tmp/numbering-{unit-verified,final-pg,postgres-verified,backend-final,
frontend-verified-tests,frontend-verified-build,e2e-verified,e2e-webkit-verified}.log.
Sin bases persistentes/producción; no se declara PASS global ni release listo.


## Consecutivo editable156 y upgrade persistente local — 2026-10-16

RED: comando nextSequence/sequenceDate rechazado por el contrato anterior.
El primer borrador156 falló las guardas de repetición; se corrigió antes de
considerarlo listo. Se preservaron SQL, preflight y verify publicados hasta155.
GREEN focal10; backend1023 PASS/199 PG SKIP; frontend1357 SUCCESS y focal6 PASS;
tipos, arquitectura y builds PASS. PG numeraciones13 PASS. Completo1074 PASS,
2 FAIL/0 SKIP: R-02 conocido y suite raíz. C19 y casos de numeración pasan.
E2E Chromium3 y WebKit1 PASS; WebKit inicial falló en apertura del sidebar y la
repetición sin cambios pasó. No se modificó el sidebar ni se añadieron retries.

`bash deployment/tests/upgrade-numbering-current.test.sh` crea su propio clúster,
construye historia153 desde v1 mediante migrate.sh, preserva datos y valida
runtime no dueño, RLS en branches/formats, repetición del SQL156 con configuración
existente y segunda actualización sin cambios. La política sintética de bootstrap
vive únicamente en /tmp; solo se publica history153 PASS después de esta prueba.
También se ejecutaron baseline140–155, historia1/2, fresh y negativos de
integridad. Evidencia: deployment/reports/baseline-compatibility-evidence-v156.json.

En la base local persistente se confirmaron154/155/156 y --verify-only posterior;
lectura del servicio con cuatro previews PASS. **No** confundir con ejecución
integral PASS del migrador: su paso de privilegios detectó runtime=dueño y se
detuvo antes de GRANT/REVOKE. Se conserva esta limitación y respaldo parcial en
PROJECT_STATE. No se tocaron roles, producción ni datos financieros. Logs
/tmp/numbering156-*, resumen /tmp/algocredito-local-upgrade-L3gyn1/apply-summary.json.


## Contratos y presentación de numeraciones157 — 2026-10-16

- RED: CONTRACTS no admitido en el contrato anterior; GREEN focal11 PASS.
- Backend1024 PASS/199 SKIP PG, frontend1358 SUCCESS; tipos, arquitectura y builds
  PASS. Se corrigió markForCheck tras selección async detectado por el test nuevo.
- PG focal15 PASS; contratos con handler real, formato/snapshot/PDF/hash iguales,
  cifras y cronograma conservados, historial anterior, versiones, concurrencia,
  otro tenant, padding y50 caracteres. Completo1076 PASS/2 FAIL/0 SKIP: R-02
  previo y suite raíz; C19 PASS. No se modifica ni relaja Reporting/P0.
- E2E Chromium3 y WebKit1 PASS; edición independiente de contratos/recibos,
  preview, persistencia y móvil. Revisión visual claro/oscuro; screenshots con
  animations disabled para capturar estado final del tema, sin hover de botones.
- Baseline140–156, historia1/2/153/156, fresh, SQL156/157 repetido y negativos
  PASS. `NUMBERING_HISTORY_SOURCE=156 bash deployment/tests/upgrade-numbering-current.test.sh`
  prueba la ruta histórica local relevante; sin variable conserva153.
- Local157 confirmado, checksums, verify y check-pending sin pendientes; lectura
  de cinco módulos y metadatos preservados. Paso de privilegios detenido por la
  cuenta local dueña/runtime, sin cambiar roles ni RLS; no afirmar migrador entero
  PASS. Backups parciales y resultado en PROJECT_STATE. No producción.

Comandos UI/backend/PG/E2E existentes de numeraciones siguen vigentes. Evidencia
157 en deployment/reports/baseline-compatibility-evidence-v157.json, logs
/tmp/numbering157-*. La primera prueba focal temporal de PG usó por error el
puerto sentinela1; se corrigió solo su entorno desechable, sin tocar DB persistente.


## Identidad de cajeros y series CJ/EG158 — 2026-10-17

- Unitario `backend/test/cash-global-sequences.test.ts`: módulos CASH_INCOME/EGRESS,
  formatos, código de cajero, recibo nuevo frente a anterior y estática de158.
  RED en copia de entrada: export ausente; sin ese import 3 FAIL/1 PASS (el PASS es
  la reimpresión idéntica). GREEN4.
- PG `backend/test/postgres-cash-global-sequences.test.ts`: flujo real con dos
  cajeros intercalados (entregas, aperturas, desembolso, cobro, replay, depósito),
  identidad CAJ0001/edición/409/403/404/auditoría/410, 12 CJ y 6 EG concurrentes,
  rollback, inmutabilidad/RLS, piso histórico, colisión y formatos. RED0/5, GREEN6.
  Suites de caja/usuarios previas adaptadas a la serie global sin bajar aserciones;
  la concurrencia real usa conexiones separadas (no Promise.all sobre un cliente).
- `bash deployment/tests/upgrade-157-158-cash-sequences.test.sh`: baseline157 con
  historia de caja y duplicados, migrate.sh oficial, códigos/identidades intactos,
  piso por tenant, runtime no dueño sin escritura de legacy ni contadores retirados,
  dueño rechazado en UPDATE/DELETE/TRUNCATE, CAJ0001 y delegación132, repetición
  SQL158 y upgrade sin cambios. PASS.
- `NUMBERING_HISTORY_SOURCE=157` admitido en upgrade-numbering-current, que ahora
  repite también SQL158. Historias153/156/157 PASS.
- Catálogo candidato158 solo en directorio temporal de sesión hasta ejecutar
  baseline-compatibility (140–157), upgrade-001-current, migrate-empty, fresh-install
  y migration-matrix; después se publicó catálogo y evidencia158 y se archivó la
  política157. deployment-contract PASS (render Nginx OMITIDA por Jinja2).
- Resultados: backend1029 PASS/200 SKIP; frontend focal194, verify:full1355 y
  completo final1357 SUCCESS (diálogo de código +2); PG completo1081 PASS/2 FAIL/0
  SKIP (R-02 previo); E2E Numeraciones3 PASS;
  git diff --check PASS. Logs /tmp/cash158-*. No se migró la base persistente.

## Cierre integrado de revisión de ahorro181 —2026-10-31

Principal181 solo agrega seguimiento informativo. Preservados751 componentes
históricos de principal/Admin y79 entradas históricas de compatibilidad. Nueva
compatibilidad41 baselines140–181 (versiones existentes),25 prefijos de historia
153–180→181, repetición, RLS/runtime y negativos: PASS. Evidencia versionada
`deployment/reports/baseline-compatibility-evidence-v181.json`; política180
preservada en `deployment/reports/baseline-compatibility-policy-v180.json`.
Instalación limpia181 y construcción/restauración canónica:PASS. Suite completa
PostgreSQL1438 PASS/0 FAIL/0 SKIP incluye P0 y Financial E2E; backend1133 PASS/
224 SKIP reservados a PostgreSQL real (cubierto aparte), frontend1550/1550 y
verify:full/build producción PASS. Integridad/política de migraciones13/13.
Los límites financieros y la suspensión no se han modificado.

La prueba cruzada se mantiene en el proyecto Admin:
`bash deployment/tests/savings-flow-local.test.sh`. Requiere Docker Linux,
Node24 y Chromium/WebKit instalados. Dos bases desechables, procesos separados,
roles efectivos y custodio real; no lee .env privados. Respeta los límites
reales del API y espera su ventana; no eleva cuotas ni falsifica IPs. La prueba
Admin completa separada es `bash deployment/tests/admin-panel-local.test.sh`.
Informe final, pruebas negativas y capturas en el documento dueño
[Admin/SAVINGS_UX_CLOSURE](../../algocredito-admin/docs/SAVINGS_UX_CLOSURE.md).

## Identidad declarada local y asistente —2026-11-01

`npm run test:build` backend:1133 PASS/0 FAIL,224 PG SKIP.
`npm run verify:full` frontend:1551/1551 y build producción PASS.
Regresiones: cambio de documento/persona declarado denegado sin depender del
vínculo comercial; legado inicial conservado; formulario declarado solo lectura;
cédula correctamente rotulada y causa del bloqueo visible dentro del asistente.
Sin SQL ni semántica económica modificada; no se repitió la batería financiera
certificada como si fuera nueva evidencia de esta corrección de identidad/UX.


### Compleción de identidad ausente182/183

`bash deployment/tests/operator-identity-completion-local.test.sh` levanta su propio
PG17, restaura181 y aplica182/183 mediante el migrador local oficial. Comprueba
SQL repetido, recibo inmutable, privilegios, RLS, concurrencia, conservación de la
primera versión, sustitución denegada, vista pública y ausencia de autorización
automática de ahorro. No lee .env privados ni usa bases persistentes.

El analizador estático de idempotencia también reconoce un DO totalmente contenido
en BEGIN/COMMIT: guarda de la misma versión antes de cualquier DDL y ledger final
correspondiente. Sus negativos rechazan versión equivocada, guarda tardía, ausencia
de RETURN y escrituras fuera de la transacción. No se cambia SQL certificado para
satisfacer un patrón sintáctico. Las pruebas reales reejecutan ambos SQL completos.
La prueba de índice RLS desactiva Sort además de Seq/Bitmap solo dentro de una
transacción revertida: verifica la capacidad de idx_loans_tenant_created_080 y
conserva las aserciones del índice, filtro, orden y aislamiento.


### Autoridad de Superadmin ahorro184

Nuevas decisiones marcadas de actor único, solo para rol SUPERADMIN del puente;
contratos económicos y operaciones no cambian. PG completo1438/0/0 con P0/Financial
E2E. Upgrade oficial desde original183, historia real183 y baseline184, repetición
literal184/004 y gates negativos PASS. Rutas antiguas compuestas con la evidencia
archivada hacia183, no repetidas directamente en esta tarea. Pruebas Admin en el
checkout hermano:64/64; navegador2/2 y canal Unix11/11. Ver estado compartido.


## Controles responsive públicos —2026-11-05

`frontend/npm run verify:full`:1600/1600 ChromeHeadless; tipos app/spec, entitlements,
arquitectura632 TS y build producción PASS. Cuatro unidades nuevas de controles,
contraste4.5:1 claro/oscuro, palabras de acciones y foco de menú.
`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.visual-audit.config.ts` con el harness oficial
de onboarding, semillas ACCOUNTS_UI_E2E/ACCOUNTS_INTEGRATION_UI_E2E/CASH158_UI_E2E:
450 combinaciones por Chromium/Firefox/WebKit,45 vistas a320/375/768/1024/1440,
claro/oscuro; diálogos por tamaño, teclado, texto200%, confirmación de cambios.
`frontend/scripts/check-controls-browser.mjs`:60 combinaciones de estrés con CSS
anterior/actual, texto vertical RED anterior/GREEN actual, selección/checkbox/disabled,
acción visible tras scroll. `accounts-opening-ui-local.test.sh`:Chromium6/6,WebKit2/2.

PG186 desechable/runtime real con RLS, sin .env privados ni bases persistentes. No
se modificó Financial Core ni se repitieron P0/Financial E2E globales. Avisos Angular
existentes y CSS Suscripciones13.67kB/aviso12kB conservados; no se elevan presupuestos.
Pendientes de Windows, dispositivos/lectores y estados/fichas no ejercitados impiden
certificación integral; ver [informe](../frontend/docs/VISUAL_MODERNIZATION.md).
Logs/capturas e inventario en `artifacts/visual-modernization/`, ignorados por Git.

## Reintento manual191 —2026-11-13

`postgres-customer-accounts-autodebit.test.ts` caso191 y excepciones existentes:
concurrencia/replay, permisos, pago/revocación, auditoría fallida, horario,
transitorios55P03/40P01 inducidos, max10→11, RLS e inmutabilidad. Ejecutar mediante
`deployment/tests/postgres-complete.test.sh` (clúster propio). Upgrade y restore:
`deployment/tests/upgrade-190-191-autodebit-manual.test.sh`. Navegador:
`playwright.autodebit-manual.config.ts` con fixture canónico de onboarding y
ACCOUNTS_UI_E2E/ACCOUNTS_INTEGRATION_UI_E2E; esta tarea usó copia temporal del arnés
con `npx ng build --configuration development`, pues el propietario prohibió builds
productivos. No ejecutar el arnés original si sigue vigente esa prohibición.
UI unitarias `account-autodebit-exceptions.spec.ts`; verify y pruebas sin la fase
build de `verify:full`. [Evidencia y límites](../backend/docs/accounts/AUTODEBIT_MANUAL_RETRY_PROPOSAL.md).

## Evidencias bancarias192 —2026-11-13

`bank-documents.test.ts`, caso192 de `postgres-customer-accounts-bank-deposits.test.ts`,
`bank-evidence.component.spec.ts` y `e2e/accounts-report/bank-statement.e2e.ts`.
E2E: BANK_STATEMENT_E2E=1/ACCOUNTS_UI_E2E=1/ACCOUNTS_INTEGRATION_UI_E2E=1, configuración
playwright.bank-statement.config.ts, VISUAL_BROWSER=webkit para WebKit. Se usó copia
local del arnés con build de desarrollo por prohibición de build productivo. Upgrade:
`deployment/tests/upgrade-191-192-bank-documents.test.sh`.
[Resultados y omisiones](../backend/docs/accounts/BANK_OPERATION_DOCUMENTS.md).


## Recuperación de verificación de tarjetas —2026-11-14

Frontend completo1851/1851 y `npm run verify`PASS; backend focal122PASS/0SKIP.
PG Billing101PASS/0SKIP con rol restringido; Chromium9,Firefox9 y WebKit móvil44PASS.
Ejecución sin build productivo ni DB persistente:

```bash
BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1 BILLING_E2E_BROWSER=chromium bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1 BILLING_E2E_BROWSER=firefox bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1 bash deployment/tests/billing-local-e2e.test.sh
```

No sumar repeticiones del bloquePG como cobertura distinta. RED4 casos nuevos antes de
corregir; pruebas intermedias fallidas documentadas en logs. No se acredita eliminación
segura con contrato vigente usando simuladores; criterio A pendiente de garantía remota.
[Resultados, archivos, restricciones y omisiones](../backend/docs/integrations/payment-method-recovery-2026-11-14.md).


## Desvinculación programada: frontera contractual —2026-11-15

Pruebas nuevas focales: PG14PASS/0FAIL/0SKIP (13casos + contenedor), backend contrato4/4,
cliente directo ChromeHeadless10/10; tipos specs y sintaxis BashPASS. Sin build, producción,
DB persistente ni repetición de recuperación/3DS. Se reutiliza el arnés con
`BILLING_CARD_DELETION_GUARDS_ONLY=1 bash deployment/tests/billing-local-e2e.test.sh`.
No certifica DELETE remoto concurrente ni éxito en cancelación programada, que sigue NO-GO.
[Comandos, fixtures, resultados y omisiones](../backend/docs/integrations/payment-method-detachment-contract-2026-11-15.md).


Seguimiento contractual de desvinculación (15-11):
[OpenAPI propuesto](../backend/docs/integrations/algoback-card-detachment-v1.openapi.json) y
[aceptación27escenarios/39variantes](../backend/docs/integrations/algoback-card-detachment-v1.acceptance.feature).
**NOT RUN contra proveedor**: falta su código identificado y entorno desechable. Se validó
únicamente estructura JSON/refs/esquemas/ejemplos e inventario de escenarios. No contar esa
validación documental como PASS financiero ni sumar/repetir las suites aprobadas anteriores.


## Borrado tras cancelación programada —2026-11-16

Expectativas autorizadas actualizadas: emisión #12 y botón en `cancelada_pendiente` antes
del corte; guardas pendientes y errores #22 intactos. RED contra bloqueo anterior; GREEN
PG focal15/15, frontend módulo192/192, PG Billing101/101, Chromium10/10. Caso E2E nuevo
cancela renovación y elimina última tarjeta por el simulador, conservando corte y sin
cobros/altas. Reactivar durante la capacidad auditada está bloqueado. Sin build productivo
(`BILLING_E2E_DEVELOPMENT=1`), producción o base persistente. Logs:
`/tmp/algocredito-delete-cancelled-2026-11-16/`. No certifica locks o comportamiento remoto.


## Suscripción: pestañas e historial —2026-11-16

Frontend1863/1863, verify y backend sin emisiónPASS; focal194/194. PG de lectura4PASS
con5000filas, paginación externa incompleta y RLS; arnés `BILLING_HISTORY_ONLY=1` sin build.
PG Billing101PASS; Chromium actualizado11+legacy44 y WebKit escritorio11PASS. WebKit
móvil nativoFAIL en navegación lateral previa al módulo, no cuenta como PASS. E2E con
`BILLING_E2E_DEVELOPMENT=1`, sin producción ni base persistente. No prueba búsqueda global
externa: q/status/method solo espejo. [Evidencia y omisiones](../frontend/docs/SUBSCRIPTION_TABS_HISTORY_2026-11-16.md).

## Cuentas Enterprise y salida tras vencimiento — 2026-11-16

PG completo: 1672 PASS/0 FAIL/10 SKIP (P0/Financial E2E).
`POSTGRES_ACCOUNTS_EXTENDED=1 bash deployment/tests/postgres-complete.test.sh`: 36/36,
0 SKIP, incluyendo los diez escenarios condicionales del runner general. Runtime sin
privilegios nuevos; administrador solo en el cluster efímero para preparar historia/fechas.
Backend 1184 PASS/251 SKIP condicionados a PG; frontend verify y 1867/1867 PASS.
Nuevo E2E de licencia en Chromium/WebKit/Firefox: 3/3 con API y PostgreSQL reales.
El harness `onboarding-local-e2e.test.sh` acepta `LOCAL_UI_DEVELOPMENT=1` para compilar
en temporal sin construir release; comprueba index.html antes de iniciar el navegador.
[Comandos, regresiones resueltas y limitaciones](../backend/docs/accounts/ENTERPRISE_LICENSING_2026-11-16.md).
