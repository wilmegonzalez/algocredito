#!/usr/bin/env bash
# 161 -> 162: customer accounts subledger, from a real 161 restore.
# Disposable loopback cluster only; never reads .env nor a persistent database.
# RED on 161 (no subledger; a pre-162 privilege file would grant the runtime
# UPDATE/DELETE on new tables), then the official migrator to 162 with separate
# migrator and runtime roles: append-only movements, read-only catalog, no
# monetary type enabled, close guard and data preservation.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb psql pg_restore sha256sum python3 git; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 69; }
done
WORK="$(mktemp -d /tmp/ac-accounts162.XXXXXX)"; PORT="$((54900 + RANDOM % 900))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE led_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE led_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O led_migrator accounts162
URL="postgresql://led_migrator@127.0.0.1:$PORT/accounts162"
RUNTIME="postgresql://led_runtime@127.0.0.1:$PORT/accounts162"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
rt() { psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 "$@"; }

# Target folder limited to <=162 even when newer upgrades exist later.
TARGET_DATABASE="$WORK/database"
python3 - "$ROOT" "$TARGET_DATABASE" <<'PY'
import re,sys
from pathlib import Path
root,target=map(Path,sys.argv[1:]); target.mkdir()
for source in (root/'database').iterdir():
 if not source.is_file(): continue
 match=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',source.name)
 if match and int(match[1])>162: continue
 (target/source.name).symlink_to(source)
PY
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v161.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v161.backup"
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 161 ]]

A=11111111-1111-4111-8111-111111111162
B=22222222-2222-4222-8222-222222222162
OWNER=a1111111-1111-4111-8111-111111111162
CLIENT=c1111111-1111-4111-8111-111111111162
run >/dev/null <<SQL
BEGIN;
INSERT INTO organizations(id,name,slug,currency,timezone,tax_id_type,tax_id) VALUES
 ('$A','Synthetic ledger A','ledger162-a','DOP','America/Santo_Domingo','RNC','130862346'),
 ('$B','Synthetic ledger B','ledger162-b','DOP','America/Santo_Domingo','RNC','130862346');
INSERT INTO users(id,name,email,username,password_hash) VALUES ('$OWNER','Owner','owner162@example.test','owner162','test-only');
SELECT set_config('app.tenant_id','$A',true);
INSERT INTO roles(id,tenant_id,code,name) VALUES ('b1111111-1111-4111-8111-111111111162','$A','DIRECCION','Dirección');
INSERT INTO memberships(tenant_id,user_id,role_id,role) VALUES ('$A','$OWNER','b1111111-1111-4111-8111-111111111162','ADMIN');
INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
 VALUES ('d1111111-1111-4111-8111-111111111162','$A',1,'{}',repeat('0',64),'Política sintética');
INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
  policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 SELECT '$CLIENT','$A','Cliente','Sintético','8095550162','$OWNER','$OWNER',now(),'APPROVED','ACTIVE',
  'd1111111-1111-4111-8111-111111111162','{}',id,id FROM branches WHERE tenant_id='$A' AND is_main;
COMMIT;
SQL
snapshot() {
 run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true), set_config('app.branch_all','true',true);
  SELECT md5(concat_ws('|',
   (SELECT string_agg(to_jsonb(c)::text,',' ORDER BY id) FROM clients c),
   (SELECT string_agg(to_jsonb(a)::text,',' ORDER BY id) FROM customer_accounts a),
   (SELECT string_agg(to_jsonb(p)::text,',' ORDER BY id) FROM account_products p),
   (SELECT string_agg(to_jsonb(s)::text,',' ORDER BY id) FROM account_signed_authorizations s))); COMMIT;" | tail -2 | tail -1
}

# RED (161): no subledger exists; balances cannot be derived from movements.
[[ "$(run -Atc "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('customer_account_movements','customer_account_holds','account_movement_types')")" == 0 ]]
echo 'RED 161: no subledger, no holds and no movement type catalog'

# RED (privileges): the last committed runtime-privileges.sql without 162,
# applied after 162 exists, grants the runtime UPDATE/DELETE on the new tables.
PRE162=''
for revision in $(git -C "$ROOT" rev-list HEAD -- deployment/scripts/lib/runtime-privileges.sql); do
 if ! git -C "$ROOT" show "$revision:deployment/scripts/lib/runtime-privileges.sql" | grep -q 'customer_account_movements'; then
  PRE162="$revision"; break; fi
done
[[ -n "$PRE162" ]] || { echo 'BLOCKED: no committed pre-162 runtime-privileges.sql; RED baseline unavailable'; exit 69; }
git -C "$ROOT" show "$PRE162:deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime-privileges-pre162.sql"
run -v app_role=led_runtime -f "$WORK/runtime-privileges-pre162.sql" >/dev/null
BEFORE="$(snapshot)"

mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"
python3 - "$ROOT" "$TARGET_DATABASE" <<'PY'
import hashlib,json,sys,importlib.util
from pathlib import Path
root,target=map(Path,sys.argv[1:])
spec=importlib.util.spec_from_file_location('c',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
db=root/'database'
manifest=json.loads((db/'algocredito_baseline.json').read_text())
fingerprints=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']
if manifest['baselineVersion']!=162:
 artifact='algocredito_baseline_v162.backup'
 manifest={'formatVersion':1,'baselineVersion':162,'artifact':artifact,'sha256':hashlib.sha256((db/artifact).read_bytes()).hexdigest(),**fingerprints['162']}
for name in ['algocredito_baseline.json','algocredito_baseline_compatibility.json']:
 if (target/name).exists() or (target/name).is_symlink(): (target/name).unlink()
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text())
if policy['target']['baselineVersion']!=162:
 # Candidate target only for this disposable route test, never production evidence.
 policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
 policy['baselines'].setdefault('161',{'reconstruction':'REPRODUCIBLE','upgrade':'PASS'})
 policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy))
m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=led_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate() {
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
  bash "$ROOT/deployment/scripts/migrate.sh" "$TARGET_DATABASE" > "$WORK/migrate.log" 2>&1 || { tail -20 "$WORK/migrate.log"; return 1; }
}

# RED privileges proof: apply 162 SQL directly, then the pre-162 privilege file.
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE DATABASE accounts162_red TEMPLATE accounts162 OWNER led_migrator' >/dev/null
RED_URL="postgresql://led_migrator@127.0.0.1:$PORT/accounts162_red"
for step in preflight upgrade verify; do
 psql "$RED_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_${step}_162_customer_accounts_ledger.sql" >/dev/null
done
psql "$RED_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=led_runtime -f "$WORK/runtime-privileges-pre162.sql" >/dev/null
[[ "$(psql "postgresql://led_runtime@127.0.0.1:$PORT/accounts162_red" -XAtc "SELECT has_table_privilege('customer_account_movements','UPDATE') AND has_table_privilege('customer_account_movements','DELETE') AND has_table_privilege('account_movement_types','INSERT')")" == t ]]
echo 'RED pre-162 privileges: runtime would hold UPDATE/DELETE on movements and INSERT on the movement catalog'

# Official migrator (online: 162 only adds objects and guards).
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 162 ]]
[[ "$(snapshot)" == "$BEFORE" ]] || { echo 'FAIL: 162 changed clients, accounts, products or authorizations'; exit 1; }
echo 'PASS: official migrate.sh 161 -> 162; clients, accounts, products and authorizations preserved'

# GREEN: runtime privileges are least privilege on the subledger.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'runtime excessive privilege'; END IF;
 IF has_table_privilege('customer_account_movements','UPDATE') OR has_table_privilege('customer_account_movements','DELETE')
    OR has_table_privilege('customer_account_movements','TRUNCATE') OR has_table_privilege('customer_account_hold_events','UPDATE')
    OR has_table_privilege('customer_account_hold_events','DELETE') OR has_table_privilege('customer_account_holds','DELETE')
    OR has_table_privilege('account_movement_types','INSERT') OR has_table_privilege('account_movement_types','UPDATE') THEN
  RAISE EXCEPTION 'runtime subledger privileges too broad'; END IF;
 IF NOT has_table_privilege('customer_account_movements','INSERT') OR NOT has_table_privilege('customer_account_movements','SELECT')
    OR NOT has_table_privilege('customer_account_holds','UPDATE') OR NOT has_table_privilege('customer_account_hold_events','INSERT')
    OR NOT has_function_privilege('customer_account_ledger_balance_162(uuid,uuid,date)','EXECUTE') THEN
  RAISE EXCEPTION 'runtime lacks its legitimate privileges'; END IF;
 IF EXISTS(SELECT 1 FROM account_movement_types WHERE status='ENABLED') THEN RAISE EXCEPTION 'a monetary type is enabled'; END IF;
 IF EXISTS(SELECT 1 FROM customer_account_movements) OR EXISTS(SELECT 1 FROM customer_account_holds) THEN
  RAISE EXCEPTION 'upgrade created movements or holds'; END IF;
END \$\$;
ROLLBACK;
SQL
for statement in "UPDATE account_movement_types SET status='ENABLED' WHERE code='CASH_DEPOSIT'" \
  "INSERT INTO account_movement_types(code,label,direction,family,status,requires_accounting_event) VALUES ('RUNTIME_FREE','x','CREDIT','ADJUSTMENT','ENABLED',false)" \
  "DELETE FROM customer_account_movements" "TRUNCATE customer_account_holds"; do
 if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); $statement; COMMIT;" >/dev/null 2>"$WORK/rt.err"; then
  echo "FAIL: runtime executed: $statement"; exit 1; fi
 grep -q 'permission denied' "$WORK/rt.err" || { cat "$WORK/rt.err"; exit 1; }
done
# A runtime INSERT of a real monetary type is stopped by the guard (type reserved).
if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true);
  INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,operational_date,
   created_by,source_module,source_type,idempotency_key,request_fingerprint)
  VALUES ('$A',gen_random_uuid(),1,'CASH_DEPOSIT','CREDIT',10,'DOP',CURRENT_DATE,'$OWNER','tests','harness',gen_random_uuid(),repeat('0',64));
  COMMIT;" >/dev/null 2>"$WORK/rt.err"; then
 echo 'FAIL: runtime inserted a movement'; exit 1; fi
grep -q 'ACCOUNT_NOT_FOUND\|ACCOUNT_MOVEMENT_TYPE_NOT_ENABLED' "$WORK/rt.err" || { cat "$WORK/rt.err"; exit 1; }
# Owner cannot rewrite the catalog either.
if run -c "UPDATE account_movement_types SET requires_accounting_event=false WHERE code='CASH_DEPOSIT'" >/dev/null 2>"$WORK/owner.err"; then
 echo 'FAIL: owner rewrote the movement catalog'; exit 1; fi
grep -q 'ACCOUNT_CATALOG_IMMUTABLE' "$WORK/owner.err" || { cat "$WORK/owner.err"; exit 1; }
echo 'PASS: runtime appends only; catalog read-only; no monetary type enabled; owner cannot relax accounting'

# Isolation and RLS: FORCE RLS plus account scope on the new tables.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$B',true);
DO \$\$ BEGIN
 IF (SELECT count(*) FROM customer_account_subledger_totals_162('$A')) <> 0 THEN RAISE EXCEPTION 'cross-tenant totals visible'; END IF;
 IF customer_account_ledger_balance_162('$A',gen_random_uuid()) <> 0 THEN RAISE EXCEPTION 'balance of foreign account'; END IF;
END \$\$;
ROLLBACK;
SQL
[[ "$(run -Atc "SELECT count(*) FROM pg_class WHERE relname IN ('customer_account_movements','customer_account_holds','customer_account_hold_events') AND relrowsecurity AND relforcerowsecurity")" == 3 ]]
echo 'PASS: FORCE RLS on movements, holds and hold events; no cross-tenant read'

# Repetition: SQL162 twice and a no-change upgrade keep data and privileges.
for attempt in 1 2; do
 run -f "$ROOT/database/algocredito_preflight_162_customer_accounts_ledger.sql" >/dev/null
 run -f "$ROOT/database/algocredito_upgrade_162_customer_accounts_ledger.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_162_customer_accounts_ledger.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_161_customer_accounts_security.sql" >/dev/null
done
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=162')" == 1 ]]
[[ "$(run -Atc 'SELECT count(*) FROM account_movement_types')" == 6 ]]
[[ "$(snapshot)" == "$BEFORE" ]]
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 162 ]]
echo 'PASS: SQL162/preflight/verify repeat and no-change upgrade preserve data, catalog and privileges'
