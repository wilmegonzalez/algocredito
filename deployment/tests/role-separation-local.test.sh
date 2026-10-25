#!/usr/bin/env bash
# Administrative separation rehearsed only in a fresh loopback cluster.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore pg_dump psql python3 sha256sum;do command -v "$tool" >/dev/null||exit 1;done
WORK="$(mktemp -d /tmp/algocredito-role-separation.XXXXXX)";chmod 700 "$WORK"
PORT="$((58100+RANDOM%200))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE separation_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE separation_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE separation_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
CREATE DATABASE separation_test OWNER separation_runtime;
SQL
URL="postgresql://$(id -un)@127.0.0.1:$PORT/separation_test"
RUNTIME="postgresql://separation_runtime@127.0.0.1:$PORT/separation_test"
ARTIFACT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$ROOT/database/algocredito_baseline.json")"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$RUNTIME" "$ROOT/database/$ARTIFACT"
psql "$URL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
INSERT INTO organizations(id,name,slug) VALUES('00000000-0000-4000-8000-000000000001','Role A','separation-a'),('00000000-0000-4000-8000-000000000002','Role B','separation-b');
INSERT INTO branches(tenant_id,name,code,timezone) VALUES('00000000-0000-4000-8000-000000000001','Sucursal A','MAIN-A','America/Santo_Domingo'),('00000000-0000-4000-8000-000000000002','Sucursal B','MAIN-B','America/Santo_Domingo');
INSERT INTO branches(tenant_id,name,code,timezone) VALUES('00000000-0000-4000-8000-000000000001','Sucursal C','MAIN-C','America/Santo_Domingo');
INSERT INTO users(id,name,username,email,password_hash) VALUES('00000000-0000-4000-8000-000000000003','Synthetic actor','separation-fixture','separation@example.test','not-a-real-login');
INSERT INTO roles(tenant_id,code,name,permissions,is_system,is_owner) SELECT id,'OWNER','Synthetic owner',ARRAY['*']::text[],true,true FROM organizations ON CONFLICT (tenant_id,code) DO NOTHING;
INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT tenant_id,'00000000-0000-4000-8000-000000000003','OWNER',id FROM roles WHERE code='OWNER';
INSERT INTO tenant_policy_versions(tenant_id,version,config,config_hash,change_reason)
 SELECT o.id,coalesce((SELECT max(p.version) FROM tenant_policy_versions p WHERE p.tenant_id=o.id),0)+1,'{}',repeat('0',64),'Synthetic role fixture' FROM organizations o;
INSERT INTO clients(tenant_id,first_name,last_name,phone,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 SELECT b.tenant_id,'Cliente',b.code,'8095550100','00000000-0000-4000-8000-000000000003',
 (SELECT p.id FROM tenant_policy_versions p WHERE p.tenant_id=b.tenant_id ORDER BY version DESC LIMIT 1),'{}',b.id,b.id
 FROM branches b WHERE b.code IN ('MAIN-A','MAIN-C','MAIN-B');
COMMIT;
SQL
# RED: legacy owner can create objects, temporary objects and call PUBLIC routines.
[[ "$(psql "$RUNTIME" -XAtqc "SELECT has_schema_privilege('public','CREATE') AND has_database_privilege(current_database(),'TEMP')")" == t ]]
psql "$URL" -Xq -v ON_ERROR_STOP=1 -c 'GRANT USAGE ON SCHEMA public TO separation_backup;GRANT SELECT ON ALL TABLES IN SCHEMA public TO separation_backup;GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO separation_backup'
[[ "$(psql "$URL" -XAtqc "SELECT count(*)>0 FROM pg_proc WHERE pronamespace='public'::regnamespace AND prosecdef AND has_function_privilege('separation_backup',oid,'EXECUTE')")" == t ]]
echo 'RED reproduced: legacy owner + PUBLIC function execution permit unnecessary capabilities'
pg_dump --format=custom --file="$WORK/complete.dump" "$URL"
(cd "$WORK";sha256sum complete.dump > complete.dump.sha256)
printf 'ADMIN_DATABASE_URL=%s\nOWNER_ROLE=separation_owner\nAPP_DB_ROLE=separation_runtime\nBACKUP_DB_ROLE=separation_backup\n' "$URL" > "$WORK/admin.env";chmod 600 "$WORK/admin.env"
export ROLE_SEPARATION_ENV_FILE="$WORK/admin.env" ROLE_SEPARATION_MAINTENANCE=CONFIRMED ROLE_SEPARATION_CONFIRMED_DATABASE=separation_test ROLE_SEPARATION_BACKUP="$WORK/complete.dump"
bash "$ROOT/deployment/scripts/database-role-separation.sh" --plan > "$WORK/plan.log"
[[ "$(psql "$URL" -XAtqc "SELECT count(*)>0 FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner='separation_runtime'::regrole")" == t ]]
PGAPPNAME=role-separation-blocker psql "$URL" -Xq -c 'SELECT pg_sleep(3)' > /dev/null & BLOCKER=$!
for ((i=0;i<50;i++));do [[ "$(psql "$URL" -XAtqc "SELECT count(*) FROM pg_stat_activity WHERE application_name='role-separation-blocker'")" == 1 ]]&&break;sleep .02;done
if bash "$ROOT/deployment/scripts/database-role-separation.sh" --apply > "$WORK/blocked.log" 2>&1;then echo 'FAIL: active sessions accepted';exit 1;fi
grep -q 'ROLE_SEPARATION_REQUIRES_NO_OTHER_SESSIONS' "$WORK/blocked.log"
wait "$BLOCKER"
bash "$ROOT/deployment/scripts/database-role-separation.sh" --apply > "$WORK/apply.log" 2>&1 || { tail -30 "$WORK/apply.log";exit 1; }
bash "$ROOT/deployment/scripts/database-role-separation.sh" --apply > "$WORK/repeat.log" 2>&1 || { tail -30 "$WORK/repeat.log";exit 1; }
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)) THEN RAISE EXCEPTION 'elevated';END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=current_user::regrole) THEN RAISE EXCEPTION 'owner';END IF;
 IF has_schema_privilege('public','CREATE') OR has_database_privilege(current_database(),'TEMP') THEN RAISE EXCEPTION 'DDL capability';END IF;
 IF EXISTS(SELECT 1 FROM pg_sequences WHERE schemaname='public' AND has_sequence_privilege(format('%I.%I',schemaname,sequencename),'UPDATE')) THEN RAISE EXCEPTION 'setval capability';END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname LIKE 'customer_account%' AND (NOT relrowsecurity OR NOT relforcerowsecurity)) THEN RAISE EXCEPTION 'RLS not forced';END IF;
 BEGIN EXECUTE 'SET ROLE separation_owner';RAISE EXCEPTION 'owner escalation';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 IF (SELECT count(*) FROM branches)<>0 THEN RAISE EXCEPTION 'unscoped data';END IF;
END $$;
BEGIN;SELECT set_config('app.tenant_id','00000000-0000-4000-8000-000000000001',true), set_config('app.branch_all','true',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM branches WHERE code='MAIN-A')<>1 OR EXISTS(SELECT 1 FROM branches WHERE tenant_id<>'00000000-0000-4000-8000-000000000001'::uuid) THEN RAISE EXCEPTION 'tenant isolation';END IF;
 BEGIN UPDATE audit_logs SET action=action;RAISE EXCEPTION 'audit editable';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
SELECT id AS allowed_branch FROM branches WHERE code='MAIN-A' \gset
SELECT set_config('app.branch_scope_enabled','true',true),set_config('app.branch_all','false',true),set_config('app.branch_ids',:'allowed_branch',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM clients)<>1 OR EXISTS(SELECT 1 FROM clients WHERE last_name<>'MAIN-A') THEN RAISE EXCEPTION 'branch scope';END IF;
 BEGIN INSERT INTO branches(tenant_id,name,code,timezone) VALUES('00000000-0000-4000-8000-000000000002','Cross tenant','CROSS','America/Santo_Domingo');RAISE EXCEPTION 'cross tenant insert';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;ROLLBACK;
SQL
[[ "$(psql "$URL" -XAtqc "SELECT count(*) FROM branches WHERE code IN ('MAIN-A','MAIN-B')")" == 2 ]]
[[ "$(psql "$URL" -XAtqc "SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e') AND has_function_privilege('separation_backup',p.oid,'EXECUTE')")" == 0 ]]
echo 'GREEN: scoped transfer, repeated execution, non-owner runtime, denied DDL/setval/escalation, FORCE RLS, tenant isolation, immutable audit, backup no application EXECUTE; original synthetic rows preserved'
