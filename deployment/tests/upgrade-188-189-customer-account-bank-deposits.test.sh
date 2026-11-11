#!/usr/bin/env bash
# Clúster desechable: 188 original con datos → 189 oficial, repetición, privilegios y restauración.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-bank189.XXXXXX)";chmod 700 "$WORK"
PORT="$((60500+RANDOM%400))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h127.0.0.1 -p "$PORT" bank189_upgrade_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/bank189_upgrade_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v188.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$ROOT/database/algocredito_baseline_v188.backup"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_DATABASE_URL="$DATABASE_URL" APP_TEST_USE_TCP=1
export JWT_SECRET=operational-isolated-tests-never-production-0001
cd "$ROOT/backend"
TENANT="$(node --import tsx test/fixtures/customer-account-fees-upgrade.ts | tail -1)"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE bank_runtime LOGIN NOSUPERUSER NOBYPASSRLS' -c 'GRANT CONNECT ON DATABASE bank189_upgrade_test TO bank_runtime'
hashes() { psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
SELECT table_name||':'||(xpath('/row/h/text()',query_to_xml(format(
  'SELECT coalesce(md5(string_agg(t::text,chr(10) ORDER BY t::text)),''-'') AS h FROM %I t',table_name),false,true,'')))[1]::text
  FROM information_schema.tables
 WHERE table_schema='public' AND table_type='BASE TABLE'
   AND table_name NOT IN ('schema_migrations','account_movement_types','customer_account_bank_deposits',
                          'customer_account_bank_deposit_reversals','customer_account_bank_deposit_vouchers')
 ORDER BY 1;
SQL
}
q() { psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
hashes > "$WORK/before.txt"
[[ "$(wc -l < "$WORK/before.txt")" -gt 250 ]] || { echo 'FAIL: inventario incompleto'; exit 1; }
TYPES_BEFORE="$(q "SELECT string_agg(code||':'||status,',' ORDER BY code) FROM account_movement_types")"
bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log" 2>&1 || { cat "$WORK/migrate.log"; exit 1; }
[[ "$(q 'SELECT max(version) FROM schema_migrations')" == 189 ]] || { cat "$WORK/migrate.log"; echo 'FAIL: 189 no aplicada'; exit 1; }
hashes > "$WORK/after.txt"
diff "$WORK/before.txt" "$WORK/after.txt" || { echo 'FAIL: cambió un dato anterior'; exit 1; }
# Los tipos anteriores no cambian; solo se añaden BANK_TRANSFER_IN y CHECK_DEPOSIT habilitados.
[[ "$TYPES_BEFORE" != *BANK_TRANSFER_IN* && "$TYPES_BEFORE" != *CHECK_DEPOSIT* ]] || { echo "FAIL: tipos bancarios previos ($TYPES_BEFORE)"; exit 1; }
[[ "$(q "SELECT string_agg(code||':'||status,',' ORDER BY code) FROM account_movement_types WHERE code NOT IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT')")" == "$TYPES_BEFORE" ]] || { echo 'FAIL: catálogo de tipos anterior'; exit 1; }
[[ "$(q "SELECT string_agg(code||':'||status,',' ORDER BY code) FROM account_movement_types WHERE code IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT')")" == 'BANK_TRANSFER_IN:ENABLED,CHECK_DEPOSIT:ENABLED' ]] || { echo 'FAIL: tipos bancarios'; exit 1; }
for table in customer_account_bank_deposits customer_account_bank_deposit_reversals customer_account_bank_deposit_vouchers; do
  [[ "$(q "SELECT count(*) FROM $table")" == 0 ]] || { echo "FAIL: $table con datos"; exit 1; }
  [[ "$(q "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='$table'::regclass")" == t ]] || { echo "FAIL: RLS $table"; exit 1; }
done
[[ "$(q "SELECT customer_accounts_schema_contract_189()::text")" != "" ]]
[[ "$(q "SELECT customer_accounts_schema_contract_174()::text")" != "" ]]
# Repetición literal del SQL y verificación, sin cambios.
FN="$(q "SELECT md5(string_agg(pg_get_functiondef(p.oid),'' ORDER BY p.proname)) FROM pg_proc p WHERE p.proname LIKE '%_189' OR p.proname IN ('accounting_line_guard_124','account_liability_entry_valid_165','accounting_source_exists_124','account_voucher_number_unique_169','customer_accounts_schema_contract_173')")"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_189_customer_account_bank_deposits.sql" 2>/dev/null
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_189_customer_account_bank_deposits.sql"
[[ "$FN" == "$(q "SELECT md5(string_agg(pg_get_functiondef(p.oid),'' ORDER BY p.proname)) FROM pg_proc p WHERE p.proname LIKE '%_189' OR p.proname IN ('accounting_line_guard_124','account_liability_entry_valid_165','accounting_source_exists_124','account_voucher_number_unique_169','customer_accounts_schema_contract_173')")" ]] || { echo 'FAIL: repetición cambió funciones'; exit 1; }
[[ "$(q 'SELECT count(*) FROM schema_migrations WHERE version=189')" == 1 ]]
# Preflight: otra pasada sobre 189 se rechaza.
if psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_189_customer_account_bank_deposits.sql" 2>/dev/null; then echo 'FAIL: preflight sobre 189'; exit 1; fi
# Privilegios reales del runtime: sin borrar ni reescribir; con RLS.
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=bank_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
RUNTIME="postgresql://bank_runtime@127.0.0.1:$PORT/bank189_upgrade_test"
rt() { psql "$RUNTIME" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
for table in customer_account_bank_deposits customer_account_bank_deposit_reversals customer_account_bank_deposit_vouchers; do
  [[ "$(q "SELECT has_table_privilege('bank_runtime','$table','DELETE') OR has_table_privilege('bank_runtime','$table','TRUNCATE')")" == f ]] || { echo "FAIL: borrar $table"; exit 1; }
  [[ "$(q "SELECT has_table_privilege('bank_runtime','$table','INSERT')")" == t ]]
  [[ "$(rt "SELECT count(*) FROM $table")" == 0 ]] || { echo "FAIL: RLS sin empresa $table"; exit 1; }
done
[[ "$(q "SELECT has_table_privilege('bank_runtime','customer_account_bank_deposit_vouchers','UPDATE')")" == f ]]
# Ni la empresa coincidiendo: un crédito bancario sin su depósito confirmado se rechaza.
if rt "BEGIN; SELECT set_config('app.tenant_id','$TENANT',true); INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,operational_date,created_by,source_module,source_type,source_id,idempotency_key,request_fingerprint,document_references) SELECT '$TENANT',gen_random_uuid(),1,'BANK_TRANSFER_IN','CREDIT',10,'DOP',current_date,(SELECT user_id FROM memberships WHERE tenant_id='$TENANT' LIMIT 1),'accounts','customer_account_bank_deposit',gen_random_uuid(),gen_random_uuid(),repeat('a',64),'[]'; COMMIT;" 2>/dev/null; then
  echo 'FAIL: crédito bancario forjado aceptado'; exit 1
fi
# Restauración con todo lo anterior intacto.
pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL" > "$WORK/post.backup"
createdb -h127.0.0.1 -p "$PORT" bank189_restore_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/bank189_restore_test"
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$WORK/post.backup"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_189_customer_account_bank_deposits.sql"
hashes > "$WORK/restored.txt"
diff "$WORK/before.txt" "$WORK/restored.txt" || { echo 'FAIL: restauración distinta'; exit 1; }
echo "PASS: 188 original → 189 oficial, $(wc -l < "$WORK/before.txt" | tr -d ' ') tablas anteriores idénticas, tipos bancarios habilitados, repetición, runtime/RLS sin borrado y restauración."
