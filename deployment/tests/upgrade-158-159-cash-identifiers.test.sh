#!/usr/bin/env bash
# Source identifier guards under an actual nonowner, from a real 158 restore.
# Every resource is disposable, loopback only; no .env or persistent DB is used.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node; do command -v "$tool" >/dev/null || exit 69; done
WORK="$(mktemp -d /tmp/ac-cash159.XXXXXX)"; PORT="$((57000 + RANDOM % 900))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE cash159_owner LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE cash159_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O cash159_owner algocredito_test
URL="postgresql://cash159_owner@127.0.0.1:$PORT/algocredito_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v158.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v158.backup"
# Real migrator must refuse 159 without a maintenance window, before SQL.
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
STUB
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=postgresql://cash159_runtime@127.0.0.1:%s/algocredito_test\nAPP_DB_ROLE=cash159_runtime\n' "$PORT" > "$WORK/app.env"
if env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
  APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" \
  MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" "$ROOT/database" > "$WORK/window.log" 2>&1; then
  echo 'FAIL: migrator allowed 159 without maintenance'; exit 1
fi
grep -q 'declara que necesita ventana de mantenimiento' "$WORK/window.log" || { cat "$WORK/window.log"; exit 1; }
[[ "$(psql "$URL" -XAtqc 'SELECT max(version) FROM schema_migrations')" == 158 ]]
echo 'PASS: official migrator rejects 159 without maintenance; schema158 unchanged'
psql "$URL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
GRANT USAGE ON SCHEMA public TO cash159_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cash159_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cash159_runtime;
REVOKE INSERT, UPDATE, DELETE ON cash_cashier_sequences, cash_sequence_legacy_codes FROM cash159_runtime;
SQL
cd "$ROOT/backend"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1 RUN_POSTGRES_TESTS=1
export DATABASE_URL=postgresql://build@127.0.0.1:1/build APP_TEST_DATABASE_URL="$URL"
export CASH159_RUNTIME_URL="postgresql://cash159_runtime@127.0.0.1:$PORT/algocredito_test" CASH159_UPGRADE=1
export JWT_SECRET=identifier-isolated-test-never-production-0001 ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid
node --import tsx --test test/postgres-cash-identifier-guards.test.ts
