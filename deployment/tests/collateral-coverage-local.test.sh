#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
DB="$ROOT/database"
WORK="$(mktemp -d /tmp/ac219.XXXXXX)"
PORT="$((58000+RANDOM%400))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
mkdir "$WORK/socket"
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket -h 127.0.0.1" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" collateral_coverage_test
URL="postgresql://$(id -un)@127.0.0.1:$PORT/collateral_coverage_test"
run_sql(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
artifact=algocredito_baseline_v218.backup
app_baseline_artifact_verified "$DB" "$artifact"
pg_restore --exit-on-error --no-owner --no-privileges -d "$URL" "$DB/$artifact"
run_sql -At -c 'SELECT row_to_json(m) FROM schema_migrations m ORDER BY version' > "$WORK/before"
run_sql -f "$DB/algocredito_preflight_219_collateral_coverage.sql"
run_sql -f "$DB/algocredito_upgrade_219_collateral_coverage.sql"
run_sql -f "$DB/algocredito_upgrade_219_collateral_coverage.sql"
PGOPTIONS='-c default_transaction_read_only=on' run_sql -f "$DB/algocredito_verify_219_collateral_coverage.sql"
run_sql -At -c 'SELECT row_to_json(m) FROM schema_migrations m WHERE version<219 ORDER BY version' > "$WORK/after"
cmp "$WORK/before" "$WORK/after"
run_sql -c 'CREATE ROLE coverage_runtime LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE coverage_bridge LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE coverage_admin LOGIN NOSUPERUSER NOBYPASSRLS'
run_sql -v app_role=coverage_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
if [[ -n "${COLLATERAL_ADMIN_GRANTS_SQL:-}" ]]; then
  run_sql -v app_role=coverage_runtime -v integration_role=coverage_bridge -v admin_role=coverage_admin \
    -f "$COLLATERAL_ADMIN_GRANTS_SQL" >/dev/null
fi
test "$(run_sql -At -c "SELECT NOT has_any_column_privilege('coverage_bridge','collateral_valuations','SELECT,INSERT,UPDATE')
  AND NOT has_any_column_privilege('coverage_bridge','collateral_valuation_methods','SELECT,INSERT,UPDATE')
  AND NOT has_function_privilege('coverage_bridge','collateral_review_guard_219()','EXECUTE')")" = t
cd "$ROOT/backend"
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test RUN_POSTGRES_TESTS=1 APP_TEST_DISPOSABLE_DATABASE=1 COLLATERAL_COVERAGE_TEST=1 \
  DATABASE_URL="postgresql://coverage_runtime@127.0.0.1:$PORT/collateral_coverage_test" \
  JWT_SECRET=synthetic-collateral-coverage-local-key-0000000 \
  node --import tsx --test --test-timeout=30000 test/postgres-collateral-coverage.test.ts
# Las suites anteriores purgan sus fixtures y usan el dueño del clúster
# desechable. La prueba 219 anterior utiliza el runtime real.
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test RUN_POSTGRES_TESTS=1 APP_TEST_DISPOSABLE_DATABASE=1 \
  DATABASE_URL="$URL" JWT_SECRET=synthetic-collateral-coverage-local-key-0000000 \
  node --import tsx --test --test-timeout=30000 --test-force-exit --test-concurrency=1 \
    test/postgres-tasks-center.test.ts test/postgres-tasks-summary-http.test.ts
