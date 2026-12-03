#!/usr/bin/env bash
# C5 only, on a fresh loopback cluster. No project environment files are read.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
source deployment/scripts/lib/migration-policy.sh
K1_DATABASE="${K1_DATABASE_DIRECTORY:-$ROOT/database}"
ARTIFACT=algocredito_baseline_v200.backup
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
for sql in preflight upgrade verify; do
  [[ -f "$K1_DATABASE/algocredito_${sql}_201_business_clients.sql" ]]     || { echo 'Indica en K1_DATABASE_DIRECTORY la ruta database de K1 (201).'; exit 1; }
done

WORK="$(mktemp -d /tmp/algocredito-c5-local.XXXXXX)"
PORT=$((54800 + RANDOM % 850))
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable
initdb -D "$WORK/pg" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/server.log" -w start >/dev/null
super="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$super" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE c5_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE c5_runtime LOGIN NOSUPERUSER NOBYPASSRLS;'
createdb -h 127.0.0.1 -p "$PORT" -O c5_migrator c5
migrator="postgresql://c5_migrator@127.0.0.1:$PORT/c5"
runtime="postgresql://c5_runtime@127.0.0.1:$PORT/c5"
pg_restore --no-owner --no-privileges --exit-on-error -d "$migrator" "database/$ARTIFACT"

apply(){
  local directory="$1" filename="$2"
  psql "$migrator" -Xq -v ON_ERROR_STOP=1 -f "$directory/algocredito_preflight_$filename.sql" \
    -f "$directory/algocredito_upgrade_$filename.sql" -f "$directory/algocredito_verify_$filename.sql"
}
apply "$K1_DATABASE" 201_business_clients
apply "$ROOT/database" 202_compliance_investigations
psql "$migrator" -Xq -v ON_ERROR_STOP=1 -f database/algocredito_upgrade_202_compliance_investigations.sql \
  -f database/algocredito_verify_202_compliance_investigations.sql
psql "$migrator" -Xq -v ON_ERROR_STOP=1 -v app_role=c5_runtime -f deployment/scripts/lib/runtime-privileges.sql >/dev/null

cd backend
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_POSTGRES_TESTS=1 EXPECTED_SCHEMA_VERSION=202 \
  COMPLIANCE_TEST_SUPER_URL="${super%/*}/c5" DATABASE_URL="$runtime" JWT_SECRET=c5-disposable-local-checks-not-for-deployment-0001 \
  node --import tsx --test test/postgres-compliance-investigations.test.ts
