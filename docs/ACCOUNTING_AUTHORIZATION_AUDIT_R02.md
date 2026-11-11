# R-02: autorización contable — 2026-11-06

Producto 1.5.1, esquema 186. Solo local, con PostgreSQL desechable y rol de ejecución sin BYPASSRLS. Sin migraciones,
Billing/AlgoBack ni Admin. Ninguna fórmula, asiento, saldo, regla de contabilización o cierre cambia.

**Conclusión:** Contabilidad sigue siendo institucional: la cartera comercial no la limita (probado). La protegen el permiso
contable, la sucursal autorizada y la empresa. Seis defectos corregidos, ninguno con cruce de empresas; solo C-06 afectaba a cierres y reaperturas.

## Matriz de permisos

140 rutas: 61 lecturas y 79 escrituras. El router decide antes que la validación, y la prueba las recorre todas.

| Capacidad | Permiso | Rutas |
| --- | --- | --- |
| Consultar libros, reportes, conciliación, configuración | `accounting.view` | 45 |
| Exportar y descargar asientos y estados | `accounting.export` | 4 |
| Preparar asientos, conciliaciones bancarias, gastos, soportes | `accounting.journal.create` | 6 |
| Asentar, pedir y decidir reversos; pagar gastos; conciliar | `accounting.journal.post` | 7 |
| Pagar nómina por banco | `payroll.approve` y `accounting.journal.post` | 1 |
| Consultar nómina por pagar | `payroll.view` | 1 |
| Cerrar en blando, deshacerlo y cerrar período (**exigen todas las sucursales**); cerrar conciliación bancaria; **registrar la conciliación contable** | `accounting.period.manage` | 5 |
| Reabrir período cerrado (**exige todas las sucursales**) | `accounting.period.reopen` | 1 |
| Cierre anual y su reverso | `accounting.year_close` | 3 |
| Preparar y aprobar adopción | `accounting.adoption.prepare`, `.approve` | 3 y 2 |
| Plan de cuentas, configuración, retención | `.accounts.manage`, `.settings.manage`, `.retention.manage` | 3, 3 y 1 |
| Mapeos, roles, bancos, presentación de estados | `accounting.mappings.manage` | 11 |
| Devengo, provisión, reproceso | `.accrual.run`, `.provision.manage`, `.unmapped.resolve` | 2, 2 y 1 |
| Solicitar y decidir castigos | `.charge_off.request`, `.approve` | 1 y 2 |
| Fiscal: consultar, configurar, emitir, anular | `fiscal.view`, `.manage`, `.documents.issue`, `.documents.void` | 11, 16, 4 y 2 |
| Fiscal: generar, **descargar** y presentar formatos | `fiscal.reports.export` | 3 |

Alcance adicional, además del permiso:

| Regla | Dónde | Evidencia |
| --- | --- | --- |
| La cartera asignada no limita | Todas | Usuario con `portfolio.assigned` ve asientos y préstamos ajenos |
| Sucursal limitada: solo lo suyo | Asientos, diario, mayor, balanza, eventos, estados, exportaciones | Ni identificadores, ni números, ni nombres de otra sucursal |
| Toda la empresa, exige todas las sucursales | Cierre anual, adopción, conciliación, retención, fiscal, mapeos de estados, **conciliación de cartera; cierre, cierre blando y reapertura de período** | 403 |
| Empresa | Todas | Identificadores y filtros de otra: 404 o sin filas; cuentas ajenas rechazadas |
| Nombre del cliente | `clients.view` | Sin él, `clientName` nulo |
| Metadata del rastro | `audit.view`, sin cartera asignada | Sin él: acción, fecha y usuario |

Segregación ya vigente, verificada: quien prepara un asiento manual no lo asienta (prueba HTTP nueva y `postgres-accounting-journal`),
reverso manual por otra persona (`postgres-accounting-manual-reversal-sod`), castigo (`postgres-loan-accounting`), adopción
(`postgres-accounting-year-close-adoption`). Tablas con empresa bajo FORCE RLS y sin función privilegiada ejecutable por PUBLIC:
comprobado por catálogo.

## Vulnerabilidades confirmadas y corregidas

| ID | Nivel | Hallazgo | Corrección |
| --- | --- | --- | --- |
| C-01 | P2 | `accounting.view` entregaba la metadata completa de la auditoría en el rastro del asiento: la latitud exacta de un cobro y claves técnicas, sin `audit.view`. | Metadata solo con `audit.view` y sin cartera asignada. La pantalla no la usaba. |
| C-02 | P2 | Usuario limitado a una sucursal leía la conciliación de cartera de toda la empresa, también por préstamo: la consulta abría el alcance sin comprobarlo. | 403 `ACCOUNTING_COMPANY_SCOPE_REQUIRED`, como sus rutas hermanas. |
| C-03 | P3 | El detalle del asiento daba el nombre del cliente sin `clients.view`. | `clientName` nulo. La pantalla no lo usaba. |
| C-04 | P3 | `fiscal.view` descargaba los archivos DGII, con documentos completos, sin `fiscal.reports.export`. | Exige el permiso; el botón solo aparece con él. |
| C-05 | P3 | `accounting.view` creaba corridas de conciliación: una escritura que además refresca el estado de salud. | Exige `accounting.period.manage`; el botón solo aparece con él. Consultar la última sigue con `accounting.view`. |

| C-06 | P2 | Con `accounting.period.manage`, un usuario limitado a una sucursal cerraba, reabría y deshacía el cierre blando del período de toda la empresa. Corregido con autorización del propietario. | Las cuatro acciones responden 403 `ACCOUNTING_COMPANY_SCOPE_REQUIRED`; los botones solo aparecen con acceso a todas. Quien lo tiene y ha seleccionado una sucursal sigue pudiendo. |

Evidencia RED, contra el código anterior:

```text
POST /accounting/reconciliation-dashboard/runs -> 201
GET /accounting/fiscal/exports/:exportId/content -> 404   (pasó el permiso, sin archivo sembrado)
/accounting/entries/<id> expone ZZMARCA                    (nombre del cliente)
/accounting/entries/<id>/audit expone 18.4861              (latitud del cobro)
/accounting/reports/portfolio-reconciliation/loans/<id>: 200 {"loanNumber":"R02-NORTH-..."}
resumen de cartera: 200
close: {"id":"...","status":"CLOSED",...}              (C-06: usuario de una sola sucursal)
soft-reopen: {"id":"...","status":"OPEN"}                 (C-06)
reopen: {"id":"...","status":"REOPENED"}                 (C-06)
```

GREEN: 12/12 en `backend/test/postgres-accounting-authorization.test.ts`. Sin defecto, y siguen protegidos: las 140 rutas dan 403 sin permiso o con
permisos comerciales; consultar no escribe por ninguna otra ruta; otra empresa no alcanza nada.

## Reproducción

```bash
SECURITY_TEST_FILES=test/postgres-accounting-authorization.test.ts bash deployment/tests/security-sweep-local.test.sh
bash deployment/tests/postgres-complete.test.sh
```

| Prueba | Resultado |
| --- | --- |
| PostgreSQL completo, con P0 y Financial E2E | 1514/1514, 0 omitidas |
| Backend | 1171 pasan, 0 fallos, 232 omitidas (raíces de PostgreSQL, ejecutadas aparte, y Dart) |
| Backend: build y arquitectura | PASS, 5/5 |
| Frontend: specs de Contabilidad | 62/62 |
| Frontend `verify:full` | 1633/1633, tipos, arquitectura y build |

Una corrida intermedia de `verify:full` dio 1626/1627 por `employee-form-dialog`, en un trabajo paralelo sobre borradores que estaba en curso.
No se tocó y pasó sin cambios de esta tarea. Tras esa corrida solo cambió la guarda de `submitClosePeriod`, comprobada con tipos.

Un primer PostgreSQL completo dio 2 fallos: la prueba nueva omitía `Idempotency-Key` y recibía 400 en lugar de 403. Solo se corrigió la
prueba, y esa misma omisión debilitaba el caso de cuentas de otra empresa, que ahora exige un rechazo que no sea de validación.
**NOT RUN:** navegador para los botones ocultos (el de cierre, con una spec del facade; los otros dos, solo con tipos) y `role-separation-local`.

## Riesgos residuales

| ID | Nivel | Riesgo | Estado |
| --- | --- | --- | --- |
| C-12 | P3 | Un usuario limitado veía quién cerró o reabrió y el motivo. | **Corregido** (ver [C-12](#c-12-información-de-cierres-contables-2026-11-06)) |
| C-07 | P3 | Una misma persona con ambos permisos puede crear y pagar un gasto, o abrir y cerrar una conciliación bancaria. Reabrir un período y revertir un cierre anual lo hace una persona, con motivo y auditoría. | Analizado en [SOD_C07_AUDIT](SOD_C07_AUDIT.md): una vía de pago sin permiso corregida (F1), una de Caja pendiente de autorización (F2); el resto sigue como decisión de negocio |
| C-08 | P3 | `fiscal.view` sigue viendo documentos en la vista previa: hacen falta para revisar 606/607. | Aceptado |
| C-09 | P3 | Las descripciones de asientos son texto libre: un usuario puede escribir datos personales. `clientId`, `loanId` y número de préstamo siguen visibles, sin datos personales propios. | Aceptado |
| C-10 | P3 | La pantalla de conciliación de cartera muestra un error genérico a un usuario limitado a una sucursal. | Pendiente menor de presentación |

Un rol personalizado con solo `accounting.view` pierde el botón de conciliación, y uno con solo `fiscal.view` la descarga: conviene revisar
esos roles antes de desplegar.
Un usuario de una sola sucursal deja de poder cerrar o reabrir períodos: revisa quién lo hace hoy.

## C-11: información contable entre sucursales —2026-11-06

**Corregido; GO técnico local, no productivo.** Sin cambios de cálculos, asientos, saldos, períodos, migraciones ni versión.

### Causa raíz y datos expuestos

`withAccountingControl` y `getAccountingHealth` abren a propósito el alcance a toda la empresa, porque el cierre lo necesita, y lo hacían
sin comprobar antes si el usuario tiene ese alcance. La conciliación de caja parte de la tabla de sucursales, que RLS no filtra.
Una prueba de no interferencia (61 rutas GET de los cuatro routers) halló dos rutas que el hallazgo original no listaba.

| Ruta | Exponía a un usuario limitado |
| --- | --- |
| `GET /accounting/periods/:id/preflight` | Bloqueadores de toda la empresa con muestra de identificadores; nombres de sucursal con saldos en el aviso de descuadre |
| `GET /accounting/periods/:id/transitions` | Motivos, actores y el preflight guardado en cada transición (**nueva**) |
| `GET /accounting/health` | Número y fecha del último asiento, conteos pendientes, último resultado de conciliación |
| `GET /accounting/reports/cash-reconciliation` | Id y nombre de todas las sucursales; efectivo en tránsito de la empresa (**nueva**) |

### Corrección

Las tres primeras son de toda la empresa y un resultado parcial parecería una validación global: exigen `canViewAll` y responden 403
`ACCOUNTING_COMPANY_SCOPE_REQUIRED`. La conciliación de caja sí tiene vista por sucursal: sin filtro usa la seleccionada y omite lo que solo
existe para toda la empresa. La pantalla «Cierre» explica el alcance y no pide nada hasta conocerlo.

| Actor | `preflight`, `transitions`, `health` | Conciliación de caja | Cerrar, cierre blando, deshacerlo, reabrir |
| --- | --- | --- | --- |
| Sin permiso contable | 403 | 403 | 403 |
| Una sucursal, `accounting.view` | 403 | Su sucursal | 403 |
| Varias sucursales, no todas | 403 | La seleccionada, o una suya con filtro; otra da 403 | 403 |
| Una sucursal, con permisos de períodos | 403 | Su sucursal | 403 |
| Todas las sucursales, `accounting.view` | 200, también con una seleccionada | Todas, con efectivo en tránsito | 403 sin el permiso |
| Todas las sucursales, con permisos de períodos | 200 | Todas | Permitido |
| Otra empresa | 404 el preflight; la historia y salud son las suyas | Solo la suya | 404 |

Filtros y parámetros manipulados (`?branchId=`, `?mode=ALL&canViewAll=true`) no amplían nada: el alcance sale del contexto del servidor.

### Evidencia

Pruebas en `backend/test/postgres-accounting-authorization.test.ts`, con rol sin BYPASSRLS. La de no interferencia guarda la respuesta de
cada ruta GET, opera en una sucursal ajena (préstamo, cobro, asiento y borrador) y exige la misma respuesta.

```text
RED  limitedOne /accounting/health cambió: «Asiento 5 el <ts>» -> «Asiento 7 el <ts>»
RED  limitedOne /accounting/periods/:id/preflight: 200
RED  limitedOne /accounting/periods/:id/transitions expone «Transición C-11»
RED  limitedOne caja: sucursales [propia, norte, sur]
RED  pantalla con acceso limitado: pedía health y latest; 2 pruebas más al abrir por URL
GREEN 61 rutas GET, 0 sin cubrir, 97 respuestas 200 comparadas, ninguna cambió
```

| Prueba | Resultado |
| --- | --- |
| Focal con `security-sweep-local`, rol sin BYPASSRLS | 14/14 |
| PostgreSQL completo, con P0 y Financial E2E | **1516/1516, 0 omitidas** |
| Backend | 1171 pasan, 0 fallos, 232 omitidas (raíces PG, ejecutadas aparte, y Dart); build y arquitectura 5/5 |
| Frontend `verify:full` | **1661/1661**, tipos, arquitectura y build |
| Navegador real, Chromium y WebKit (`playwright.accounting-scope.config.ts`) | 2/2 cada uno |

El navegador usa un usuario con rol personalizado y una sucursal asignada: no se ofrecen las cuatro acciones, no hay peticiones a esas rutas y la pantalla
explica el alcance. Con acceso a todas se ofrece «Cerrar» y la salud responde 200.

**Limitaciones:** en la prueba no se provocó un bloqueador con muestra de identificadores: esa exposición sale de leer `accounting_period_blockers_124`, y el RED
demuestra el 200 con datos de empresa. El efectivo en tránsito y los saldos de caja de otra sucursal se comprueban por alcance, sin un traspaso real sembrado, porque
la empresa de prueba tiene Caja apagada. El plan de esa empresa bloquea escrituras contables: en navegador «Cerrar» se ve deshabilitado, y ejecutar el preflight y el
cierre lo cubre la prueba de API. La no interferencia solo cubre las rutas de los cuatro routers contables y los hechos sembrados.

### Riesgos residuales

- **C-12**, corregido después: ver la sección siguiente.
- **Un usuario limitado deja de ver** `health`, `preflight` y `transitions`. Quien los use hoy necesita `branches.view-all`.
- **Defecto ajeno hallado y corregido:** un rol sin `dashboard.view` colgaba la pestaña por un bucle de redirección en `/inicio`. Ver `core/landing-route.ts`.

## C-12: información de cierres contables —2026-11-06

**Corregido; GO técnico local, no productivo.** Sin cambios de cierres, reaperturas, conciliación, asientos, saldos, datos guardados, migraciones ni versión.

### Causa raíz y datos expuestos

C-11 protegió las rutas de toda la empresa con 403, pero `GET /accounting/periods` debe seguir respondiendo porque el estado hace falta para asentar, y entregaba la fila entera. Un barrido
de todas las rutas GET con motivos y actor marcados halló dos vías que el hallazgo no listaba.

| Vía | Exponía a un usuario limitado | Corrección |
| --- | --- | --- |
| `GET /accounting/periods` | Nombre e id de quien cerró y cerró en blando, motivos, fechas de cierre, veces reabierto | Lista cerrada: id, fechas del período, ejercicio y estado |
| `GET /audit-logs`, `GET /users/:userId/audit-logs` (con `audit.view`) (**nueva**) | Actor, correo y motivo de cierres, cierres blandos, reaperturas, cierre anual y su reverso | Esos eventos no se devuelven ni cuentan; tampoco en resumen, opciones ni lista de actores |
| Libros con el cierre anual (**nueva**): `/accounting/entries`, `/entries/:id`, `/journal`, `/events`, mayor, estados `JOURNAL` y `GENERAL_LEDGER`, sus líneas y exportaciones (Excel/PDF, lote CSV) | Autor del asiento y el motivo del reverso, que queda en la descripción: «Reverso de Cierre del ejercicio 2025: motivo» | El asiento sigue con sus importes; autor nulo y descripción sin el motivo |

La bitácora comparte la regla de sección con las demás lecturas. Las filas se recortan al responder (`accounting/closing-privacy.ts`) y el SQL de la bitácora se añade según el alcance del servidor; ningún parámetro lo cambia.

### Matriz

| Actor | Lista de períodos | Asientos del cierre anual | Cierres en la bitácora | `transitions`, `year-end` |
| --- | --- | --- | --- | --- |
| Sin permiso contable | 403 | 403 | 403 sin `audit.view` | 403 |
| Una sucursal, `accounting.view` | Período y estado | Sin autor ni motivo | No, aunque tenga `audit.view` | 403 |
| Varias sucursales, no todas | Período y estado | Sin autor ni motivo | No, aunque tenga `audit.view` | 403 |
| Una sucursal, con permisos de períodos | Período y estado | Sin autor ni motivo | No | 403; tampoco cierra |
| Todas, `accounting.view`, también con una seleccionada | Completa | Completos | Con `audit.view` | 200 |
| Otra empresa | Solo los suyos | Solo los suyos | Solo los suyos | Solo los suyos |

`?branchId=`, `?mode=ALL&canViewAll=true` y `?details=true` no amplían nada. Se usa la regla de C-11 para `transitions`, `accounting.view` más acceso a todas: no hay permiso nuevo.

### Evidencia

`backend/test/postgres-accounting-closing-privacy.test.ts`, rol sin BYPASSRLS, con cierres, reapertura, cierre anual y su reverso reales por un usuario dedicado.

```text
RED  limitedOne expone ZZMOTIVOMES cierre de marzo                     (lista)
RED  limitedOne /audit-logs?limit=100 con eventos de cierre            (bitácora)
RED  entry.createdBy = actor; reverso con motivo                       (libros)
RED  el Excel expone ZZMOTIVOREVERSOANUAL                              (exportación)
RED  6 fallos de 10 con los filtros desactivados; pasaban los que comprueban lo que no debe cambiar
GREEN 10/10; 68 rutas GET, 937 respuestas 200 con los cuatro perfiles limitados, 0 sin cubrir
```

| Prueba | Resultado |
| --- | --- |
| Focal con `security-sweep-local`, rol sin BYPASSRLS (C-12 y R-02/C-11) | 24/24 |
| PostgreSQL completo, con P0 y Financial E2E | **1540/1540, 0 omitidas** |
| Backend | 1171 pasan, 0 fallos, 235 omitidas (raíces PG, ejecutadas aparte, y Dart); build y arquitectura 5/5 |
| Frontend `verify:full` | **1676/1676**, tipos, arquitectura y build |
| Navegador real, Chromium y WebKit (`playwright.accounting-scope.config.ts`) | 3/3 cada uno |

Sigue pudiendo asentar en un período abierto, y un período cerrado rechaza sin decir quién ni por qué. Lo guardado no cambia: motivos, transiciones, reversos y auditoría se comprueban en la base.

**Limitaciones:** el barrido cubre los cinco routers de Contabilidad, Reportes financieros, Fiscal y Bitácora; otros módulos se revisaron leyendo el código. El Excel y el CSV se inspeccionan; el PDF sale de las mismas filas y no se abrió. En navegador la tabla limitada se comprueba con un período abierto: las columnas ausentes, sí; los datos de un período cerrado, por API.

### Riesgos residuales

- **Un auditor de sucursal deja de ver los cierres en la bitácora.** Quien los revise necesita `branches.view-all`.
- **Lo que un usuario limitado aún deduce:** que un período está cerrado, y cuándo se asentó un cierre anual, por la fecha de su asiento. Hace falta para trabajar con sus saldos.
- **`accounting.view` con acceso a todas ve actores y motivos**, igual que `transitions`. Exigir algo más es decisión de negocio.

### Filtros de la bitácora

**Corregido después.** Al filtrar, la bitácora respondía 400 con 74 de las 107 entidades que el sistema registra, las que llevan guion como `accounting-period`, y con las acciones `FISCAL_IR2_*`, que llevan dígitos. La pantalla las ofrecía igual.
La validación ahora admite guion en entidades y dígitos en ambos; sigue rechazando comillas, espacios, mayúsculas cruzadas y `%`. El valor siempre viajó como parámetro SQL. Una prueba recorre las llamadas a `audit()` del código y exige que cada acción y entidad con nombre literal pase el filtro.
Filtrar por `accounting-period` sin acceso a todas devuelve 0 eventos: C-12 no cambia.

```text
RED  user-audit: 5 pasan, 1 falla; rechazadas FISCAL_IR2_* y entidades con guion
RED  /audit-logs?entityType=accounting-period: 400
GREEN user-audit 6/6
```

### Cierre técnico de C-12 y de los filtros —2026-11-06

**GO técnico local; no autoriza producción.**

**Limpieza de las pruebas.** Vaciar una empresa suelta las guardas de los libros y exige ser dueño de las tablas. Las suites corrían con el rol real y el teardown también: `42501`. Dos suites nuevas lo ocultaban capturando ese error, y dejaban las empresas en la base.
`helpers/owner-cleanup.ts` limpia con el dueño, que el arnés da en `SECURITY_SWEEP_OWNER_URL` solo para esto, comprueba que la empresa se borró y antes confirma que el rol de las pruebas no es superusuario, no tiene BYPASSRLS ni es dueño de ninguna tabla. Ya nadie captura el error. Sin cambios de RLS, privilegios ni producto.
Al corregirlo apareció otra causa: los teardowns de varios archivos a la vez se interbloqueaban (`40P01`) por sus `ALTER TABLE`. El arnés corre ahora en serie, como `run-postgres-tests.mjs`.

```text
RED  37 de 39: dos raíces con 42501 en el teardown
RED  37 de 39: dos raíces con 40P01, ya limpiando como dueño
GREEN 39 de 39, 0 omitidas, con rol sin BYPASSRLS
```

**Navegador.** `e2e/accounting-scope/audit-filters.e2e.ts`, con sesión real, Chromium y WebKit:

| Actor | Filtro | Resultado |
| --- | --- | --- |
| Todas las sucursales | `accounting-period` en el formulario | 200, solo esos eventos, con su motivo, y filas en pantalla |
| Todas las sucursales | `FISCAL_IR2_LINE_CREATED` | 200, solo esa acción, y filas en pantalla |
| Todas las sucursales | Eventos de otra empresa | No llega ninguna marca: motivo, línea ni actores |
| Una sucursal, `audit.view` | `accounting-period` y `ACCOUNTING_PERIOD_CLOSED` | No se ofrecen; forzados en el formulario, 200 y 0 eventos |
| Una sucursal, `audit.view` | `FISCAL_IR2_LINE_CREATED` | 200 y su evento: el filtro sirve para lo que sí puede ver |
| Una sucursal, `audit.view` | Todas las respuestas de la bitácora | Ni el motivo del cierre, ni quien solo cerró, ni datos de otra empresa |

Alterar la URL de una petición firmada da 401 (DPoP): por eso el filtro se fuerza desde el formulario.

**Sin efecto financiero.** La prueba de C-12 toma una huella antes y después de las lecturas: períodos, transiciones, cierres anuales, hechos, asientos, líneas, préstamos, cuotas, cobros, reparto, roles y membresías, más los eventos de cierre, y exige que tengan filas. No cambia ninguna. Caja y sus movimientos también entran, pero esta empresa de prueba tiene el módulo apagado y están vacíos. Para comprobar que la huella detecta cambios se alteró un rol en una copia temporal de la prueba: falla, como debe. El mayor por sucursal da las mismas cifras a un usuario limitado y a uno institucional. Los cambios de estas tareas solo recortan respuestas de lectura y validan dos parámetros; `database/` y la versión 1.5.1 no cambian. Las restricciones de autorización siguen en R-02 y C-11, dentro de las 39.

| Prueba | Resultado |
| --- | --- |
| 39 afectadas, rol sin BYPASSRLS | **39/39, 0 omitidas** |
| PostgreSQL completo, con P0-1 a P0-4 y Financial E2E | **1540/1540, 0 omitidas** |
| Barrido de seguridad por defecto, ya en serie | 19/19 |
| Backend | 1172 pasan, 0 fallos, 235 omitidas (raíces PG, ejecutadas aparte, y Dart); build y arquitectura 5/5 |
| Frontend `verify:full` | 1676/1676, tipos, arquitectura y build |
| Navegador, Chromium y WebKit | 5/5 cada uno |

Registros en `artifacts/c12/`, sin versionar. Los eventos del navegador se siembran porque el plan de esa empresa de prueba bloquea escrituras contables; los cierres reales están en la prueba de API.

**Riesgos residuales:** son los de arriba, más estos. La huella cubre las filas de esas tablas durante las lecturas, no todo el esquema; Caja queda cubierta por P0-2 y Financial E2E, no por ella. El navegador prueba un perfil limitado de una sucursal; varias sucursales están por API. Dispositivos físicos, Safari, Edge y Chrome instalados y Windows: NOT RUN.

