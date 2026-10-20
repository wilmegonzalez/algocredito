#!/usr/bin/env bash
# 160 -> 161: customer accounts security, from a real 160 restore.
# Disposable loopback cluster only; never reads .env nor a persistent database.
# RED on 160 (runtime self-authorizes; a conflicted employee decides), then the
# official migrator to 161 with separate migrator, runtime and regulatory roles.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb psql pg_restore sha256sum python3 node; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 69; }
done
WORK="$(mktemp -d /tmp/ac-accounts161.XXXXXX)"; PORT="$((54000 + RANDOM % 900))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE sec_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE sec_runtime LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE sec_regulatory LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O sec_migrator accounts161
URL="postgresql://sec_migrator@127.0.0.1:$PORT/accounts161"
RUNTIME="postgresql://sec_runtime@127.0.0.1:$PORT/accounts161"
REGULATORY="postgresql://sec_regulatory@127.0.0.1:$PORT/accounts161"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
rt() { psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 "$@"; }
reg() { psql "$REGULATORY" -Xq -v ON_ERROR_STOP=1 "$@"; }

# Target folder limited to <=161 even when newer upgrades exist later.
TARGET_DATABASE="$WORK/database"
python3 - "$ROOT" "$TARGET_DATABASE" <<'PY'
import json,re,sys
from pathlib import Path
root,target=map(Path,sys.argv[1:]); target.mkdir()
for source in (root/'database').iterdir():
 if not source.is_file(): continue
 match=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',source.name)
 if match and int(match[1])>161: continue
 (target/source.name).symlink_to(source)
PY
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v160.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v160.backup"
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 160 ]]

A=11111111-1111-4111-8111-111111111161
B=22222222-2222-4222-8222-222222222161
OWNER=a1111111-1111-4111-8111-111111111161
EMPLOYEE=a2222222-2222-4222-8222-222222222161
CLIENT=c1111111-1111-4111-8111-111111111161
run >/dev/null <<SQL
BEGIN;
INSERT INTO organizations(id,name,slug,currency,timezone,tax_id_type,tax_id) VALUES
 ('$A','Synthetic security A','security161-a','DOP','America/Santo_Domingo','RNC','130862346'),
 ('$B','Synthetic security B','security161-b','DOP','America/Santo_Domingo','RNC','130862346');
INSERT INTO users(id,name,email,username,password_hash) VALUES
 ('$OWNER','Owner','owner161@example.test','owner161','test-only'),
 ('$EMPLOYEE','Employee','employee161@example.test','employee161','test-only');
SELECT set_config('app.tenant_id','$A',true);
INSERT INTO roles(id,tenant_id,code,name) VALUES ('b1111111-1111-4111-8111-111111111161','$A','DIRECCION','Dirección');
INSERT INTO memberships(tenant_id,user_id,role_id,role) VALUES
 ('$A','$OWNER','b1111111-1111-4111-8111-111111111161','ADMIN'),
 ('$A','$EMPLOYEE','b1111111-1111-4111-8111-111111111161','ADMIN');
INSERT INTO employees(tenant_id,employee_code,user_id,first_name,last_name,document_type,document_number,position,hired_on,created_by)
 VALUES ('$A','EMP-161','$EMPLOYEE','Empleado','Sintético','CEDULA','001-1234567-3','Oficial',CURRENT_DATE,'$OWNER');
INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
 VALUES ('d1111111-1111-4111-8111-111111111161','$A',1,'{}',repeat('0',64),'Política sintética');
INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
  policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
 SELECT '$CLIENT','$A','Empleado','Sintético','8095550161','$OWNER','$OWNER',now(),'APPROVED','ACTIVE',
  'd1111111-1111-4111-8111-111111111161','{}',id,id,'CEDULA','00112345673' FROM branches WHERE tenant_id='$A' AND is_main;
COMMIT;
SQL
snapshot() {
 run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true), set_config('app.branch_all','true',true);
  SELECT md5(concat_ws('|',
   (SELECT string_agg(to_jsonb(c)::text,',' ORDER BY id) FROM clients c),
   (SELECT string_agg(to_jsonb(e)::text,',' ORDER BY id) FROM employees e),
   (SELECT string_agg(to_jsonb(a)::text,',' ORDER BY id) FROM account_regulatory_authorizations a))); COMMIT;" | tail -2 | tail -1
}

# Privileges as a pre-161 deployment leaves them: the last committed
# runtime-privileges.sql without 161 grants EXECUTE on every routine, including
# the 160 writer. Found in history, so the RED survives later commits.
PRE161=''
for revision in $(git -C "$ROOT" rev-list HEAD -- deployment/scripts/lib/runtime-privileges.sql); do
 if ! git -C "$ROOT" show "$revision:deployment/scripts/lib/runtime-privileges.sql" | grep -q 'account_authorization_import_161'; then
  PRE161="$revision"; break; fi
done
[[ -n "$PRE161" ]] || { echo 'BLOCKED: no committed pre-161 runtime-privileges.sql; RED baseline unavailable'; exit 69; }
git -C "$ROOT" show "$PRE161:deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime-privileges-pre161.sql"
run -v app_role=sec_runtime -f "$WORK/runtime-privileges-pre161.sql" >/dev/null

# RED (160): the runtime registers a legal authorization by itself.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
SELECT account_authorization_record_160('$A','DEPOSIT_TAKING','GRANTED','Autoridad','LIC-RUNTIME',NULL,'2026-01-01',NULL,
  repeat('a',64),NULL,'runtime','runtime','Autoautorización desde el runtime',NULL);
DO \$\$ BEGIN
 IF NOT account_class_authorized_160('$A','DEPOSIT_TAKING') THEN RAISE EXCEPTION 'expected RED: runtime authorized itself'; END IF;
END \$\$;
COMMIT;
SQL
echo 'RED 160: runtime registered and enabled a regulatory authorization without platform signature'
# RED (160): no notion of a user who is also the client.
[[ "$(run -Atc "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('user_client_links','conflict_declarations')")" == 0 ]]
echo 'RED 160: no user-client link nor conflict declaration exists; an employee holder is undetectable'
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
if manifest['baselineVersion']!=161:
 artifact='algocredito_baseline_v161.backup'
 fingerprint=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines']['161']
 manifest={'formatVersion':1,'baselineVersion':161,'artifact':artifact,'sha256':hashlib.sha256((db/artifact).read_bytes()).hexdigest(),**fingerprint}
for name in ['algocredito_baseline.json','algocredito_baseline_compatibility.json']:
 if (target/name).exists() or (target/name).is_symlink(): (target/name).unlink()
policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text())
if policy['target']['baselineVersion']!=161:
 # Candidate target only for this disposable route test, never production evidence.
 policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
 policy['baselines'].setdefault('160',{'reconstruction':'REPRODUCIBLE','upgrade':'PASS'})
 policy['migrationInventorySha256']=m.migration_inventory_digest(target)
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy))
m.context(target)
PY
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=sec_runtime\nAPP_DB_REGULATORY_ROLE=sec_regulatory\n' "$RUNTIME" > "$WORK/app.env"
migrate() {
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
  bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$TARGET_DATABASE" > "$WORK/migrate.log" 2>&1 || { tail -20 "$WORK/migrate.log"; return 1; }
}
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 161 ]]
[[ "$(snapshot)" == "$BEFORE" ]] || { echo 'FAIL: 161 changed clients, employees or historical authorizations'; exit 1; }
echo 'PASS: official migrate.sh 160 -> 161; clients, employees and unsigned history preserved'

# GREEN: unsigned history no longer enables; runtime has no writer at all.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 IF account_class_authorized_160('$A','DEPOSIT_TAKING') OR account_class_authorized_161('$A','DEPOSIT_TAKING') THEN
  RAISE EXCEPTION 'unsigned 160 authorization still enables'; END IF;
 IF (SELECT count(*) FROM account_regulatory_authorizations) <> 1 THEN RAISE EXCEPTION 'unsigned history not preserved'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'runtime excessive privilege'; END IF;
 IF has_function_privilege('account_authorization_record_160(uuid,varchar,varchar,varchar,varchar,varchar,date,date,char,varchar,varchar,varchar,varchar,varchar)','EXECUTE')
    OR has_function_privilege('account_authorization_import_161(uuid,text,varchar,char,varchar,varchar)','EXECUTE') THEN
  RAISE EXCEPTION 'runtime can still execute an authorization writer'; END IF;
 IF has_table_privilege('account_signed_authorizations','INSERT') OR has_table_privilege('account_signed_authorizations','UPDATE')
    OR has_table_privilege('platform_installation_identity','INSERT') OR has_table_privilege('account_regulatory_authorizations','INSERT')
    OR has_table_privilege('conflict_declarations','UPDATE') OR has_table_privilege('user_client_links','DELETE') THEN
  RAISE EXCEPTION 'runtime table privileges too broad'; END IF;
 IF NOT has_function_privilege('platform_installation_id_161()','EXECUTE')
    OR NOT has_table_privilege('user_client_links','INSERT') OR NOT has_table_privilege('conflict_declarations','INSERT') THEN
  RAISE EXCEPTION 'runtime lacks its legitimate privileges'; END IF;
END \$\$;
ROLLBACK;
SQL
for statement in "SELECT account_authorization_record_160('$A','DEPOSIT_TAKING','GRANTED','X','Y',NULL,'2026-01-01',NULL,repeat('b',64),NULL,'c','a','again',NULL)" \
  "SELECT account_authorization_import_161('$A','{}','x',repeat('0',64),'PLATFORM_API','runtime')" \
  "INSERT INTO account_signed_authorizations(tenant_id) VALUES ('$A')"; do
 if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); $statement; COMMIT;" >/dev/null 2>"$WORK/rt.err"; then
  echo "FAIL: runtime executed: $statement"; exit 1; fi
 grep -q 'permission denied' "$WORK/rt.err" || { cat "$WORK/rt.err"; exit 1; }
done
# Even the owner cannot use the retired unsigned writer.
if run -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT account_authorization_record_160('$A','DEPOSIT_TAKING','GRANTED','X','Y',NULL,'2026-01-01',NULL,repeat('b',64),NULL,'c','a','owner',NULL); COMMIT;" >/dev/null 2>"$WORK/owner.err"; then
 echo 'FAIL: owner used the retired writer'; exit 1; fi
grep -q 'ACCOUNT_AUTHORIZATION_UNSIGNED_RETIRED' "$WORK/owner.err" || { cat "$WORK/owner.err"; exit 1; }
echo 'PASS: runtime cannot write authorizations (160 writer, 161 import or direct INSERT); owner cannot use the retired writer'

# Regulatory role: least privilege, reaches only the bounded import.
reg >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 IF NOT has_function_privilege('account_authorization_import_161(uuid,text,varchar,char,varchar,varchar)','EXECUTE') THEN
  RAISE EXCEPTION 'regulatory role cannot import'; END IF;
 IF has_table_privilege('account_signed_authorizations','INSERT') OR has_table_privilege('customer_accounts','SELECT')
    OR has_table_privilege('clients','SELECT') OR has_table_privilege('payments','SELECT') THEN
  RAISE EXCEPTION 'regulatory role has privileges beyond the import'; END IF;
END \$\$;
ROLLBACK;
SQL
if reg -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT account_authorization_import_161('$A','{}','x',repeat('0',64),'ON_PREMISES_IMPORT','regulatory'); COMMIT;" >/dev/null 2>"$WORK/reg.err"; then
 echo 'FAIL: import accepted an invalid document'; exit 1; fi
grep -q 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' "$WORK/reg.err" || { cat "$WORK/reg.err"; exit 1; }
if reg -c "BEGIN; SELECT set_config('app.tenant_id','$B',true); SELECT account_authorization_import_161('$A','{}','x',repeat('0',64),'ON_PREMISES_IMPORT','regulatory'); COMMIT;" >/dev/null 2>"$WORK/reg.err"; then
 echo 'FAIL: import crossed tenants'; exit 1; fi
grep -q 'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH' "$WORK/reg.err" || { cat "$WORK/reg.err"; exit 1; }
echo 'PASS: regulatory role reaches only the bounded import; invalid and cross-tenant documents rejected'

# Signed import end to end with the official CLI and the regulatory role (test key only).
cd "$ROOT/backend"
SIGNED="$(DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test WORK="$WORK" TENANT="$A" REGULATORY_DATABASE_URL="$REGULATORY" node --import tsx --input-type=module -e "
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './test/helpers/regulatory-signing.ts';
const signer = testSigner('regauth-harness-161');
writeFileSync(process.env.WORK + '/trust.json', JSON.stringify(trustFor([{ signer }])));
const client = new pg.Client({ connectionString: process.env.REGULATORY_DATABASE_URL });
await client.connect();
const installationId = (await client.query('SELECT platform_installation_id_161() AS id')).rows[0].id;
await client.end();
const document = authorizationDocument({ tenantId: process.env.TENANT, installationId, signer, legalId: { type: 'RNC', number: '130862346' } });
writeFileSync(process.env.WORK + '/auth.json', JSON.stringify(signEnvelope(document, signer)));
console.log(installationId);
")"
[[ "$SIGNED" =~ ^[0-9a-f-]{36}$ ]] || { echo "FAIL: signing fixture $SIGNED"; exit 1; }
cli() { DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test REGULATORY_TRUST_FILE="$WORK/trust.json" REGULATORY_DATABASE_URL="$REGULATORY" \
  node --import tsx src/operations/regulatory-authorization.cli.ts "$@"; }
[[ "$(cli installation-id | python3 -c 'import json,sys;print(json.load(sys.stdin)["installationId"])')" == "$SIGNED" ]]
cli request --tenant "$A" --class DEPOSIT_TAKING --output "$WORK/request.json" >/dev/null
python3 - "$WORK/request.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1])); assert d['format']=='algocredito.regulatory-authorization-request/1' and d['tenantLegalId']=={'type':'RNC','number':'130862346'}
assert not any(k in json.dumps(d).lower() for k in ('secret','private','password'))
PY
cli verify --file "$WORK/auth.json" >/dev/null
if cli import --file "$WORK/auth.json" --operator Operador >/dev/null 2>&1; then echo 'FAIL: import without --execute'; exit 1; fi
cli import --file "$WORK/auth.json" --operator Operador --execute >/dev/null
cli import --file "$WORK/auth.json" --operator Operador --execute >/dev/null # identical document: idempotent
cd "$ROOT"
[[ "$(run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT count(*)||':'||bool_and(imported_via='ON_PREMISES_IMPORT') FROM account_signed_authorizations; COMMIT;" | tail -1)" == "1:true" ]]
[[ "$(run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT count(*) FROM audit_logs WHERE action='PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED'; COMMIT;" | tail -1)" == 1 ]]
[[ "$(rt -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT account_class_authorized_161('$A','DEPOSIT_TAKING'); COMMIT;" | tail -1)" == t ]]
echo 'PASS: official CLI verifies Ed25519, imports with the regulatory role, is idempotent and audited; runtime sees it enabled'

# GREEN: the conflicted employee cannot decide, also through direct SQL as runtime.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 IF NOT user_client_conflicted_161('$A','$EMPLOYEE','$CLIENT') THEN RAISE EXCEPTION 'document match not detected'; END IF;
 IF user_client_conflicted_161('$A','$OWNER','$CLIENT') THEN RAISE EXCEPTION 'unrelated owner reported as conflicted'; END IF;
END \$\$;
SELECT set_config('app.tenant_id','$B',true);
DO \$\$ BEGIN
 IF user_client_conflicted_161('$B','$EMPLOYEE','$CLIENT') THEN RAISE EXCEPTION 'conflict leaked to another tenant'; END IF;
 IF EXISTS(SELECT 1 FROM user_client_links) OR EXISTS(SELECT 1 FROM account_signed_authorizations) THEN RAISE EXCEPTION 'tenant isolation failed'; END IF;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: document match detected under runtime and isolated per tenant'

# Repetition: SQL161 twice and a no-change upgrade keep data and privileges.
for attempt in 1 2; do
 run -f "$ROOT/database/algocredito_preflight_161_customer_accounts_security.sql" >/dev/null
 run -f "$ROOT/database/algocredito_upgrade_161_customer_accounts_security.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_161_customer_accounts_security.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_160_customer_accounts_foundation.sql" >/dev/null
done
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=161')" == 1 ]]
[[ "$(snapshot)" == "$BEFORE" ]]
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 161 ]]
[[ "$(run -Atc 'SELECT count(*) FROM platform_installation_identity')" == 1 ]]
echo 'PASS: SQL161/preflight/verify repeat and no-change upgrade preserve data, installation identity and privileges'
