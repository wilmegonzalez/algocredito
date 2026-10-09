#!/usr/bin/env bash
# Real browser/API WebAuthn workflow with a loopback-only, disposable PostgreSQL cluster.
# Never reads .env or an existing DATABASE_URL; no production database access.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool."; exit 1; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'BLOQUEADO: faltan dependencias backend (tsx).'; exit 1; }
[[ -f "$ROOT/frontend/dist/algocredito-frontend/index.html" ]] || { echo "BLOQUEADO: genera el build frontend de producción."; exit 1; }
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
  'CREATE ROLE ops_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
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
cd "$ROOT/backend"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1
export DATABASE_URL=postgresql://build@127.0.0.1:1/build APP_TEST_DATABASE_URL="$URL"
export JWT_SECRET=operational-isolated-tests-never-production-0001
export ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
export RUN_POSTGRES_TESTS=1 DATABASE_URL="$URL"
export APP_PASSKEY_E2E=1 APP_PASSKEY_E2E_PORT="$((57500 + RANDOM % 400))"
export WEB_URL="http://localhost:$APP_PASSKEY_E2E_PORT"
export APP_PASSKEY_E2E_URL="$WEB_URL"
node --import tsx test/passkeys-browser-harness.ts >"$WORK/harness.log" 2>&1 &
HARNESS_PID=$!
trap 'kill "$HARNESS_PID" 2>/dev/null || true; wait "$HARNESS_PID" 2>/dev/null || true; cleanup' EXIT
for attempt in {1..60}; do
  if curl -fsS "$WEB_URL/__passkey-test/fixture" >/dev/null 2>&1; then break; fi
  kill -0 "$HARNESS_PID" 2>/dev/null || { cat "$WORK/harness.log"; exit 1; }
  sleep 1
done
cd "$ROOT/frontend"
npx playwright test --config playwright.passkeys.config.ts "$@"
