#!/usr/bin/env bash
# Upgrade oficial 177→178 (AlgoCrédito Admin) con migrate.sh, desde baseline v177
# (por omisión) o desde historia real install001+upgrades≤177
# (ADMIN_UPGRADE_SOURCE=history). Solo clúster nuevo loopback; nunca .env ni base persistente.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac178-upgrade.XXXXXX)"; chmod 700 "$WORK"
PORT="$((58800 + RANDOM % 100))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test"
psql "${ADMIN%/*}/postgres" -Xq -v ON_ERROR_STOP=1 -c \
  'CREATE ROLE upg_owner LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE upg_runtime LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE upg_panel LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O upg_owner algocredito_test
URL="postgresql://upg_owner@127.0.0.1:$PORT/algocredito_test"
RUNTIME="postgresql://upg_runtime@127.0.0.1:$PORT/algocredito_test"
PANEL="postgresql://upg_panel@127.0.0.1:$PORT/algocredito_test"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
if [[ "${ADMIN_UPGRADE_SOURCE:-baseline}" == history ]]; then
  (cd "$DATABASE_DIR" && run -f algocredito_install.sql >/dev/null)
  for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
    filename="$(basename "$migration")"; [[ "$filename" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
    version=$((10#${BASH_REMATCH[1]})); ((version <= 177)) || continue
    [[ "$(run -XAtq -c "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")" == t ]] && continue
    run -f "$migration" >/dev/null
    if [[ "$(run -XAtq -c "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='schema_migrations' AND column_name='checksum')")" == t ]]; then
      run -c "UPDATE schema_migrations SET checksum='$(app_migration_file_checksum "$migration")',checksum_recorded_at=now() WHERE version=$version"
    fi
  done
  echo 'PASS: historia real install001 + upgrades hasta 177 (sin ledger sintético de baseline)'
else
  app_baseline_artifact_verified "$DATABASE_DIR" algocredito_baseline_v177.backup
  pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$DATABASE_DIR/algocredito_baseline_v177.backup"
fi
[[ "$(run -XAtc 'SELECT max(version) FROM schema_migrations')" == 177 ]]
run -f "$DATABASE_DIR/algocredito_preflight_178_platform_admin_console.sql"
run -c "INSERT INTO organizations(name,slug,legal_name) VALUES('Synthetic admin upgrade','admin-upgrade-178','Synthetic admin upgrade SRL')"
psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 > "$WORK/fingerprint.sql" <<'SQL'
SELECT format('SELECT %L||'':''||md5(coalesce(string_agg(to_jsonb(t)::text,''|'' ORDER BY to_jsonb(t)::text),'''')) FROM public.%I t;',tablename,tablename)
 FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename;
SQL
fingerprint() { psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 -f "$WORK/fingerprint.sql" | sha256sum | cut -d' ' -f1; }
BEFORE="$(fingerprint)"
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }; [[ "$1" != is-active ]] || exit 3; exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=upg_runtime\n' "$RUNTIME" > "$WORK/app.env"
chmod 600 "$WORK"/*.env
migrate() { env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 \
  APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
  bash "$ROOT/deployment/scripts/migrate.sh" "$@" "$DATABASE_DIR" > "$WORK/migrate.log" 2>&1; }
# 178 solo añade objetos: no declara ventana de mantenimiento y se aplica en un despliegue normal.
[[ -z "$(app_migration_window "$DATABASE_DIR/algocredito_upgrade_178_platform_admin_console.sql")" ]]
[[ -z "$(app_migration_destructive_findings "$DATABASE_DIR/algocredito_upgrade_178_platform_admin_console.sql")" ]]
migrate || { tail -30 "$WORK/migrate.log"; echo 'FAIL: migrador oficial 177->178'; exit 1; }
[[ "$(run -XAtc 'SELECT max(version) FROM schema_migrations')" == 178 ]]
file=("$DATABASE_DIR"/algocredito_upgrade_178_*.sql)
[[ "$(run -XAtc 'SELECT checksum FROM schema_migrations WHERE version=178')" == "$(app_migration_file_checksum "${file[0]}")" ]]
run -f "$DATABASE_DIR/algocredito_verify_178_platform_admin_console.sql" >/dev/null
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: oficial 177->178 sin ventana de mantenimiento, preflight/verify/checksum; filas históricas idénticas'
migrate || { tail -20 "$WORK/migrate.log"; exit 1; }
run -f "$DATABASE_DIR/algocredito_upgrade_178_platform_admin_console.sql" >/dev/null
run -f "$DATABASE_DIR/algocredito_verify_178_platform_admin_console.sql" >/dev/null
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: repetición del migrador y del SQL178 sin cambios'
run -v admin_role=upg_panel -v app_role=upg_runtime -f "$ROOT/deployment/admin/legacy/admin-privileges-178.sql" >/dev/null
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF has_table_privilege('platform_admin_users','SELECT') OR has_table_privilege('platform_admin_sessions','SELECT')
  OR has_table_privilege('platform_admin_requests','INSERT') OR has_table_privilege('platform_admin_audit_log','INSERT')
  OR has_function_privilege('platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text)','EXECUTE')
  OR has_function_privilege('platform_admin_tenant_counts_178()','EXECUTE')
  OR has_table_privilege('password_recovery_tokens','DELETE') OR has_table_privilege('password_recovery_tokens','TRUNCATE')
 THEN RAISE EXCEPTION 'Runtime público con acceso al panel';END IF;
 IF NOT has_table_privilege('password_recovery_tokens','INSERT') OR NOT has_table_privilege('password_recovery_tokens','UPDATE')
 THEN RAISE EXCEPTION 'Runtime sin recuperación de contraseña';END IF;
END $$;
SQL
psql "$PANEL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF has_table_privilege('loans','SELECT') OR has_table_privilege('payments','SELECT') OR has_table_privilege('customer_accounts','SELECT')
  OR has_table_privilege('accounting_journal_entries','SELECT') OR has_column_privilege('users','password_hash','SELECT')
  OR has_column_privilege('memberships','mfa_secret_ciphertext','SELECT') OR has_table_privilege('platform_admin_audit_log','UPDATE')
  OR has_table_privilege('platform_admin_audit_log','DELETE') OR has_schema_privilege('public','CREATE')
 THEN RAISE EXCEPTION 'Rol del panel con privilegios excesivos';END IF;
 IF NOT has_function_privilege('platform_admin_tenant_counts_178()','EXECUTE') THEN RAISE EXCEPTION 'Panel sin conteos';END IF;
 IF (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) THEN RAISE EXCEPTION 'Panel privilegiado';END IF;
END $$;
SQL
echo "PASS: ${ADMIN_UPGRADE_SOURCE:-baseline} 177->178: runtime sin panel, panel sin finanzas ni secretos; ninguna base persistente"
