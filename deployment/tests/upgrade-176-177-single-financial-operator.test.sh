#!/usr/bin/env bash
# Upgrade oficial 176→177 (institución operadora), repetición SQL y mantenimiento; solo clúster nuevo loopback.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac177-upgrade.XXXXXX)";chmod 700 "$WORK"
PORT="$((58700+RANDOM%100))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; }
trap cleanup EXIT;trap 'exit 130' INT;trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test"
psql "${ADMIN%/*}/postgres" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE operator_owner LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE operator_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O operator_owner algocredito_test
URL="postgresql://operator_owner@127.0.0.1:$PORT/algocredito_test"
RUNTIME="postgresql://operator_runtime@127.0.0.1:$PORT/algocredito_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v176.backup
if [[ "${OPERATOR_UPGRADE_SOURCE:-baseline}" == history ]];then
 (cd "$ROOT/database" && psql "$URL" -Xq -v ON_ERROR_STOP=1 -f algocredito_install.sql >/dev/null)
 for migration in "$ROOT/database"/algocredito_upgrade_*.sql;do
  filename="$(basename "$migration")"; [[ "$filename" =~ ^algocredito_upgrade_([0-9]+) ]]||continue
  version=$((10#${BASH_REMATCH[1]}));((version<=176))||continue
  [[ "$(psql "$URL" -XAtq -c "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")" == t ]]&&continue
  psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$migration" >/dev/null
  if [[ "$(psql "$URL" -XAtq -c "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='schema_migrations' AND column_name='checksum')")" == t ]];then
   checksum="$(app_migration_file_checksum "$migration")"
   psql "$URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE schema_migrations SET checksum='$checksum',checksum_recorded_at=now() WHERE version=$version"
  fi
 done
 echo 'PASS: actual install001 and immutable upgrade history through176 (no synthetic baseline ledger)'
else
 pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v176.backup"
fi
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
run -f "$ROOT/database/algocredito_preflight_177_single_financial_operator.sql"
export APP_TEST_DISPOSABLE_DATABASE=1 DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test
export APP_TEST_DATABASE_URL="$URL" DATABASE_URL="$URL"
export JWT_SECRET=operator-migration-isolated-test-never-production-0001
export OPERATOR_UPGRADE_STATE="$WORK/state.json" FILE_STORAGE_ROOT="$WORK/files"
(cd "$ROOT/backend" && node --import tsx test/fixtures/single-operator-upgrade-fixture.ts before)
# Una contradicción de emisor histórica exige revisión; el preflight no la corrige.
LEGACY_TENANT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))[0]["tenant"])' "$WORK/state.json")"
run -v legacy="$LEGACY_TENANT" <<'SQL'
UPDATE organizations SET tax_id='101010632' WHERE id=:'legacy'::uuid;
SQL
if run -f "$ROOT/database/algocredito_preflight_177_single_financial_operator.sql" > "$WORK/conflict.log" 2>&1;then
 echo 'FAIL: conflicting historical creditor accepted';exit 1
fi
grep -q FINANCIAL_OPERATOR_HISTORICAL_IDENTITY_REVIEW_REQUIRED "$WORK/conflict.log"
run -v legacy="$LEGACY_TENANT" <<'SQL'
UPDATE organizations SET tax_id='130862346' WHERE id=:'legacy'::uuid;
SQL
echo 'PASS: contradictory historical legal identity requires review, without automatic reassignment'
# Snapshot de todas las tablas anteriores, sin omitir empresas por RLS.
psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 > "$WORK/fingerprint.sql" <<'SQL'
SELECT format('SELECT %L||'':''||md5(coalesce(string_agg((to_jsonb(t)-ARRAY[''operator_identity_snapshot'',''representation_valid_until''])::text,''|'' ORDER BY (to_jsonb(t)-ARRAY[''operator_identity_snapshot'',''representation_valid_until''])::text),'''')) FROM public.%I t;',tablename,tablename)
 FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename;
SQL
fingerprint(){ psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 -f "$WORK/fingerprint.sql" | sha256sum | cut -d' ' -f1; }
BEFORE="$(fingerprint)"
mkdir "$WORK/candidate"
python3 - "$ROOT" "$WORK/candidate" <<'CANDIDATE'
from pathlib import Path
import json,sys
root,target=map(Path,sys.argv[1:]);db=root/'database'
for f in db.iterdir():
 if f.is_file() and f.name!='algocredito_baseline_compatibility.json':(target/f.name).symlink_to(f)
p=json.loads((db/'algocredito_baseline_compatibility.json').read_text())
p['baselines']['176']['upgrade']='PASS'
p['historyRoutes']['176']='PASS'
p['historyRoutes']['177']='PASS'
p['baselines']['176']['reason']='Isolated candidate route under test only'
(target/'algocredito_baseline_compatibility.json').write_text(json.dumps(p))
CANDIDATE
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]]||{ echo loaded;exit 0; };[[ "$1" != is-active ]]||exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=operator_runtime\n' "$RUNTIME" > "$WORK/app.env"
chmod 600 "$WORK"/*.env
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" "$@" "$WORK/candidate" > "$WORK/migrate.log" 2>&1; }
if migrate;then echo 'FAIL: maintenance requirement bypassed';exit 1;fi
grep -q 'necesita ventana de mantenimiento' "$WORK/migrate.log"||{ tail -20 "$WORK/migrate.log";exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 176 ]]
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: no-maintenance rejected without modifying old data/schema ledger'
migrate --maintenance-window||{ tail -30 "$WORK/migrate.log";exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 177 ]]
for version in 177;do
 file=("$ROOT/database/algocredito_upgrade_${version}_"*.sql)
 [[ "$(run -Atc "SELECT checksum FROM schema_migrations WHERE version=$version")" == "$(app_migration_file_checksum "${file[0]}")" ]]
 verify=("$ROOT/database/algocredito_verify_${version}_"*.sql);run -f "${verify[0]}" >/dev/null
done
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: official176->177, preflight/verify/checksum; all historical table rows identical'
# Repetición del migrador y del SQL177: sin cambios ni pérdida de sus guardas.
migrate --maintenance-window||{ tail -20 "$WORK/migrate.log";exit 1; }
run -f "$ROOT/database/algocredito_upgrade_177_single_financial_operator.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_177_single_financial_operator.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_175_account_declaration_rls_initplan.sql" >/dev/null
[[ "$(fingerprint)" == "$BEFORE" ]]
(cd "$ROOT/backend" && node --import tsx test/fixtures/single-operator-upgrade-fixture.ts after)
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF has_table_privilege('tenant_operator_versions','UPDATE') OR has_table_privilege('tenant_operator_versions','DELETE')
  OR has_table_privilege('tenant_operator_versions','TRUNCATE')
 THEN RAISE EXCEPTION 'Runtime can rewrite operator identity';END IF;
 IF EXISTS(SELECT 1 FROM tenant_operator_versions) THEN RAISE EXCEPTION 'No-context identity leak';END IF;
END $$;
SQL
echo 'PASS: official176->177, maintenance gate, repeated SQL/migrator, historical row hashes unchanged, RLS and runtime separation'
