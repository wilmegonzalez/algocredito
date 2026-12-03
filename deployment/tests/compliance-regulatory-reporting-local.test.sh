#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
source deployment/scripts/lib/migration-policy.sh
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v203.backup
WORK="$(mktemp -d /tmp/algocredito-c6-local.XXXXXX)"
PORT=$((55800 + RANDOM % 850))
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable
initdb -D "$WORK/pg" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/server.log" -w start >/dev/null
super="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$super" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE c6_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE c6_runtime LOGIN NOSUPERUSER NOBYPASSRLS;'
createdb -h 127.0.0.1 -p "$PORT" -O c6_migrator c6
owner="postgresql://c6_migrator@127.0.0.1:$PORT/c6"
runtime="postgresql://c6_runtime@127.0.0.1:$PORT/c6"
pg_restore --no-owner --no-privileges --exit-on-error -d "$owner" database/algocredito_baseline_v203.backup
psql "$owner" -Xq -v ON_ERROR_STOP=1 -v app_role=c6_runtime -f deployment/scripts/lib/runtime-privileges.sql >/dev/null
cd backend
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_POSTGRES_TESTS=1 RUN_C6_POSTGRES_TESTS=1 \
  COMPLIANCE_TEST_SUPER_URL="${super%/*}/c6" DATABASE_URL="$runtime" JWT_SECRET=c6-disposable-local-checks-not-for-deployment-0001 \
  node --import tsx --test test/postgres-compliance-investigations.test.ts
