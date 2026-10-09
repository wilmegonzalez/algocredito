#!/usr/bin/env bash
# Disposable PostgreSQL; never uses the developer/production DATABASE_URL.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
DATABASE="$ROOT/database"
BACKEND="$ROOT/backend"
for tool in initdb pg_ctl createdb psql pg_dump pg_restore node python3 sha256sum; do
  command -v "$tool" >/dev/null || { printf 'Falta dependencia de prueba: %s\n' "$tool" >&2; exit 1; }
done
WORK="$(mktemp -d /tmp/algoback-p0.XXXXXX)"
PORT="$((57000 + RANDOM % 1000))"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m fast >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
initdb -D "$WORK/pg" -U p0_admin --auth=trust --no-locale --encoding=UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -l "$WORK/postgres.log" -o "-p $PORT -h 127.0.0.1 -k $WORK" -w start >/dev/null
export PGHOST="$WORK" PGPORT="$PORT" PGUSER=p0_admin PGOPTIONS='-c client_min_messages=warning'
MIGRATION="$DATABASE/algocredito_upgrade_106_algoback_billing_bridge.sql"
VERIFY="$DATABASE/algocredito_verify_106_algoback_billing_bridge.sql"
for database in upgrade rollback fresh; do createdb "$database"; done
for database in upgrade rollback; do
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -d "$database" \
    "$DATABASE/algocredito_baseline_v105.backup" >/dev/null
done
psql -X -v ON_ERROR_STOP=1 -d upgrade -c "INSERT INTO organizations(id,name,slug)
 VALUES ('10600000-0000-4000-8000-000000000001','P0 migration test','p0-migration-test');
 INSERT INTO subscriptions(tenant_id,plan_id,status)
 SELECT '10600000-0000-4000-8000-000000000001',id,'ACTIVE' FROM plans WHERE code='PRO';" >/dev/null
psql -X -v ON_ERROR_STOP=1 -d upgrade -f "$MIGRATION" >/dev/null
psql -X -v ON_ERROR_STOP=1 -d upgrade -f "$VERIFY" >/dev/null
[[ "$(psql -XAt -d upgrade -c "SELECT billing_authority FROM subscriptions")" == LOCAL_LEGACY ]]
[[ "$(psql -XAt -d upgrade -c 'SELECT count(*) FROM algoback_tenant_links')" == 0 ]]

# Inject a failure before COMMIT; neither DDL nor ledger may survive.
python3 - "$MIGRATION" "$WORK/failure.sql" <<'PY'
import pathlib, sys
source = pathlib.Path(sys.argv[1]).read_text()
assert source.rstrip().endswith('COMMIT;')
pathlib.Path(sys.argv[2]).write_text(source.rsplit('COMMIT;', 1)[0] + 'SELECT 1/0;\nCOMMIT;\n')
PY
if psql -X -v ON_ERROR_STOP=1 -d rollback -f "$WORK/failure.sql" >"$WORK/failure.log" 2>&1; then
  echo 'FAIL: fallo SQL inyectado no fue rechazado.' >&2; exit 1
fi
[[ "$(psql -XAt -d rollback -c "SELECT max(version)::text || '|' ||
 (to_regclass('algoback_operations') IS NULL)::text || '|' ||
 NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='subscriptions'
 AND column_name='billing_authority') FROM schema_migrations")" == '105|true|true' ]]
psql -X -v ON_ERROR_STOP=1 -d rollback -f "$MIGRATION" >/dev/null
psql -X -v ON_ERROR_STOP=1 -d rollback -f "$VERIFY" >/dev/null

BASELINE="$DATABASE/algocredito_baseline_v106.backup"
(cd "$DATABASE" && sha256sum -c algocredito_baseline_v106.backup.sha256 >/dev/null)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -d fresh "$BASELINE" >/dev/null
psql -X -v ON_ERROR_STOP=1 -d fresh -f "$VERIFY" >/dev/null
[[ "$(psql -XAt -d fresh -c "SELECT count(*)::text || '|' || min(name) FROM schema_migrations")" == '1|baseline_v106' ]]
[[ "$(psql -XAt -d fresh -c 'SELECT count(*) FROM organizations')" == 0 ]]
# Normalize through the same restore round-trip used by the baseline builder.
pg_dump -Fc --no-owner --no-privileges -d upgrade -f "$WORK/upgrade.backup"
createdb canonical
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -d canonical "$WORK/upgrade.backup" >/dev/null
for database in canonical fresh; do
  pg_dump -s --no-owner --no-privileges -d "$database" | grep -vE '^\\(un)?restrict [A-Za-z0-9]+$' >"$WORK/$database.sql"
done
cmp "$WORK/canonical.sql" "$WORK/fresh.sql"
# Las comprobaciones históricas anteriores pertenecen a 106. El código actual
# necesita el schema actual: no ejecutar el runtime vigente sobre ese fixture.
createdb runtime_current
app_baseline_artifact_verified "$DATABASE" algocredito_baseline_v145.backup
pg_restore --exit-on-error --no-owner --no-privileges -d runtime_current \
  "$DATABASE/algocredito_baseline_v145.backup"
psql -X -v ON_ERROR_STOP=1 -d runtime_current -c 'CREATE ROLE p0_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
 GRANT USAGE ON SCHEMA public TO p0_runtime;
 GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO p0_runtime;
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO p0_runtime;' >/dev/null
(
  cd "$BACKEND"
  DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test RUN_POSTGRES_TESTS=1 \
  DATABASE_URL="postgresql://p0_runtime@127.0.0.1:$PORT/runtime_current" \
  JWT_SECRET=test-jwt-secret-never-use-in-production BILLING_PROVIDER=NONE \
  SUBSCRIPTION_BILLING_AUTHORITY=LOCAL \
    node --import tsx --test test/postgres-algoback.test.ts
)
if grep -Eq 'test_algoback_key_only|test_algoback_hmac_secret_not_real_106|never-store-this|SECRET_ECHO_NOT_ALLOWED' "$WORK/postgres.log"; then
  echo 'FAIL: dato sensible de prueba apareció en log PostgreSQL.' >&2; exit 1
fi
echo 'PASS: v105->106, LOCAL_LEGACY preservado, rollback SQL, reanudación, baseline equivalente, RLS y concurrencia.'
