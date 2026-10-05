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
