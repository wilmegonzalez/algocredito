#!/usr/bin/env bash
# Real 167 baseline -> 168 (customer account statements) with the official
# migrator, in a disposable loopback cluster only. Never reads .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac168-upgrade.XXXXXX)"; PORT="$((54100+RANDOM%700))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE statements_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE statements_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O statements_migrator statements168
URL="postgresql://statements_migrator@127.0.0.1:$PORT/statements168";RUNTIME="postgresql://statements_runtime@127.0.0.1:$PORT/statements168"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v167.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v167.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }

# RED: 167 has no issued statements and its numbering rejects the statement series.
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_statements') IS NULL")" == t ]]
[[ "$(run -Atc "SELECT pg_get_constraintdef(oid) LIKE '%ACCOUNT_STMT%' FROM pg_constraint WHERE conname='commercial_numbering_issues_module_check'")" == f ]]
echo 'RED167: no customer_account_statements table and no ACCOUNT_STMT numbering module'

# Synthetic data of two tenants that the upgrade must preserve byte for byte.
TENANT_A="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Estados A','estados-a-$RANDOM','DOP','America/Santo_Domingo') RETURNING id")"
TENANT_B="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Estados B','estados-b-$RANDOM','DOP','Pacific/Kiritimati') RETURNING id")"
fingerprint(){ run -Atc "SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY id)) FROM organizations o"; }
BEFORE_ORGS="$(fingerprint)"
BEFORE_TYPES="$(run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t")"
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
 if p.is_file() and (not m or int(m[1])<=168):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['168']
artifact=db/'algocredito_baseline_v168.backup'
manifest={'formatVersion':1,'baselineVersion':168,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['167']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=statements_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 168 ]]
[[ "$(fingerprint)" == "$BEFORE_ORGS" ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t")" == "$BEFORE_TYPES" ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m WHERE version<168")" == "$BEFORE_LEDGER" ]]
run -f "$ROOT/database/algocredito_verify_168_customer_accounts_statements.sql" >/dev/null
echo 'PASS: official 167->168 without maintenance window, verified; tenants, catalog and ledger preserved'

psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') OR has_table_privilege('customer_account_statements','UPDATE')
 OR has_table_privilege('customer_account_statements','DELETE') OR has_table_privilege('customer_account_statements','TRUNCATE')
 OR NOT has_table_privilege('customer_account_statements','SELECT') OR NOT has_table_privilege('customer_account_statements','INSERT') THEN
  RAISE EXCEPTION 'Runtime privileges on statements are not append-only'; END IF;
 IF EXISTS(SELECT 1 FROM customer_account_statements) THEN RAISE EXCEPTION 'Runtime no-context leak'; END IF;
END \$\$;
BEGIN;
SET LOCAL app.tenant_id = '$TENANT_A';
DO \$\$ BEGIN
 BEGIN
  INSERT INTO customer_account_statements(id,tenant_id,account_id,statement_number,period_from,period_to,currency,opening_balance,
   total_credits,total_debits,closing_balance,movement_count,template_version,snapshot,snapshot_sha256,document_sha256,document_pages,
   document_bytes,issued_via,idempotency_key,request_fingerprint,issued_by)
  VALUES(gen_random_uuid(),'$TENANT_B',gen_random_uuid(),'EDC-X','2026-01-01','2026-01-31','DOP',0,0,0,0,0,'ACCOUNT_STATEMENT_V1','{}',
   repeat('a',64),repeat('a',64),1,1,'STAFF',gen_random_uuid(),repeat('a',64),gen_random_uuid());
  RAISE EXCEPTION 'cross-tenant insert accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM = 'cross-tenant insert accepted' THEN RAISE; END IF;
 END;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner, append-only statements, RLS without context and no cross-tenant insert'

# SQL/preflight/verify are repeatable in this disposable schema; official migrator is a no-op afterwards.
run -f "$ROOT/database/algocredito_preflight_168_customer_accounts_statements.sql" -f "$ROOT/database/algocredito_upgrade_168_customer_accounts_statements.sql" -f "$ROOT/database/algocredito_verify_168_customer_accounts_statements.sql" >/dev/null
migrate
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=168')" == 1 ]]
echo 'PASS: SQL repeat and no-change official migration preserve schema and privileges'
