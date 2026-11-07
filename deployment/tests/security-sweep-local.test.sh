#!/usr/bin/env bash
# Security sweep and boundaries with canonical runtime ACL and FORCE RLS: the
# application connects as a non-owner role without BYPASSRLS; fixture setup only
# uses the disposable administrator. No installed database or .env is read.
# Never reads .env or an existing DATABASE_URL; no production database access.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool."; exit 1; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'BLOQUEADO: faltan dependencias backend (tsx).'; exit 1; }
WORK="$(mktemp -d /tmp/algocredito-dashboard-runtime.XXXXXX)"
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
  'CREATE ROLE sweep_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE sweep_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O sweep_migrator algocredito_test
URL="postgresql://sweep_migrator@127.0.0.1:$PORT/algocredito_test"
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --role=sweep_migrator \
  --dbname="$URL" "$ROOT/database/$ARTIFACT"
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=sweep_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
export SECURITY_SWEEP_ADMIN_URL="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test"
# Solo para la limpieza de las suites: vaciar una empresa exige ser dueño de las tablas.
export SECURITY_SWEEP_OWNER_URL="$URL"
URL="postgresql://sweep_runtime@127.0.0.1:$PORT/algocredito_test"
cd "$ROOT/backend"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1
export DATABASE_URL="$URL" APP_TEST_DATABASE_URL="$URL" RUN_POSTGRES_TESTS=1
export JWT_SECRET=operational-isolated-tests-never-production-0001
export ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
# En serie, como el runner canónico: la limpieza como dueño toma cerrojos DDL sobre las tablas.
# shellcheck disable=SC2086
node --import tsx --test --test-concurrency=1 ${SECURITY_TEST_FILES:-test/postgres-security-sweep.test.ts test/postgres-security-client-scope.test.ts test/postgres-login-throttle.test.ts}
