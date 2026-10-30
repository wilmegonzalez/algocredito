#!/usr/bin/env bash
# AlgoCrédito Admin (schema178) en un clúster PostgreSQL nuevo, solo loopback y
# desechable. Tres roles reales: dueño/migrador (siembra), runtime del API
# público y rol técnico del panel. Nunca lee backend/.env ni una base existente.
#
#   bash deployment/tests/admin-panel-local.test.sh
#   ADMIN_UI_E2E=1 bash deployment/tests/admin-panel-local.test.sh   # además Playwright (Chromium y WebKit)
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
SQL_DIR="${ADMIN_SQL_DIR:-$ROOT/database}"
for tool in initdb pg_ctl createdb pg_restore psql node python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
[[ -d "$ROOT/backend/node_modules/tsx" ]] || { echo 'OMITIDA: faltan dependencias backend (tsx).'; exit 0; }
WORK="$(mktemp -d /tmp/algocredito-admin.XXXXXX)"
chmod 700 "$WORK"
PORT="$((59500 + RANDOM % 400))"
cleanup() {
  local result=$?
  if [[ $result != 0 ]];then cat "$WORK/log"/*.log 2>/dev/null;tail -45 "$WORK/migrate.log" 2>/dev/null || true;fi
  [[ -n "${ADMIN_PID:-}" ]] && kill "$ADMIN_PID" 2>/dev/null || true
  [[ -n "${UI_PID:-}" ]] && kill "$UI_PID" 2>/dev/null || true
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
SUPER="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$SUPER" -Xq -v ON_ERROR_STOP=1 -c \
  'CREATE ROLE adm_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_panel LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_admin_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; CREATE ROLE adm_bridge LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O adm_owner algocredito_transition_test
OWNER_URL="postgresql://adm_owner@127.0.0.1:$PORT/algocredito_transition_test"
ARTIFACT=algocredito_baseline_v178.backup
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT" || exit 1
if [[ "${ADMIN_TRANSITION_SOURCE_HISTORY:-0}" == 1 ]];then
 psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_install.sql" > "$WORK/history.log"
 for migration in "$ROOT/database"/algocredito_upgrade_*.sql;do
  file="$(basename "$migration")";[[ "$file" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  version=$((10#${BASH_REMATCH[1]}));((version<=178)) || continue
  [[ "$(psql "$OWNER_URL" -XAtqc "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")" == t ]] && continue
  psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$migration" >> "$WORK/history.log"
  if [[ "$(psql "$OWNER_URL" -XAtqc "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='schema_migrations' AND column_name='checksum')")" == t ]];then
   psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE schema_migrations SET checksum='$(app_migration_file_checksum "$migration")',checksum_recorded_at=now() WHERE version=$version" >> "$WORK/history.log"
  fi
 done
else
 pg_restore --exit-on-error --no-owner --no-privileges --role=adm_owner --dbname="$OWNER_URL" "$ROOT/database/$ARTIFACT"
fi
KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
export ADMIN_MFA_ENCRYPTION_KEY="$KEY" ADMIN_TRANSITION_SOURCE_URL="$OWNER_URL"
(cd "$ROOT/backend" && DOTENV_CONFIG_PATH=/dev/null DATABASE_URL="$OWNER_URL" JWT_SECRET=solo-para-compilar-no-es-un-secreto-real-0001 APP_TEST_DISPOSABLE_DATABASE=1 node --import tsx test/fixtures/admin-transition-seed.ts)
OBSERVER="${SUPER%/*}/algocredito_transition_test"
psql "$OBSERVER" -XAtq -v ON_ERROR_STOP=1 > "$WORK/fingerprint.sql" <<'SQL'
SELECT format('SELECT %L||'':''||md5(coalesce(string_agg(to_jsonb(t)::text,''|'' ORDER BY to_jsonb(t)::text),'''')) FROM public.%I t;',tablename,tablename)
 FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' AND tablename NOT LIKE 'platform_admin_%' ORDER BY tablename;
SELECT format('SELECT %L||'':''||last_value||'':''||is_called FROM %I;',sequencename,sequencename)
 FROM pg_sequences WHERE schemaname='public' AND sequencename NOT LIKE 'platform_admin_%' ORDER BY sequencename;
SQL
fingerprint(){ PGOPTIONS='-c TimeZone=UTC' psql "$OBSERVER" -XAtq -v ON_ERROR_STOP=1 -f "$WORK/fingerprint.sql" | sha256sum | cut -d' ' -f1; }
BEFORE="$(fingerprint)"
LEGACY_CHECKSUM="$(psql "$OWNER_URL" -XAtqc 'SELECT checksum FROM schema_migrations WHERE version=178')"
if psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_179_independent_admin_database.sql" > "$WORK/blocked.log" 2>&1;then echo 'FAIL: populated178 accepted without verified copy';exit 1;fi
rg -q ADMIN_TRANSITION_REQUIRED "$WORK/blocked.log"
createdb -h 127.0.0.1 -p "$PORT" -O adm_admin_owner algocredito_admin_transition
export ADMIN_MIGRATION_DATABASE_URL="postgresql://adm_admin_owner@127.0.0.1:$PORT/algocredito_admin_transition"
psql "$ADMIN_MIGRATION_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE algocredito_admin_transition SET TimeZone='Pacific/Honolulu'"
bash "$ROOT/deployment/admin/scripts/migrate-admin.sh"
# Destino preparado antes de las sesiones de origen: el corte debe fijarse al importar.
psql "$ADMIN_MIGRATION_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE admin_database_identity SET sessions_valid_from=now()-interval '2 days'"
# Una secuencia de origen incoherente se rechaza; nunca ajustar IDs para superar el control.
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -c "SELECT setval(pg_get_serial_sequence('platform_admin_audit_log','id'),1)" >/dev/null
if node "$ROOT/deployment/admin/scripts/prepare-admin-transition.mjs" --output "$WORK/bad-sequence" > "$WORK/sequence.log" 2>&1;then echo 'FAIL: source sequence integrity ignored';exit 1;fi
rg -q ADMIN_SOURCE_SEQUENCE_INTEGRITY "$WORK/sequence.log"
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -c "SELECT setval(pg_get_serial_sequence('platform_admin_audit_log','id'),9007199254740997)" >/dev/null
if ADMIN_MFA_ENCRYPTION_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")" node "$ROOT/deployment/admin/scripts/prepare-admin-transition.mjs" --execute --maintenance-confirmed --output "$WORK/wrong-key" > "$WORK/key.log" 2>&1;then echo 'FAIL: wrong original MFA key accepted';exit 1;fi
[[ "$(psql "$ADMIN_MIGRATION_DATABASE_URL" -XAtqc 'SELECT count(*) FROM platform_admin_users')" == 0 ]]
node "$ROOT/deployment/admin/scripts/prepare-admin-transition.mjs" --output "$WORK/plan"
[[ "$(psql "$ADMIN_MIGRATION_DATABASE_URL" -XAtqc 'SELECT count(*) FROM platform_admin_users')" == 0 ]]
node "$ROOT/deployment/admin/scripts/prepare-admin-transition.mjs" --execute --maintenance-confirmed --output "$WORK/copy"
node "$ROOT/deployment/admin/scripts/prepare-admin-transition.mjs" --execute --maintenance-confirmed --output "$WORK/copy"
[[ "$(fingerprint)" == "$BEFORE" ]]
[[ "$(psql "$OWNER_URL" -XAtqc 'SELECT max(version) FROM schema_migrations')" == 178 ]]
[[ "$(psql "$ADMIN_MIGRATION_DATABASE_URL" -XAtqc 'SELECT id FROM platform_admin_audit_log')" == 9007199254740997 ]]
[[ "$(psql "$ADMIN_MIGRATION_DATABASE_URL" -XAtqc 'SELECT count(*) FROM platform_admin_sessions s CROSS JOIN admin_database_identity d WHERE s.created_at<d.sessions_valid_from')" == 1 ]]
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded;exit 0; }; [[ "$1" != is-active ]] || exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$OWNER_URL" > "$WORK/migration.env"
printf 'DATABASE_URL=postgresql://adm_runtime@127.0.0.1:%s/algocredito_transition_test\nAPP_DB_ROLE=adm_runtime\n' "$PORT" > "$WORK/app.env"
chmod 600 "$WORK"/*.env
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$SQL_DIR" > "$WORK/migrate.log" 2>&1; }
export PGOPTIONS="$(cat "$WORK/copy/migration.pgoptions")"
# La fuente cambiada después de copiar también invalida el recibo verificado.
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE platform_admin_users SET display_name='Late synthetic edit'"
if migrate;then echo 'FAIL: source changed after copy accepted';exit 1;fi
rg -q ADMIN_TRANSITION_REQUIRED "$WORK/log"/*.log
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE platform_admin_users SET display_name='Synthetic Admin'"
BAD="$(node -e "const f=require('node:fs');let r=JSON.parse(f.readFileSync(process.argv[1]));r.tables.platform_admin_users.hash='0'.repeat(32);console.log(Buffer.from(JSON.stringify(r)).toString('base64'))" "$WORK/copy/transition-receipt.json")"
if PGOPTIONS="-c app.admin_transition_receipt=$BAD" migrate;then echo 'FAIL: tampered receipt accepted';exit 1;fi
rg -q ADMIN_TRANSITION_REQUIRED "$WORK/log"/*.log
[[ "$(psql "$OWNER_URL" -XAtqc 'SELECT count(*) FROM platform_admin_users')" == 2 ]]
migrate || { tail -40 "$WORK/migrate.log";exit 1; }
[[ "$(psql "$OWNER_URL" -XAtqc 'SELECT max(version) FROM schema_migrations')" == 179 ]]
[[ "$(psql "$OWNER_URL" -XAtqc 'SELECT checksum FROM schema_migrations WHERE version=178')" == "$LEGACY_CHECKSUM" ]]
[[ "$(fingerprint)" == "$BEFORE" ]]
[[ "$(psql "$OWNER_URL" -XAtqc 'SELECT count(*) FROM admin_security_interlocks')" == 1 ]]
migrate || { tail -30 "$WORK/migrate.log";exit 1; }
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_179_independent_admin_database.sql"
psql "$OWNER_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_179_independent_admin_database.sql" >/dev/null
bash "$ROOT/deployment/admin/scripts/migrate-admin.sh"
[[ "$(fingerprint)" == "$BEFORE" ]]
# Solo fixture desechable: un checksum administrativo distinto no se adopta.
CHECKSUM="$(psql "$ADMIN_MIGRATION_DATABASE_URL" -XAtqc 'SELECT checksum FROM admin_schema_migrations WHERE version=1')"
psql "$ADMIN_MIGRATION_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE admin_schema_migrations SET checksum=repeat('0',64) WHERE version=1"
if bash "$ROOT/deployment/admin/scripts/migrate-admin.sh" > "$WORK/own-checksum.log" 2>&1;then echo 'FAIL: modified admin checksum adopted';exit 1;fi
rg -q ADMIN_CHECKSUM_MISMATCH "$WORK/own-checksum.log"
psql "$ADMIN_MIGRATION_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c "UPDATE admin_schema_migrations SET checksum='$CHECKSUM' WHERE version=1"
if ADMIN_MIGRATION_DATABASE_URL="$OWNER_URL" bash "$ROOT/deployment/admin/scripts/migrate-admin.sh" > "$WORK/wrong-db.log" 2>&1;then echo 'FAIL: admin ledger installed in main';exit 1;fi
rg -q ADMIN_DATABASE_MUST_BE_DEDICATED "$WORK/wrong-db.log"
echo 'PASS: populated178→179 official maintenance upgrade, financial rows/sequences and recovery token preserved; old checksum unchanged; admin history and bigint preserved; old sessions fenced; wrong MFA key and tampered receipt rejected; repeat no-op. Persistent databases untouched.'
