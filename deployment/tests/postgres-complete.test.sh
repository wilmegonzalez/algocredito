#!/usr/bin/env bash
# Entire canonical PostgreSQL runner in a new loopback-only, disposable cluster.
# Never reads .env or an existing DATABASE_URL; no production database access.
set -Eeuo pipefail
case "${R4_POSTGRES_TEST:-0}" in 0|1) ;; *) echo "R4_POSTGRES_TEST debe ser 0 o 1";exit 1;; esac
case "${POSTGRES_ACCOUNTS_EXTENDED:-0}" in 0|1) ;; *) echo "POSTGRES_ACCOUNTS_EXTENDED debe ser 0 o 1";exit 1;; esac
R4_TARGET="${R4_POSTGRES_TARGET:-223}"
case "$R4_TARGET" in 220|223|227|228) ;; *) echo 'R4_POSTGRES_TARGET debe ser 220, 223, 227 o 228.' >&2; exit 1;; esac
if [[ "$R4_TARGET" != 223 && ( "${R4_POSTGRES_TEST:-0}" != 1 || "${POSTGRES_ACCOUNTS_EXTENDED:-0}" != 0 ) ]]; then
  echo 'Los perfiles 220, 227 y 228 exigen R4_POSTGRES_TEST=1 sin POSTGRES_ACCOUNTS_EXTENDED.' >&2; exit 1
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
missing_prerequisite() {
  if [[ "$R4_TARGET" != 223 ]]; then echo "BLOQUEADA: $1" >&2; exit 1; fi
  echo "OMITIDA: $1"; exit 0
}
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || missing_prerequisite "falta $tool."
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || missing_prerequisite 'faltan dependencias backend (tsx).'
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
BASELINE_DIR="${POSTGRES_TEST_BASELINE_DIRECTORY:-$ROOT/database}"
ARTIFACT="$(python3 - "$BASELINE_DIR/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$BASELINE_DIR" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --role=ops_fixture \
  --dbname="$URL" "$BASELINE_DIR/$ARTIFACT"
if [[ "${R4_POSTGRES_TEST:-0}" == 1 ]]; then
  installed="$(psql "$URL" -XAtq -v ON_ERROR_STOP=1 -c 'SELECT max(version) FROM schema_migrations')"
  if [[ "$installed" == 217 && "$ARTIFACT" == algocredito_baseline_v217.backup ]]; then
    for ((version=218; version<=R4_TARGET; version++)); do
      for phase in preflight upgrade verify; do
        files=("$ROOT/database/algocredito_${phase}_${version}_"*.sql)
        [[ ${#files[@]} == 1 && -f "${files[0]}" ]] || {
          echo "Se esperaba un solo SQL de $phase para $version." >&2; exit 1;
        }
        psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "${files[0]}"
      done
    done
  elif [[ "$R4_TARGET" != 223 || "$installed" != 223 || "$ARTIFACT" != algocredito_baseline_v223.backup ]]; then
    echo 'R4 exige un baseline 217 verificado; el perfil legado admite también el 223 con ledger completo.' >&2; exit 1
  fi
  chain_valid="$(psql "$URL" -XAtq -v ON_ERROR_STOP=1 -v target="$R4_TARGET" <<'SQL'
SELECT (SELECT max(version) FROM schema_migrations) = :target AND NOT EXISTS (
    SELECT 1 FROM generate_series(217,:target) v(version)
    WHERE NOT EXISTS (SELECT 1 FROM schema_migrations m WHERE m.version=v.version)
);
SQL
)"
  [[ "$chain_valid" == t ]] || { echo "Cadena 217–$R4_TARGET incompleta." >&2; exit 1; }
  export EXPECTED_SCHEMA_VERSION="$R4_TARGET" REPORT_COLLECTION_220_TEST=1
  if [[ "$R4_TARGET" != 220 ]]; then
    export REPORT_OBLIGATION_222_TEST=1 BANK_STATEMENT_221_TEST=1 ECONOMIC_GROUP_PG_TEST=1 COLLATERAL_COVERAGE_TEST=1
  fi
elif [[ "${REPORT_OBLIGATION_222_TEST:-0}" == 1 ]]; then
  source "$ROOT/deployment/tests/lib/apply-bank-statement-221.sh"
  apply_report_obligation_222 "$URL" "$ROOT"
  export EXPECTED_SCHEMA_VERSION=222 REPORT_COLLECTION_220_TEST=1 BANK_STATEMENT_221_TEST=1 ECONOMIC_GROUP_PG_TEST=1 COLLATERAL_COVERAGE_TEST=1
elif [[ "${BANK_STATEMENT_221_TEST:-0}" == 1 ]]; then
  source "$ROOT/deployment/tests/lib/apply-bank-statement-221.sh"
  apply_bank_statement_221 "$URL" "$ROOT"
  export EXPECTED_SCHEMA_VERSION=221
fi
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=ops_accounts_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
export COMPLIANCE_TEST_SUPER_URL="${ADMIN%/*}/algocredito_test"
export ACCOUNTS_RUNTIME_DATABASE_URL="postgresql://ops_accounts_runtime@127.0.0.1:$PORT/algocredito_test"
cd "$ROOT/backend"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1
export DATABASE_URL=postgresql://build@127.0.0.1:1/build APP_TEST_DATABASE_URL="$URL"
export JWT_SECRET=operational-isolated-tests-never-production-0001
export ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
if [[ "$R4_TARGET" == 220 ]]; then
  DATABASE_URL="$URL" RUN_POSTGRES_TESTS=1 node --import tsx --test --test-concurrency=1 \
    test/postgres-customer-accounts-integration.test.ts test/postgres-disbursement-report.test.ts \
    test/postgres-loan-credit-assessment.test.ts
  exit 0
fi
if [[ "$R4_TARGET" -ge 227 ]]; then
  export EXTERNAL_INTEREST_224_TEST=1 EXTERNAL_INTEREST_225_TEST=1
  export EXTERNAL_INTEREST_226_TEST=1 EXTERNAL_INTEREST_227_TEST=1
  export LOCAL_UI_CLIENT_INCOME=1 REPORT_METHODOLOGY_TEST=1 REPORT_PORTFOLIO_CAPTURE_TEST=1
  # Only synthetic seeders receive this connection; authorization checks use the restricted runtime.
  export SECURITY_SWEEP_ADMIN_URL="$COMPLIANCE_TEST_SUPER_URL"
  export APP_TEST_RUNTIME_DATABASE_URL="$ACCOUNTS_RUNTIME_DATABASE_URL"
  node --import tsx --test test/external-interest-preparation.test.ts
fi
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


if [[ "${R4_POSTGRES_TEST:-0}" == 1 && "${POSTGRES_ACCOUNTS_EXTENDED:-0}" == 0 ]]; then
  RUN_REPORT_SCHEDULE_TESTS=1 REPORT_SCHEDULE_SEED_DATABASE_URL="$COMPLIANCE_TEST_SUPER_URL" \
    DATABASE_URL="$ACCOUNTS_RUNTIME_DATABASE_URL" node --import tsx --test test/postgres-report-schedules.test.ts
fi
