#!/usr/bin/env bash
# Entire canonical PostgreSQL runner in a new loopback-only, disposable cluster.
# Never reads .env or an existing DATABASE_URL; no production database access.
set -Eeuo pipefail
case "${POSTGRES_ACCOUNTS_EXTENDED:-0}" in 0|1) ;; *) echo "POSTGRES_ACCOUNTS_EXTENDED debe ser 0 o 1";exit 1;; esac
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'OMITIDA: faltan dependencias backend (tsx).'; exit 0; }
WORK="$(mktemp -d /tmp/algocredito-ops-pg.XXXXXX)"
chmod 700 "$WORK"
PORT="$((59000 + RANDOM % 500))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
# Avoid macOS Kerberos negotiation for this temporary trusted loopback cluster.
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c \
  'CREATE ROLE ops_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE ops_accounts_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O ops_fixture algocredito_test
URL="postgresql://ops_fixture@127.0.0.1:$PORT/algocredito_test"
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --role=ops_fixture \
  --dbname="$URL" "$ROOT/database/$ARTIFACT"
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=ops_accounts_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
export ACCOUNTS_RUNTIME_DATABASE_URL="postgresql://ops_accounts_runtime@127.0.0.1:$PORT/algocredito_test"
cd "$ROOT/backend"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1
export DATABASE_URL=postgresql://build@127.0.0.1:1/build APP_TEST_DATABASE_URL="$URL"
export JWT_SECRET=operational-isolated-tests-never-production-0001
export ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
if [[ "${POSTGRES_ACCOUNTS_EXTENDED:-0}" == 1 ]];then
  # Clock/history fixtures only: the app still uses the restricted owner role above.
  export SECURITY_SWEEP_ADMIN_URL="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test"
  DATABASE_URL="$URL" RUN_POSTGRES_TESTS=1 node --import tsx --test --test-concurrency=1 \
    test/postgres-customer-accounts-bank-deposits.test.ts test/postgres-customer-accounts-dashboard.test.ts \
    test/postgres-customer-accounts-dormancy.test.ts test/postgres-customer-accounts-fees.test.ts \
    test/postgres-customer-accounts-movements-report.test.ts
else
  node scripts/run-postgres-tests.mjs
fi
