#!/usr/bin/env bash
# Real HTTP payment registration, using an unprivileged runtime in a disposable
# cluster. Never reads .env, installed credentials, or an existing database.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl psql pg_restore pg_dump python3 sha256sum node; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-payment-runtime.XXXXXX)"
chmod 700 "$WORK"
PORT="$((58500 + RANDOM % 400))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE algocredito LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE algocredito_test OWNER algocredito;
CREATE DATABASE payment_restore_test OWNER algocredito_migrator;
SQL
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))['artifact']
assert v.startswith('algocredito_baseline_v') and v.endswith('.backup') and '/' not in v
print(v)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
export DATABASE_URL="postgresql://algocredito@127.0.0.1:$PORT/algocredito_test"
export PAYMENT_TEST_ADMIN_URL="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test"
export PAYMENT_TEST_MIGRATOR_URL="postgresql://algocredito_migrator@127.0.0.1:$PORT/algocredito_test"
export PAYMENT_TEST_WORK="$WORK" PAYMENT_TEST_DISPOSABLE=1
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$DATABASE_URL" "$ROOT/database/$ARTIFACT"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test JWT_SECRET=payment-permission-disposable-tests-only-0001
cd "$ROOT/backend"
node --import tsx --test test/helpers/payment-runtime-permissions.ts
