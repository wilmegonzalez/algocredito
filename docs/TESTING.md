# Testing — validación proporcional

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

Resultados por script, diferencia local/servidor y veredicto BLOCKED:
[production-operational-closure.md](../deployment/reports/production-operational-closure.md).
