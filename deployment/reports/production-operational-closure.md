# Cierre operacional — AlgoCrédito 1.3.11 / schema 145

Fecha: **2026-10-03**. Veredicto: **BLOCKED**.

Este informe distingue ejecución real local, contratos con comandos simulados y
validación del servidor. No se hicieron commit, push, tag, deploy, cobros ni
restauraciones sobre bases existentes. Los 332 archivos de suscripciones/billing
y SQL protegidos al inicio conservan su SHA-256. La fase billing 31/31 previa se
preserva; no se vuelve a ejecutar ni se presenta como validación externa.

Inventario y resultados por script, certificado público y headers observados:
[operational-validation-2026-10-03.json](operational-validation-2026-10-03.json).

## A. Executive Summary

**P0:** ninguno identificado en el alcance revisado. No hubo acceso a los logs
privados del servidor para certificar su contenido.

**P1:** cuatro condiciones impiden certificar producción:

1. No se recibió un dump operativo reciente con su `.sha256` y entorno protegido
   para probarlo. La restauración real local con datos sintéticos pasó; no prueba
   los respaldos de la instalación productiva.
2. No hay VM Debian desechable preparada ni acceso al host para validar servicios,
   segunda instalación, reinicio, permisos de claves TLS y gate completo.
3. El paquete existente es íntegro pero admite solamente schema **144**. El
   checkout actual necesita **145**. El empaquetador rechaza el árbol sin commit;
   no se eludió esa protección ni se generó un release falso.
4. La API pública aún emite headers duplicados y `SAMEORIGIN`/`DENY` en conflicto.
   La corrección local pasó Nginx real; no se desplegó. CORP público `cross-origin`
   difiere del `same-site` del backend actual: confirmar release/configuración
   efectiva del host antes de atribuirlo a otra capa.

**P2:** `loans_workout_fk` sigue `NOT VALID` desde la migración 026, igual en
baseline y dump restaurado. La fixture no contiene huérfanos. Cualquier validación
de esa constraint sobre datos existentes requiere preflight y nueva migración;
no se modifica historia. ShellCheck no está disponible. La prueba de código Dart
omitida no tiene el proyecto móvil en la ruta que inspecciona este checkout.

Corregido localmente: ownership de headers en el proxy API, gzip de documentos
privados API, health HTTP/JSON de status/verify/gate, y fixtures que impedían
ejecutar toda la suite PostgreSQL. No se cambió lógica de negocio.

## B. Backup / Restore

| Campo | Resultado y alcance |
| --- | --- |
| Backup usado | Dump **real de `backup.sh --database`**, generado 2026-10-03T23:07:37Z sobre clúster temporal con baseline 145 y datos sintéticos; archivo `algocredito-20261003T230737Z.dump`. No es un backup operativo de producción |
| Restore | `restore.sh --test <dump> --env <restore.env>` real; checksum y TOC verificados antes de restaurar |
| Inicio/fin | Inicio registrado en el log de la prueba; final y sello local 2026-10-03T23:07:40Z |
| Schema | **145**, ledger `baseline_v145`, un registro de baseline, **210 tablas** |
| Constraints | Definiciones/estado iguales al origen; 10 tablas críticas presentes; única `NOT VALID` conocida: `loans_workout_fk`; cero huérfanos en la fixture |
| RLS | Flags RLS/FORCE RLS y políticas iguales al origen; runtime ve cero sucursales sin contexto o con otro tenant y las esperadas con el tenant correcto |
| Roles | Migrador/restore/runtime NOSUPERUSER y NOBYPASSRLS; runtime NOCREATEDB/NOCREATEROLE. Backup BYPASSRLS solo lectura, según diseño existente |
| Permisos | Reaplicación del SQL canónico `runtime-privileges.sql` sobre la base temporal; conexión runtime real y USAGE/SELECT de cada secuencia comprobados |
| Secuencias/datos | Inventario y valores de secuencias iguales; tenant y sucursales sintéticos conservados |
| Verificación | `algocredito_verify_145_internal_full_plan.sql` real, lectura; `pg_restore --exit-on-error` real |
| Limpieza | Base de restore eliminada por el script oficial; clúster y archivos temporales eliminados por el harness |
| Resultado local | **PASS** |
| Backup operativo reciente | **BLOQUEADO POR ENTORNO**: faltan el dump operativo, su checksum y credencial/entorno autorizado de restore sobre destino aislado |

El script oficial elimina su base de prueba inmediatamente. Para verificarla
antes de esa eliminación, el harness usa un observador temporal de `pg_restore`:
ejecuta el binario real, comprueba catálogos/datos, reaplica privilegios canónicos
y abre conexión runtime. No fabrica respuestas y restringe el destino a loopback,
puerto del clúster creado y nombre `algocredito_restore_test_*`. Un fallo del
observador hace fallar el restore antes de sellarlo.

El único `restoreTestedAt` escrito pertenece al archivo privado de la fixture,
que también se elimina. **No se cambió el estado de producción a OK**. No existe
un verify específico adicional para restore; `verify.sh` verifica instalación
Debian y no puede ejecutarse íntegramente en macOS.

Reproducción local, sin leer `.env` ni usar una DB existente:

```bash
PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 \
  bash deployment/tests/backup-restore-runtime.test.sh
```

PostgreSQL 17 debe estar en PATH. `PGGSSENCMODE=disable` evita la negociación
Kerberos que demoraba conexiones de las fixtures locales en macOS; no cambia
la configuración PostgreSQL ni de producción.

## C. PostgreSQL

| Métrica | Resultado |
| --- | --- |
| Archivos `postgres-*.test.ts` | **95**, inventariados en el JSON adjunto |
| Casos del runner, incluidos padres/subtests | **408** |
| PASS / FAIL / SKIP / BLOQUEADO | **408 / 0 / 0 / 0** |
| Padres condicionados por PostgreSQL | **132** |
| Padres de comprobación de código sin DB | **4**, dentro de esos archivos |
| Subtests | **272** |

Los **133 skips** de backend general se descomponen en **132 raíces PostgreSQL**
y **1 prueba ajena a PostgreSQL**, `notification taps are backend-authorized
before native deep linking`, que requiere código Dart ausente en la ruta
inspeccionada. La cifra anterior no representaba 133 casos de DB individuales:
al habilitar los padres se ejecutan sus subtests. Los 74 casos dirigidos previos
no equivalían a esta suite completa.

Agrupación del inventario por archivo (para navegación, no suites adicionales):

| Grupo | Archivos |
| --- | --- |
| Financiero / contabilidad / caja / cartera | 42 |
| Billing / suscripciones / planes / provisioning | 13 |
| Seguridad / RLS / identidad / permisos | 6 |
| Integración / integridad / módulos restantes | 34 |

El runner canónico exige `APP_TEST_DATABASE_URL`, distinta de `DATABASE_URL`, y
nombre de base `algocredito_test`; habilita `RUN_POSTGRES_TESTS=1` y serializa los
archivos. La matriz billing exige además `APP_TEST_DISPOSABLE_DATABASE=1`.
Se usó TCP de loopback, `NODE_ENV=test`, `DOTENV_CONFIG_PATH=/dev/null`, JWT
sintético y fixtures AlgoBack. No se consultó ni modificó AlgoBack para aprobar.

`postgres-complete.test.sh` crea un clúster independiente, verifica SHA-256 del
baseline vigente, restaura y ejecuta **el mismo runner**, con fixture owner
NOSUPERUSER/NOBYPASSRLS. El rol runtime sin ownership y el rol backup se verifican
por separado en restore y suites de deployment. Requiere PostgreSQL CLI 17,
Node 24, dependencias backend/tsx, Python y sha256sum. Limpia siempre el clúster.

Se ejecutaron también migrations desde vacío, matriz histórica, integridad de
checksums/gaps, repetibilidad, baseline, upgrades hasta 145, transacciones con
fallo inyectado, restore de extensiones y grants/default grants. La suite de DB
cubre RLS/tenants, constraints/FK/unique, contabilidad, persistencia de billing,
provisioning, cupos y concurrencia. Resultados por script en el adjunto.

Dos fixtures tenían defectos demostrados en la ejecución conjunta: módulos
adoptaba una organización creada por otra suite; refresh de catálogo no
respondía al GET de detalle ahora requerido. Se aislaron sus datos y se completó
su simulador contractual. El test histórico AlgoBack 105→106 ahora ejecuta
backend vigente sobre una base separada del schema vigente; conserva la prueba
histórica sobre 106. No se editaron migraciones.

```bash
bash deployment/tests/postgres-complete.test.sh
```

## D. Update / Readiness

Timeout **90 s** e intervalo **2 s**, configurables; rangos existentes preservados.
El test completo usa **3 s / 1 s** para fallos acotados; el caso positivo retrasado
usa 5 s para dar margen al coste de verificación, con los mismos tres intentos.
Éxito requiere systemd
activo, HTTP **2xx** y objeto JSON `status:"ok"`.

| Caso | Prueba ejecutada | Resultado |
| --- | --- | --- |
| A. Inicio retrasado | Dos errores curl (7) antes de health válido | PASS; espera y activa sin mostrar ruido curl |
| B. Nunca inicia | Estado activating hasta timeout | PASS; FAILED y rollback |
| C. systemd failed | Estado failed antes de timeout, status/journal capturados | PASS; aborto temprano y rollback |
| D. HTTP no 2xx | 503 con proceso activo | PASS; timeout acotado y rollback |
| E. HTTP 200, JSON incorrecto | `status:"booting"` | PASS; nunca healthy |
| F. Éxito solo después del health | Historial inspeccionado en primera respuesta saludable | PASS; no SUCCESS previo |

La salida normal conserva `Esperando API...` y `OK API saludable después de N
segundos`; errores curl transitorios no aparecen como error final. Fallos
muestran el diagnóstico y recuperación. No se detuvo un servicio productivo.

Además, `health-contract.test.sh` ejecuta **curl y HTTP reales** en loopback:
200/201 válidos, 302/503 con cuerpo `ok` rechazados, HTML, JSON roto, array, null,
número, objeto sin status y conexión rechazada. El validador one-shot tiene
timeout de 10 s y lo usan `status.sh`, `verify-installation.sh` y el gate final.
El bucle de update conserva su presupuesto global de 90 s y el mismo parser.

## E. Security Headers

La fuente canónica es `deployment/nginx/app.conf.j2`; el backend usa Helmet en
`backend/src/app.ts`. Los documentos de recibo tienen CSP propia. Las observaciones
públicas son HEAD acotados sobre `/` y `/api/health`, sin datos privados.

| Header | Backend | Nginx previo | Otra capa | Duplicado público API | Política local final / propietario |
| --- | --- | --- | --- | --- | --- |
| Content-Security-Policy | Helmet API; documento puede reemplazarla | CSP frontend heredada por API | No confirmada sin `nginx -T` del host | **Sí, 2 headers** | Frontend: Nginx. API: backend define, Nginx transmite una sola copia; error proxy: fallback `default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'` |
| Strict-Transport-Security | Helmet, producción | 31536000/includeSubDomains | No confirmada | **Sí, 2** | Nginx; `max-age=31536000; includeSubDomains` |
| X-Frame-Options | Helmet SAMEORIGIN | DENY | No confirmada | **Sí, conflicto** | Nginx; **DENY** |
| X-Content-Type-Options | Helmet nosniff | nosniff | No confirmada | **Sí, 2** | Nginx; **nosniff** |
| Referrer-Policy | Helmet no-referrer | no-referrer | No confirmada | **Sí, 2** | Nginx; **no-referrer** |
| Permissions-Policy | No genera | camera/microphone/geolocation none | No confirmada | No | Nginx; restricciones existentes |
| Cross-Origin-Opener-Policy | Helmet same-origin | No genera | No confirmada | No | Backend API; **same-origin** |
| Cross-Origin-Resource-Policy | Helmet same-site en este checkout | No genera | Live `cross-origin`: origen efectivo pendiente | No | Backend API; **same-site**, confirmar drift remoto |
| X-DNS-Prefetch-Control | Helmet off | No genera | No confirmada | No | Backend API; **off** |
| X-Download-Options | Helmet noopen | No genera | No confirmada | No | Backend API; **noopen** |
| X-Permitted-Cross-Domain-Policies | Helmet none | No genera | No confirmada | No | Backend API; **none** |
| X-XSS-Protection | Helmet 0 | No genera | No confirmada | No | Backend API; **0** |

Los `proxy_hide_header` eliminan únicamente la copia upstream de las políticas
comunes que Nginx emite explícitamente. Para CSP, el map conserva el valor del
documento backend; no le concatena CSP frontend ni inventa hosts. Los headers
restantes de Helmet se transmiten una sola vez. Helmet continúa protegiendo
acceso directo al backend, que debe permanecer en loopback.

Se probaron respuestas API normales, errores, namespace interno, documentos,
estáticos, SPA, runtime-config y 502. **PASS local**, headers únicos. La API
productiva sigue duplicada porque esta tarea prohíbe deploy. La herencia de
`add_header` cuando un location declara sus propias cabeceras está documentada
por [Nginx](https://nginx.org/en/docs/http/ngx_http_headers_module.html).

## F. CSP

| Directiva / documento | Política preservada |
| --- | --- |
| Frontend `connect-src` | `'self' https://api-dgii.algoback.com` |
| Frontend `frame-src` | `'self' https://api-dgii.algoback.com` |
| Frontend `default-src` / `frame-ancestors` | `'self'` / `'none'` |
| Permissions-Policy | `camera=(), microphone=(), geolocation=()` |
| Cardinal | No añadido al frontend; corresponde al documento AlgoBack que lo embebe |
| API / recibos | Se transmite la CSP de su documento; no se reemplaza por frontend |

El render y servidor Nginx real soportan los orígenes exactos, sin wildcard ni
duplicados; CORS/backend, DPoP y HMAC no cambiaron. El 3DS real externo sigue
pendiente de la fase anterior; un render CSP no prueba que el issuer complete
3DS. Ningún cambio de permisos para silenciar warnings de Visa.

## G. Nginx

**Render: PASS** con Jinja2 3.1.6 temporal. **`nginx -t`: PASS real**, Nginx
1.28.0 compilado temporalmente desde nginx.org para pruebas locales, con PCRE2 y
OpenSSL; no instalado como servicio ni recomendado aquí como versión objetivo.

Dos configuraciones: frontend/API mismo host y hosts separados. Sólo se adaptan
puertos/caminos a loopback y certificados temporales; el sitio viene del template
canónico. Se verificaron server blocks, HTTP→HTTPS, TLS, SPA/fallback, 404,
runtime-config no-store, caché de estáticos con hash, MIME, gzip estático, upstream,
timeouts/client limits renderizados, proxy API/interno, CSP y headers en 502.

Se demostró que `gzip_proxied off` no evita por sí solo comprimir documentos
privados del upstream: esa directiva mira `Via` del request. Se añadió `gzip off`
en locations API/interno y se comprobó un documento privado HTML >5 KB sin gzip.
No cambió el contenido de los documentos ni su autorización.

**TLS público: PASS parcial real**:

- CN/SAN: `credito.algoback.com`; cadena confiable y hostname verificados.
- Emisor: Let's Encrypt YE2; válido desde 2026-10-01T13:46:31Z hasta
  **2026-12-30T13:46:30Z**.
- TLS 1.2: ECDHE-ECDSA-AES256-GCM-SHA384. TLS 1.3: TLS_AES_256_GCM_SHA384.
- TLS 1.0/1.1 rechazados con alert de versión de protocolo.
- Template: TLS1.2/TLS1.3, session tickets off, referencias a certificados
  configuradas; private key temporal 0600 verificada por el test.

**BLOQUEADO POR ENTORNO** para `nginx -t/-T` del servidor activo, permisos reales
de su clave/cadena y referencias del sitio instalado. El certificado público
válido no demuestra los permisos del filesystem remoto.

## H. Package Integrity

Paquete existente verificado por extracción y verificadores canónicos:
`artifacts/algocredito-1.3.11.tar.gz`, release **1.3.11-b40548d0f506**.

```text
Paquete verificado:
  total:       4136
  runtime:     4048
  deployment:    84
  otros:          4
Release runtime instalado íntegro (4048 archivos).
```

La última línea proviene del verificador real sobre **staging temporal**, sin
activar ni instalar el release. Sólo se copiaron backend/frontend/database y
metadata; no se incluyó deployment dentro del runtime. SHA-256 externo, cada
archivo de SHA256SUMS, ausencia de faltantes/extras/symlinks, identidad de release
y metadata runtime pasaron. Los archivos de metadata de integridad no forman
parte del conteo, según contrato existente.

El manifest histórico no incluye `packageFiles/runtimeFiles/deploymentFiles/
otherFiles`; el verificador acepta esa forma legacy y deriva todos los números
de SHA256SUMS. El sellador actual sí escribe los cuatro; tests comprueban que
sean completos y coincidan. No se alteró el paquete previo para añadir campos.

**Limitación P1:** este paquete fue construido 2026-10-02T21:01:20+00:00, commit
`a7b5578c0fe0d0928351ffa34c51cb85f4b33de3`, schema/min/max **144**. No contiene
las modificaciones actuales. La generación canónica desde el checkout actual
falla por árbol sin commit. No se usó `--force`, un falso checkout limpio ni se
reescribió Git para eludirlo. La integridad del release instalado en producción
no pudo consultarse.

## I. status.sh

**PASS en entorno controlado**: HTTP 200 con JSON incorrecto/HTML/objeto vacío
produce FALLO; JSON válido produce OK. Tras rollback muestra `current` recuperado,
el intento FAILED y la última actualización correcta de forma separada; no
declara malo el backend por el fallo histórico de otro release. El estado de
backup sin sello sigue **NUNCA**.

Se revisaron estado/operación/intent/inicio/cambio/etapas/schema, release activo,
metadata/previous/rango, Node/PG/Nginx/ClamAV/certificado/platform.json, historial
y backup/timer. La ruta de UPGRADE carga estado bajo lock y reasigna
`releaseIntent` y `attemptStartedAt` al intento actual antes de persistirlo;
no conserva el intent antiguo como el nuevo. La segunda ejecución real sobre
Debian sigue bloqueada; el contrato de estado y secrets/resume pasó localmente.

**Estado/release/platform/backup reales del host: BLOQUEADO POR ENTORNO**. No se
fabricó un status de producción ni se ejecutó install/update/rollback allí.

## J. systemd / ClamAV

**PASS contratos y controles locales**: API usa usuario no privilegiado,
WorkingDirectory del release current, EnvironmentFile, restart on-failure,
dependencia de clamd, prechecks de socket/binario, UMask 0077, capabilities vacías,
NoNewPrivileges y escrituras limitadas a storage/log. Backup timer persistente
diario; su servicio mantiene el root ya requerido para archivos protegidos,
con rol PostgreSQL backup de solo lectura. No se ampliaron privilegios.

ClamAV conserva firmas main/daily, freshclam, socket configurado dinámicamente,
permisos y diagnóstico; contratos probaron descarga inicial/rerun/locks/firma
vacía. No se instaló un antivirus ni se alteró su configuración en macOS.

**BLOQUEADO**: systemd real, enablement/restart/reboot, daemon/freshclam activos,
scanner backend y EICAR real, segunda ejecución de install y permisos del host.
Falta VM Debian 12/13 desechable marcada y autorizada. Los dos scripts omitidos
por esa razón constan como BLOQUEADO, aunque su guard devuelve exit 0.

## K. Archivos modificados

Sólo los cambios de esta fase; el árbol contiene cambios previos preservados.

| Archivo | Cambio | Motivo |
| --- | --- | --- |
| `deployment/nginx/app.conf.j2` | Ownership explícito de políticas comunes API; CSP backend transparente y fallback; gzip off API | Duplicados/conflicto reales y compresión privada reproducida |
| `deployment/scripts/components/backend.sh` | Helper one-shot HTTP 2xx/JSON con timeout 10 s | Un contrato de health para verificadores; bucle 90/2 previo preservado |
| `deployment/scripts/status.sh` | Usa helper canónico | HTTP 200 no demuestra health |
| `deployment/scripts/verify-installation.sh` | Valida health directo y HTTPS mediante helper | Evitar verificación final falsamente positiva |
| `deployment/scripts/production-readiness.sh` | Valida health mediante helper | Evitar gate falsamente positivo |
| `backend/test/postgres-plan-modules.test.ts` | Fixture propia aislada | Evitar adoptar tenant con estado de otra suite |
| `backend/test/postgres-algoback-catalog-refresh.test.ts` | Simulador responde detalle remoto requerido | Probar fallo de catálogo, conservando precondición de detalle |
| `deployment/tests/algoback-p0.test.sh` | DB vigente separada para runtime; histórica 106 preservada | Backend actual sobre schema antiguo daba fallo de fixture |
| `deployment/tests/update-rollback.test.sh` | Prueba orden de SUCCESS y status tras recuperación | Readiness/rollback/estado comprobables |
| `deployment/tests/production-readiness-contract.test.sh` | Contrato compartido en gate/verify | Evitar drift operacional |
| `deployment/tests/health-contract.test.sh` | Nuevo HTTP/curl real aislado | 2xx/JSON, 302/503/malformado/conexión |
| `deployment/tests/postgres-complete.test.sh` | Nuevo clúster temporal y runner completo | Reproducción segura de todos los archivos PostgreSQL |
| `deployment/tests/backup-restore-runtime.test.sh` | Nuevo backup/restore oficial real aislado | Validación y limpieza sin tocar bases existentes |
| `deployment/tests/restore-runtime-check.py` | Observador de restore real y catálogos/runtime | Comprobar la base antes de que el script la elimine |
| `deployment/tests/nginx-operational.test.sh` | Nuevo lanzador dependencias/render | No convertir dependencia ausente en PASS |
| `deployment/tests/nginx-operational.py` | Nginx/TLS/HTTP real con ambos layouts | Comprobar cabeceras/CSP/proxy/cache/compresión |
| `backend/test/fixtures/operational-upstream.ts` | Express/Helmet real y documento sintético | Probar transporte HTTP sin business hooks |
| `deployment/reports/production-operational-closure.md` | Este informe A–N | Evidencia, alcance y bloqueos |
| `deployment/reports/operational-validation-2026-10-03.json` | Inventarios/resultados públicos y locales | Detalle reproducible por suite/script |
| `docs/PROJECT_STATE.md` | PostgreSQL 408 y cierre producción BLOCKED | Estado real actual |
| `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/INVARIANTS.md` | Ownership y health contract operacionales | Decisiones duraderas de seguridad |
| `docs/TESTING.md`, `deployment/OPERACION.md` | Pruebas y alcance local/servidor | Reproducción y límites de la evidencia |

No se modificaron versiones, baselines, schema SQL, reglas financieras,
entitlements, plan interno, billing, HMAC, DPoP, 3DS ni frontend en esta fase.

## L. Tests finales

| Validación | Resultado | Alcance |
| --- | --- | --- |
| Backend unit/contrato | **945 PASS, 0 FAIL, 133 SKIP** | 132 raíces DB ejecutadas en suite separada; 1 Dart sin sujeto |
| Frontend | **1092 PASS** | ChromeHeadless real |
| PostgreSQL completo | **408 PASS, 0 FAIL, 0 SKIP** | 95 archivos, clúster real efímero, runner canónico |
| Deployment | **53 PASS / 1 SKIP JUSTIFICADO / 2 BLOQUEADO**, 56 scripts | Contratos, PostgreSQL y componentes reales según script; no equivale a Debian E2E |
| Update/Rollback | **PASS** | A–F, automático/manual, guard de schema, current/frontend/historial/integridad, comandos systemd controlados |
| Restore local | **PASS** | Backup/restore oficiales + runtime/catálogos reales |
| Restore operativo reciente | **BLOQUEADO** | Dump/sha/entorno no disponibles |
| Nginx render y `nginx -t` | **PASS real local** | Ambos layouts, TLS/certificados temporales |
| Nginx instalado en servidor | **BLOQUEADO** | Sin host/VM |
| TLS público | **PASS parcial** | Cadena, SAN, expiración y protocolos; permisos remotos bloqueados |
| Package / runtime staging | **PASS existente** | 4136/4048; schema 144; paquete actual bloqueado |
| Typecheck | **PASS** | Backend tsc; frontend app/spec y contrato entitlements |
| Build | **PASS** | Backend y frontend producción |
| Shell | **PASS** | `bash -n` 103 scripts; 22 snippets; parse Python 2 helpers |
| ShellCheck | **SKIP** | Ejecutable no instalado; no se presenta como PASS |
| `git diff --check` | **PASS** | Comprobación final sin staging/commit |
| Billing E2E anterior | **SKIP JUSTIFICADO en esta fase** | 31/31 de fase anterior preservado |

Los 56 scripts incluyen los cuatro nuevos de esta fase. Dos VM guards se
invocaron y explicaron la dependencia faltante; no se cuentan como aprobados.
Nginx/Jinja ausentes inicialmente se prepararon **sólo temporalmente** y las
pruebas se reejecutaron con éxito. Los fallos iniciales de fixtures y de la
preparación del nuevo harness se corrigieron y reejecutaron; no quedan FAIL
locales. Se mantienen claramente los bloqueos del entorno.

Observabilidad: logs de update/migrations/rollback conservan etapas, códigos,
release/schema e historial sanitizado. Fallo de health entrega systemd/journal.
Backend usa request ID y logging de método/estado/timing, sin body ni headers
Authorization/DPoP en Morgan de producción. Pruebas de logging/sanitización
pasaron. No se encontró exposición de PAN/CVC/sp_/HMAC en el alcance operacional
inspeccionado; no se certifican logs remotos no accesibles.

## M. Pendientes

| Prioridad | Pendiente | Acción requerida |
| --- | --- | --- |
| P0 | Ninguno identificado | — |
| P1 | Restore de backup operativo reciente | Proporcionar dump y sha de origen confiable, entorno restore protegido; usar sólo base temporal y conservar evidencia |
| P1 | E2E Debian, segunda instalación y reboot | VM marcada desechable con systemd, Ansible, TLS y ClamAV reales; ejecutar harnesses oficiales y gate |
| P1 | Release actual sin paquete verificable | Revisar cambios; en una fase autorizada obtener checkout limpio y generar paquete schema 145; verificar transferencia/staging |
| P1 | Headers API duplicados en servidor y drift CORP | Inspeccionar configuración/release activos; en una fase autorizada aplicar template corregido y comprobar respuestas y `nginx -t` del host |
| P2 | FK histórica `loans_workout_fk NOT VALID` | Evaluar datos con preflight; si se valida, nueva migración, nunca editar 026 |
| P2 | ShellCheck ausente | Ejecutarlo en entorno de tooling que lo incluya |
| P2 | Prueba Dart sin proyecto en su ruta | Validación cruzada en checkout que incluya ese sujeto; fuera de cierre operacional |

**Dependencias externas:** backup real y entorno aislado, VM/host autorizado,
configuración efectiva Nginx/systemd/ClamAV/TLS y paquete actual. La validación
externa AlgoBack/3DS, TOCTOU y deudas DTO/UX read-only de billing permanecen
documentadas en su matriz previa; no se resolvieron especulativamente aquí.

## N. VEREDICTO

**BLOCKED**

Las pruebas locales pasan. Permanecen P1 operacionales sin evidencia real de
producción; no corresponde declarar READY ni transformar una restauración de
fixture en certificación del respaldo operativo.
