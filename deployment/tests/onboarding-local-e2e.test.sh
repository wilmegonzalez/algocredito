#!/usr/bin/env bash
# Disposable PostgreSQL + real local app. No .env or external provider access.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/algocredito-onboarding-e2e.XXXXXX)";chmod 700 "$WORK"
PORT="$((57000+RANDOM%800))";SERVER_PID=''
if [[ "${LOCAL_UI_PLAYWRIGHT_CONFIG:-}" == playwright.business-structure.config.ts ]]; then
  export BUSINESS_STRUCTURE_UI_E2E=1
elif [[ "${LOCAL_UI_PLAYWRIGHT_CONFIG:-}" == playwright.compliance.config.ts ]]; then
  export COMPLIANCE_SPLIT_UI_E2E=1
fi
if [[ "${COMPLIANCE_SPLIT_UI_E2E:-0}" == 1 || "${BUSINESS_STRUCTURE_UI_E2E:-0}" == 1 ]]; then
  # Todos los recorridos usan la misma IP de loopback y la misma instancia desechable.
  # Otros runners conservan los límites reales, incluidas las pruebas de rate limit.
  export API_RATE_LIMIT_MAX=2500 AUTH_RATE_LIMIT_MAX=150
fi
if [[ "${CASH_GUIDED_UI_E2E:-0}" == 1 ]]; then
  # Tres sesiones y varios perfiles de pantalla comparten la IP del arnés.
  export API_RATE_LIMIT_MAX=2500 AUTH_RATE_LIMIT_MAX=150
fi
cleanup(){ if [[ -n "$SERVER_PID" ]];then kill "$SERVER_PID" 2>/dev/null||true;wait "$SERVER_PID" 2>/dev/null||true;fi;pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
for tool in initdb pg_ctl createdb pg_restore psql node openssl;do command -v "$tool" >/dev/null || { echo "Falta $tool";exit 1; };done
BASELINE_DIR="${LOCAL_UI_BASELINE_DIRECTORY:-$ROOT/database}"
ARTIFACT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$BASELINE_DIR/algocredito_baseline.json")"
app_baseline_artifact_verified "$BASELINE_DIR" "$ARTIFACT"
mkdir "$WORK/socket"
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket -h 127.0.0.1" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" onboarding_e2e_test
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/onboarding_e2e_test"
pg_restore --exit-on-error --dbname="$ADMIN" "$BASELINE_DIR/$ARTIFACT"
if [[ "${REPORT_OBLIGATION_222_TEST:-0}" == 1 ]]; then
  export EXPECTED_SCHEMA_VERSION=222 LOCAL_UI_DEVELOPMENT=1
  source "$ROOT/deployment/tests/lib/apply-bank-statement-221.sh"
  apply_report_obligation_222 "$ADMIN" "$ROOT"
elif [[ "${BANK_STATEMENT_221_TEST:-0}" == 1 ]]; then
  export EXPECTED_SCHEMA_VERSION=221 LOCAL_UI_DEVELOPMENT=1
  source "$ROOT/deployment/tests/lib/apply-bank-statement-221.sh"
  apply_bank_statement_221 "$ADMIN" "$ROOT"
elif [[ "${REPORT_COLLECTION_220_TEST:-0}" == 1 ]]; then
  for cycle in 1 2; do
    for phase in preflight upgrade verify; do
      psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/staged/r24c-220/algocredito_${phase}_220_collection_methodology.sql"
    done
  done
fi
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE onboarding_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
REGULATORY_ARGS=();REGULATORY_URL=''
# Cuentas de Clientes (161): importación firmada solo por un rol regulatorio separado del runtime.
if [[ "${ACCOUNTS_UI_E2E:-0}" == 1 ]];then
  psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE onboarding_regulatory LOGIN NOSUPERUSER NOBYPASSRLS'
  REGULATORY_ARGS=(-v regulatory_role=onboarding_regulatory)
  REGULATORY_URL="postgresql://onboarding_regulatory@127.0.0.1:$PORT/onboarding_e2e_test"
fi
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -v app_role=onboarding_runtime ${REGULATORY_ARGS[@]+"${REGULATORY_ARGS[@]}"} -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
URL="postgresql://onboarding_runtime@127.0.0.1:$PORT/onboarding_e2e_test"
# Fase 3A (173): la semilla integral prepara historia de intereses con la conexión administrativa
# de este clúster desechable (guardas deshabilitadas solo en esa transacción); el runtime sigue sin privilegios.
ADMIN_SEED_URL='';[[ "${ACCOUNTS_INTEGRATION_UI_E2E:-0}" == 1 ]]&&ADMIN_SEED_URL="$ADMIN"
BACKEND_TESTS=(test/postgres-onboarding.test.ts)
if [[ "${REPORT_OBLIGATION_222_TEST:-0}" == 1 ]]; then
  BACKEND_TESTS+=(test/postgres-report-obligation-evidence.test.ts)
fi
if [[ "${REPORT_COLLECTION_220_TEST:-0}" == 1 ]]; then
  BACKEND_TESTS+=(test/postgres-report-collection-cohorts.test.ts)
fi
if [[ "${BANK_STATEMENT_221_TEST:-0}" == 1 ]]; then
  BACKEND_TESTS+=(test/postgres-integral-bank-statement.test.ts)
fi
if [[ "${LOCAL_UI_CLIENT_INCOME:-0}" == 1 ]]; then
  BACKEND_TESTS+=(test/postgres-client-income.test.ts)
fi
(cd "$ROOT/backend"; DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_POSTGRES_TESTS=1 DATABASE_URL="$URL" JWT_SECRET=onboarding-local-tests-only-never-production-0001 node --import tsx --test --test-concurrency=1 "${BACKEND_TESTS[@]}")
if [[ "${ONBOARDING_TEST_PG_ONLY:-0}" == 1 ]];then exit 0;fi
if [[ "${LOCAL_UI_DEVELOPMENT:-0}" == 1 ]];then
  export LOCAL_UI_FRONTEND_DIST="$WORK/frontend/browser"
  (cd "$ROOT/frontend";npx ng build --configuration development --output-path "$WORK/frontend" > "$WORK/build.log" 2>&1)||{ tail -25 "$WORK/build.log";exit 1; }
  [[ -f "$LOCAL_UI_FRONTEND_DIST/index.html" ]]||{ echo "FAIL: frontend de desarrollo incompleto";exit 1; }
else
  (cd "$ROOT/frontend";npm run build -- --configuration production > "$WORK/build.log" 2>&1)||{ tail -25 "$WORK/build.log";exit 1; }
fi
# E2E_EDGE_HEADERS=1: la página recibe la CSP que pone Nginx en producción, generada desde su plantilla.
EDGE_CSP=''
if [[ "${E2E_EDGE_HEADERS:-0}" == 1 ]];then
  EDGE_CSP="$("${PYTHON:-python3}" "$ROOT/deployment/tests/lib/render-frontend-csp.py" "$ROOT/deployment/nginx/app.conf.j2")"||{ echo 'BLOQUEADO: E2E_EDGE_HEADERS necesita Jinja2 en PYTHON.';exit 1; }
  echo "CSP del borde: $EDGE_CSP"
fi
(cd "$ROOT/backend";exec env DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 DATABASE_URL="$URL" ${REGULATORY_URL:+REGULATORY_DATABASE_URL="$REGULATORY_URL"} ${ADMIN_SEED_URL:+ACCOUNTS_E2E_ADMIN_DATABASE_URL="$ADMIN_SEED_URL"} ${REGULATORY_URL:+ACCOUNTS_E2E_PLATFORM_DATABASE_URL="$ADMIN"} ${EDGE_CSP:+E2E_FRONTEND_CSP="$EDGE_CSP"} ONBOARDING_E2E_WORK="$WORK" JWT_SECRET=onboarding-local-e2e-signing-only-never-production-0001 node --import tsx test/fixtures/onboarding-e2e-server.ts > "$WORK/server.log" 2>&1)&
SERVER_PID=$!
for ((i=0;i<100;i++));do [[ -f "$WORK/ready.json" ]]&&break;kill -0 "$SERVER_PID" 2>/dev/null||{ tail -25 "$WORK/server.log";exit 1; };sleep .2;done
[[ -f "$WORK/ready.json" ]]||{ tail -25 "$WORK/server.log";exit 1; }
(cd "$ROOT/frontend"; ONBOARDING_E2E_WORK="$WORK" APP_E2E_DISPOSABLE_DATABASE_URL="$ADMIN" npx playwright test --config="${LOCAL_UI_PLAYWRIGHT_CONFIG:-playwright.onboarding.config.ts}" --output "$WORK/test-results" "$@")||{ tail -25 "$WORK/server.log";exit 1; }
echo 'Onboarding local E2E: PASS; only disposable data and loopback.'
