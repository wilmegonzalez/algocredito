#!/usr/bin/env bash
# Real HTTP/auth/RLS + disposable PostgreSQL. Never loads backend/.env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore pg_dump psql node python3 sha256sum;do command -v "$tool" >/dev/null || { echo "NOT RUN: missing $tool";exit 1; };done
WORK="$(mktemp -d /tmp/algocredito-onboarding-e2e.capacity.XXXXXX)";chmod 700 "$WORK"
PORT="$((57700+RANDOM%250))";SERVER_PID=''
cleanup(){ if [[ -n "$SERVER_PID" ]];then kill "$SERVER_PID" 2>/dev/null||true;wait "$SERVER_PID" 2>/dev/null||true;fi;pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
mkdir "$WORK/socket"
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK/socket -c shared_buffers=64MB -c max_connections=50" -l "$WORK/pg.log" -w start >/dev/null
PG_PID="$(head -1 "$WORK/pg/postmaster.pid")"
createdb -h "$WORK/socket" -p "$PORT" onboarding_e2e_test
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/onboarding_e2e_test"
ARTIFACT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$ROOT/database/algocredito_baseline.json")"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$ADMIN" "$ROOT/database/$ARTIFACT"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE onboarding_runtime LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE onboarding_regulatory LOGIN NOSUPERUSER NOBYPASSRLS'
privileges(){ psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -v app_role=onboarding_runtime -v regulatory_role=onboarding_regulatory -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null; }
privileges
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1
export DATABASE_URL="postgresql://onboarding_runtime@127.0.0.1:$PORT/onboarding_e2e_test"
export REGULATORY_DATABASE_URL="postgresql://onboarding_regulatory@127.0.0.1:$PORT/onboarding_e2e_test"
export ACCOUNTS_E2E_ADMIN_DATABASE_URL="$ADMIN" ONBOARDING_E2E_WORK="$WORK"
export JWT_SECRET=capacity-isolated-tests-never-production-0000001
export ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 CAPACITY_FIXTURE_TENANTS=20 TRUST_PROXY=true
export DB_POOL_MAX=20 DB_CONNECTION_TIMEOUT_MS=2000
export DB_ADMISSION_MAX_ACTIVE=16 DB_ADMISSION_MAX_PER_TENANT=4
export DB_ADMISSION_MAX_QUEUED=128 DB_ADMISSION_MAX_QUEUED_PER_TENANT=8 DB_ADMISSION_WAIT_MS=500
export CAPACITY_TRANSPORT="${CAPACITY_TRANSPORT:-prepared}"
OUT="${CAPACITY_OUT_DIR:-$(mktemp -d /tmp/algocredito-capacity-results.XXXXXX)}";mkdir -p "$OUT";chmod 700 "$OUT"
CAPACITY_FAILED=0
MODES=(off on)
if [[ "${CAPACITY_INCLUDE_TUNED:-0}" == 1 ]];then MODES+=(tuned);fi
for mode in "${MODES[@]}";do
 if [[ "$mode" != off ]];then
  pg_restore --exit-on-error --clean --if-exists --no-owner --no-privileges --dbname="$ADMIN" "$WORK/checkpoint.backup" >/dev/null
  privileges
  export CAPACITY_REUSE_FIXTURES=1
 fi
 export DB_ADMISSION_ENABLED=false;[[ "$mode" == off ]]||export DB_ADMISSION_ENABLED=true
 if [[ "$mode" == tuned ]];then
  # Measured candidate only. No persistent configuration or pool size changes.
  export DB_ADMISSION_MAX_ACTIVE=20 DB_ADMISSION_MAX_PER_TENANT=4
  export DB_ADMISSION_MAX_QUEUED=1024 DB_ADMISSION_MAX_QUEUED_PER_TENANT=64 DB_ADMISSION_WAIT_MS=2000
 fi
 rm -f "$WORK/ready.json"
 (cd "$ROOT/backend";exec node --max-old-space-size=384 --import tsx test/fixtures/onboarding-e2e-server.ts > "$OUT/server-$mode.log" 2>&1)&
 SERVER_PID=$!
 for ((i=0;i<1200;i++));do [[ -f "$WORK/ready.json" ]]&&break;kill -0 "$SERVER_PID" 2>/dev/null||{ tail -15 "$OUT/server-$mode.log";exit 1; };sleep .1;done
 [[ -f "$WORK/ready.json" ]]||{ echo 'FAIL: fixture startup timeout';exit 1; }
 if [[ "$mode" == off ]];then pg_dump --format=custom --file="$WORK/checkpoint.backup" "$ADMIN";fi
 STATUS=0
 (cd "$ROOT/backend"; CAPACITY_MODE="$mode" CAPACITY_SERVER_PID="$SERVER_PID" CAPACITY_PG_PID="$PG_PID" CAPACITY_OUT="$OUT/$mode.json" node --max-old-space-size=256 --import tsx tools/capacity-http.ts) || STATUS=$?
 if [[ "$STATUS" == 2 ]];then CAPACITY_FAILED=1;elif [[ "$STATUS" != 0 ]];then exit "$STATUS";fi
 kill "$SERVER_PID";wait "$SERVER_PID" || true;SERVER_PID=''
done
echo 'COMPLETE: measurements saved; consult acceptance fields, not this process exit status, for capacity verdict.'
echo "Evidence: $OUT"
if [[ "$CAPACITY_FAILED" == 1 ]];then echo 'CAPACITY NO-GO: candidate criteria failed';exit 2;fi
