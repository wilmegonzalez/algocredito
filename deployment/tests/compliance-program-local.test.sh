#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
source deployment/scripts/lib/migration-policy.sh
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v204.backup
WORK="$(mktemp -d /tmp/algocredito-c7-local.XXXXXX)"
PORT=$((55800 + RANDOM % 850))
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable
initdb -D "$WORK/pg" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/server.log" -w start >/dev/null
super="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$super" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE c7_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE c7_runtime LOGIN NOSUPERUSER NOBYPASSRLS;'
createdb -h 127.0.0.1 -p "$PORT" -O c7_migrator c7
owner="postgresql://c7_migrator@127.0.0.1:$PORT/c7"
runtime="postgresql://c7_runtime@127.0.0.1:$PORT/c7"
pg_restore --no-owner --no-privileges --exit-on-error -d "$owner" database/algocredito_baseline_v204.backup
psql "$owner" -Xq -v ON_ERROR_STOP=1 -v app_role=c7_runtime -f deployment/scripts/lib/runtime-privileges.sql >/dev/null
cd backend
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_POSTGRES_TESTS=1 \
  COMPLIANCE_TEST_SUPER_URL="${super%/*}/c7" DATABASE_URL="$runtime" JWT_SECRET=c7-disposable-local-checks-not-for-deployment-0001 \
  node --import tsx --test test/postgres-compliance-program.test.ts
