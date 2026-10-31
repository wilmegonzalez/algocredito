#!/usr/bin/env bash
# AlgoCrédito Admin (schema178) en un clúster PostgreSQL nuevo, solo loopback y
# desechable. Tres roles reales: dueño/migrador (siembra), runtime del API
# público y rol técnico del panel. Nunca lee backend/.env ni una base existente.
#
#   bash deployment/tests/admin-panel-local.test.sh
#   ADMIN_UI_E2E=1 bash deployment/tests/admin-panel-local.test.sh   # además Playwright (Chromium y WebKit)
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
SQL_DIR="${ADMIN_SQL_DIR:-$ROOT/database}"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'OMITIDA: faltan dependencias backend (tsx).'; exit 0; }
WORK="$(mktemp -d /tmp/algocredito-admin.XXXXXX)"
chmod 700 "$WORK"
PORT="$((59500 + RANDOM % 400))"
cleanup() {
  [[ -n "${ADMIN_PID:-}" ]] && kill "$ADMIN_PID" 2>/dev/null || true
  [[ -n "${UI_PID:-}" ]] && kill "$UI_PID" 2>/dev/null || true
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
SUPER="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$SUPER" -Xq -v ON_ERROR_STOP=1 -c \
  'CREATE ROLE adm_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_panel LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_admin_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_bridge LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O adm_owner algocredito_main_test
OWNER_URL="postgresql://adm_owner@127.0.0.1:$PORT/algocredito_main_test"
ARTIFACT=algocredito_baseline_v178.backup
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT" || exit 1
pg_restore --exit-on-error --no-owner --no-privileges --role=adm_owner --dbname="$OWNER_URL" "$ROOT/database/$ARTIFACT"
for step in preflight upgrade verify;do
 psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_${step}_179_independent_admin_database.sql"
done
for step in preflight upgrade verify;do
 psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_${step}_180_savings_platform_eligibility.sql"
done
createdb -h 127.0.0.1 -p "$PORT" -O adm_admin_owner algocredito_admin_test
ADMIN_OWNER_URL="postgresql://adm_admin_owner@127.0.0.1:$PORT/algocredito_admin_test"
ADMIN_MIGRATION_DATABASE_URL="$ADMIN_OWNER_URL" bash "$ROOT/deployment/admin/scripts/migrate-admin.sh"
ADMIN_MIGRATION_DATABASE_URL="$ADMIN_OWNER_URL" bash "$ROOT/deployment/admin/scripts/migrate-admin.sh"
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=adm_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >"$WORK/runtime.log"
psql "$ADMIN_OWNER_URL" -Xq -v ON_ERROR_STOP=1 -v admin_role=adm_panel -v app_role=adm_runtime -f "$ROOT/deployment/scripts/lib/admin-privileges.sql" >"$WORK/admin.log"
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -v integration_role=adm_bridge -v admin_role=adm_panel -v app_role=adm_runtime -f "$ROOT/deployment/scripts/lib/admin-integration-privileges.sql" > "$WORK/bridge.log"
psql "$SUPER" -Xq -v ON_ERROR_STOP=1 -v main_database=algocredito_main_test -v admin_database=algocredito_admin_test -v app_role=adm_runtime -v admin_role=adm_panel -v integration_role=adm_bridge -f "$ROOT/deployment/admin/scripts/database-connect-isolation.sql" > "$WORK/connect.log"
# Negativos del script de privilegios: el panel no puede ser el runtime ni el dueño.
if psql "$ADMIN_OWNER_URL" -Xq -v ON_ERROR_STOP=1 -v admin_role=adm_runtime -v app_role=adm_runtime -f "$ROOT/deployment/scripts/lib/admin-privileges.sql" >/dev/null 2>&1; then
  echo 'FAIL: admin-privileges aceptó el rol runtime como rol del panel.'; exit 1
fi
if psql "$ADMIN_OWNER_URL" -Xq -v ON_ERROR_STOP=1 -v admin_role=adm_admin_owner -v app_role=adm_runtime -f "$ROOT/deployment/scripts/lib/admin-privileges.sql" >/dev/null 2>&1; then
  echo 'FAIL: admin-privileges aceptó al dueño como rol del panel.'; exit 1
fi
echo 'PASS: privilegios separados (runtime, panel) y negativos del script.'

mkdir -p "$WORK/mail" "$WORK/files"
KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_ADMIN_POSTGRES_TESTS=1
export ADMIN_DATABASE_URL="postgresql://adm_panel@127.0.0.1:$PORT/algocredito_admin_test"
export ADMIN_INTEGRATION_DATABASE_URL="postgresql://adm_bridge@127.0.0.1:$PORT/algocredito_main_test"
export ADMIN_TEST_ADMIN_OWNER_URL="$ADMIN_OWNER_URL"
export ADMIN_TEST_OWNER_URL="$OWNER_URL" ADMIN_TEST_RUNTIME_URL="postgresql://adm_runtime@127.0.0.1:$PORT/algocredito_main_test"
export ADMIN_MFA_ENCRYPTION_KEY="$KEY" ADMIN_PUBLIC_ORIGIN=http://localhost:4320 ADMIN_PUBLIC_WEB_URL=http://127.0.0.1:4200
export PLATFORM_MAIL_MODE=spool PLATFORM_MAIL_SPOOL_DIR="$WORK/mail" FILE_STORAGE_ROOT="$WORK/files"
export ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
cd "$ROOT/backend"
node --import tsx --test --test-concurrency=1 test/postgres-admin-panel.test.ts test/postgres-admin-passkeys.test.ts test/postgres-admin-savings-eligibility.test.ts

if [[ "${ADMIN_UI_E2E:-0}" == "1" ]]; then
  if [[ "${ADMIN_E2E_DISABLED_MAIL:-0}" == 1 ]];then export PLATFORM_MAIL_MODE=disabled;fi
  ADMIN_E2E_PORT="${ADMIN_E2E_API_PORT:-4391}"
  # La matriz ampliada supera veinte ingresos desde la misma IP; no cambia el límite real.
  export ADMIN_AUTH_RATE_LIMIT_MAX=200
  export ADMIN_PORT="$ADMIN_E2E_PORT" ADMIN_PUBLIC_ORIGIN="http://localhost:${ADMIN_E2E_UI_PORT:-4392}"
  node --import tsx test/fixtures/admin-e2e-seed.ts > "$WORK/admin-e2e.json"
  node --import tsx src/admin/server.ts > "$WORK/admin-api.log" 2>&1 &
  ADMIN_PID=$!
  for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$ADMIN_E2E_PORT/admin-api/health" >/dev/null 2>&1 && break; sleep 0.5; done
  cd "$ROOT/frontend/admin"
  ADMIN_E2E_FIXTURE="$WORK/admin-e2e.json" ADMIN_E2E_API_PORT="$ADMIN_E2E_PORT" ADMIN_E2E_UI_PORT="${ADMIN_E2E_UI_PORT:-4392}" \
    ../node_modules/.bin/playwright test --config playwright.config.ts --output "${ADMIN_E2E_OUTPUT:-$WORK/playwright}" \
    ${ADMIN_E2E_PROJECT:+--project "$ADMIN_E2E_PROJECT"}
fi
