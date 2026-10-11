#!/usr/bin/env bash
# Official backup.sh + restore.sh --test, real PostgreSQL, synthetic data only.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore pg_dump psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
WORK="$(mktemp -d /tmp/algocredito-restore-runtime.XXXXXX)"
chmod 700 "$WORK"
PORT="$((59500 + RANDOM % 300))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE restore_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE restore_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE restore_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
CREATE ROLE restore_tester LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE restore_source OWNER restore_migrator;
SQL
SOURCE_URL="postgresql://restore_migrator@127.0.0.1:$PORT/restore_source"
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$SOURCE_URL" "$ROOT/database/$ARTIFACT"
psql "$SOURCE_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=restore_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
psql "$SOURCE_URL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
GRANT USAGE ON SCHEMA public TO restore_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO restore_reader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO restore_reader;
BEGIN;
SELECT set_config('app.tenant_id','00000000-0000-4000-8000-000000000001',true);
INSERT INTO organizations(id,name,slug) VALUES('00000000-0000-4000-8000-000000000001','Restore fixture','restore-fixture');
INSERT INTO branches(tenant_id,name,code,timezone) VALUES('00000000-0000-4000-8000-000000000001','Restore branch','RESTORE','America/Santo_Domingo');
-- H15-02: official backup/restore includes multiple immutable snapshots and reopen metadata.
DO $$ BEGIN
 IF to_regclass('public.operational_day_closing_rounds') IS NOT NULL THEN
  INSERT INTO operational_day_closures(tenant_id,operational_date,closed_by,summary)
   VALUES('00000000-0000-4000-8000-000000000001','2001-12-31','22222222-2222-4222-8222-222222222152',
    '{"collectedAmounts":[{"currency":"DOP","amount":"100.25"},{"currency":"USD","amount":"9.50"}]}');
  UPDATE operational_day_closures SET status='REOPENED',reopened_by=closed_by,reopened_at=now(),reopen_reason='Synthetic restore reopening'
   WHERE tenant_id='00000000-0000-4000-8000-000000000001' AND operational_date='2001-12-31';
  UPDATE operational_day_closures SET status='CLOSED',reopened_by=NULL,reopened_at=NULL,reopen_reason=NULL,closed_at=now(),summary='{"confirmedPayments":3}'
   WHERE tenant_id='00000000-0000-4000-8000-000000000001' AND operational_date='2001-12-31';
 END IF;
END $$;
COMMIT;
SQL
mkdir -p "$WORK/root/etc/algocredito" "$WORK/root/var/lib/algocredito" "$WORK/bin"
printf 'DATABASE_URL=postgresql://restore_reader@127.0.0.1:%s/restore_source\n' "$PORT" > "$WORK/backup.env"
printf 'DATABASE_URL=postgresql://restore_tester@127.0.0.1:%s/postgres\n' "$PORT" > "$WORK/restore.env"
chmod 600 "$WORK"/*.env
export APP_ROOT_PREFIX="$WORK/root" APP_BACKUP_ENV_FILE="$WORK/backup.env"
export APP_BACKUP_ROOT="$WORK/backups" BACKUP_STATUS_PATH="$WORK/root/var/lib/algocredito/backup-status.json"
printf 'Inicio backup/restore aislado: %s\n' "$(date -u +%FT%TZ)"
bash "$ROOT/deployment/scripts/backup.sh" --database
DUMP="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).databaseDump' "$BACKUP_STATUS_PATH")"
[[ -s "$DUMP" && -s "$DUMP.sha256" ]]
export OPS_RESTORE_WORK="$WORK" OPS_RESTORE_ROOT="$ROOT" OPS_RESTORE_PORT="$PORT"
export OPS_REAL_PG_RESTORE="$(command -v pg_restore)"
python3 "$ROOT/deployment/tests/restore-runtime-check.py" --snapshot "$SOURCE_URL"
cat > "$WORK/bin/pg_restore" <<'SH'
#!/usr/bin/env bash
exec python3 "$OPS_RESTORE_ROOT/deployment/tests/restore-runtime-check.py" "$@"
SH
chmod 700 "$WORK/bin/pg_restore"
PATH="$WORK/bin:$PATH" bash "$ROOT/deployment/scripts/restore.sh" --test "$DUMP" --env "$WORK/restore.env"
python3 - "$BACKUP_STATUS_PATH" "$WORK/verified.json" "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
state=json.load(open(sys.argv[1])); proof=json.load(open(sys.argv[2]))
expected=json.load(open(sys.argv[3]))['baselineVersion']
assert state['lastBackupOk'] is True and state['restoreTestedAt'] and state['restoreTestedSchemaVersion']==expected
assert proof['runtimeConnected'] and proof['schema']==expected
print(f'PASS restore: schema {expected}, constraints/RLS/policies/sequences/data/ownership/grants, conexión runtime real')
PY
[[ "$(psql "$ADMIN" -XAtqc "SELECT count(*) FROM pg_database WHERE datname LIKE 'algocredito_restore_test_%'")" == 0 ]]
printf 'Fin backup/restore aislado: %s — PASS, base temporal eliminada\n' "$(date -u +%FT%TZ)"
