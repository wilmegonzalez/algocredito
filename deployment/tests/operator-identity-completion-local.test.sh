#!/usr/bin/env bash
# New loopback cluster only. No persistent database or private .env inputs.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-identity-completion.XXXXXX)";chmod 700 "$WORK"
PORT="$((60100+RANDOM%500))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE completion_owner LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE completion_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h127.0.0.1 -p "$PORT" -O completion_owner algocredito_test
URL="postgresql://completion_owner@127.0.0.1:$PORT/algocredito_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v181.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$URL" "$ROOT/database/algocredito_baseline_v181.backup"
DATABASE_URL="$URL" bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log"
# Literal repeated SQL, not just a migrator that skips recorded versions.
for v in 182 183;do
 upgrade=("$ROOT/database/algocredito_upgrade_${v}_"*.sql)
 verify=("$ROOT/database/algocredito_verify_${v}_"*.sql)
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "${upgrade[0]}"
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "${verify[0]}"
done
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=completion_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/privileges.log"
cd "$ROOT/backend"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1
export DATABASE_URL="$URL" APP_TEST_DATABASE_URL="$URL" OPERATOR_REPAIR_DATABASE_URL="$URL"
export OPERATOR_REPAIR_STORAGE="$WORK/files" ACCOUNTS_RUNTIME_DATABASE_URL="postgresql://completion_runtime@127.0.0.1:$PORT/algocredito_test"
export JWT_SECRET=identity-completion-synthetic-test-never-production-0001
node --import tsx test/fixtures/operator-identity-completion.ts
