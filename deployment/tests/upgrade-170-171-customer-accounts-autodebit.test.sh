#!/usr/bin/env bash
# Real 170 baseline -> 171 (automatic installment debits from customer accounts)
# with the official migrator, in a disposable loopback cluster only. Never reads .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac171-upgrade.XXXXXX)"; PORT="$((55500+RANDOM%600))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE autodebit_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE autodebit_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O autodebit_migrator autodebit170
URL="postgresql://autodebit_migrator@127.0.0.1:$PORT/autodebit170";RUNTIME="postgresql://autodebit_runtime@127.0.0.1:$PORT/autodebit170"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v170.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v170.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }

# RED: 170 has no mandates or executions, the AUTO_DEBIT channel is rejected and
# loan payments from accounts carry no origin.
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_autodebit_mandates') IS NULL AND to_regclass('public.customer_account_autodebit_executions') IS NULL")" == t ]]
[[ "$(run -Atc "SELECT count(*) FROM information_schema.columns WHERE table_name='customer_account_loan_payments' AND column_name IN ('origin','mandate_id','execution_id')")" == 0 ]]
[[ "$(run -Atc "SELECT pg_get_constraintdef(oid) LIKE '%AUTO_DEBIT%' FROM pg_constraint WHERE conname='payments_payment_channel_valid_048'")" == f ]]
echo 'RED170: no autodebit mandates/executions, no loan payment origin, AUTO_DEBIT channel not accepted'

TENANT_A="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Autodebit A','autodebit-a-$RANDOM','DOP','America/Santo_Domingo') RETURNING id")"
TENANT_B="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Autodebit B','autodebit-b-$RANDOM','DOP','Pacific/Kiritimati') RETURNING id")"
fingerprint(){ run -Atc "SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY id)) FROM organizations o"; }
types(){ run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t"; }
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
 if p.is_file() and (not m or int(m[1])<=171):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['171']
artifact=db/'algocredito_baseline_v171.backup'
manifest={'formatVersion':1,'baselineVersion':171,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['170']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=autodebit_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
# Regression for the premature executor write: the 2G code runs on 170 without any
# write (next xid unchanged, no executor identity), then the official migrator
# upgrades this database while the same process keeps running and the worker
# resumes on 171. Autovacuum is off in this cluster so only real writes move the xid.
export WORK ROOT
declare -f migrate > "$WORK/migrate-fn.sh"
guard(){ (cd "$ROOT/backend" && env DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test JWT_SECRET=autodebit-guard-isolated-test-only-0001 \
 AUTODEBIT_GUARD_DISPOSABLE=1 AUTODEBIT_GUARD_MIGRATE_FN="$WORK/migrate-fn.sh" AUTODEBIT_GUARD_PHASE="$1" DATABASE_URL="$2" \
 node --import tsx --test --test-reporter=spec test/helpers/autodebit-schema-guard-runtime.ts > "$WORK/guard-$1.log" 2>&1) \
 || { tail -40 "$WORK/guard-$1.log";return 1; }; }
guard TRANSITION "$URL"
echo 'PASS: 2G worker on 170 skips without writes or executor identity; resumes after the official upgrade in the same process'
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 171 ]]
[[ "$(fingerprint)" == "$BEFORE_ORGS" ]]
[[ "$(types)" == "$BEFORE_TYPES" ]]
[[ "$(methods)" == "$BEFORE_METHODS" ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m WHERE version<171")" == "$BEFORE_LEDGER" ]]
# Sin configuración ningún tenant tiene débitos automáticos; ningún producto los habilita por defecto.
[[ "$(run -Atc "SELECT count(*) FROM customer_account_autodebit_settings")" == 0 ]]
[[ "$(run -Atc "SELECT count(*) FROM account_product_versions WHERE loan_autodebit_enabled")" == 0 ]]
# Préstamos, cuotas, pagos y allocations siguen sin referenciar cuentas ni mandatos.
[[ "$(run -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('loans','installments','payments','payment_allocations','loan_disbursements') AND column_name ~ '(account|mandate)'")" == 0 ]]
run -f "$ROOT/database/algocredito_verify_171_customer_accounts_autodebit.sql" >/dev/null
echo 'PASS: official 170->171 verified; tenants, movement types, payment methods and ledger preserved; autodebit off by default; loans untouched'

psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
DO \$\$ DECLARE t text; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') THEN RAISE EXCEPTION 'Runtime must not own the schema'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_autodebit_settings','customer_account_autodebit_mandates','customer_account_autodebit_executions'] LOOP
  IF has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE') OR NOT has_table_privilege(t,'INSERT')
  OR NOT has_table_privilege(t,'UPDATE') OR NOT has_table_privilege(t,'SELECT') THEN RAISE EXCEPTION 'Runtime privileges on %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['customer_account_autodebit_mandate_events','customer_account_autodebit_attempts'] LOOP
  IF has_table_privilege(t,'UPDATE') OR has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE')
  OR NOT has_table_privilege(t,'INSERT') THEN RAISE EXCEPTION 'Runtime privileges on % are not append-only', t; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM customer_account_autodebit_mandates) OR EXISTS(SELECT 1 FROM customer_account_autodebit_executions)
 OR EXISTS(SELECT 1 FROM customer_account_autodebit_settings) THEN RAISE EXCEPTION 'Runtime no-context leak'; END IF;
END \$\$;
BEGIN;
SET LOCAL app.tenant_id = '$TENANT_A';
DO \$\$ BEGIN
 BEGIN
  INSERT INTO customer_account_autodebit_settings(tenant_id,enabled,updated_by) VALUES('$TENANT_B',true,gen_random_uuid());
  RAISE EXCEPTION 'cross-tenant insert accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM = 'cross-tenant insert accepted' THEN RAISE; END IF;
 END;
 BEGIN
  -- Un débito automático nunca lo registra una persona.
  INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,collection_branch_id,currency,amount,payment_type,
   authorization_method,authorization_reference,requires_approval,status,requested_by,idempotency_key,request_fingerprint,origin)
  VALUES(gen_random_uuid(),'$TENANT_A',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'DOP',1,'INSTALLMENT',
   'STANDING_MANDATE','AUTO-X',false,'PROCESSING',gen_random_uuid(),gen_random_uuid(),repeat('a',64),'AUTO_DEBIT');
  RAISE EXCEPTION 'human automatic debit accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM IN ('human automatic debit accepted') THEN RAISE; END IF;
 END;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner, guarded mandates/executions, append-only history/attempts, RLS without context, no cross-tenant or human automatic debit'
guard RUNTIME "$RUNTIME"
echo 'PASS: runtime nonowner initializes the 2G worker on 171 without errors'

run -f "$ROOT/database/algocredito_upgrade_171_customer_accounts_autodebit.sql" -f "$ROOT/database/algocredito_verify_171_customer_accounts_autodebit.sql" >/dev/null
migrate
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=171')" == 1 ]]
echo 'PASS: SQL repeat and no-change official migration preserve schema and privileges'
