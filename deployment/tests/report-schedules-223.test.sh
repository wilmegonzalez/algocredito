#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIGRATION="$ROOT/database/staged/r31c-223"
BASELINE="${REPORT_SCHEDULE_BASELINE_DIRECTORY:-$ROOT/database/staged/rls-217}"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
app_baseline_artifact_verified "$BASELINE" algocredito_baseline_v217.backup

export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
WORK="$(mktemp -d /tmp/ac-reports223.XXXXXX)"
PORT="$((57600+RANDOM%700))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h 127.0.0.1 -p "$PORT" reports223_test
URL="postgresql://$(id -un)@127.0.0.1:$PORT/reports223_test"
sql() { psql "$URL" -XqAt -v ON_ERROR_STOP=1 "$@"; }
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$BASELINE/algocredito_baseline_v217.backup"

for phase in preflight upgrade; do
  if sql -f "$MIGRATION/algocredito_${phase}_223_report_schedules.sql" >"$WORK/guard.log" 2>&1; then
    echo "El candidato permitió un salto desde 217" >&2
    exit 1
  fi
  rg -q 'REPORT_SCHEDULES_223_REQUIRES_222' "$WORK/guard.log"
done
# Exercise only the new structure against restored 217. Leave the migration ledger untouched.
sed -n '/^-- BEGIN CANDIDATE STRUCTURE$/,/^-- END CANDIDATE STRUCTURE$/p' \
  "$MIGRATION/algocredito_upgrade_223_report_schedules.sql" >"$WORK/structure.sql"
sql -f "$WORK/structure.sql"
sql -f "$WORK/structure.sql"
[[ "$(sql -c 'SELECT max(version) FROM schema_migrations')" == 217 ]]
sql <<'SQL'
CREATE ROLE reports223_app LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE reports223_bridge LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE reports223_admin LOGIN NOSUPERUSER NOBYPASSRLS;
SET timezone='UTC';
DO $$ BEGIN
  IF next_report_schedule_223('2026-01-31','08:00','UTC','MONTHLY','2026-02-01') <> '2026-02-28 08:00+00'
     OR next_report_schedule_223('2026-01-31','08:00','UTC','MONTHLY','2026-02-28 08:00+00') <> '2026-03-31 08:00+00'
     OR next_report_schedule_223('2026-01-31','08:00','UTC','QUARTERLY','2026-03-01') <> '2026-04-30 08:00+00'
     OR next_report_schedule_223('2024-02-29','08:00','UTC','ANNUAL','2027-03-01') <> '2028-02-29 08:00+00'
     OR next_report_schedule_223('2026-01-05','08:00','America/Santo_Domingo','WEEKLY','2026-01-09') <> '2026-01-12 12:00+00'
     OR next_report_schedule_223('2026-03-01','02:30','America/New_York','DAILY','2026-03-08 05:00+00') <> '2026-03-08 07:30+00'
     OR next_report_schedule_223('2026-10-01','01:30','America/New_York','DAILY','2026-11-01 04:00+00') <> '2026-11-01 06:30+00'
     OR next_report_schedule_223('2026-01-01','08:00','UTC','DAILY','2026-03-03 08:00+00') <> '2026-03-04 08:00+00'
  THEN RAISE EXCEPTION 'REPORT_SCHEDULE_CALENDAR'; END IF;
  IF has_table_privilege('reports223_bridge','report_schedules','SELECT')
     OR has_table_privilege('reports223_bridge','report_schedule_deliveries','SELECT') THEN
    RAISE EXCEPTION 'REPORT_SCHEDULE_BRIDGE_EXPOSED';
  END IF;
END $$;
SQL
sql -v app_role=reports223_app -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null

ADMIN_PRIVILEGES="${REPORT_SCHEDULE_ADMIN_PRIVILEGES:-$ROOT/../algocredito-admin/deployment/scripts/lib/admin-integration-privileges.sql}"
if [[ -r "$ADMIN_PRIVILEGES" ]]; then
  sql -v integration_role=reports223_bridge -v admin_role=reports223_admin -v app_role=reports223_app \
    -f "$ADMIN_PRIVILEGES" >"$WORK/admin-acl.log"
  [[ "$(sql -c "SELECT count(*) FROM (VALUES ('reports223_admin'),('reports223_bridge')) AS roles(name)
     CROSS JOIN (VALUES ('report_schedules'),('report_schedule_deliveries'),('background_jobs')) AS objects(name)
     WHERE has_table_privilege(roles.name,objects.name,'SELECT,INSERT,UPDATE,DELETE')")" == 0 ]]
  echo "Puente Admin: permisos sobre programaciones, entregas y archivos denegados"
fi

cd "$ROOT/backend"
export RUN_REPORT_SCHEDULE_TESTS=1 DOTENV_CONFIG_PATH=/dev/null
export JWT_SECRET=scheduled-report-synthetic-local-harness-only
export REPORT_SCHEDULE_SEED_DATABASE_URL="$URL"
export DATABASE_URL="postgresql://reports223_app@127.0.0.1:$PORT/reports223_test"
node --import tsx --test test/postgres-report-schedules.test.ts
RUN_POSTGRES_TESTS=1 APP_TEST_USE_TCP=1 node --import tsx --test --test-force-exit \
  test/postgres-reporting-suite.test.ts
# The existing export fixture purges tenants and requires the disposable fixture owner.
DATABASE_URL="$URL" RUN_POSTGRES_TESTS=1 APP_TEST_USE_TCP=1 node --import tsx --test --test-force-exit \
  test/postgres-data-export-integrity.test.ts
