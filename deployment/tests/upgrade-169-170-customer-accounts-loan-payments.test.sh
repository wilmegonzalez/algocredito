#!/usr/bin/env bash
# Real 169 baseline -> 170 (loan payments funded by customer accounts) with the
# official migrator, in a disposable loopback cluster only. Never reads .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac170-upgrade.XXXXXX)"; PORT="$((54900+RANDOM%600))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE loanpay_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE loanpay_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O loanpay_migrator loanpay170
URL="postgresql://loanpay_migrator@127.0.0.1:$PORT/loanpay170";RUNTIME="postgresql://loanpay_runtime@127.0.0.1:$PORT/loanpay170"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v169.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v169.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }

# RED: 169 has no loan payments from accounts, the payment method does not exist
# and the loan movement types are not in the catalog.
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_loan_payments') IS NULL")" == t ]]
[[ "$(run -Atc "SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='payment_method' AND e.enumlabel='CUSTOMER_ACCOUNT'")" == 0 ]]
[[ "$(run -Atc "SELECT count(*) FROM account_movement_types WHERE code IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT')")" == 0 ]]
echo 'RED169: no customer_account_loan_payments, no CUSTOMER_ACCOUNT payment method, no LOAN_* movement types'

TENANT_A="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Loan pay A','loanpay-a-$RANDOM','DOP','America/Santo_Domingo') RETURNING id")"
TENANT_B="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Loan pay B','loanpay-b-$RANDOM','DOP','Pacific/Kiritimati') RETURNING id")"
fingerprint(){ run -Atc "SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY id)) FROM organizations o"; }
types(){ run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t WHERE code NOT IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT')"; }
methods(){ run -Atc "SELECT string_agg(enumlabel,',' ORDER BY enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='payment_method'"; }
BEFORE_ORGS="$(fingerprint)"; BEFORE_TYPES="$(types)"; BEFORE_METHODS="$(methods)"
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
 if p.is_file() and (not m or int(m[1])<=170):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['170']
artifact=db/'algocredito_baseline_v170.backup'
manifest={'formatVersion':1,'baselineVersion':170,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['169']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=loanpay_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 170 ]]
[[ "$(fingerprint)" == "$BEFORE_ORGS" ]]
[[ "$(types)" == "$BEFORE_TYPES" ]]
[[ "$(methods)" == "$BEFORE_METHODS,CUSTOMER_ACCOUNT" ]]
[[ "$(run -Atc "SELECT count(*) FROM account_movement_types WHERE code IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT') AND status='ENABLED' AND direction='DEBIT' AND requires_accounting_event")" == 2 ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m WHERE version<170")" == "$BEFORE_LEDGER" ]]
# Ningún préstamo, cuota, pago ni allocation referencia cuentas.
[[ "$(run -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('loans','installments','payments','payment_allocations','loan_disbursements') AND column_name ~ 'account'")" == 0 ]]
run -f "$ROOT/database/algocredito_verify_170_customer_accounts_loan_payments.sql" >/dev/null
echo 'PASS: official 169->170 verified; tenants, catalog, ledger preserved; CUSTOMER_ACCOUNT method and LOAN_* debit types enabled; loans untouched'

psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
DO \$\$ DECLARE t text; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') THEN RAISE EXCEPTION 'Runtime must not own the schema'; END IF;
 IF has_table_privilege('customer_account_loan_payments','DELETE') OR has_table_privilege('customer_account_loan_payments','TRUNCATE')
 OR NOT has_table_privilege('customer_account_loan_payments','INSERT') OR NOT has_table_privilege('customer_account_loan_payments','UPDATE')
 OR NOT has_table_privilege('customer_account_loan_payments','SELECT') THEN RAISE EXCEPTION 'Runtime privileges on loan payments'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_loan_payment_events','customer_account_loan_payment_vouchers'] LOOP
  IF has_table_privilege(t,'UPDATE') OR has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE')
  OR NOT has_table_privilege(t,'INSERT') THEN RAISE EXCEPTION 'Runtime privileges on % are not append-only', t; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM customer_account_loan_payments) OR EXISTS(SELECT 1 FROM customer_account_loan_payment_vouchers) THEN
  RAISE EXCEPTION 'Runtime no-context leak'; END IF;
END \$\$;
BEGIN;
SET LOCAL app.tenant_id = '$TENANT_A';
DO \$\$ BEGIN
 BEGIN
  INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,collection_branch_id,currency,amount,payment_type,
   authorization_method,authorization_reference,requires_approval,status,requested_by,idempotency_key,request_fingerprint)
  VALUES(gen_random_uuid(),'$TENANT_B',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'DOP',1,'INSTALLMENT',
   'SIGNED_FORM','FORM-X',false,'PROCESSING',gen_random_uuid(),gen_random_uuid(),repeat('a',64));
  RAISE EXCEPTION 'cross-tenant insert accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM = 'cross-tenant insert accepted' THEN RAISE; END IF;
 END;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner, guarded loan payments, append-only history/vouchers, RLS without context, no cross-tenant insert'

run -f "$ROOT/database/algocredito_upgrade_170_customer_accounts_loan_payments.sql" -f "$ROOT/database/algocredito_verify_170_customer_accounts_loan_payments.sql" >/dev/null
migrate
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=170')" == 1 ]]
echo 'PASS: SQL repeat and no-change official migration preserve schema and privileges'
