#!/usr/bin/env bash
# Operadora única177: clúster desechable loopback. Nunca lee .env ni PostgreSQL persistente.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "Falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-issuer-coherence.XXXXXX)"; chmod 700 "$WORK"
PORT="$((59100+RANDOM%300))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
unset REGULATORY_DATABASE_URL MIGRATION_DATABASE_URL
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE issuer_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;CREATE ROLE issuer_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O issuer_fixture algocredito_test
URL="postgresql://issuer_fixture@127.0.0.1:$PORT/algocredito_test"
ARTIFACT=algocredito_baseline_v176.backup
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --role=issuer_fixture --dbname="$URL" "$ROOT/database/$ARTIFACT"
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=issuer_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
export ACCOUNTS_RUNTIME_DATABASE_URL="postgresql://issuer_runtime@127.0.0.1:$PORT/algocredito_test"
export APP_TEST_DATABASE_URL="$URL" APP_TEST_DISPOSABLE_DATABASE=1 DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test RUN_POSTGRES_TESTS=1 APP_TEST_USE_TCP=1
export DATABASE_URL="$URL" JWT_SECRET=issuer-isolated-tests-never-production-0001
export ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
if [[ "${OPERATOR_RED_ONLY:-0}" != 1 ]];then
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_177_single_financial_operator.sql"
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_177_single_financial_operator.sql"
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_177_single_financial_operator.sql"
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=issuer_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime177.log"
fi
cd "$ROOT/backend"
node --import tsx --test --test-concurrency=1 test/postgres-single-financial-operator.test.ts test/postgres-account-institution-links.test.ts
