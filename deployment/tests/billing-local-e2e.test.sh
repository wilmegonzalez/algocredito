#!/usr/bin/env bash
# Aplicación real + PostgreSQL efímero + simulador contractual de loopback.
# No lee .env, no contacta AlgoBack y no usa una base del operador.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
case "${BILLING_CARD_DELETION_GUARDS_ONLY:-0}" in
  0|1) ;;
  *) echo 'BILLING_CARD_DELETION_GUARDS_ONLY debe ser 0 o 1.'; exit 1 ;;
esac
case "${BILLING_HISTORY_ONLY:-0}" in 0|1) ;; *) echo 'BILLING_HISTORY_ONLY debe ser 0 o 1.'; exit 1 ;; esac
WORK="$(mktemp -d /tmp/algocredito-billing-e2e.XXXXXX)"
chmod 700 "$WORK"
PORT="$((58000 + RANDOM % 1000))"
SERVER_PID=''
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
for executable in initdb pg_ctl createdb pg_restore psql sha256sum node openssl; do
  command -v "$executable" >/dev/null || { echo "Falta $executable."; exit 1; }
done
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
mkdir "$WORK/socket"
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket -h 127.0.0.1" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" billing_e2e_test
DB_URL="postgresql://$(id -un)@127.0.0.1:$PORT/billing_e2e_test"
pg_restore --exit-on-error --dbname="$DB_URL" "$ROOT/database/$ARTIFACT"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -q -c 'CREATE ROLE billing_e2e_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -q -v app_role=billing_e2e_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
BILLING_TESTS=(test/postgres-billing-matrix.test.ts test/postgres-billing-recovery.test.ts test/postgres-billing-updated-contract.test.ts test/postgres-billing-terminal-recovery.test.ts)
if [[ "${BILLING_CARD_DELETION_GUARDS_ONLY:-0}" == 1 ]]; then
  BILLING_TESTS=(test/postgres-billing-card-deletion-guard.test.ts)
fi
if [[ "${BILLING_HISTORY_ONLY:-0}" == 1 ]]; then BILLING_TESTS=(test/postgres-billing-history-read.test.ts); fi
(
  cd "$ROOT/backend"
  DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_POSTGRES_TESTS=1 \
    DATABASE_URL="postgresql://billing_e2e_runtime@127.0.0.1:$PORT/billing_e2e_test" \
    JWT_SECRET='billing-e2e-ephemeral-signing-only-never-production-0001' \
    node --import tsx --test --test-concurrency=1 "${BILLING_TESTS[@]}"
)
if [[ "${BILLING_CARD_DELETION_GUARDS_ONLY:-0}" == 1 || "${BILLING_HISTORY_ONLY:-0}" == 1 ]]; then
  if [[ "${BILLING_HISTORY_ONLY:-0}" == 1 ]]; then
    echo 'Billing history: PASS; PostgreSQL desechable, sin build.'
  else
    echo 'Card deletion guards: PASS; solo PostgreSQL desechable, sin build ni baterías de recuperación.'
  fi
  exit 0
fi
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$WORK/key.pem" -out "$WORK/cert.pem" \
  -days 1 -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' >/dev/null 2>&1
if [[ "${BILLING_E2E_DEVELOPMENT:-0}" == 1 ]]; then
  # No release artefact or build-info mutation: serve a temporary development build.
  export BILLING_E2E_FRONTEND_DIR="$WORK/frontend/browser"
  (cd "$ROOT/frontend" && npx ng build --configuration development --output-path "$WORK/frontend" > "$WORK/build.log" 2>&1) || { tail -n 30 "$WORK/build.log"; exit 1; }
else
  (cd "$ROOT/frontend" && npm run build -- --configuration production > "$WORK/build.log" 2>&1) || { tail -n 30 "$WORK/build.log"; exit 1; }
fi
(
  cd "$ROOT/backend"
  exec env DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 \
    DATABASE_URL="postgresql://billing_e2e_runtime@127.0.0.1:$PORT/billing_e2e_test" \
    BILLING_E2E_WORK="$WORK" JWT_SECRET='billing-e2e-ephemeral-signing-only-never-production-0001' \
    node --import tsx test/fixtures/billing-e2e-server.ts > "$WORK/server.log" 2>&1
) &
SERVER_PID=$!
for ((attempt=0; attempt<100; attempt++)); do
  [[ -f "$WORK/ready.json" ]] && break
  kill -0 "$SERVER_PID" 2>/dev/null || { tail -n 30 "$WORK/server.log"; exit 1; }
  sleep 0.2
done
[[ -f "$WORK/ready.json" ]] || { tail -n 30 "$WORK/server.log"; exit 1; }
(
  cd "$ROOT/frontend"
  BILLING_E2E_WORK="$WORK" npx playwright test --config=playwright.billing.config.ts
) || { tail -n 35 "$WORK/server.log"; exit 1; }
if rg -q 'sp_local_|4111111111111111|"cvc"\s*:' "$WORK/server.log"; then
  echo 'FAIL: datos sensibles en log local'; exit 1
fi
echo 'Billing E2E local: PASS; simulador exclusivamente loopback, sin cobros reales.'
