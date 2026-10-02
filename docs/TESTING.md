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
npm test -- --watch=false --browsers=ChromeHeadless
npm run build -- --configuration production
npm run e2e

# Deployment / baseline
cd ../../
./deployment/scripts/package-release.sh   # pruebas backend/frontend + build + paquete
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/nginx-render.test.sh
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
