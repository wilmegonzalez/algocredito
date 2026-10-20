#!/usr/bin/env bash
# 162 -> 163: customer account cash deposits, from a real 162 restore.
# Disposable loopback cluster only; never reads .env nor a persistent database.
# RED on 162 (no deposits, CASH_DEPOSIT reserved, no liability role; the
# committed pre-163 privilege file would grant the runtime UPDATE/DELETE on the
# new tables), then the official migrator to 163 with separate migrator and
# runtime roles: append-only deposits/vouchers, protected constraints extended
# under their own names, only CASH_DEPOSIT enabled and data preservation.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb psql pg_restore sha256sum python3 git; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 69; }
done
WORK="$(mktemp -d /tmp/ac-accounts163.XXXXXX)"; PORT="$((54900 + RANDOM % 900))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE dep_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE dep_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O dep_migrator accounts163
URL="postgresql://dep_migrator@127.0.0.1:$PORT/accounts163"
RUNTIME="postgresql://dep_runtime@127.0.0.1:$PORT/accounts163"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
rt() { psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 "$@"; }

# Target folder limited to <=163 even when newer upgrades exist later.
TARGET_DATABASE="$WORK/database"
python3 - "$ROOT" "$TARGET_DATABASE" <<'PY2'
import re,sys
from pathlib import Path
root,target=map(Path,sys.argv[1:]); target.mkdir()
for source in (root/'database').iterdir():
 if not source.is_file(): continue
 match=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',source.name)
 if match and int(match[1])>163: continue
 (target/source.name).symlink_to(source)
PY2
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v162.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v162.backup"
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 162 ]]

A=11111111-1111-4111-8111-111111111163
B=22222222-2222-4222-8222-222222222163
OWNER=a1111111-1111-4111-8111-111111111163
CLIENT=c1111111-1111-4111-8111-111111111163
run >/dev/null <<SQL
BEGIN;
INSERT INTO organizations(id,name,slug,currency,timezone,tax_id_type,tax_id) VALUES
 ('$A','Synthetic deposits A','dep163-a','DOP','America/Santo_Domingo','RNC','130862346'),
 ('$B','Synthetic deposits B','dep163-b','DOP','America/Santo_Domingo','RNC','130862346');
INSERT INTO users(id,name,email,username,password_hash) VALUES ('$OWNER','Owner','owner163@example.test','owner163','test-only');
SELECT set_config('app.tenant_id','$A',true);
INSERT INTO roles(id,tenant_id,code,name) VALUES ('b1111111-1111-4111-8111-111111111163','$A','DIRECCION','Dirección');
INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES ('$A','$OWNER','ADMIN','b1111111-1111-4111-8111-111111111163');
INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
 VALUES ('d1111111-1111-4111-8111-111111111163','$A',1,'{}',repeat('0',64),'Política sintética');
INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
  policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 SELECT '$CLIENT','$A','Cliente','Sintético','8095550163','$OWNER','$OWNER',now(),'APPROVED','ACTIVE',
  'd1111111-1111-4111-8111-111111111163','{}',id,id FROM branches WHERE tenant_id='$A' AND is_main;
COMMIT;
SQL
snapshot() {
 run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true), set_config('app.branch_all','true',true);
  SELECT md5(concat_ws('|',
   (SELECT string_agg(to_jsonb(c)::text,',' ORDER BY id) FROM clients c),
   (SELECT string_agg(to_jsonb(r)::text,',' ORDER BY id) FROM cash_registers r),
   (SELECT string_agg(to_jsonb(a)::text,',' ORDER BY id) FROM customer_accounts a),
   (SELECT string_agg(code||':'||label||':'||direction||':'||requires_accounting_event,',' ORDER BY code) FROM account_movement_types))); COMMIT;" | tail -2 | tail -1
}

# RED (162): no deposits, the cash deposit is reserved and the liability role is rejected.
[[ "$(run -Atc "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('customer_account_deposits','customer_account_vouchers')")" == 0 ]]
[[ "$(run -Atc "SELECT status FROM account_movement_types WHERE code='CASH_DEPOSIT'")" == RESERVED ]]
[[ "$(run -Atc "SELECT accounting_role_account_compatible_140('CUSTOMER_DEPOSITS_LIABILITY','LIABILITY','CREDIT')")" == f ]]
echo 'RED 162: no deposit tables, CASH_DEPOSIT reserved and no deposits liability role'

# RED (privileges): the last committed runtime-privileges.sql without 163,
# applied after 163 exists, grants the runtime UPDATE/DELETE on the new tables.
PRE163=''
for revision in $(git -C "$ROOT" rev-list HEAD -- deployment/scripts/lib/runtime-privileges.sql); do
 if ! git -C "$ROOT" show "$revision:deployment/scripts/lib/runtime-privileges.sql" | grep -q 'customer_account_deposits'; then
  PRE163="$revision"; break; fi
done
[[ -n "$PRE163" ]] || { echo 'BLOCKED: no committed pre-163 runtime-privileges.sql; RED baseline unavailable'; exit 69; }
git -C "$ROOT" show "$PRE163:deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime-privileges-pre163.sql"
run -v app_role=dep_runtime -f "$WORK/runtime-privileges-pre163.sql" >/dev/null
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
if manifest['baselineVersion']!=163:
 artifact='algocredito_baseline_v163.backup'
 manifest={'formatVersion':1,'baselineVersion':163,'artifact':artifact,'sha256':hashlib.sha256((db/artifact).read_bytes()).hexdigest(),**fingerprints['163']}
for name in ['algocredito_baseline.json','algocredito_baseline_compatibility.json']:
 if (target/name).exists() or (target/name).is_symlink(): (target/name).unlink()
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text())
if policy['target']['baselineVersion']!=163:
 # Candidate target only for this disposable route test, never production evidence.
 policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
 policy['baselines'].setdefault('162',{'reconstruction':'REPRODUCIBLE','upgrade':'PASS'})
 policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy))
m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=dep_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate() {
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
  bash "$ROOT/deployment/scripts/migrate.sh" "$TARGET_DATABASE" > "$WORK/migrate.log" 2>&1 || { tail -20 "$WORK/migrate.log"; return 1; }
}

# RED privileges proof: apply 163 SQL directly, then the pre-163 privilege file.
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE DATABASE accounts163_red TEMPLATE accounts163 OWNER dep_migrator' >/dev/null
RED_URL="postgresql://dep_migrator@127.0.0.1:$PORT/accounts163_red"
for step in preflight upgrade verify; do
 psql "$RED_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_${step}_163_customer_accounts_deposits.sql" >/dev/null
done
psql "$RED_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=dep_runtime -f "$WORK/runtime-privileges-pre163.sql" >/dev/null
[[ "$(psql "postgresql://dep_runtime@127.0.0.1:$PORT/accounts163_red" -XAtc "SELECT has_table_privilege('customer_account_deposits','UPDATE') AND has_table_privilege('customer_account_vouchers','DELETE')")" == t ]]
echo 'RED pre-163 privileges: runtime would hold UPDATE/DELETE on deposits and vouchers'

# Official migrator.
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 163 ]]
AFTER="$(snapshot)"
[[ "$AFTER" == "$BEFORE" ]] || { echo 'FAIL: 163 changed clients, registers, accounts or the movement catalog definition'; exit 1; }
echo 'PASS: official migrate.sh 162 -> 163; clients, registers, accounts and catalog definitions preserved'

# GREEN: least privilege on deposits; only CASH_DEPOSIT enabled.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'runtime excessive privilege'; END IF;
 IF has_table_privilege('customer_account_deposits','UPDATE') OR has_table_privilege('customer_account_deposits','DELETE')
    OR has_table_privilege('customer_account_deposits','TRUNCATE') OR has_table_privilege('customer_account_vouchers','UPDATE')
    OR has_table_privilege('customer_account_vouchers','DELETE') OR has_table_privilege('customer_account_vouchers','TRUNCATE')
    OR has_table_privilege('account_movement_types','UPDATE') THEN
  RAISE EXCEPTION 'runtime deposit privileges too broad'; END IF;
 IF NOT has_table_privilege('customer_account_deposits','INSERT') OR NOT has_table_privilege('customer_account_deposits','SELECT')
    OR NOT has_table_privilege('customer_account_vouchers','INSERT') THEN
  RAISE EXCEPTION 'runtime lacks its legitimate privileges'; END IF;
 IF (SELECT string_agg(code, ',' ORDER BY code) FROM account_movement_types WHERE status='ENABLED') <> 'CASH_DEPOSIT' THEN
  RAISE EXCEPTION 'only CASH_DEPOSIT may be enabled'; END IF;
 IF EXISTS(SELECT 1 FROM customer_account_deposits) OR EXISTS(SELECT 1 FROM customer_account_vouchers) THEN
  RAISE EXCEPTION 'upgrade created deposits'; END IF;
END \$\$;
ROLLBACK;
SQL
for statement in "UPDATE customer_account_deposits SET description='x'" "DELETE FROM customer_account_vouchers" \
  "TRUNCATE customer_account_deposits" "UPDATE account_movement_types SET status='ENABLED' WHERE code='CASH_WITHDRAWAL'"; do
 if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); $statement; COMMIT;" >/dev/null 2>"$WORK/rt.err"; then
  echo "FAIL: runtime executed: $statement"; exit 1; fi
 grep -q 'permission denied' "$WORK/rt.err" || { cat "$WORK/rt.err"; exit 1; }
done
# The owner of the objects cannot truncate deposits or vouchers either.
for table in customer_account_vouchers 'customer_account_deposits, customer_account_vouchers'; do
 if run -c "TRUNCATE $table" >/dev/null 2>"$WORK/owner.err"; then echo "FAIL: owner truncated $table"; exit 1; fi
 grep -q 'ACCOUNT_DEPOSIT_IMMUTABLE' "$WORK/owner.err" || { cat "$WORK/owner.err"; exit 1; }
done
# A runtime INSERT of a deposit without its pieces is stopped by the foreign keys/guard.
if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true);
  INSERT INTO customer_account_deposits(id,tenant_id,account_id,client_id,branch_id,currency,amount,received_amount,change_amount,
   operational_date,cash_session_id,cash_register_id,custodian_user_id,cash_movement_id,cash_sequence_code,accounting_event_id,
   journal_entry_id,account_movement_id,idempotency_key,request_fingerprint,created_by)
  VALUES (gen_random_uuid(),'$A',gen_random_uuid(),'$CLIENT',gen_random_uuid(),'DOP',10,10,0,CURRENT_DATE,gen_random_uuid(),
   gen_random_uuid(),'$OWNER',gen_random_uuid(),'CJ-1',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   repeat('0',64),'$OWNER'); COMMIT;" >/dev/null 2>&1; then
 echo 'FAIL: runtime inserted a deposit without its pieces'; exit 1; fi
echo 'PASS: runtime appends only; deposits/vouchers immutable even for the owner; only CASH_DEPOSIT enabled'

[[ "$(run -Atc "SELECT count(*) FROM pg_class WHERE relname IN ('customer_account_deposits','customer_account_vouchers') AND relrowsecurity AND relforcerowsecurity")" == 2 ]]
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$B',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM clients) THEN RAISE EXCEPTION 'cross-tenant read'; END IF;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: FORCE RLS on deposits and vouchers; no cross-tenant read'

# Repetition: SQL163 twice and a no-change upgrade keep data, catalog and privileges.
for attempt in 1 2; do
 run -f "$ROOT/database/algocredito_preflight_163_customer_accounts_deposits.sql" >/dev/null
 run -f "$ROOT/database/algocredito_upgrade_163_customer_accounts_deposits.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_163_customer_accounts_deposits.sql" >/dev/null
done
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=163')" == 1 ]]
[[ "$(snapshot)" == "$AFTER" ]]
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 163 ]]
echo 'PASS: SQL163/preflight/verify repeat and no-change upgrade preserve data, catalog and privileges'
