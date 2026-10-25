# Cuentas — endurecimiento operativo 3C

Corte local del 23 de octubre de 2026. Estado vigente y versiones en
[PROJECT_STATE](../../../docs/PROJECT_STATE.md). Autorización: seguridad, operación,
resiliencia y observabilidad; sin cambiar reglas financieras, migraciones,
Billing/AlgoBack, precios ni bases persistentes. El objetivo comunicado por el
propietario es **100 solicitudes simultáneas por empresa × 500 empresas = 50,000**.
«Latencia mínima posible» no define todavía un SLO numérico de aceptación.

## Implementado y probado

### Separación de identidades

`deployment/scripts/lib/runtime-privileges.sql` conserva la reconciliación canónica
de grants/revokes y añade rechazo **antes de cambiar ACL** cuando el runtime:

- tiene SUPERUSER, BYPASSRLS, CREATEDB o CREATEROLE;
- pertenece a un rol con esos atributos, incluso mediante NOINHERIT/SET ROLE;
- es propietario o miembro del propietario de la base, esquema public, relaciones,
  tipos o funciones de aplicación.

No transfiere propietarios ni modifica roles. El defecto reproducido era que el
script anterior aceptaba un runtime BYPASSRLS sin ownership. RED real con la
versión de HEAD: `FAIL: accepted BYPASSRLS runtime`. GREEN real con el script nuevo:
rechaza BYPASSRLS, membresía elevada y ownership de una tabla ajena a Contabilidad.
El runtime válido no puede asumir el rol dueño ni crear objetos en public.

Se restauró el baseline en PostgreSQL efímero con propietario `ops_fixture` y
runtime `ops_accounts_runtime`, ambos sin superusuario/BYPASSRLS. Se verificaron
RLS y FORCE RLS de tablas customer_account*, y las 15 funciones SECURITY DEFINER
con `search_path=pg_catalog, public, pg_temp` y privilegio EXECUTE inventariado.
La ruta oficial 172→173 también verifica runtime no dueño, origen ficticio
rechazado, historia y comprobantes protegidos y worker inicializable.

**Límites:** este inventario no equivale a un análisis adversarial exhaustivo de
cada cuerpo de función. Los grants generales y revokes específicos siguen siendo
el contrato existente; no se sustituyeron por una allowlist exhaustiva revisada
objeto por objeto. RLS usa contexto de tenant fijado por el backend: separar roles
no protege contra toda acción posible de quien robe la credencial técnica y pueda
fijar ese contexto. No exponer esa credencial a usuarios ni al navegador.

Lectura local confirmada: runtime `algocredito`, sin super/BYPASSRLS/CREATEDB/
CREATEROLE, pero propietario de **1374 objetos pg_class** (incluye índices, no son
1374 tablas). Este riesgo de desarrollo permanece **sin aplicar cambios**.

Arquitectura propuesta: propietario/migrador separado del runtime; runtime sin
membresía del dueño ni DDL; importador regulatorio con la conexión/función acotada
ya existentes; respaldo con identidad de solo lectura y BYPASSRLS para leer todos
los tenants, nunca para negocio. Los roles globales requeridos deben prepararse en
el destino de restauración: pg_dump de una base no los incorpora.

### Workers y observabilidad

Se reutilizan `startWorkerLoop`, el contexto del worker y GET
`/api/operations/metrics` (`audit.view`, autenticación vigente). La salud añade:
`lastSuccessfulRunAt`, `lastDurationMs`, `issues`, `lastIssueAt`, `lastIssueCode`.
`lastFailure` conserva un código acotado (SQLSTATE o código de conexión permitido),
no mensajes SQL que puedan contener filas, contraseñas o datos personales.

Los errores técnicos atendidos por empresa en Cuentas/intereses/débitos y el
monitor de alertas se reportan mediante AsyncLocalStorage. La pasada continúa con
las otras empresas según el contrato anterior, pero no actualiza su último éxito
si reportó incidencias. No se modificaron transacciones, bloqueos, reintentos,
calendarios ni estados financieros. Un bloqueo de negocio o schema omitido sigue
consultándose en el resultado específico del runner; «éxito de pasada» no equivale
a «todos los cobros/intereses ejecutados». Las métricas están en memoria y se
reinician al reiniciar el proceso; no son auditoría financiera durable.

RED: import ausente del nuevo reportador. GREEN: 9 pruebas del ciclo, incluidas
privacidad, recuperación tras fallo y dos bucles paralelos sin mezclar incidencias.
La expectativa de timeout en postgres-worker-stability se actualizó del texto
privado a SQLSTATE 57014; conserva fallo, pool liberado y ausencia de rechazos.

Revisión de controles existentes:

- El servidor confirma migraciones y seguridad antes de iniciar workers.
- Intereses y débitos confirman además ledger y estructura antes de escribir,
  incluso antes de crear el ejecutor. La prueba 172→173 confirma pausa sin
  escrituras y reanudación en el mismo proceso tras el upgrade.
- Actores técnicos inactivos, contraseña no utilizable, membresía inactiva y rol
  sin permisos humanos; no convierten una sesión OWNER en ejecutor.
- Autodébito reclama con SKIP LOCKED y conserva idempotencia/mandato/intención;
  intereses usan sus períodos únicos y barreras existentes. No se cambiaron.
- El monitor de alertas es otro bucle **del mismo proceso**: detecta atraso de
  débitos, pero no puede avisar de su propia caída completa.
- Licencia canónica y autorización regulatoria se revalidan por operación;
  tratamiento fiscal y condiciones aprobadas de intereses permanecen obligatorios.

`deployment/tools/accounts-readiness-probe.py` es una sonda independiente de solo
lectura, stdlib, timeout, sin redirecciones ni secretos en URL/salida. Confirma
HTTP200/readiness/schema; se probaron API disponible, schema erróneo, proceso
caído y destino inseguro. No incorpora un bypass de autenticación para métricas.

### Rendimiento medido

Microbenchmark de **bloqueo MOV**, no de depósitos/pagos reales: 80 transacciones,
8 conexiones, sección crítica sintética de 2 ms, rollback. En la corrida local
junto con la carga ampliada:

| Distribución | ops/s | p50 ms | p95 ms | p99 ms | adquisición p95 ms | cola pool p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Una empresa | 399.55 | 102.91 | 189.20 | 198.89 | 17.07 | 170.08 |
| 16 empresas | 2757.65 | 15.62 | 27.35 | 28.11 | 0.19 | 24.81 |

En ambas: 0 errores/0 deadlocks, máximo 8 conexiones. La adquisición incluye
viaje al servidor y no es tiempo puro de espera PostgreSQL. Latencia incluye
espera de conexión. Otra corrida con suites concurrentes midió 141/1029 ops/s:
la variación impide extrapolar capacidad productiva desde este equipo.

Ráfaga sintética de 50,000 peticiones (500×100), pool máximo20, espera de conexión
2 s: **876 completadas, 49,124 fallidas al adquirir conexión**; p50 2819.76 ms,
p95 3146.79 ms, p99 3154.85 ms del conjunto (incluye fallos); máximo20 conexiones.
El emisor encola cien solicitudes seguidas por empresa, no modela una distribución
HTTP real ni garantiza equidad. El PASS del harness solo significa que contabilizó
todos los resultados: **el objetivo de capacidad FALLÓ**. No hubo operaciones
monetarias, 50,000 conexiones ni prueba HTTP de extremo a extremo.

No se eliminaron barreras MOV ni límites para mejorar cifras. Falta medir mezcla
real de depósitos/retiros/transferencias/pagos/débitos/intereses con datos, recursos
objetivo, ráfagas y carga sostenida, por varias instancias y con cuotas de admisión.
Las regresiones funcionales de concurrencia no sustituyen ese ensayo de capacidad.

### Respaldo y recuperación

PASS real de backup.sh + restore.sh --test en clúster efímero: huella SHA-256,
schema173/270 tablas, datos sintéticos, constraints, RLS/policies, secuencias,
ownership/grants y conexión runtime; base de prueba eliminada al terminar.
La ruta oficial 166→167 restaura y comprueba contratos del subledger; 172→173
verifica compatibilidad y reinicialización del worker. Las suites de intereses y
débitos prueban caída/reinicio/idempotencia/rollback con servicios reales.

**No ejecutado:** restaurar un respaldo con una cartera de Cuentas monetaria
representativa completa y luego reanudar todos los workers/conciliar después de
esa restauración. Las pruebas anteriores separadas no certifican ese escenario
combinado ni recuperación productiva. Ninguna restauración persistente ejecutada.

## Propuesto pero no aplicado

1. Programar la sonda desde un proceso/supervisor independiente del API (ejemplo:
   cada60 s, alarma tras3 fallos; umbrales propuestos, no SLA aprobado). Mantener
   otra vigilancia fuera del host para detectar caída completa del servidor.
   Instalar y ensayar el timer/supervisor corresponde al despliegue autorizado.
2. Consumir métricas protegidas con la autenticación oficial; alertar por atraso
   superior al intervalo más duración presupuestada, incidencias nuevas, 40P01,
   57014, colas y conciliación. Un worker sin operaciones debidas no es un fallo.
   Separar alertas técnicas de resultados de negocio y mantener retención segura.
   No se ha instalado un recolector ni un watchdog de workers independiente.
3. Fijar SLO numérico, mezcla de operaciones, ventanas de ráfaga, p95/p99 y tasa de
   error admisible. Ensayar admisión acotada/equidad por tenant, presupuesto global
   de conexiones y recursos de PostgreSQL; no abrir una conexión por solicitud.
   Cualquier cambio de bloqueos/contratos financieros exige alcance específico.
4. Completar revisión de grants/cuerpos SECURITY DEFINER y recuperación monetaria
   representativa. No afirmar mínimo privilegio exhaustivo sin esa evidencia.

## Procedimiento de despliegue y recuperación

Este documento **no autoriza desplegar**. Antes de un despliegue posterior:

1. Resolver bloqueos de pruebas/capacidad, requisitos legales/fiscales y vigilancia.
2. Validar paquete/manifiesto/checksums y origen confiable; identificar versión,
   schema y compatibilidad real, sin asumir rollback solo de código.
3. Preparar separación de roles en copia restaurada; ejecutar contratos oficiales
   y regresiones con runtime no dueño. Autorizar por separado la intervención en
   roles/conexiones persistentes; nunca transferir propietarios indiscriminadamente.
4. Ventana de mantenimiento: aislar escritores y esperar transacciones/workers en
   vuelo mediante el cierre oficial. Preflight, respaldo completo y restore de
   prueba con roles preparados; compatibilidad, migrador/verify oficial, salud,
   conciliación y smoke funcional. No sembrar dinero de prueba en la base real.
5. Reanudar workers solo después de comprobar schema, mandatos/condiciones y fechas
   debidas; vigilar ejecuciones, replays e integridad. Activar vigilancia externa.

Ante fallo: aislar escritores, conservar release/configuración, logs y dump con
SHA-256. Si no hubo cambio de schema, evaluar compatibilidad del código anterior
con los contratos reales. Si hubo migración o escrituras nuevas, **no asumir que
revertir código o SQL es seguro**. Preferir forward-fix autorizado. Restauración:
base nueva aislada, roles/grants preparados, artefacto completo compatible,
restaurar/verificar/conciliar, reanudación idempotente probada y autorización del
propietario para el corte y pérdida de escrituras posterior al respaldo (RPO).
No restaurar encima ni reabrir períodos/renumerar para cuadrar datos. RTO/RPO reales
no medidos; no se ejecutó recuperación productiva.

## Cambios de esta fase y frontera financiera

- `backend/src/shared/worker-lifecycle.ts`: salud, códigos seguros, incidencias.
- `backend/src/modules/accounts/account-operation-worker.service.ts`: reportar
  fallos ya capturados, sin cambiar el flujo.
- `account-autodebit-runner.service.ts`, `account-interest-runner.service.ts`:
  reportar incidencias ya atendidas; mismas consultas, decisiones y transacciones.
- `backend/src/modules/operations/alert-monitor.service.ts`: reporte y logs seguros.
- `backend/test/worker-loop.test.ts`, `postgres-worker-stability.test.ts`:
  contrato de observabilidad; sin reducir comprobaciones financieras.
- `backend/test/postgres-customer-accounts-savings-interest.test.ts`: fixture de
  fechas civiles exclusivamente, con autorización posterior expresa; aserciones
  conservadas, RED1359/2→GREEN1361/0 en la suite completa.
- `backend/test/postgres-accounts-mov-contention.test.ts`: medición sintética.
- `deployment/scripts/lib/runtime-privileges.sql`: preflight de identidad.
- `deployment/tests/accounts-hardening-local.test.sh`: roles y benchmark aislados.
- `deployment/tools/accounts-readiness-probe.py` y su prueba: vigilancia API.
- Este contrato y documentos compartidos de arquitectura, testing, decisiones y
  estado. Trabajo previo 3B/sidebar preservado y no atribuido a esta fase.

Los runners comparten rutas financieras protegidas, pero los cambios afectan
exclusivamente telemetría, sin alterar su semántica certificada. No se modificaron
motor financiero, fórmulas, allocations, efectivo, ledger, schema ni migraciones.

## Resultados y veredictos

La certificación 3C **no está completa** y no implica READY FOR PRODUCTION.
[Evidencia estructurada y SHA-256 de logs](../../../deployment/reports/accounts-phase3c-local-evidence-2026-10-23.json).
Los logs en /tmp son temporales; la evidencia conserva resultados y comandos reproducibles.

| Verificación ejecutada | PASS | FAIL | SKIP | Observación |
| --- | ---: | ---: | ---: | --- |
| PostgreSQL completo, primera corrida GREEN | 1361 | 0 | 0 | Antes del último ajuste de incidencias |
| PostgreSQL completo, RED temporal | 1359 | 2 | 0 | Fixture de intereses + suite contenedora, antes de corregir |
| PostgreSQL completo, final GREEN | 1361 | 0 | 0 | Fixture corregido con autorización; P0/Financial E2E incluidos |
| Backend completo | 1088 | 0 | 215 | PG se ejecuta aparte; skips conservados |
| Frontend verify:full | 1483 | 0 | 0 | Tipos y build producción incluidos |
| Arquitectura backend | 5 | 0 | 0 | Build/TypeScript backend PASS |
| Bucle workers focal | 9 | 0 | 0 | RED/GREEN del reportador y privacidad |
| Apertura Chromium / WebKit | 3 / 1 | 0 | 0 | Escritorio/tablet/móvil según harness |
| Integral monetario UI Chromium / WebKit | 2 / 1 | 0 | 0 | Cuentas, pagos, reversos e intereses reales desechables |
| Compatibilidad metadata | 11 | 0 | 0 | No equivale a repetir todas las rutas históricas |
| Sonda independiente | 2 | 0 | 0 | API caída, schema erróneo y destino inseguro |

PASS de harnesses: roles y paths, backup/restore runtime, ruta166→167,
upgrade172→173, matriz de migraciones/instalación limpia, deployment contracts,
Nginx render con Jinja2 existente y git diff --check. El primer intento Nginx fue
SKIP por ausencia de Jinja2 en Python por defecto; luego se localizó y usó el
entorno previo sin instalar nada. Las suites P0/Financial E2E ejecutadas dentro
de PostgreSQL pasaron; el GREEN global se declara con la repetición final completa.
No se reprodujo un fallo employee-form-dialog en frontend; no se editó Empleados.

La repetición RED atravesó el cambio de hora UTC usado por `zoneAtLocalHour`:
el fixture de intereses inserta suspensión a16:00Z mientras espera el día27 local;
con zona UTC+10 ese instante es el día28. Asignación elegible observada1150000
centavos vs0 esperado el2026-08-27. Archivo idéntico a HEAD, SHA-256 ef5d3373…;
servicios de cálculo y migración173 intactos. No se declaró un defecto de cálculo
ni se relajó la expectativa. El propietario autorizó corregir exclusivamente ese fixture; ahora las dos
transiciones usan las fechas civiles en la zona de la empresa. Todas las
aserciones, cálculos, servicios y migración permanecen intactos. La repetición
PostgreSQL completa finalizó **1361 PASS/0 FAIL/0 SKIP**. No se cambiaron fórmulas
ni expectativas financieras para obtener GREEN.

NOT RUN: capacidad monetaria real500×100/p95/p99, recuperación combinada de cartera
monetaria tras restore con reinicio de todos los workers, supervisión independiente
instalada, todas las rutas históricas de baselines nuevamente, systemd/Debian real
en esta fase, cambios productivos y autorizaciones regulatorias/fiscales reales.

La segunda ejecución reproducible del burst registró700 completadas/49,300 fallidas,
p50 2739.58 ms/p95 3021.96 ms/p99 3028.87 ms (incluye fallos), máximo20 conexiones.
Confirma saturación, no una capacidad garantizada de700 ni876 operaciones.

- PostgreSQL: guardas de separación GO en entorno desechable; NO-GO de preparación
  productiva mientras roles persistentes y revisión exhaustiva sigan pendientes.
- Workers: regresión y guardas probadas; GO local limitado al alcance verificado,
  no certificación de capacidad ni recuperación después de restore monetario.
- Observabilidad: telemetría y sonda GO local; NO-GO operativo completo sin vigilancia
  programada independiente y consumidor de métricas protegido.
- Rendimiento: NO-GO para 50,000 solicitudes simultáneas.
- Recuperación: GO para el backup/restore sintético probado; NO-GO para certificar
  recuperación monetaria/productiva integral pendiente.
- Preparación técnica de producción: **NO-GO**.

## Reproducción local segura

Requiere dependencias existentes del proyecto, PostgreSQL17 y Bash compatible.
Todos los harnesses siguientes crean bases desechables y no cargan backend/.env:

```bash
bash deployment/tests/accounts-hardening-local.test.sh
ACCOUNTS_MOV_BENCHMARK=1 bash deployment/tests/accounts-hardening-local.test.sh
ACCOUNTS_MOV_BENCHMARK=1 ACCOUNTS_LOAD_50K=1 bash deployment/tests/accounts-hardening-local.test.sh
python3 deployment/tests/accounts-readiness-probe.test.py
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/upgrade-172-173-customer-accounts-savings-interest.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
```

La sonda manual requiere `--expected-schema` explícito y no tiene privilegio para
migrar ni reiniciar servicios. Logs locales de la sesión en /tmp/algocredito-phase3c;
son evidencia temporal, no artefactos de release publicados.
