#!/usr/bin/env bash
# Real 165 restore -> 166 official migrator, disposable loopback only.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac166-upgrade.XXXXXX)"; PORT="$((54100+RANDOM%700))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE integrity_migrator LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE integrity_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O integrity_migrator integrity166
URL="postgresql://integrity_migrator@127.0.0.1:$PORT/integrity166";RUNTIME="postgresql://integrity_runtime@127.0.0.1:$PORT/integrity166"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v165.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v165.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
[[ "$(run -Atc "SELECT to_regclass('public.customer_account_operations') IS NOT NULL")" == t ]]
[[ "$(run -Atc "SELECT NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='account_reversal_denominations_complete_165')")" == t ]]
echo 'RED165: approval/reversal workflow and liability protection absent'
BEFORE="$(run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t")"
mkdir "$WORK/bin" "$WORK/log" "$WORK/database"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded;exit 0; };[[ "$1" != is-active ]] || exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
# Isolated allowlist for the route UNDER TEST, never publication of PASS evidence.
python3 - "$ROOT" "$WORK/database" <<'PY'
import pathlib,json,re,importlib.util,sys
root,target=map(pathlib.Path,sys.argv[1:]);db=root/'database'
for p in db.iterdir():
 if p.name in ('algocredito_baseline.json','algocredito_baseline_compatibility.json'):continue
 m=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',p.name)
 if p.is_file() and (not m or int(m[1])<=166):(target/p.name).symlink_to(p)
reg=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['166']
import hashlib
artifact=db/'algocredito_baseline_v166.backup'
manifest={'formatVersion':1,'baselineVersion':166,'artifact':artifact.name,'sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),**reg}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text());policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
policy['baselines']['165']={'reconstruction':'REPRODUCIBLE','upgrade':'PASS','reason':'Disposable route under test, not release certification'}
policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy));m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=integrity_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$WORK/database" > "$WORK/migrate.log" 2>&1 || { tail -25 "$WORK/migrate.log";return 1; }; }
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 166 ]]
[[ "$(run -Atc "SELECT md5(string_agg(to_jsonb(t)::text,',' ORDER BY code)) FROM account_movement_types t")" == "$BEFORE" ]]
run -f "$ROOT/database/algocredito_verify_166_customer_accounts_provenance_completion.sql"
echo 'PASS: official165->166, verified; catalog unchanged; only deposits/withdrawals enabled'
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole))
 OR has_schema_privilege('public','CREATE') OR has_table_privilege('customer_account_operations','DELETE,TRUNCATE')
 OR has_table_privilege('customer_account_operation_vouchers','UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('customer_account_operation_events','UPDATE,DELETE,TRUNCATE') THEN RAISE EXCEPTION 'Runtime excessive privileges'; END IF;
 IF EXISTS(SELECT 1 FROM customer_account_operations) THEN RAISE EXCEPTION 'Runtime no-context leak'; END IF;
END $$;
SQL
echo 'PASS: runtime nonowner, no bypass/DDL/history mutation; RLS without context'
# SQL/preflight/verify are repeatable in this disposable schema, without renumbering history.
run -f "$ROOT/database/algocredito_preflight_166_customer_accounts_provenance_completion.sql" -f "$ROOT/database/algocredito_upgrade_166_customer_accounts_provenance_completion.sql" -f "$ROOT/database/algocredito_verify_166_customer_accounts_provenance_completion.sql"
migrate
echo 'PASS: SQL repeat and no-change official migration preserve schema and privileges'
