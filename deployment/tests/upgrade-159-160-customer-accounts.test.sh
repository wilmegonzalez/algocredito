#!/usr/bin/env bash
# 159 -> 160: Cuentas de Clientes, fase 1, from a real 159 restore.
# Disposable loopback cluster only; never reads .env nor a persistent database.
# Checks the official migrator, data preservation, nonowner runtime privileges,
# platform-only legal authorizations, append-only history, RLS and repetition.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb psql pg_restore sha256sum python3; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 69; }
done
WORK="$(mktemp -d /tmp/ac-accounts160.XXXXXX)"; PORT="$((55000 + RANDOM % 900))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE accounts_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE accounts_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O accounts_migrator accounts160
URL="postgresql://accounts_migrator@127.0.0.1:$PORT/accounts160"
RUNTIME="postgresql://accounts_runtime@127.0.0.1:$PORT/accounts160"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
rt() { psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 "$@"; }
# Historical 159→160 test even when newer upgrades exist: keep the 160 target.
TARGET_DATABASE="$WORK/database"
python3 - "$ROOT" "$TARGET_DATABASE" <<'PY'
import hashlib,json,re,sys
from pathlib import Path
root,target=map(Path,sys.argv[1:]); target.mkdir()
for source in (root/'database').iterdir():
 if not source.is_file() or source.name in ['algocredito_baseline.json','algocredito_baseline_compatibility.json']: continue
 match=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',source.name)
 if match and int(match[1])>160: continue
 (target/source.name).symlink_to(source)
artifact='algocredito_baseline_v160.backup'
fingerprint=json.loads((root/'database/algocredito_baseline_fingerprints.json').read_text())['baselines']['160']
manifest={'formatVersion':1,'baselineVersion':160,'artifact':artifact,
 'sha256':hashlib.sha256((root/'database'/artifact).read_bytes()).hexdigest(),**fingerprint}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
(target/'algocredito_baseline_compatibility.json').write_text(
 (root/'deployment/reports/baseline-compatibility-policy-v160.json').read_text())
PY
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v159.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v159.backup"
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 159 ]]

A=11111111-1111-4111-8111-111111111160
B=22222222-2222-4222-8222-222222222160
OWNER=a1111111-1111-4111-8111-111111111160
run >/dev/null <<SQL
BEGIN;
INSERT INTO organizations(id,name,slug,currency,timezone) VALUES
 ('$A','Synthetic accounts A','accounts160-a','DOP','America/Santo_Domingo'),
 ('$B','Synthetic accounts B','accounts160-b','DOP','America/Santo_Domingo');
INSERT INTO users(id,name,email,username,password_hash) VALUES ('$OWNER','Owner','owner160@example.test','owner160','test-only');
SELECT set_config('app.tenant_id','$A',true);
INSERT INTO roles(id,tenant_id,code,name) VALUES ('b1111111-1111-4111-8111-111111111160','$A','DIRECCION','Dirección');
INSERT INTO memberships(tenant_id,user_id,role_id,role) VALUES ('$A','$OWNER','b1111111-1111-4111-8111-111111111160','ADMIN');
INSERT INTO commercial_numbering_formats(tenant_id,module,template,reset,revision,updated_by)
 VALUES ('$A','LOANS','P-{SEQ:6}','NONE',1,'$OWNER'),('$A','CASH_INCOME','CJ-{SEQ:6}','NONE',1,'$OWNER');
INSERT INTO audit_logs(tenant_id,user_id,action,entity_type,entity_id,metadata,created_at)
 VALUES ('$A','$OWNER','CLIENT_UPDATED','client','$A','{}',now() - interval '3 days');
COMMIT;
SQL
snapshot() {
 run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true);
  SELECT md5(concat_ws('|',
   (SELECT string_agg(to_jsonb(f)::text,',' ORDER BY module) FROM commercial_numbering_formats f),
   (SELECT string_agg(to_jsonb(b)::text,',' ORDER BY id) FROM branches b),
   (SELECT string_agg(action||entity_id::text,',' ORDER BY id) FROM audit_logs))); COMMIT;" | tail -1
}
BEFORE="$(snapshot)"

mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=accounts_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate() {
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
  bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$TARGET_DATABASE" > "$WORK/migrate.log" 2>&1 || { tail -20 "$WORK/migrate.log"; return 1; }
}
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 160 ]]
[[ "$(snapshot)" == "$BEFORE" ]] || { echo 'FAIL: 160 changed existing numbering, branches or audit'; exit 1; }
echo 'PASS: official migrate.sh 159 -> 160; existing numbering formats, branches and audit intact'

# Runtime: nonowner, NOBYPASSRLS; catalogs read-only; authorizations only through the bounded function.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ DECLARE t text; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'runtime excessive privilege'; END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE relname LIKE 'account%' AND relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) THEN
  RAISE EXCEPTION 'runtime owns account tables'; END IF;
 FOREACH t IN ARRAY ARRAY['account_regulatory_classes','account_product_types','account_regulatory_authorizations'] LOOP
  IF NOT has_table_privilege(t,'SELECT') OR has_table_privilege(t,'INSERT') OR has_table_privilege(t,'UPDATE')
     OR has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE') THEN RAISE EXCEPTION 'catalog privileges %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['account_product_versions','customer_account_parties','customer_account_status_events',
   'client_compliance_profiles','client_compliance_reviews'] LOOP
  IF NOT has_table_privilege(t,'INSERT') OR has_table_privilege(t,'UPDATE') OR has_table_privilege(t,'DELETE')
     OR has_table_privilege(t,'TRUNCATE') THEN RAISE EXCEPTION 'append-only privileges %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['account_products','customer_accounts','party_affiliations'] LOOP
  IF NOT has_table_privilege(t,'UPDATE') OR has_table_privilege(t,'DELETE') OR has_table_privilege(t,'TRUNCATE')
    THEN RAISE EXCEPTION 'mutable-row privileges %', t; END IF;
 END LOOP;
 -- 161 privileges (current runtime-privileges.sql) already remove the runtime's
 -- EXECUTE on the 160 writer; the platform role owns registration.
 IF has_function_privilege('account_authorization_record_160(uuid,varchar,varchar,varchar,varchar,varchar,date,date,char,varchar,varchar,varchar,varchar,varchar)','EXECUTE')
   THEN RAISE EXCEPTION 'runtime can execute the authorization writer'; END IF;
 IF (SELECT count(*) FROM account_product_types)<>5 OR (SELECT count(*) FROM account_regulatory_classes)<>3
   THEN RAISE EXCEPTION 'catalogs missing'; END IF;
 IF account_class_authorized_160('$A','DEPOSIT_TAKING') THEN RAISE EXCEPTION 'authorized without a record'; END IF;
 IF NOT account_class_authorized_160('$A','INTERNAL_ONLY') THEN RAISE EXCEPTION 'internal class requires no authorization'; END IF;
END \$\$;
COMMIT;
SQL
# Historical 160 writer behaviour, exercised by its owner (the runtime no longer may).
run >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 PERFORM account_authorization_record_160('$A','DEPOSIT_TAKING','GRANTED','Superintendencia','LIC-160',NULL,
   '2026-01-01',NULL,repeat('a',64),NULL,'platform','actor','Synthetic grant',NULL);
 IF NOT account_class_authorized_160('$A','DEPOSIT_TAKING') THEN RAISE EXCEPTION 'grant not effective'; END IF;
END \$\$;
COMMIT;
SQL
if run -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT account_authorization_record_160('$B','DEPOSIT_TAKING','GRANTED','X','Y',NULL,'2026-01-01',NULL,repeat('b',64),NULL,'c','a','cross tenant',NULL); COMMIT;" >/dev/null 2>"$WORK/cross.err"; then
 echo 'FAIL: writer authorized another tenant'; exit 1; fi
grep -q 'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH' "$WORK/cross.err" || { cat "$WORK/cross.err"; exit 1; }
if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); INSERT INTO account_regulatory_authorizations(tenant_id,regulatory_class,sequence,action,reason,platform_client_id,platform_actor_id) VALUES ('$A','CUSTOMER_BALANCE',1,'GRANTED','direct','c','a'); COMMIT;" >/dev/null 2>"$WORK/direct.err"; then
 echo 'FAIL: runtime inserted an authorization directly'; exit 1; fi
grep -q 'permission denied' "$WORK/direct.err" || { cat "$WORK/direct.err"; exit 1; }
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$B',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM account_regulatory_authorizations) THEN RAISE EXCEPTION 'tenant isolation failed'; END IF;
 IF account_class_authorized_160('$B','DEPOSIT_TAKING') THEN RAISE EXCEPTION 'grant leaked to another tenant'; END IF;
END \$\$;
ROLLBACK;
SQL
echo 'PASS: runtime nonowner/RLS; catalogs read-only; authorizations only through the tenant-bound function'

# Even the owner cannot rewrite catalogs or authorization history.
for statement in "UPDATE account_product_types SET is_available=true WHERE code='TERM_DEPOSIT'" \
  "DELETE FROM account_regulatory_classes" "UPDATE account_regulatory_authorizations SET authority='X'" \
  "DELETE FROM account_regulatory_authorizations" "TRUNCATE account_regulatory_authorizations"; do
 if run -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); $statement; COMMIT;" >/dev/null 2>"$WORK/owner.err"; then
  echo "FAIL: owner executed '$statement'"; exit 1; fi
 grep -Eq 'ACCOUNT_(CATALOG|HISTORY)_IMMUTABLE' "$WORK/owner.err" || { cat "$WORK/owner.err"; exit 1; }
done
echo 'PASS: catalogs and authorization history reject UPDATE/DELETE/TRUNCATE even for the owner'

AUTHS="$(run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT count(*) FROM account_regulatory_authorizations; COMMIT;" | tail -1)"
for attempt in 1 2; do
 run -f "$ROOT/database/algocredito_preflight_160_customer_accounts_foundation.sql" >/dev/null
 run -f "$ROOT/database/algocredito_upgrade_160_customer_accounts_foundation.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_160_customer_accounts_foundation.sql" >/dev/null
done
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=160')" == 1 ]]
[[ "$(run -Atc "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT count(*) FROM account_regulatory_authorizations; COMMIT;" | tail -1)" == "$AUTHS" ]]
[[ "$(run -Atc 'SELECT count(*) FROM account_product_types')" == 5 ]]
[[ "$(snapshot)" == "$BEFORE" ]]
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 160 ]]
echo 'PASS: SQL160/preflight/verify repeat and no-change upgrade keep catalogs, authorizations and existing data'
