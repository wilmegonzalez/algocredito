#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
DB="$ROOT/database"
WORK="$(mktemp -d /tmp/ac218.XXXXXX)"
PORT="$((58000+RANDOM%500))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
mkdir "$WORK/socket"
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket -h 127.0.0.1" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" economic_groups_test
URL="postgresql://$(id -un)@127.0.0.1:$PORT/economic_groups_test"
run_sql(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
artifact=algocredito_baseline_v217.backup
app_baseline_artifact_verified "$DB/staged/rls-217" "$artifact"
pg_restore --exit-on-error --no-owner --no-privileges -d "$URL" "$DB/staged/rls-217/$artifact"
run_sql -At -c 'SELECT row_to_json(m) FROM schema_migrations m ORDER BY version' > "$WORK/ledger-before"
run_sql -f "$DB/algocredito_preflight_218_economic_groups.sql"
run_sql -f "$DB/algocredito_upgrade_218_economic_groups.sql"
run_sql -f "$DB/algocredito_upgrade_218_economic_groups.sql"
run_sql -f "$DB/algocredito_verify_218_economic_groups.sql"
run_sql -At -c 'SELECT row_to_json(m) FROM schema_migrations m WHERE version<218 ORDER BY version' > "$WORK/ledger-after"
cmp "$WORK/ledger-before" "$WORK/ledger-after"
run_sql -c 'CREATE ROLE economic_groups_runtime LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE economic_groups_bridge LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE economic_groups_admin LOGIN NOSUPERUSER NOBYPASSRLS'
run_sql -v app_role=economic_groups_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
# Si está disponible el checkout hermano, comprobar la lista real de privilegios del puente.
if [[ -n "${ECONOMIC_GROUP_ADMIN_GRANTS_SQL:-}" ]]; then
  run_sql -v app_role=economic_groups_runtime -v integration_role=economic_groups_bridge \
    -v admin_role=economic_groups_admin -f "$ECONOMIC_GROUP_ADMIN_GRANTS_SQL" >/dev/null
fi
test "$(run_sql -At -c "SELECT NOT has_table_privilege('economic_groups_bridge','public.economic_group_versions','SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('economic_groups_bridge','public.economic_group_evidence','SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_any_column_privilege('economic_groups_bridge','public.economic_group_versions','SELECT,INSERT,UPDATE')
  AND NOT has_any_column_privilege('economic_groups_bridge','public.economic_group_evidence','SELECT,INSERT,UPDATE')
  AND NOT has_function_privilege('economic_groups_bridge','public.economic_group_actor_218(uuid,uuid,text)','EXECUTE')")" = t
createdb -h "$WORK/socket" -p "$PORT" economic_groups_clean
CLEAN="postgresql://$(id -un)@127.0.0.1:$PORT/economic_groups_clean"
app_baseline_artifact_verified "$DB" algocredito_baseline_v218.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$CLEAN" "$DB/algocredito_baseline_v218.backup"
PGOPTIONS='-c default_transaction_read_only=on' psql "$CLEAN" -Xq -v ON_ERROR_STOP=1 -f "$DB/algocredito_verify_218_economic_groups.sql"
test "$(psql "$CLEAN" -XAtq -c 'SELECT count(*) FROM economic_group_versions')" = 0
cd "$ROOT/backend"
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test RUN_POSTGRES_TESTS=1 APP_TEST_DISPOSABLE_DATABASE=1 ECONOMIC_GROUP_PG_TEST=1 REPORT_PORTFOLIO_CAPTURE_TEST=1 \
  DATABASE_URL="postgresql://economic_groups_runtime@127.0.0.1:$PORT/economic_groups_test" \
  JWT_SECRET=synthetic-economic-groups-local-only-key-0000000 \
  node --import tsx --test --test-concurrency=1 test/postgres-economic-groups.test.ts test/postgres-report-portfolio-capture.test.ts
