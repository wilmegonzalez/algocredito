#!/usr/bin/env bash
# Clúster desechable: 186 original con datos → 187 oficial, repetición, privilegios y restauración.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-close187.XXXXXX)";chmod 700 "$WORK"
PORT="$((60500+RANDOM%400))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h127.0.0.1 -p "$PORT" close187_upgrade_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/close187_upgrade_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v186.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$ROOT/database/algocredito_baseline_v186.backup"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_DATABASE_URL="$DATABASE_URL" APP_TEST_USE_TCP=1
export JWT_SECRET=operational-isolated-tests-never-production-0001
cd "$ROOT/backend"
TENANT="$(node --import tsx test/fixtures/customer-account-closings-upgrade.ts | tail -1)"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE close_runtime LOGIN NOSUPERUSER NOBYPASSRLS' -c 'GRANT CONNECT ON DATABASE close187_upgrade_test TO close_runtime'
hashes() { psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
SELECT table_name||':'||(xpath('/row/h/text()',query_to_xml(format(
  'SELECT coalesce(md5(string_agg(t::text,chr(10) ORDER BY t::text)),''-'') AS h FROM %I t',table_name),false,true,'')))[1]::text
  FROM information_schema.tables
 WHERE table_schema='public' AND table_type='BASE TABLE'
   AND table_name NOT IN ('schema_migrations','customer_account_closings')
 ORDER BY 1;
SQL
}
q() { psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
hashes > "$WORK/before.txt"
[[ "$(wc -l < "$WORK/before.txt")" -gt 250 ]] || { echo 'FAIL: inventario incompleto'; exit 1; }
MIN_BEFORE="$(q "SELECT md5(pg_get_functiondef('customer_account_minimum_balance_162(uuid,uuid)'::regprocedure))")"
bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log" 2>&1 || { cat "$WORK/migrate.log"; exit 1; }
[[ "$(q 'SELECT max(version) FROM schema_migrations')" == 187 ]] || { cat "$WORK/migrate.log"; echo 'FAIL: 187 no aplicada'; exit 1; }
hashes > "$WORK/after.txt"
diff "$WORK/before.txt" "$WORK/after.txt" || { echo 'FAIL: cambió un dato anterior'; exit 1; }
[[ "$(q 'SELECT count(*) FROM customer_account_closings')" == 0 ]]
[[ "$MIN_BEFORE" != "$(q "SELECT md5(pg_get_functiondef('customer_account_minimum_balance_162(uuid,uuid)'::regprocedure))")" ]]
# Repetición literal del SQL y verificación, sin cambios.
FN="$(q "SELECT md5(pg_get_functiondef('customer_account_minimum_balance_162(uuid,uuid)'::regprocedure))")"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_187_customer_account_closings.sql" 2>/dev/null
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_187_customer_account_closings.sql"
[[ "$FN" == "$(q "SELECT md5(pg_get_functiondef('customer_account_minimum_balance_162(uuid,uuid)'::regprocedure))")" ]]
[[ "$(q 'SELECT count(*) FROM schema_migrations WHERE version=187')" == 1 ]]
# Preflight: otra pasada sobre 187 se rechaza.
if psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_187_customer_account_closings.sql" 2>/dev/null; then echo 'FAIL: preflight sobre 187'; exit 1; fi
# Privilegios reales del runtime: sin borrar cierres, con RLS.
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=close_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
RUNTIME="postgresql://close_runtime@127.0.0.1:$PORT/close187_upgrade_test"
rt() { psql "$RUNTIME" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
[[ "$(q "SELECT has_table_privilege('close_runtime','customer_account_closings','DELETE')")" == f ]]
[[ "$(q "SELECT has_table_privilege('close_runtime','customer_account_closings','TRUNCATE')")" == f ]]
[[ "$(q "SELECT has_table_privilege('close_runtime','customer_account_closings','INSERT')")" == t ]]
[[ "$(rt 'SELECT count(*) FROM customer_account_closings')" == 0 ]] || { echo 'FAIL: RLS sin empresa'; exit 1; }
# Sin una cuenta real, el guardián rechaza el alta aunque la empresa coincida.
if rt "BEGIN; SELECT set_config('app.tenant_id','$TENANT',true); INSERT INTO customer_account_closings(id,tenant_id,account_id,branch_id,currency,method,amount,requires_approval,status,reason,idempotency_key,request_fingerprint,requested_by) SELECT gen_random_uuid(),'$TENANT',gen_random_uuid(),b.id,'DOP','NONE',0,false,'PROCESSING','Prueba',gen_random_uuid(),repeat('a',64),(SELECT user_id FROM memberships WHERE tenant_id='$TENANT' LIMIT 1) FROM branches b WHERE b.tenant_id='$TENANT' LIMIT 1; COMMIT;" 2>/dev/null; then
  echo 'FAIL: cierre sin cuenta aceptado'; exit 1
fi
# Restauración con todo lo anterior intacto.
pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL" > "$WORK/post.backup"
createdb -h127.0.0.1 -p "$PORT" close187_restore_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/close187_restore_test"
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$WORK/post.backup"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_187_customer_account_closings.sql"
hashes > "$WORK/restored.txt"
diff "$WORK/before.txt" "$WORK/restored.txt" || { echo 'FAIL: restauración distinta'; exit 1; }
echo "PASS: 186 original → 187 oficial, $(wc -l < "$WORK/before.txt" | tr -d ' ') tablas anteriores idénticas, mínimo con excepción de cierre, repetición, runtime/RLS y restauración."
