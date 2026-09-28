#!/usr/bin/env bash
# Upgrade real desde el baseline distribuido anterior a la versión 141.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/algocredito-upgrade-141.XXXXXX)"
PORT="$((56000 + RANDOM % 1000))"
mkdir -p "$WORK/socket"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
for executable in initdb pg_ctl createdb pg_restore psql sha256sum; do
  command -v "$executable" >/dev/null
done
cd "$ROOT/database"
sha256sum --check algocredito_baseline_v140.backup.sha256
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_upgrade_141_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_upgrade_141_test?host=$WORK/socket"
pg_restore --dbname="$URL" algocredito_baseline_v140.backup
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 140 ]]
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f algocredito_upgrade_141_operational_accounting.sql
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f algocredito_verify_141_operational_accounting.sql
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 141 ]]
psql "$URL" -X -v ON_ERROR_STOP=1 -q -c \
  'CREATE ROLE algocredito_141_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -v app_role=algocredito_141_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql"
[[ "$(psql "$URL" -Atqc "SELECT has_table_privilege('algocredito_141_runtime','accounting_operational_expenses','INSERT') AND has_table_privilege('algocredito_141_runtime','accounting_bank_reconciliations','UPDATE') AND NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname='algocredito_141_runtime'")" == t ]]
echo 'Upgrade 140 → 141 OK'
