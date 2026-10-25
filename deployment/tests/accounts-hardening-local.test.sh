#!/usr/bin/env bash
# Entire canonical PostgreSQL runner in a new loopback-only, disposable cluster.
# Never reads .env or an existing DATABASE_URL; no production database access.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'OMITIDA: faltan dependencias backend (tsx).'; exit 0; }
WORK="$(mktemp -d /tmp/algocredito-ops-pg.XXXXXX)"
chmod 700 "$WORK"
PORT="$((59000 + RANDOM % 500))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
# Avoid macOS Kerberos negotiation for this temporary trusted loopback cluster.
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c \
  'CREATE ROLE ops_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE ops_accounts_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O ops_fixture algocredito_test
URL="postgresql://ops_fixture@127.0.0.1:$PORT/algocredito_test"
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --role=ops_fixture \
  --dbname="$URL" "$ROOT/database/$ARTIFACT"
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=ops_accounts_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
export ACCOUNTS_RUNTIME_DATABASE_URL="postgresql://ops_accounts_runtime@127.0.0.1:$PORT/algocredito_test"

# Valid runtime is non-owner, cannot become owner or create persistent objects.
psql "postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE hardening_bad LOGIN NOSUPERUSER BYPASSRLS'
if psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=hardening_bad -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/negative.log" 2>&1; then
 echo 'FAIL: accepted BYPASSRLS runtime'; exit 1
fi
grep -q 'RUNTIME_OWNERSHIP_CONFLICT' "$WORK/negative.log"
psql "postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test" -Xq -v ON_ERROR_STOP=1 -c 'ALTER ROLE hardening_bad NOBYPASSRLS; CREATE ROLE hardening_elevated NOLOGIN CREATEROLE; GRANT hardening_elevated TO hardening_bad WITH INHERIT FALSE'
if psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=hardening_bad -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/negative.log" 2>&1; then
 echo 'FAIL: accepted membership in elevated role'; exit 1
fi
grep -q 'RUNTIME_OWNERSHIP_CONFLICT' "$WORK/negative.log"
psql "postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test" -Xq -v ON_ERROR_STOP=1 -c 'REVOKE hardening_elevated FROM hardening_bad'
psql "postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test" -Xq -v ON_ERROR_STOP=1 -c 'GRANT pg_write_server_files TO hardening_bad'
if psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=hardening_bad -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/negative.log" 2>&1; then
 echo 'FAIL: accepted predefined administrative role';exit 1
fi
grep -q 'RUNTIME_OWNERSHIP_CONFLICT' "$WORK/negative.log"
psql "postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test" -Xq -v ON_ERROR_STOP=1 -c 'REVOKE pg_write_server_files FROM hardening_bad'

psql "postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test" -Xq -v ON_ERROR_STOP=1 -c 'ALTER ROLE hardening_bad NOBYPASSRLS; CREATE TABLE public.hardening_fixture(id integer); ALTER TABLE public.hardening_fixture OWNER TO hardening_bad'
if psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=hardening_bad -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/negative.log" 2>&1; then
 echo 'FAIL: accepted owner of unrelated table'; exit 1
fi
grep -q 'RUNTIME_OWNERSHIP_CONFLICT' "$WORK/negative.log"
psql "$ACCOUNTS_RUNTIME_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN RAISE EXCEPTION 'elevated runtime'; END IF;
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname LIKE 'customer_account%' AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)) THEN RAISE EXCEPTION 'RLS missing'; END IF;
 IF has_schema_privilege('public','CREATE') THEN RAISE EXCEPTION 'runtime can create application objects'; END IF;
 BEGIN EXECUTE 'SET ROLE ops_fixture'; RAISE EXCEPTION 'owner escalation'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SQL
psql "$URL" -X -A -t -v ON_ERROR_STOP=1 <<'SQL'
SELECT json_build_object('function',p.oid::regprocedure::text,'settings',p.proconfig,
  'runtimeExecute',has_function_privilege('ops_accounts_runtime',p.oid,'EXECUTE'))
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.prosecdef ORDER BY p.proname;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prosecdef AND NOT
   ('search_path=pg_catalog, public, pg_temp'=ANY(coalesce(p.proconfig,ARRAY[]::text[]))))
 THEN RAISE EXCEPTION 'unsafe definer search_path'; END IF;
END $$;
SQL
echo 'PASS: privileged/membership/ownership roles rejected; runtime/RLS and definer paths verified'
(
 cd "$ROOT/backend"
 export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 RUN_ADMISSION_POSTGRES_TEST=1
 export DATABASE_URL="$ACCOUNTS_RUNTIME_DATABASE_URL" JWT_SECRET=isolated-admission-test-never-production-0001
 export DB_ADMISSION_ENABLED=true DB_ADMISSION_MAX_ACTIVE=2 DB_ADMISSION_MAX_PER_TENANT=1 DB_ADMISSION_WAIT_MS=40
 node --import tsx --test test/helpers/database-admission-runtime.ts
)
if [[ "${ACCOUNTS_MOV_BENCHMARK:-0}" == 1 ]]; then
 (
  cd "$ROOT/backend"
  export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test RUN_POSTGRES_TESTS=1
  export APP_TEST_DISPOSABLE_DATABASE=1 DATABASE_URL="$ACCOUNTS_RUNTIME_DATABASE_URL"
  export JWT_SECRET=isolated-operational-benchmark-never-production-0001
  node --import tsx --test test/postgres-accounts-mov-contention.test.ts
 )
fi
