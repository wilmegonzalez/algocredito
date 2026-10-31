#!/usr/bin/env bash
# Upgrade oficial 175→176 (institución operadora), repetición SQL y mantenimiento; solo clúster nuevo loopback.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac176-upgrade.XXXXXX)";chmod 700 "$WORK"
PORT="$((58700+RANDOM%100))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; }
trap cleanup EXIT;trap 'exit 130' INT;trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/enablement_test"
psql "${ADMIN%/*}/postgres" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE declaration_owner LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE declaration_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O declaration_owner enablement_test
URL="postgresql://declaration_owner@127.0.0.1:$PORT/enablement_test"
RUNTIME="postgresql://declaration_runtime@127.0.0.1:$PORT/enablement_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v175.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v175.backup"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
run -f "$ROOT/database/algocredito_preflight_176_account_operating_institution.sql"
run -c "INSERT INTO organizations(name,slug,legal_name) VALUES('Synthetic upgrade institution','enablement-upgrade','Synthetic institution')"
# Snapshot de todas las tablas anteriores, sin omitir empresas por RLS.
psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 > "$WORK/fingerprint.sql" <<'SQL'
SELECT format('SELECT %L||'':''||md5(coalesce(string_agg(to_jsonb(t)::text,''|'' ORDER BY to_jsonb(t)::text),'''')) FROM public.%I t;',tablename,tablename)
 FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename;
SQL
fingerprint(){ psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 -f "$WORK/fingerprint.sql" | sha256sum | cut -d' ' -f1; }
BEFORE="$(fingerprint)"
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]]||{ echo loaded;exit 0; };[[ "$1" != is-active ]]||exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=declaration_runtime\n' "$RUNTIME" > "$WORK/app.env"
chmod 600 "$WORK"/*.env
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" "$@" "$ROOT/database" > "$WORK/migrate.log" 2>&1; }
if migrate;then echo 'FAIL: maintenance requirement bypassed';exit 1;fi
grep -q 'necesita ventana de mantenimiento' "$WORK/migrate.log"||{ tail -20 "$WORK/migrate.log";exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 175 ]]
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: no-maintenance rejected without modifying old data/schema ledger'
migrate --maintenance-window||{ tail -30 "$WORK/migrate.log";exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 176 ]]
for version in 176;do
 file=("$ROOT/database/algocredito_upgrade_${version}_"*.sql)
 [[ "$(run -Atc "SELECT checksum FROM schema_migrations WHERE version=$version")" == "$(app_migration_file_checksum "${file[0]}")" ]]
 verify=("$ROOT/database/algocredito_verify_${version}_"*.sql);run -f "${verify[0]}" >/dev/null
done
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: official175->176, preflight/verify/checksum; all historical table rows identical'
# Repetición del migrador y del SQL176: sin cambios ni pérdida de sus guardas.
migrate --maintenance-window||{ tail -20 "$WORK/migrate.log";exit 1; }
run -f "$ROOT/database/algocredito_upgrade_176_account_operating_institution.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_176_account_operating_institution.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_175_account_declaration_rls_initplan.sql" >/dev/null
[[ "$(fingerprint)" == "$BEFORE" ]]
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF has_table_privilege('account_type_declarations','UPDATE') OR has_table_privilege('account_enablement_documents','DELETE')
  OR has_table_privilege('account_institution_links','DELETE') OR has_table_privilege('account_institution_links','TRUNCATE')
  OR has_table_privilege('account_institution_link_events','UPDATE') OR has_table_privilege('account_institution_link_events','DELETE')
  OR has_schema_privilege('public','CREATE')
 THEN RAISE EXCEPTION 'Runtime elevated';END IF;
 IF NOT has_table_privilege('account_institution_links','INSERT') OR NOT has_column_privilege('account_institution_links','status','UPDATE')
  OR NOT has_column_privilege('account_institution_links','ended_by','UPDATE')
 THEN RAISE EXCEPTION 'Runtime cannot request or end a link';END IF;
 -- Auditoría 2026-10-31: la revisión de plataforma solo la escribe el contrato del puente Admin.
 IF has_column_privilege('account_institution_links','reviewed_by_platform','UPDATE')
  OR has_column_privilege('account_institution_links','ended_by_platform','UPDATE')
 THEN RAISE EXCEPTION 'Runtime can write platform review';END IF;
 IF EXISTS(SELECT 1 FROM account_institution_links) OR EXISTS(SELECT 1 FROM account_institution_link_events)
 THEN RAISE EXCEPTION 'No-context link leak';END IF;
 -- Sin vinculación, la empresa existente sigue siendo su propia institución (camino directo intacto).
 IF EXISTS(SELECT 1 FROM account_type_declarations WHERE institution_source<>'DIRECT') THEN RAISE EXCEPTION 'Existing declarations reclassified';END IF;
END $$;
SQL
echo 'PASS: SQL/migrator repetition, RLS InitPlan, append-only history and least privileges; no persistent database accessed'
