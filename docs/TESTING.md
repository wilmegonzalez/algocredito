# Testing — validación proporcional

Las suites y fixtures financieros P0 son evidencia protegida. Su edición
requiere autorización humana específica; cambiar conteos, añadir skips o
relajar assertions no constituye recertificación. Reutilizar estos runners
según el [procedimiento canónico](FINANCIAL_CORE_PROTECTED_BASELINE.md#autorización-cambio-mínimo-y-recertificación)
y el [inventario](FINANCIAL_CORE_SCOPE.json), sin crear otro motor financiero.

Usa primero tests del módulo afectado. Ejecuta suite completa solo para cambio
transversal, release, migration crítica, seguridad, dinero o evidencia de
regresión amplia.

## Comandos reales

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
