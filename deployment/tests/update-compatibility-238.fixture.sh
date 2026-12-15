# Invoked by update-rollback.test.sh with UPDATE_COMPATIBILITY_POSTGRES=1.
# systemd, Nginx and API health are simulated. PostgreSQL, packages and updater are real.
[[ "$(initdb --version)" =~ PostgreSQL\)\ 17\. ]] || fail 'Se requiere PostgreSQL 17.'
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; [[ -n "${KEEP:-}" ]] || rm -rf "$WORK"' EXIT
port=$((57000 + RANDOM % 700))
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $port -h 127.0.0.1 -k $WORK" -l "$WORK/postgres.log" -w start >/dev/null
export PGGSSENCMODE=disable APP_MIGRATE_SELFTEST=1 MIGRATION_LOG_DIR="$WORK/migrations"
super="postgresql://$(id -un)@127.0.0.1:$port"
migrator="postgresql://ac_upgrade_migrator@127.0.0.1:$port/algocredito"
runtime="postgresql://ac_upgrade_runtime@127.0.0.1:$port/algocredito"
backup="postgresql://ac_upgrade_backup@127.0.0.1:$port/algocredito"
psql "$super/postgres" -Xq -v ON_ERROR_STOP=1 -c '
 CREATE ROLE ac_upgrade_migrator LOGIN NOBYPASSRLS;
 CREATE ROLE ac_upgrade_runtime LOGIN NOBYPASSRLS;
 CREATE ROLE ac_upgrade_backup LOGIN BYPASSRLS;
 GRANT pg_read_all_data TO ac_upgrade_backup;'
createdb -h 127.0.0.1 -p "$port" -O ac_upgrade_migrator algocredito
DB="$REPO_ROOT/database"
REPORTS="$REPO_ROOT/deployment/reports"
TOOL="$SCRIPTS/lib/baseline-compatibility.py"
for version in 234 238; do
  directory="$WORK/db$version"
  mkdir "$directory"
  for sql in "$DB"/algocredito_*.sql; do
    file="${sql##*/}"
    if [[ "$file" =~ ^algocredito_(upgrade|preflight|verify)_([0-9]+) ]] &&
       ((10#${BASH_REMATCH[2]} > version)); then
      continue
    fi
    cp "$sql" "$directory/"
  done
  cp "$DB/algocredito_baseline_fingerprints.json" "$DB/algocredito_verify_legacy_modes.json" \
    "$DB/algocredito_baseline_v$version.backup" "$directory/"
done
cp "$DB/archive/algocredito_baseline_v234.json" "$WORK/db234/algocredito_baseline.json"
cp "$REPORTS/baseline-compatibility-policy-v234.json" "$WORK/db234/algocredito_baseline_compatibility.json"
cp "$DB/algocredito_baseline.json" "$DB/algocredito_baseline_compatibility.json" "$WORK/db238/"
report="$(python3 -c 'import json,sys;from pathlib import Path;print(Path(json.load(open(sys.argv[1]))["evidence"]).name)' "$DB/algocredito_baseline_compatibility.json")"
cp "$REPORTS/$report" "$WORK/db238/algocredito_baseline_release_evidence.json"
python3 "$TOOL" release "$WORK/db238"
(
  cd "$DB"
  sha256sum --check algocredito_baseline_v144.backup.sha256
)
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$migrator" "$DB/algocredito_baseline_v144.backup"
installation
cat > "$ETC/algocredito.env" <<EOF
DATABASE_URL=$runtime
APP_DB_ROLE=ac_upgrade_runtime
PORT=3000
WEB_URL=https://credito.example.test
EXPECTED_SCHEMA_VERSION=234
EOF
printf 'MIGRATION_DATABASE_URL=%s\n' "$migrator" > "$ETC/migration.env"
printf 'DATABASE_URL=%s\n' "$backup" > "$ETC/backup.env"
for executable in psql pg_dump pg_restore; do rm "$BIN/$executable"; done
cp "$REPO_ROOT/deployment/scripts/migrate.sh" "$REPO_ROOT/deployment/scripts/verify-backup-access.sh" "$SCRIPTS/"
touch "$HEALTH_COUNTS/api-stopped"
APP_INSTANCE_ANCHOR="$WORK/no-anchor" APP_ENV="$ETC/algocredito.env" MIGRATION_ENV="$ETC/migration.env" \
  PATH="$BIN:$PATH" bash "$SCRIPTS/migrate.sh" --maintenance-window "$WORK/db234" > "$WORK/middle.log" 2>&1 \
  || { tail -30 "$WORK/middle.log" >&2; exit 1; }
rm "$HEALTH_COUNTS/api-stopped"
legacy="$(TEST_PACKAGE_DATABASE="$WORK/db234" TEST_PACKAGE_BASELINE=234 make_package 1.6.4 234 old164)"
legacy_id="$(app_package_field "$legacy" releaseId)"
must "$legacy/deployment/scripts/install-release.sh" "$legacy" --origin update
ln -s "$APP/releases/$legacy_id" "$APP/current"
ledger_state() {
  psql "$migrator" -XAtq -v ON_ERROR_STOP=1 -c "SELECT concat_ws('/', min(version),max(version),count(*)) FROM schema_migrations"
}
[[ "$(ledger_state)" == 144/234/91 ]] || fail 'El ledger de origen 144 no llegó realmente a 234.'
before="$(psql "$super/algocredito" -XAtq -c "SELECT md5(string_agg(to_jsonb(m)::text, '' ORDER BY version)) FROM schema_migrations m")"

# A signed fixture with the omitted route reproduces the incident before copying or backing up.
cp -R "$WORK/db238" "$WORK/db238-blocked"
python3 - "$WORK/db238-blocked/algocredito_baseline_compatibility.json" <<'PY'
import json, sys
from pathlib import Path
file = Path(sys.argv[1])
policy = json.loads(file.read_text())
policy.pop("releaseEvidenceFormat")
policy["baselines"]["144"]["upgrade"] = "NOT VERIFIED"
file.write_text(json.dumps(policy))
PY
blocked="$(TEST_PACKAGE_DATABASE="$WORK/db238-blocked" TEST_PACKAGE_BASELINE=238 make_package 1.6.5 238 blocked165)"
must_fail "$blocked/deployment/scripts/update.sh" --maintenance-window
grep -q 'baseline 144 (applied 234) -> 238' "$WORK/out.log" || { cat "$WORK/out.log"; fail 'No reprodujo la incompatibilidad original.'; }
[[ "$(current)" == "$legacy_id" && "$(ledger_state)" == 144/234/91 ]] || fail 'El rechazo cambió el release o la base.'
[[ ! -d "$APP/releases/$(app_package_field "$blocked" releaseId)" ]] || fail 'La ruta rechazada se copió al runtime.'
[[ -z "$(find "$PREFIX/var/backups/algocredito" -name postgresql.dump -print -quit)" ]] || fail 'La ruta rechazada inició un respaldo.'
info 'RED: origen 144 en esquema 234 bloqueado antes de copiar, respaldar o migrar.'

release="$(TEST_PACKAGE_DATABASE="$WORK/db238" TEST_PACKAGE_BASELINE=238 make_package 1.6.5 238 v165)"
must "$release/deployment/scripts/update.sh" --maintenance-window
[[ "$(current)" == "$(app_package_field "$release" releaseId)" && "$(previous)" == "$legacy_id" ]] || fail 'Activación 1.6.5 incorrecta.'
[[ "$(ledger_state)" == 144/238/95 ]] || fail 'Ruta 144/234 → 238 con ledger incorrecto.'
after="$(psql "$super/algocredito" -XAtq -c "SELECT md5(string_agg(to_jsonb(m)::text, '' ORDER BY version)) FROM schema_migrations m WHERE version<=234")"
[[ "$after" == "$before" ]] || fail 'El historial previo cambió.'
dump="$(find "$PREFIX/var/backups/algocredito" -name postgresql.dump -print -quit)"
[[ -s "$dump" ]] || fail 'No existe respaldo real previo al upgrade.'
(cd "$(dirname "$dump")" && sha256sum --check SHA256SUMS)
createdb -h 127.0.0.1 -p "$port" verify_backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$super/verify_backup" "$dump"
[[ "$(psql "$super/verify_backup" -XAtq -c 'SELECT max(version) FROM schema_migrations')" == 234 ]] \
  || fail 'El respaldo no captura el esquema anterior.'
must "$release/deployment/scripts/update.sh"
grep -q 'Nada que actualizar' "$WORK/out.log" || fail 'La repetición no fue idempotente.'
info 'GREEN: update.sh 1.6.4 → 1.6.5, 144/234 → 238, respaldo restaurado e idempotencia.'
