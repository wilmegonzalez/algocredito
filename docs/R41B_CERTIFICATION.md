# R4.1-B · Dictamen de integración y certificación

**2 de diciembre de 2026, Santo Domingo · NO GO para actualizar la base persistente.**
El consolidado conserva los candidatos 218–227. El último esquema candidato
es 227. El esquema operativo persistente continúa en 217 y el último par
certificado sigue siendo Admin004/principal 217. La recertificación del
Financial Core se conserva en su estado anterior. El baseline 227 aún debe
construirse y restaurarse a partir del historial.

## Remediación del 2 de diciembre de 2026

| Hallazgo | Diagnóstico y estado |
| --- | --- |
| PostgreSQL | La llamada `shmget` falla para 56 bytes antes de ejecutar SQL. `/tmp` tenía 296 GiB disponibles. Las lecturas de IPC y de límites SysV fueron rechazadas por permisos. El disco queda descartado. Hace falta una lectura autorizada para distinguir un límite SysV agotado de una restricción del entorno. |
| Socket Unix y Docker | La sesión devuelve `EPERM` en un socket de prueba y deniega el acceso al socket de Docker Desktop. El permiso puntual para ejecutar `docker info` fue rechazado por la política de aprobaciones. El TCP local sí pasó. La operación de transporte de evidencias sigue obligatoria. |
| Chromium | El informe del sistema registra `EXC_BREAKPOINT` y `SIGTRAP` dentro del ejecutable, sin diagnóstico específico de su dependencia o permiso. Iniciar en una VM autorizada con las dependencias de Playwright de la versión del proyecto. |
| WebKit | El informe del sistema registra `SIGABRT` en el registro ante el entorno gráfico de macOS, durante `NSApplication init`. El registro del sandbox es inaccesible desde esta sesión. Requiere un sondeo en la VM para confirmar que se elimina el bloqueo. |
| 282 omisiones | La clasificación individual anterior sigue vigente. Hay 270 controles de la compuerta PostgreSQL, 11 regresiones sintéticas de Billing para la suite completa y 1 prueba del cliente móvil fuera de esta certificación Web/Admin. No se repitió la suite con infraestructura incompatible. [Inventario](R41B_BACKEND_SKIPS.md). |
| Corte histórico de reportes | Se reprodujo que una fecha final de noviembre sin fecha inicial usaba el 1 de diciembre en el visor y las exportaciones. Ahora los lectores, exportaciones y programación resuelven el período con el mismo contrato. Si solo se indica el final, el inicio es el primer día de ese mes. Los rangos efectivos invertidos reciben 400. |
| Programación | El catálogo general pasó de 34 a 49 lectores programables. Los 15 añadidos aplican filtro por sucursal y mantienen las comprobaciones de acceso del visor. Los lectores que requieren contexto institucional completo y los expedientes confidenciales conservan sus exclusiones. El ensayo de generación, distribución y revocación sobre PostgreSQL sigue pendiente. |
| Regresiones de esta revisión | 64 PASS, 0 FAIL, 0 SKIP en nueve archivos focalizados de reportes, formatos, programación, migraciones estáticas y referencias SQL. Tipos de backend, sintaxis del sondeo y `git diff --check` aprobados. |

Intervención imprescindible del operador. Adjuntar a la sesión un entorno
de ejecución Linux autorizado, aislado, con usuario sin privilegios y con
IPC SysV, sockets Unix, loopback y las dependencias de Chromium y WebKit
habilitados dentro de la VM. Poner a disposición el árbol consolidado,
el árbol candidato de Admin004 y el baseline limpio 217 con su manifiesto
y checksum. No se necesita cambiar las políticas del host ni usar su base.

Dentro de esa VM, `BASELINE_217_DIR` apunta a la carpeta del baseline limpio.
Este primer comando ejecuta las pruebas mínimas y continúa con el control
220 y la suite PostgreSQL 227 solo cuando todas las precondiciones aprueban.

```bash
bash deployment/tests/r41b-environment.test.sh &&
  POSTGRES_TEST_BASELINE_DIRECTORY="$BASELINE_217_DIR" R4_POSTGRES_TEST=1 R4_POSTGRES_TARGET=220 \
    bash deployment/tests/postgres-complete.test.sh &&
  POSTGRES_TEST_BASELINE_DIRECTORY="$BASELINE_217_DIR" R4_POSTGRES_TEST=1 R4_POSTGRES_TARGET=227 \
    bash deployment/tests/postgres-complete.test.sh
```

La generación del baseline, instalación, restauración, Admin004 y las
demás suites siguen la secuencia de ejecución documentada abajo. El
sondeo reutilizable se comprobó sintácticamente en esta revisión. El
dictamen permanece en NO GO y el registro de recertificación conserva su huella.

## Entorno y evidencia de esta revisión

| Comprobación | Resultado | Evidencia y alcance |
| --- | --- | --- |
| PostgreSQL desechable | Bloqueada | `initdb` falló durante el bootstrap en `shmget` con `ENOSPC` al solicitar 56 bytes. Falló antes de ejecutar SQL. El código de error por sí solo no confirma qué límite del host se alcanzó. |
| HTTP local y socket Unix | Resultado mixto | Loopback TCP y pruebas HTTP locales funcionaron. El socket Unix de prueba se rechazó con `EPERM`. El transporte Unix de evidencias queda pendiente. |
| Chromium y WebKit | Bloqueada | Ambos binarios de Playwright están presentes y cierran en el sondeo de arranque. WebKit terminó con código 134. No se iniciaron suites de navegador. |
| Entorno alternativo | Bloqueado | Se seleccionó una VM Linux local desechable con PostgreSQL, HTTP y ambos navegadores. Esta sesión no dispone de una VM accesible. Docker rechazó la conexión a su socket con `EPERM`. |
| Backend focal | 69 PASS, 0 FAIL, 1 SKIP | Política e integridad de migraciones, análisis de referencias SQL, lectores, formatos, programación, simulador, autorización y preparación 224. Se omitió el ensayo PostgreSQL 224. |
| Regresiones HTTP y contratos | 89 PASS, 0 FAIL, 0 SKIP | Incluye P0 HTTP de Contabilidad y Préstamos, RBAC de Cuentas, garantías, SMTP local y M2M. P0 HTTP cubre el rechazo en rutas reales con los fixtures de aplicación. P0 con PostgreSQL y Financial E2E quedan pendientes. Dos casos P0 figuran también en el recuento focal. |
| Backend completo | Evidencia anterior y compuerta pendiente | La corrida ampliada de R4.2-A.3 terminó con 1.285 PASS, 1 FAIL por `EPERM` en transporte Unix y 282 SKIP. [Omisiones individualizadas](R41B_BACKEND_SKIPS.md). |
| Frontend | Estática PASS | Tipos app/spec, contrato de entitlements, arquitectura y compilación de plantillas sin emitir. El compilador emitió ocho advertencias de plantillas. Suite Jasmine/Karma completa pendiente. |
| Tipos de backend y Admin | PASS | TypeScript sin emitir en ambos proyectos. |
| Historial y baseline de partida | Estática PASS | Un preflight, upgrade y verify por versión para 217–227. Coinciden 884 huellas históricas, las huellas de los candidatos 220–226 conservadas anteriormente y las huellas de 227 capturadas en esta revisión. El dump limpio 217 del checkout principal coincide con el SHA-256 `d235cdebd19acb4c579094094b2e4018ec768293320b73b5e9e394028ca0dc2d` y se pudo leer su índice con `pg_restore --list`. No se restauró. |
| Baseline 227, instalación y restauración | No ejecutadas | Falta generar desde el historial, ejecutar verify 135 y los verificadores aplicables, revisar la secuencia real 217→227, reaplicar mediante el migrador y ensayar instalación limpia y restore. |
| Admin004 | Estática PASS, par real pendiente | Preflight 5/5, contrato de rango 184–227 1/1 y tipos aprobados. Se amplió el arnés del par para restaurar 217, migrar a 227 y comprobar la denegación de comandos de liquidación y del simulador. Falta verificar los privilegios efectivos, Admin004 y el navegador contra PostgreSQL. |
| PostgreSQL focal/completo, P0 y Financial E2E | No ejecutados | El perfil 227 activa las pruebas de 224–227 y las de los candidatos previos. Falta evidencia real de concurrencia, idempotencia, atomicidad, Caja, retenciones, asientos, comprobantes, reversos y conciliación. |
| Los 64 resultados históricos | 63 cubiertos, 1 bloqueado | 62 títulos aprobados en la corrida HTTP, más el cierre correcto de `internal-platform-auth.test.ts` con sus cinco comprobaciones. Permanece bloqueado el caso 53 del transporte Unix. [Lista original](REPORTS_R4_INSTITUTIONAL_CATALOG.md#cotejo-de-los-64-resultados-de-r24-e1). |
| Reportes | Inventario revisado, certificación pendiente | 50 entradas, 38 con implementación en el alcance declarado y 12 parciales. Se declaran PDF, XLSX y CSV para las 50. En esta revisión no se cotejó ninguna de las 150 combinaciones con pantalla y base 227 poblada de extremo a extremo. [Catálogo de los 50](REPORTS_R4_INSTITUTIONAL_CATALOG.md#alcances-135). |
| Volumen y programación | No ejecutados | Falta medición con volumen sintético, comparación de pantalla y archivos, y distribución por destinatario y sucursales con revocación, expiración y aislamiento. Los 14 lectores candidatos conservan su alcance. ROS, RTE e investigaciones confidenciales quedan excluidos. |

## Nueve resultados del control 220

La ejecución histórica reportó 26 aprobaciones y 9 fallos. Estos incluyen
seis subpruebas y tres raíces que heredaron sus fallos. El consolidado trae
ajustes de fixtures y extracción registrados en R2.4-E. En esta revisión
se preparó el perfil 220 para volver a ejecutar los tres archivos completos.

| N.º | Resultado histórico | Impacto y verificación pendiente |
| --- | --- | --- |
| 1 | 2H · Lecturas por cartera. La exportación de estado devolvió 403 antes del 404 de cartera esperado. | Comprobar primero el permiso de exportación y luego la ocultación de registros ajenos con la credencial de prueba corregida. |
| 2 | 2H · Escrituras y bandejas. `PORTFOLIO_OFFICER_NOT_ELIGIBLE` durante la preparación. | Comprobar elegibilidad sintética independiente y repetir las negativas y el acceso a la cuenta de origen. |
| 3 | 2H · Raíz Cuentas, Préstamos, Caja y Contabilidad. | Repetir el recorrido con ambos subcasos y cotejar sus registros cruzados. |
| 4 | DIS-03 · El PDF no contenía la fila extraída que esperaba la aserción. | Verificar con el PDF generado: población, moneda, estado, monto y resumen canónico. |
| 5 | DIS-03 · Raíz de desembolsos. | Repetir la reconciliación de desembolsos externos, reversos, internos y monedas. |
| 6 | Evaluación · La primera instantánea devolvió 400 frente al 201 esperado. | Registrar sueldo sintético por el perfil 215 y repetir guardado, reintento, concurrencia e inmutabilidad. |
| 7 | Evaluación · Historial y anexos devolvieron 409 frente al 403 esperado. | Confirmar que se crean versiones suficientes y volver a verificar el alcance actual de cartera y sucursal. |
| 8 | Evaluación · El anexo devolvió 409 frente al 400 esperado. | Repetir con versiones disponibles y comprobar referencia, huella y reserva de metadatos. |
| 9 | Evaluación · Raíz del contrato de simulación y préstamos. | Repetir las tres subpruebas y verificar permisos y reglas de alcance bajo PostgreSQL. |

## Secuencia de ejecución pendiente

En la VM autorizada, ejecutar primero un arranque desechable, una conexión
por TCP y por socket Unix, un servicio HTTP local y una apertura de cada
navegador. Usar los árboles locales del consolidado principal y de Admin,
con dependencias instaladas para la VM y sin copiar `.env`, claves, dumps
operativos ni configuraciones de proveedores. Conservar la evidencia de
versiones, huellas, casos ejecutados y omisiones de cada proceso.

1. Desde el consolidado principal, usar el directorio del baseline limpio
   217 verificado como `BASELINE_217_DIR` y ejecutar el control 220 y el
   perfil 227. `SOD_PERF_ROWS` activa el ensayo adicional de volumen de SoD.
   El runner valida la secuencia y crea bases en un clúster propio.

   ```bash
   POSTGRES_TEST_BASELINE_DIRECTORY="$BASELINE_217_DIR" \
     R4_POSTGRES_TEST=1 R4_POSTGRES_TARGET=220 bash deployment/tests/postgres-complete.test.sh
   POSTGRES_TEST_BASELINE_DIRECTORY="$BASELINE_217_DIR" \
     R4_POSTGRES_TEST=1 R4_POSTGRES_TARGET=227 bash deployment/tests/postgres-complete.test.sh
   ```

2. Crear el baseline 227 fuera de `database/` en un directorio nuevo de
   evidencias. El generador reproduce el historial y verifica 135 antes
   de compactar el ledger. El resultado restaurado debe conservar solo la
   entrada compacta `baseline_v227`. La ejecución de verificadores de
   migraciones que exigen filas individuales se acredita con el replay.
   Validar también la ruta oficial de instalación y restauración, reinicio
   con el rol runtime y reaplicación idempotente del migrador en la VM.

   ```bash
   BASELINE_TARGET_VERSION=227 \
     CLEAN_INSTALL_BACKUP_PATH="$R41B_OUTPUT/algocredito_baseline_v227.backup" \
     CLEAN_INSTALL_ARCHIVE_DIR="$R41B_OUTPUT/archive" \
     bash deployment/scripts/build-baseline-from-history.sh
   ```

3. Desde el árbol de Admin, ejecutar la separación efectiva y su E2E de
   desarrollo en los dos navegadores con el mismo principal de prueba.

   ```bash
   ALGOCREDITO_SOURCE_ROOT="$R41B_PRINCIPAL_ROOT" \
     ADMIN_TEST_BASELINE_DIRECTORY="$BASELINE_217_DIR" \
     ADMIN_TEST_PRINCIPAL_TARGET=227 ADMIN_UI_E2E=1 \
     bash deployment/tests/admin-database-separation-local.test.sh
   ```

4. Completar backend y frontend completos en la VM. Ejecutar `npm run
   test:build` del backend y `npm test -- --watch=false --browsers=ChromeHeadless`
   del frontend. Usar los arneses desechables de navegador con
   `LOCAL_UI_DEVELOPMENT=1`, el baseline candidato restaurado y las
   configuraciones de cada área para Chromium y WebKit. Verificar qué
   specs están incluidos por configuración y enumerar las omisiones.
   Registrar el transporte Unix y cotejar P0/Financial E2E dentro del runner
   PostgreSQL, además de las pruebas HTTP aprobadas en esta revisión.

5. Reconciliar los 50 reportes y sus tres exportaciones con fuentes originales
   pobladas. Para cada alcance comprobar registros, importes por moneda,
   fecha y sucursal, totales, redondeos, accesos a detalle y negaciones de
   roles/tenant. El reporte 40 exige ambas vistas y el 50 sus controles de
   auditoría y SoD. Los reportes 46–48 se comprueban en sus canales autorizados
   y con negativas de descubrimiento y programación. Medir paginación,
   tiempos de generación y reintentos con volumen sintético documentado.

6. Completar los casos de liquidación: carrera de capitalización, efectivo
   y transferencia sobre el mismo devengo; reintentos concurrentes; efectivo
   insuficiente; retención y cuadre bruto/neto; rollback y reverso; respuesta
   bancaria incierta, tardía, repetida, inválida o fuera de secuencia;
   confirmación autenticada y conciliación con 221. Cotejar los auxiliares
   27 y 42 contra el mayor con cada modalidad. Conservar prueba negativa de
   que el simulador nunca puede cursar fondos reales.

La disponibilidad de clientes o proveedores reales no condiciona las
pruebas con parámetros y datos sintéticos. Las series sin observaciones, los
vínculos no trazables y las clasificaciones que requieren aprobación
conservan el límite de cada reporte. Solo después de aprobar todas las
compuertas obligatorias procede registrar la recertificación y evaluar un
GO para actualización. La actualización de la base persistente es una
operación posterior y separada.
