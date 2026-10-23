#!/usr/bin/env bash
# Real 171 baseline -> 172 (operational alerts for automatic debits) with the
# official migrator, in a disposable loopback cluster only. Never reads .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac172-upgrade.XXXXXX)"; PORT="$((55500+RANDOM%600))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE alerts_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE alerts_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O alerts_migrator alerts171
URL="postgresql://alerts_migrator@127.0.0.1:$PORT/alerts171";RUNTIME="postgresql://alerts_runtime@127.0.0.1:$PORT/alerts171"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v171.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v171.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }

# RED: 171 has no autodebit alerts, no alert history and no processing margin.
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_autodebit_alerts') IS NULL AND to_regclass('public.customer_account_autodebit_alert_events') IS NULL")" == t ]]
[[ "$(run -Atc "SELECT count(*) FROM information_schema.columns WHERE table_name='customer_account_autodebit_settings' AND column_name='overdue_alert_minutes'")" == 0 ]]
echo 'RED171: no autodebit alerts, no alert history, no processing margin'

TENANT_A="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Alerts A','alerts-a-$RANDOM','DOP','America/Santo_Domingo') RETURNING id")"
TENANT_B="$(run -Atc "INSERT INTO organizations(name,slug,currency,timezone) VALUES('Alerts B','alerts-b-$RANDOM','DOP','Pacific/Kiritimati') RETURNING id")"
ACTOR="$(run -Atc "INSERT INTO users(name,username,email,password_hash) VALUES('Configura','cfg-$RANDOM','cfg-$RANDOM@example.test','x') RETURNING id")"
# Existing configuration of a tenant is preserved; the new margin takes its default.
run -c "SET app.tenant_id='$TENANT_A'; INSERT INTO customer_account_autodebit_settings(tenant_id,enabled,window_start,window_end,retry_interval_minutes,max_attempts,
  weekend_policy,include_overdue,max_catch_up_days,mandate_approval_required,updated_by) VALUES('$TENANT_A',true,'07:30','16:00',45,4,
  'NEXT_BUSINESS_DAY',false,5,false,'$ACTOR')" >/dev/null
settings(){ run -Atc "SET app.tenant_id='$TENANT_A'; SELECT md5(string_agg(concat_ws('|',tenant_id,enabled,window_start,window_end,retry_interval_minutes,max_attempts,
  weekend_policy,include_overdue,max_catch_up_days,mandate_approval_required,version,updated_by,updated_at),',' ORDER BY tenant_id))
  FROM customer_account_autodebit_settings"; }
fingerprint(){ run -Atc "SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY id)) FROM organizations o"; }
executions(){ run -Atc "SET app.tenant_id='$TENANT_A'; SELECT count(*) FROM customer_account_autodebit_executions"; }
BEFORE_SETTINGS="$(settings)"; BEFORE_ORGS="$(fingerprint)"; BEFORE_EXECUTIONS="$(executions)"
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
 if p.is_file() and (not m or int(m[1])<=172):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['172']
artifact=db/'algocredito_baseline_v172.backup'
manifest={'formatVersion':1,'baselineVersion':172,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['171']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=alerts_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
# The 172 code runs on 171: automatic debits keep working and nothing touches the
# alert tables; the official migrator upgrades this database while the same process
# keeps running and the alert scan starts without a restart.
export WORK ROOT
declare -f migrate > "$WORK/migrate-fn.sh"
guard(){ (cd "$ROOT/backend" && env DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test JWT_SECRET=alerts-guard-isolated-test-only-0001 \
 AUTODEBIT_GUARD_DISPOSABLE=1 AUTODEBIT_GUARD_MIGRATE_FN="$WORK/migrate-fn.sh" AUTODEBIT_GUARD_PHASE="$1" DATABASE_URL="$2" \
 node --import tsx --test --test-reporter=spec test/helpers/autodebit-alerts-schema-guard-runtime.ts > "$WORK/guard-$1.log" 2>&1) \
 || { tail -40 "$WORK/guard-$1.log";return 1; }; }
guard TRANSITION "$URL"
echo 'PASS: 172 code on 171 keeps debiting without touching alerts; the scan starts after the official upgrade in the same process'
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 172 ]]
[[ "$(fingerprint)" == "$BEFORE_ORGS" ]]
[[ "$(settings)" == "$BEFORE_SETTINGS" ]]
[[ "$(executions)" == "$BEFORE_EXECUTIONS" ]]
[[ "$(run -Atc "SET app.tenant_id='$TENANT_A'; SELECT overdue_alert_minutes FROM customer_account_autodebit_settings WHERE tenant_id='$TENANT_A'")" == 60 ]]
[[ -n "$BEFORE_SETTINGS" ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY version)) FROM schema_migrations m WHERE version<172")" == "$BEFORE_LEDGER" ]]
# No historical alert is invented; financial tables never reference alerts.
[[ "$(run -Atc "SET app.tenant_id='$TENANT_A'; SELECT count(*) FROM customer_account_autodebit_alerts")" == 0 ]]
[[ "$(run -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('loans','installments','payments','payment_allocations','customer_account_movements','customer_account_autodebit_executions') AND column_name ~ 'alert'")" == 0 ]]
run -f "$ROOT/database/algocredito_verify_172_customer_accounts_autodebit_alerts.sql" >/dev/null
echo 'PASS: official 171->172 verified; tenants, settings, executions and ledger preserved; margin defaults to 60; no invented alerts'

psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') THEN RAISE EXCEPTION 'Runtime must not own the schema'; END IF;
 IF has_table_privilege('customer_account_autodebit_alerts','DELETE') OR has_table_privilege('customer_account_autodebit_alerts','TRUNCATE')
 OR NOT has_table_privilege('customer_account_autodebit_alerts','INSERT') OR NOT has_table_privilege('customer_account_autodebit_alerts','UPDATE')
 THEN RAISE EXCEPTION 'Runtime privileges on alerts'; END IF;
 IF has_table_privilege('customer_account_autodebit_alert_events','UPDATE') OR has_table_privilege('customer_account_autodebit_alert_events','DELETE')
 OR has_table_privilege('customer_account_autodebit_alert_events','TRUNCATE') OR NOT has_table_privilege('customer_account_autodebit_alert_events','INSERT')
 THEN RAISE EXCEPTION 'Runtime privileges on alert history are not append-only'; END IF;
 IF EXISTS(SELECT 1 FROM customer_account_autodebit_alerts) OR EXISTS(SELECT 1 FROM customer_account_autodebit_settings)
 THEN RAISE EXCEPTION 'Runtime no-context leak'; END IF;
END \$\$;
BEGIN;
SET LOCAL app.tenant_id = '$TENANT_B';
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM customer_account_autodebit_settings) THEN RAISE EXCEPTION 'cross-tenant settings visible'; END IF;
 BEGIN
  -- An alert needs a real execution of its own tenant.
  INSERT INTO customer_account_autodebit_alerts(id,tenant_id,execution_id,mandate_id,loan_id,account_id,branch_id,alert_kind,category,
   priority,attempts,max_attempts,status,last_event)
  VALUES(gen_random_uuid(),'$TENANT_B',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   'RETRIES_EXHAUSTED','BUSINESS','MEDIUM',3,3,'OPEN','RAISED');
  RAISE EXCEPTION 'fabricated alert accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM = 'fabricated alert accepted' THEN RAISE; END IF;
 END;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner, guarded alerts, append-only history, RLS without context, no fabricated alert'
guard RUNTIME "$RUNTIME"
echo 'PASS: runtime nonowner scans alerts on 172 without errors'

run -f "$ROOT/database/algocredito_upgrade_172_customer_accounts_autodebit_alerts.sql" -f "$ROOT/database/algocredito_verify_172_customer_accounts_autodebit_alerts.sql" >/dev/null
[[ "$(settings)" == "$BEFORE_SETTINGS" ]]
migrate
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=172')" == 1 ]]
echo 'PASS: SQL repeat and no-change official migration preserve schema, settings and privileges'
