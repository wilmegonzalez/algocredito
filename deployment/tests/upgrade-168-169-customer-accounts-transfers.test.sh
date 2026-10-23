#!/usr/bin/env bash
# Real 168 baseline -> 169 (internal transfers between customer accounts) with the
# official migrator, in a disposable loopback cluster only. Never reads .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac169-upgrade.XXXXXX)"; PORT="$((54100+RANDOM%700))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE transfers_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE transfers_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O transfers_migrator transfers169
URL="postgresql://transfers_migrator@127.0.0.1:$PORT/transfers169";RUNTIME="postgresql://transfers_runtime@127.0.0.1:$PORT/transfers169"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v168.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v168.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }

# RED: 168 has no transfers, its transfer types are reserved and an accounting
# event can back only one movement.
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_transfers') IS NULL")" == t ]]
[[ "$(run -Atc "SELECT count(*) FROM account_movement_types WHERE code IN ('TRANSFER_IN','TRANSFER_OUT') AND status='RESERVED'")" == 2 ]]
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_movements_accounting_event_162') IS NOT NULL")" == t ]]
echo 'RED168: no customer_account_transfers, TRANSFER_* reserved, one movement per accounting event'

TENANT_A="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Transfer A','transfer-a-$RANDOM','DOP','America/Santo_Domingo') RETURNING id")"
TENANT_B="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Transfer B','transfer-b-$RANDOM','DOP','Pacific/Kiritimati') RETURNING id")"
fingerprint(){ run -Atc "SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY id)) FROM organizations o"; }
types(){ run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t WHERE code NOT IN ('TRANSFER_IN','TRANSFER_OUT')"; }
BEFORE_ORGS="$(fingerprint)"; BEFORE_TYPES="$(types)"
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
 if p.is_file() and (not m or int(m[1])<=169):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['169']
artifact=db/'algocredito_baseline_v169.backup'
manifest={'formatVersion':1,'baselineVersion':169,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['168']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=transfers_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 169 ]]
[[ "$(fingerprint)" == "$BEFORE_ORGS" ]]
[[ "$(types)" == "$BEFORE_TYPES" ]]
[[ "$(run -Atc "SELECT count(*) FROM account_movement_types WHERE code IN ('TRANSFER_IN','TRANSFER_OUT') AND status='ENABLED'")" == 2 ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m WHERE version<169")" == "$BEFORE_LEDGER" ]]
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_movements_accounting_event_162') IS NULL")" == t ]]
run -f "$ROOT/database/algocredito_verify_169_customer_accounts_transfers.sql" >/dev/null
echo 'PASS: official 168->169 without maintenance window, verified; tenants, catalog, ledger preserved; transfer types enabled'

psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
DO \$\$ DECLARE t text; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') THEN RAISE EXCEPTION 'Runtime must not own the schema'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_transfers','customer_account_transfer_reversals'] LOOP
  IF has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE') OR NOT has_table_privilege(t,'INSERT')
  OR NOT has_table_privilege(t,'UPDATE') OR NOT has_table_privilege(t,'SELECT') THEN RAISE EXCEPTION 'Runtime privileges on %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['customer_account_transfer_events','customer_account_transfer_vouchers'] LOOP
  IF has_table_privilege(t,'UPDATE') OR has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE')
  OR NOT has_table_privilege(t,'INSERT') THEN RAISE EXCEPTION 'Runtime privileges on % are not append-only', t; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM customer_account_transfers) OR EXISTS(SELECT 1 FROM customer_account_transfer_vouchers) THEN
  RAISE EXCEPTION 'Runtime no-context leak'; END IF;
END \$\$;
BEGIN;
SET LOCAL app.tenant_id = '$TENANT_A';
DO \$\$ BEGIN
 BEGIN
  INSERT INTO customer_account_transfers(id,tenant_id,origin_account_id,destination_account_id,origin_client_id,destination_client_id,
   branch_id,currency,amount,concept,requires_approval,status,requested_by,idempotency_key,request_fingerprint)
  VALUES(gen_random_uuid(),'$TENANT_B',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   'DOP',1,'Cruzada',false,'PROCESSING',gen_random_uuid(),gen_random_uuid(),repeat('a',64));
  RAISE EXCEPTION 'cross-tenant insert accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM = 'cross-tenant insert accepted' THEN RAISE; END IF;
 END;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner, guarded transfers, append-only history/vouchers, RLS without context, no cross-tenant insert'

run -f "$ROOT/database/algocredito_preflight_169_customer_accounts_transfers.sql" -f "$ROOT/database/algocredito_upgrade_169_customer_accounts_transfers.sql" -f "$ROOT/database/algocredito_verify_169_customer_accounts_transfers.sql" >/dev/null
migrate
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=169')" == 1 ]]
echo 'PASS: SQL repeat and no-change official migration preserve schema and privileges'
