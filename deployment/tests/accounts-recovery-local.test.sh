#!/usr/bin/env bash
# Complete synthetic financial recovery with the official backup/restore tools.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore pg_dump psql node python3 sha256sum;do command -v "$tool" >/dev/null||exit 1;done
WORK="$(mktemp -d /tmp/algocredito-onboarding-e2e.recovery.XXXXXX)";chmod 700 "$WORK"
PORT="$((57500+RANDOM%100))";PORT2="$((57900+RANDOM%100))";SERVER_PID=''
cleanup(){ if [[ -n "$SERVER_PID" ]];then kill "$SERVER_PID" 2>/dev/null||true;wait "$SERVER_PID" 2>/dev/null||true;fi;for d in pg pg2;do pg_ctl -D "$WORK/$d" stop -m immediate >/dev/null 2>&1||true;done;rm -rf "$WORK"; };trap cleanup EXIT
trap 'exit 130' INT;trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
for pair in "pg:$PORT" "pg2:$PORT2";do
 dir="${pair%:*}";p="${pair#*:}"
 initdb -D "$WORK/$dir" --auth=trust --no-locale -E UTF8 >/dev/null
 pg_ctl -D "$WORK/$dir" -o "-F -p $p -h 127.0.0.1 -k $WORK -c shared_buffers=32MB -c max_connections=40" -l "$WORK/$dir.log" -w start >/dev/null
 psql "postgresql://$(id -un)@127.0.0.1:$p/postgres" -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE recovery_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE onboarding_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE onboarding_regulatory LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE recovery_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
CREATE DATABASE onboarding_e2e_test OWNER recovery_owner;
SQL
done
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/onboarding_e2e_test"
SOURCE="postgresql://recovery_owner@127.0.0.1:$PORT/onboarding_e2e_test"
EXPECTED="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["baselineVersion"])' "$ROOT/database/algocredito_baseline.json")"
ARTIFACT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$ROOT/database/algocredito_baseline.json")"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$SOURCE" "$ROOT/database/$ARTIFACT"
psql "$SOURCE" -Xq -v ON_ERROR_STOP=1 -v app_role=onboarding_runtime -v regulatory_role=onboarding_regulatory -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
psql "$SOURCE" -Xq -v ON_ERROR_STOP=1 -c 'GRANT USAGE ON SCHEMA public TO recovery_backup;GRANT SELECT ON ALL TABLES IN SCHEMA public TO recovery_backup;GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO recovery_backup'
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1
export FILE_STORAGE_ROOT="$WORK/private-files"
export DATABASE_URL="postgresql://onboarding_runtime@127.0.0.1:$PORT/onboarding_e2e_test"
export REGULATORY_DATABASE_URL="postgresql://onboarding_regulatory@127.0.0.1:$PORT/onboarding_e2e_test"
export ACCOUNTS_E2E_ADMIN_DATABASE_URL="$ADMIN" ONBOARDING_E2E_WORK="$WORK"
# 180: la siembra simula la decisión de Admin con el contrato del puente, solo en este clúster.
export ACCOUNTS_E2E_PLATFORM_DATABASE_URL="$ADMIN"
export JWT_SECRET=recovery-isolated-tests-never-production-000001
export ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 ACCOUNTS_RECOVERY_FIXTURE=1
(cd "$ROOT/backend";exec node --max-old-space-size=384 --import tsx test/fixtures/onboarding-e2e-server.ts > "$WORK/server.log" 2>&1)&SERVER_PID=$!
for ((i=0;i<1200;i++));do [[ -f "$WORK/ready.json" ]]&&break;kill -0 "$SERVER_PID" 2>/dev/null||{ tail -25 "$WORK/server.log";exit 1; };sleep .1;done
[[ -f "$WORK/ready.json" ]]||{ echo 'FAIL fixture timeout';exit 1; }
kill "$SERVER_PID";wait "$SERVER_PID"||true;SERVER_PID=''
(cd "$ROOT/backend";node --max-old-space-size=384 --import tsx test/fixtures/accounts-recovery.ts prepare)
mkdir -p "$WORK/root/var/lib/algocredito" "$WORK/private-files" "$WORK/restored-files"
printf 'Synthetic signed consent archive - no real personal data\n' > "$WORK/private-files/consent.txt"
printf 'DATABASE_URL=postgresql://recovery_backup@127.0.0.1:%s/onboarding_e2e_test\nFILE_STORAGE_ROOT=%s/private-files\n' "$PORT" "$WORK" > "$WORK/backup.env"
printf 'DATABASE_URL=postgresql://recovery_owner@127.0.0.1:%s/onboarding_e2e_test\nAPP_DB_ROLE=onboarding_runtime\nAPP_DB_REGULATORY_ROLE=onboarding_regulatory\n' "$PORT2" > "$WORK/restore.env"
chmod 600 "$WORK"/*.env
export APP_ROOT_PREFIX="$WORK/root" APP_BACKUP_ENV_FILE="$WORK/backup.env" APP_BACKUP_ROOT="$WORK/backups" BACKUP_STATUS_PATH="$WORK/root/var/lib/algocredito/backup-status.json"
bash "$ROOT/deployment/scripts/backup.sh"
DUMP="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["databaseDump"])' "$BACKUP_STATUS_PATH")"
FILES="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["filesArchive"])' "$BACKUP_STATUS_PATH")"
(cd "$(dirname "$DUMP")";sha256sum --check "$(basename "$DUMP").sha256")
(cd "$(dirname "$FILES")";sha256sum --check "$(basename "$FILES").sha256")
printf 'RESTAURAR\n' | bash "$ROOT/deployment/scripts/restore.sh" --into-env "$WORK/restore.env" "$DUMP"
tar -xzf "$FILES" -C "$WORK/restored-files"
cmp "$WORK/private-files/consent.txt" "$WORK/restored-files/consent.txt"
export FILE_STORAGE_ROOT="$WORK/restored-files"
export DATABASE_URL="postgresql://onboarding_runtime@127.0.0.1:$PORT2/onboarding_e2e_test"
export REGULATORY_DATABASE_URL="postgresql://onboarding_regulatory@127.0.0.1:$PORT2/onboarding_e2e_test"
export ACCOUNTS_E2E_ADMIN_DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT2/onboarding_e2e_test"
(cd "$ROOT/backend";node --max-old-space-size=384 --import tsx test/fixtures/accounts-recovery.ts restore)
VERIFY="$(find "$ROOT/database" -maxdepth 1 -name "algocredito_verify_${EXPECTED}_*.sql")"
psql "postgresql://recovery_owner@127.0.0.1:$PORT2/onboarding_e2e_test" -Xq -v ON_ERROR_STOP=1 -f "$VERIFY" >/dev/null
# Normal API startup and actual workers, only after controlled pending recovery.
export SUBSCRIPTION_BILLING_AUTHORITY=LOCAL DEV_SUBSCRIPTION_SIMULATOR=true BILLING_PROVIDER=NONE
export REGULATORY_TRUST_FILE="$WORK/regulatory-trust.json" OPERATIONAL_SNAPSHOT_PATH="$WORK/ops/health.json"
export HOST=127.0.0.1 PORT="$((58350+RANDOM%100))"
(cd "$ROOT/backend";exec node --max-old-space-size=384 --import tsx src/server.ts > "$WORK/restarted-api.log" 2>&1)&SERVER_PID=$!
UP=0
for ((i=0;i<100;i++));do
 kill -0 "$SERVER_PID" 2>/dev/null||{ tail -20 "$WORK/restarted-api.log";exit 1; }
 if python3 "$ROOT/deployment/tools/accounts-readiness-probe.py" --url "http://127.0.0.1:$PORT/api/health/readiness" --expected-schema "$EXPECTED" --signal "$OPERATIONAL_SNAPSHOT_PATH" --state "$WORK/supervision/state.json" > "$WORK/supervision.json";then UP=1;break;fi
 sleep 1
done
[[ "$UP" == 1 ]]||{ cat "$WORK/supervision.json";tail -15 "$WORK/restarted-api.log";exit 1; }
echo "PASS actual API readiness 200/$EXPECTED, all four live workers, private read-only business signals; no bypass credentials in probe"
kill "$SERVER_PID";wait "$SERVER_PID"||true;SERVER_PID=''
if python3 "$ROOT/deployment/tools/accounts-readiness-probe.py" --url "http://127.0.0.1:$PORT/api/health/readiness" --expected-schema "$EXPECTED" --signal "$OPERATIONAL_SNAPSHOT_PATH" --state "$WORK/supervision/state.json" > "$WORK/stopped.json";then echo 'FAIL: stopped API accepted';exit 1;fi
python3 - "$WORK/stopped.json" <<'PY2'
import json,sys
assert 'API_UNAVAILABLE' in json.load(open(sys.argv[1]))['codes']
print('PASS independent monitor still runs after actual API termination')
PY2
printf 'PASS official full backup/checksums, restored private archive, separate precreated roles, schema verify, runtime services and financial worker recovery\n'
