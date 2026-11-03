#!/usr/bin/env bash
# Investigation only: original worker171 services on a disposable PostgreSQL17.
# Recovery regression: real SQL contention, scanner overlap and process crashes.
# Usage: INVESTIGATION_RUN=2 bash deployment/diagnostics/autodebit-25p02.sh
# Original suite: INVESTIGATION_SUITE=canonical INVESTIGATION_RUN=11 bash ...
# Never reads .env or an existing DATABASE_URL; no production database access.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EVIDENCE="${INVESTIGATION_EVIDENCE_DIR:-$ROOT/artifacts/autodebit-25p02}"
mkdir -p "$EVIDENCE"
CASE_FILE=""
SUITE="${INVESTIGATION_SUITE:-controlled}"
[[ "$SUITE" == controlled || "$SUITE" == canonical ]] || { echo "ERROR: suite desconocida"; exit 1; }
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "ERROR: falta $tool."; exit 1; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'ERROR: faltan dependencias backend (tsx).'; exit 1; }
WORK="$(mktemp -d /tmp/algocredito-ops-pg.XXXXXX)"
chmod 700 "$WORK"
PORT="$((59000 + RANDOM % 500))"
cleanup() { [[ -z "$CASE_FILE" ]] || rm -f "$CASE_FILE"; cp "$WORK/pg.log" "$EVIDENCE/$SUITE-${INVESTIGATION_RUN:-1}-postgres.log" 2>/dev/null || true; pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
# Avoid macOS Kerberos negotiation for this temporary trusted loopback cluster.
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c log_error_verbosity=verbose -c log_lock_waits=on -c log_min_error_statement=error -c log_line_prefix='%m_%p_%x_%e_'" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c \
  'CREATE ROLE ops_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE ops_accounts_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
# Only in this new disposable cluster: allows deterministic victim selection.
# Canonical mode retains default deadlock_timeout and all original assertions.
if [[ "$SUITE" == controlled ]]; then
  psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c "GRANT SET ON PARAMETER deadlock_timeout TO ops_fixture"
fi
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
export RUN_POSTGRES_TESTS=1 DATABASE_URL="$URL"
if [[ "$SUITE" == canonical ]]; then
  node --import tsx --test test/postgres-customer-accounts-autodebit.test.ts
  exit
fi
export INVESTIGATION_ADMIN_URL="$ADMIN"
CASE_FILE="$(mktemp "$ROOT/backend/test/.autodebit-investigation.XXXXXX.ts")"
python3 - "$ROOT" "$CASE_FILE" <<'PYGEN'
from pathlib import Path
import sys
root=Path(sys.argv[1])
source=(root/'backend/test/postgres-customer-accounts-autodebit.test.ts').read_text()
boundary="  const w = await world('principal');"
if source.count(boundary) != 1: raise SystemExit('Canonical fixture boundary changed; inspect before adapting diagnostic.')
prefix=source.split(boundary)[0].replace("test('PostgreSQL 171: débitos automáticos de cuotas desde cuentas'", "test('Regression 171/172: SQL failures, ordered locks and crash recovery'")
Path(sys.argv[2]).write_text(prefix+(root/'deployment/diagnostics/fixtures/autodebit-25p02-scenarios.ts.inc').read_text())
PYGEN
# Assertions require durable retries, no25P02 and exactly one economic effect.
node --import tsx --test "$CASE_FILE"
