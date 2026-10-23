#!/usr/bin/env bash
# Real 172 baseline -> 173 (savings interest: terms, accruals, postings, reversals)
# with the official migrator, in a disposable loopback cluster only. Never reads .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac173-upgrade.XXXXXX)"; PORT="$((55500+RANDOM%600))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
# Without autovacuum the next xid only advances when a transaction writes (guard proof).
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE interest_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE interest_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O interest_migrator interest172
URL="postgresql://interest_migrator@127.0.0.1:$PORT/interest172";RUNTIME="postgresql://interest_runtime@127.0.0.1:$PORT/interest172"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v172.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v172.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }

# RED: 172 has no interest terms, accruals or postings, INTEREST_CREDIT is reserved
# and neither the interest roles nor the interest operations are accepted.
[[ "$(run -Atc "SELECT to_regclass('public.account_product_interest_terms') IS NULL AND to_regclass('public.customer_account_interest_accruals') IS NULL AND to_regclass('public.customer_account_interest_postings') IS NULL")" == t ]]
[[ "$(run -Atc "SELECT status FROM account_movement_types WHERE code='INTEREST_CREDIT'")" == RESERVED ]]
[[ "$(run -Atc "SELECT accounting_role_account_compatible_140('CUSTOMER_SAVINGS_INTEREST_PAYABLE','LIABILITY','CREDIT')")" == f ]]
[[ "$(run -Atc "SELECT pg_get_constraintdef(oid) ~ 'ACCOUNT_INTEREST_ACCRUAL' FROM pg_constraint WHERE conname='accounting_event_operation_valid_140'")" == f ]]
echo 'RED172: no interest terms/accruals/postings, INTEREST_CREDIT reserved, no interest roles or operations'

TENANT_A="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Interest A','interest-a-$RANDOM','DOP','America/Santo_Domingo') RETURNING id")"
TENANT_B="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Interest B','interest-b-$RANDOM','DOP','Pacific/Kiritimati') RETURNING id")"
fingerprint(){ run -Atc "SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY id)) FROM organizations o"; }
types(){ run -Atc "SELECT md5(string_agg(concat_ws('|',code,direction,family,requires_accounting_event,CASE WHEN code='INTEREST_CREDIT' THEN '' ELSE status END),',' ORDER BY code)) FROM account_movement_types"; }
roles(){ run -Atc "SELECT md5(string_agg(to_jsonb(r)::text,',' ORDER BY id)) FROM accounting_account_roles r"; }
BEFORE_ORGS="$(fingerprint)"; BEFORE_TYPES="$(types)"; BEFORE_ROLES="$(roles)"
BEFORE_LEDGER="$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m")"

mkdir "$WORK/bin" "$WORK/log" "$WORK/database"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded;exit 0; };[[ "$1" != is-active ]] || exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
# Isolated allowlist for the route UNDER TEST, never publication of PASS evidence.
python3 - "$ROOT" "$WORK/database" <<'PY'
import hashlib,importlib.util,json,pathlib,re,sys
root,target=map(pathlib.Path,sys.argv[1:]);db=root/'database'
for p in db.iterdir():
 if p.name in ('algocredito_baseline.json','algocredito_baseline_compatibility.json'):continue
 m=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',p.name)
 if p.is_file() and (not m or int(m[1])<=173):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['173']
artifact=db/'algocredito_baseline_v173.backup'
manifest={'formatVersion':1,'baselineVersion':173,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['172']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=interest_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
# Permanent proof: the 173 code runs on 172 and writes nothing (not even the
# executor identity, which the 173 preflight requires free); the official migrator
# upgrades this database while the same process keeps running and the worker starts.
export WORK ROOT
declare -f migrate > "$WORK/migrate-fn.sh"
guard(){ (cd "$ROOT/backend" && env DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test JWT_SECRET=interest-guard-isolated-test-only-0001 \
 INTEREST_GUARD_DISPOSABLE=1 INTEREST_GUARD_MIGRATE_FN="$WORK/migrate-fn.sh" INTEREST_GUARD_PHASE="$1" DATABASE_URL="$2" \
 node --import tsx --test --test-reporter=spec test/helpers/interest-schema-guard-runtime.ts > "$WORK/guard-$1.log" 2>&1) \
 || { tail -40 "$WORK/guard-$1.log";return 1; }; }
guard TRANSITION "$URL"
echo 'PASS: 173 interest worker on 172 writes nothing (no executor identity); starts after the official upgrade in the same process'
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 173 ]]
[[ "$(fingerprint)" == "$BEFORE_ORGS" ]]
[[ "$(types)" == "$BEFORE_TYPES" ]]
[[ "$(roles)" == "$BEFORE_ROLES" ]]
[[ "$(run -Atc "SELECT status FROM account_movement_types WHERE code='INTEREST_CREDIT'")" == ENABLED ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m WHERE version<173")" == "$BEFORE_LEDGER" ]]
# No interest is invented for existing products or accounts; loans, installments,
# payments and allocations never reference interest.
[[ "$(run -Atc "SET app.tenant_id='$TENANT_A'; SELECT count(*) FROM account_product_interest_terms")" == 0 ]]
[[ "$(run -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('loans','installments','payments','payment_allocations','cash_movements') AND column_name ~ 'savings_interest|interest_posting|interest_accrual'")" == 0 ]]
run -f "$ROOT/database/algocredito_verify_173_customer_accounts_savings_interest.sql" >/dev/null
echo 'PASS: official 172->173 verified; tenants, movement types, roles and ledger preserved; INTEREST_CREDIT enabled; no invented interest'

psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') THEN RAISE EXCEPTION 'Runtime must not own the schema'; END IF;
 IF has_table_privilege('customer_account_interest_accruals','DELETE') OR has_table_privilege('customer_account_interest_accruals','TRUNCATE')
 OR has_table_privilege('customer_account_interest_postings','DELETE') OR has_table_privilege('customer_account_interest_postings','TRUNCATE')
 OR has_table_privilege('customer_account_interest_reversals','DELETE') OR has_table_privilege('account_product_interest_terms','DELETE')
 OR has_table_privilege('customer_account_interest_runs','DELETE')
 OR NOT has_table_privilege('customer_account_interest_accruals','INSERT') OR NOT has_table_privilege('customer_account_interest_postings','UPDATE')
 THEN RAISE EXCEPTION 'Runtime privileges on interest tables'; END IF;
 IF has_table_privilege('customer_account_interest_vouchers','UPDATE') OR has_table_privilege('customer_account_interest_vouchers','DELETE')
 OR has_table_privilege('customer_account_interest_vouchers','TRUNCATE') OR NOT has_table_privilege('customer_account_interest_vouchers','INSERT')
 THEN RAISE EXCEPTION 'Runtime privileges on interest vouchers are not append-only'; END IF;
 IF EXISTS(SELECT 1 FROM account_product_interest_terms) OR EXISTS(SELECT 1 FROM customer_account_interest_accruals)
 OR EXISTS(SELECT 1 FROM customer_account_interest_runs) THEN RAISE EXCEPTION 'Runtime no-context leak'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname ~ '_173$' AND prosecdef) THEN RAISE EXCEPTION 'SECURITY DEFINER in 173'; END IF;
END \$\$;
BEGIN;
SET LOCAL app.tenant_id = '$TENANT_B';
DO \$\$ BEGIN
 BEGIN
  -- An accrual needs a real remunerated account of its own tenant.
  INSERT INTO customer_account_interest_accruals(tenant_id,account_id,product_id,branch_id,currency,kind,period_start,period_end,days,
   gross_interest,amount,status,created_by)
  VALUES('$TENANT_B',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'DOP','REGULAR','2026-01-01','2026-01-31',31,1,1,'PROCESSING',
   account_interest_executor_173());
  RAISE EXCEPTION 'fabricated accrual accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM = 'fabricated accrual accepted' THEN RAISE; END IF;
 END;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner, guarded interest tables, append-only vouchers, RLS without context, no fabricated accrual'
guard RUNTIME "$RUNTIME"
echo 'PASS: runtime nonowner initializes the interest worker on 173 without errors'

run -f "$ROOT/database/algocredito_upgrade_173_customer_accounts_savings_interest.sql" -f "$ROOT/database/algocredito_verify_173_customer_accounts_savings_interest.sql" >/dev/null
[[ "$(types)" == "$BEFORE_TYPES" ]]
migrate
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=173')" == 1 ]]
echo 'PASS: SQL repeat and no-change official migration preserve schema and privileges'
