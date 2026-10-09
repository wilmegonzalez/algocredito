#!/usr/bin/env bash
# Accounting privileges against the real baseline and canonical runtime grants.
# Loopback-only disposable cluster; never reads installed credentials or .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql python3 sha256sum rg; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool"; exit 0; }
done
WORK="$(mktemp -d /tmp/algocredito-accounting-roles.XXXXXX)"
chmod 700 "$WORK"
PORT="$((58000 + RANDOM % 400))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE acct_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE acct_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE acct_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
CREATE DATABASE algocredito_test OWNER acct_migrator;
SQL
MIGRATOR="postgresql://acct_migrator@127.0.0.1:$PORT/algocredito_test"
RUNTIME="postgresql://acct_runtime@127.0.0.1:$PORT/algocredito_test"
BACKUP="postgresql://acct_backup@127.0.0.1:$PORT/algocredito_test"
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
value=json.load(open(sys.argv[1]))['artifact']
assert value.startswith('algocredito_baseline_v') and value.endswith('.backup') and '/' not in value
print(value)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$MIGRATOR" "$ROOT/database/$ARTIFACT"
psql "$MIGRATOR" -Xq -v ON_ERROR_STOP=1 -v app_role=acct_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/grants.log"
psql "$MIGRATOR" -Xq -v ON_ERROR_STOP=1 <<'SQL'
GRANT USAGE ON SCHEMA public TO acct_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO acct_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO acct_backup;
BEGIN;
SELECT set_config('app.tenant_id','00000000-0000-4000-8000-000000000001',true);
INSERT INTO organizations(id,name,slug) VALUES ('00000000-0000-4000-8000-000000000001','Accounting role A','accounting-role-a');
INSERT INTO accounting_periods(tenant_id,period_start,period_end) VALUES ('00000000-0000-4000-8000-000000000001','2000-01-01','2000-01-31');
SELECT set_config('app.tenant_id','00000000-0000-4000-8000-000000000002',true);
INSERT INTO organizations(id,name,slug) VALUES ('00000000-0000-4000-8000-000000000002','Accounting role B','accounting-role-b');
INSERT INTO accounting_periods(tenant_id,period_start,period_end) VALUES ('00000000-0000-4000-8000-000000000002','2000-01-01','2000-01-31');
COMMIT;
SQL
sql() { psql "$1" -XAtq -v ON_ERROR_STOP=1 -c "$2"; }
[[ "$(sql "$RUNTIME" 'SELECT rolsuper::int||rolbypassrls::int::text||rolcreatedb::int::text||rolcreaterole::int::text FROM pg_roles WHERE rolname=current_user')" == 0000 ]]
[[ "$(sql "$RUNTIME" 'SELECT count(*) FROM accounting_periods')" == 0 ]]
for tenant in 00000000-0000-4000-8000-000000000001 00000000-0000-4000-8000-000000000002; do
  [[ "$(sql "$RUNTIME" "BEGIN; SET LOCAL app.tenant_id='$tenant'; SELECT count(*) FROM accounting_periods; ROLLBACK")" == 1 ]]
done
[[ "$(sql "$RUNTIME" "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'accounting_%' AND tableowner='acct_runtime'")" == 0 ]]
[[ "$(sql "$MIGRATOR" "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'accounting_%' AND tableowner<>'acct_migrator'")" == 0 ]]
deny() {
  if sql "$1" "$2" > "$WORK/denied.log" 2>&1; then echo 'FAIL operación privilegiada aceptada'; exit 1; fi
  rg -q 'permission denied|must be owner' "$WORK/denied.log"
}
deny "$RUNTIME" 'ALTER TABLE accounting_journal_entries DISABLE TRIGGER ALL'
deny "$RUNTIME" 'TRUNCATE accounting_journal_entries CASCADE'
deny "$RUNTIME" 'ALTER TABLE accounting_periods DISABLE ROW LEVEL SECURITY'
[[ "$(sql "$BACKUP" 'SELECT count(*) FROM accounting_periods')" == 2 ]]
deny "$BACKUP" 'DELETE FROM accounting_periods'
deny "$BACKUP" "INSERT INTO accounting_periods(tenant_id,period_start,period_end) VALUES ('00000000-0000-4000-8000-000000000001','2000-02-01','2000-02-29')"
[[ "$(sql "$BACKUP" "SELECT count(*) FROM pg_sequences WHERE schemaname='public' AND NOT has_sequence_privilege(format('%I.%I',schemaname,sequencename),'SELECT')")" == 0 ]]
echo 'PASS Accounting roles: runtime sin DDL/TRUNCATE/bypass ni ownership; RLS en dos tenants; migrator dueño; backup solo lectura y secuencias.'
