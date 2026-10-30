#!/usr/bin/env bash
# Same real PATCH/persistence assertions under the original Zod3 snapshot and current Zod4.
# Reference is isolated test material, never an application dependency or a live database.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REFERENCE="${1:?Indica el backend aislado anterior a la actualización}"
[[ "$REFERENCE" == /tmp/algocredito-zod3-reference.*/backend && -f "$REFERENCE/node_modules/zod/package.json" ]] || { echo 'Referencia no desechable';exit 64; }
[[ "$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).version" "$REFERENCE/node_modules/zod/package.json")" == 3.25.76 ]] || { echo 'Referencia no es Zod3.25.76';exit 64; }
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/algocredito-zod-pg.XXXXXX)";chmod 700 "$WORK"
PORT="$((59000+RANDOM%500))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
psql "postgresql://$(id -un)@127.0.0.1:$PORT/postgres" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE zod_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h127.0.0.1 -p "$PORT" -O zod_fixture algocredito_test
URL="postgresql://zod_fixture@127.0.0.1:$PORT/algocredito_test"
ARTIFACT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$ROOT/database/algocredito_baseline.json")"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --role=zod_fixture --dbname="$URL" "$ROOT/database/$ARTIFACT"
mkdir -p "$REFERENCE/test";cp "$ROOT/backend/test/postgres-zod-products.test.ts" "$REFERENCE/test/"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1 RUN_POSTGRES_TESTS=1
export DATABASE_URL="$URL" APP_TEST_DATABASE_URL="$URL" JWT_SECRET=zod-isolated-postgres-never-production-0001
for source in "$REFERENCE" "$ROOT/backend";do
 echo "Real PATCH persistence: Zod$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).version" "$source/node_modules/zod/package.json")"
 (cd "$source" && node --import tsx --test test/postgres-zod-products.test.ts)
done
