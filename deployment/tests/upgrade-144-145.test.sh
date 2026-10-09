#!/usr/bin/env bash
# Upgrade y enforcement real en PostgreSQL temporal; sin tráfico AlgoBack real.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/algocredito-internal145.XXXXXX)"
PORT="$((56000 + RANDOM % 1000))"
mkdir -p "$WORK/socket"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
for executable in initdb pg_ctl createdb dropdb pg_restore psql sha256sum node; do
  command -v "$executable" >/dev/null || { echo "Falta $executable."; exit 1; }
done
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v144.backup
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_test?host=$WORK/socket"
pg_restore --exit-on-error --dbname="$URL" "$ROOT/database/algocredito_baseline_v144.backup"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 144 ]]
export PGOPTIONS='-c client_min_messages=warning'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_preflight_145_internal_full_plan.sql"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_145_internal_full_plan.sql"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_145_internal_full_plan.sql"
# Nueva migración repetible; los catálogos/mappings no se duplican.
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_145_internal_full_plan.sql"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_145_internal_full_plan.sql"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -c 'CREATE ROLE internal145_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -v app_role=internal145_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
TEST_URL="postgresql://internal145_runtime@127.0.0.1:$PORT/algocredito_test"
(
  cd "$ROOT/backend"
  DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test DATABASE_URL="$TEST_URL" APP_TEST_DATABASE_URL="$TEST_URL" \
    JWT_SECRET='solo-para-pruebas-no-es-un-secreto-real-145' RUN_POSTGRES_TESTS=1 APP_TEST_DISPOSABLE_DATABASE=1 \
    node --import tsx --test --test-concurrency=1 test/postgres-internal-full-plan.test.ts test/postgres-effective-entitlements.test.ts
)
# Las suites existentes limpian fixtures desactivando sus triggers: exigen
# dueño de objetos, siempre NOSUPERUSER/NOBYPASSRLS. El test nuevo de arriba
# usa los privilegios runtime reales y deja la limpieza al clúster efímero.
psql "$URL" -X -v ON_ERROR_STOP=1 -q -c 'CREATE ROLE internal145_fixture LOGIN NOSUPERUSER NOBYPASSRLS'
dropdb -h "$WORK/socket" -p "$PORT" algocredito_test
createdb -h "$WORK/socket" -p "$PORT" -O internal145_fixture algocredito_test
pg_restore --exit-on-error --no-owner --no-privileges --role=internal145_fixture \
  --dbname="$URL" "$ROOT/database/algocredito_baseline_v145.backup"
FIXTURE_URL="postgresql://internal145_fixture@127.0.0.1:$PORT/algocredito_test"
(
  cd "$ROOT/backend"
  DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test DATABASE_URL="$FIXTURE_URL" APP_TEST_DATABASE_URL="$FIXTURE_URL" \
    APP_TEST_USE_TCP=1 ALGOBACK_BILLING_MODAL_BASE_URL='https://never-contact.invalid' \
    JWT_SECRET='solo-para-pruebas-no-es-un-secreto-real-145' RUN_POSTGRES_TESTS=1 \
    node --import tsx --test --test-concurrency=1 test/postgres-algoback-catalog.test.ts test/postgres-algoback-lifecycle.test.ts test/postgres-plan-limits.test.ts test/postgres-plan-modules.test.ts test/postgres-identity-trial.test.ts test/postgres-dev-subscription.test.ts
)
echo 'Upgrade 144 → 145 y enforcement interno OK'
