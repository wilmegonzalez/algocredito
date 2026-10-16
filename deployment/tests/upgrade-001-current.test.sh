#!/usr/bin/env bash
# Historia original sin ledger y ledger pre-082 contra migrate.sh real.
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-upgrade-001.XXXXXX")"
PORT="$((58000 + RANDOM % 500))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
fail() { echo "FALLO upgrade 001-current: $*" >&2; exit 1; }
for tool in initdb pg_ctl psql pg_restore sha256sum python3; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool"; exit 0; }
done
read -r LATEST BASELINE_ARTIFACT < <(python3 - "$DATABASE_DIR/algocredito_baseline.json" <<'PY'
import json, sys
value = json.load(open(sys.argv[1], encoding='utf-8'))
print(value['baselineVersion'], value['artifact'])
PY
)
NEXT=$((LATEST + 1))
NEXT_PADDED="$(printf '%03d' "$NEXT")"

mkdir -p "$WORK/etc" "$WORK/log" "$WORK/bin"
initdb -D "$WORK/pg" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -w -l "$WORK/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start >/dev/null
admin() { psql -h 127.0.0.1 -p "$PORT" -U postgres -d postgres -X -v ON_ERROR_STOP=1 -Atq "$@"; }
admin -c 'CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS' \
      -c 'CREATE ROLE algocredito LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
for db in legacy unknown pre082 future; do
  admin -c "CREATE DATABASE $db OWNER algocredito_migrator"
done
db_url() { printf 'postgresql://algocredito_migrator@127.0.0.1:%s/%s' "$PORT" "$1"; }
db_psql() { psql "$(db_url "$1")" -X -v ON_ERROR_STOP=1 -Atq "${@:2}"; }
awk '/^COPY .* FROM stdin;$/{skip=1; next} skip && /^\\\.$/{skip=0; next} !skip && !/^\\/' \
  "$DATABASE_DIR/algocredito_full.sql" > "$WORK/v1.sql"

cat > "$WORK/bin/systemctl" <<'SYSTEMCTL'
#!/usr/bin/env bash
if [[ "${1:-}" == show ]]; then echo loaded; exit 0; fi
if [[ "${1:-}" == is-active ]]; then exit 3; fi
exit 1
SYSTEMCTL
chmod +x "$WORK/bin/systemctl"
run_migrate() {
  local db="$1"; shift
  printf 'MIGRATION_DATABASE_URL=%s\n' "$(db_url "$db")" > "$WORK/etc/migration.env"
  printf 'DATABASE_URL=%s\nAPP_DB_ROLE=algocredito\n' "$(db_url "$db")" > "$WORK/etc/app.env"
  env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" \
    APP_MIGRATE_SELFTEST=1 APP_SLUG=algocredito \
    APP_INSTANCE_ANCHOR="$WORK/no-anchor" \
    MIGRATION_ENV="$WORK/etc/migration.env" APP_ENV="$WORK/etc/app.env" \
    MIGRATION_LOG_DIR="$WORK/log" \
    bash "$ROOT/deployment/scripts/migrate.sh" "$@" "${ACTIVE_DATABASE_DIR:-$DATABASE_DIR}"
}

# Objetos desconocidos nunca se adoptan como v1.
db_psql unknown -c 'CREATE TABLE unrelated(id integer)' >/dev/null
if run_migrate unknown --maintenance-window > "$WORK/unknown.log" 2>&1; then
  fail 'aceptó esquema ajeno sin ledger'
fi
[[ "$(db_psql unknown -c "SELECT to_regclass('public.schema_migrations') IS NULL")" == t ]] \
  || fail 'escribió sobre esquema desconocido'

db_psql legacy -f "$WORK/v1.sql" > "$WORK/load.log" 2>&1 \
  || { tail -8 "$WORK/load.log" >&2; fail 'v1 no cargó'; }
expected="$(cat "$ROOT/deployment/scripts/lib/legacy-v1-catalog.sha256")"
actual="$(db_psql legacy -f "$ROOT/deployment/scripts/lib/legacy-v1-catalog.sql" | sha256sum | cut -d' ' -f1)"
[[ "$actual" == "$expected" ]] || fail 'firma v1 no reproducible'
db_psql legacy -c 'ALTER TABLE organizations ADD COLUMN unexpected integer' >/dev/null
if run_migrate legacy --maintenance-window > "$WORK/tampered.log" 2>&1; then
  fail 'aceptó v1 alterada sin ledger'
fi
[[ "$(db_psql legacy -c "SELECT to_regclass('public.schema_migrations') IS NULL")" == t ]] \
  || fail 'escribió sobre v1 alterada'
db_psql legacy -c 'ALTER TABLE organizations DROP COLUMN unexpected' >/dev/null
mkdir -p "$WORK/mirror"
for file in "$DATABASE_DIR"/*; do
  [[ -f "$file" ]] || continue
  ln -s "$file" "$WORK/mirror/${file##*/}"
done
ACTIVE_DATABASE_DIR="$WORK/mirror"
rm "$WORK/mirror/algocredito_upgrade_139_accounting_journal_periods.sql"
if run_migrate legacy --maintenance-window > "$WORK/gap.log" 2>&1; then
  fail 'aceptó hueco en archivos antes de migrar'
fi
grep -q 'Falta archivo de migración para versión 139' "$WORK/gap.log" \
  || fail 'hueco de archivo no diagnosticado'
ln -s "$DATABASE_DIR/algocredito_upgrade_139_accounting_journal_periods.sql" \
  "$WORK/mirror/algocredito_upgrade_139_accounting_journal_periods.sql"
ln -s "$DATABASE_DIR/algocredito_upgrade_140_loan_ledger_integration.sql" \
  "$WORK/mirror/algocredito_upgrade_140_duplicate.sql"
if run_migrate legacy --maintenance-window > "$WORK/duplicate.log" 2>&1; then
  fail 'aceptó migraciones duplicadas antes de migrar'
fi
grep -q 'Versión de migración duplicada' "$WORK/duplicate.log" \
  || fail 'duplicado no diagnosticado'
[[ "$(db_psql legacy -c "SELECT to_regclass('public.schema_migrations') IS NULL")" == t ]] \
  || fail 'inventario inválido escribió sobre v1'
unset ACTIVE_DATABASE_DIR
run_migrate legacy --diagnose > "$WORK/diagnose.log" 2>&1 \
  || fail 'diagnóstico v1 falló'
grep -q 'esquema histórico v1 reconocido' "$WORK/diagnose.log" \
  || fail 'diagnóstico no reconoció v1'
run_migrate legacy --maintenance-window > "$WORK/legacy.log" 2>&1 \
  || { tail -25 "$WORK/legacy.log" >&2; fail "upgrade v1 a v$LATEST falló"; }
[[ "$(db_psql legacy -c 'SELECT count(*) FROM schema_migrations')" == "$LATEST" \
   && "$(db_psql legacy -c 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] \
  || fail "ledger v1 a v$LATEST incompleto"
[[ "$(db_psql legacy -c "SELECT count(*) FROM schema_migrations WHERE version >= 2 AND checksum IS NULL")" == 0 ]] \
  || fail 'faltan huellas de archivos ejecutados'
[[ "$(db_psql legacy -c "SELECT checksum IS NULL FROM schema_migrations WHERE version=1")" == t ]] \
  || fail 'v1 sin archivo recibió huella inventada'
run_migrate legacy --verify-only > "$WORK/verify.log" 2>&1 \
  || { tail -30 "$WORK/verify.log" >&2; fail "verify-only v$LATEST falló"; }
echo "OK: v1 original a v$LATEST, ledger completo, huellas y verify-only."

# Un ledger previo a la columna checksum también debe llegar sin errores.
db_psql pre082 -f "$WORK/v1.sql" > "$WORK/load.log" 2>&1 \
  || fail 'v1 para pre082 no cargó'
db_psql pre082 -f "$DATABASE_DIR/algocredito_upgrade_002.sql" > "$WORK/load.log" 2>&1 \
  || fail '002 no cargó'
run_migrate pre082 --maintenance-window > "$WORK/pre082.log" 2>&1 \
  || { tail -25 "$WORK/pre082.log" >&2; fail "upgrade v2 a v$LATEST falló"; }
[[ "$(db_psql pre082 -c 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] \
  || fail "ledger pre082 no llegó a v$LATEST"
echo "OK: v2 sin checksum a v$LATEST."

# Simula paquete futuro para base EXISTENTE en versión actual. Artefacto
# temporal apunta al baseline actual solo porque no se restaura.
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname="$(db_url future)" "$DATABASE_DIR/$BASELINE_ARTIFACT" \
  > "$WORK/load.log" 2>&1 || fail "fixture future v$LATEST no restauró"
mkdir -p "$WORK/future-database"
for file in "$DATABASE_DIR"/*; do
  [[ -f "$file" ]] || continue
  ln -s "$file" "$WORK/future-database/${file##*/}"
done
rm "$WORK/future-database/algocredito_baseline.json"
python3 - "$DATABASE_DIR/algocredito_baseline.json" "$WORK/future-database/algocredito_baseline.json" "$NEXT" <<'PY'
import json, sys
value = json.load(open(sys.argv[1], encoding='utf-8'))
value['baselineVersion'] = int(sys.argv[3])
value['artifact'] = f"algocredito_baseline_v{int(sys.argv[3]):03d}.backup"
with open(sys.argv[2], 'w', encoding='utf-8') as stream:
    json.dump(value, stream)
PY
ln -s "$DATABASE_DIR/$BASELINE_ARTIFACT" \
  "$WORK/future-database/algocredito_baseline_v$NEXT_PADDED.backup"
cat > "$WORK/future-database/algocredito_upgrade_${NEXT_PADDED}_future_contract.sql" <<SQL
BEGIN;
INSERT INTO schema_migrations(version, name) VALUES ($NEXT, 'future_contract');
COMMIT;
SQL
cat > "$WORK/future-database/algocredito_verify_${NEXT_PADDED}_future_contract.sql" <<SQL
-- verify-mode: read-only
SELECT CASE WHEN EXISTS(SELECT 1 FROM schema_migrations WHERE version=$NEXT)
  THEN 'OK: $NEXT' ELSE 'FALTA: $NEXT' END;
SQL
# Compatibility metadata for this synthetic next-version test only. Its
# route is exercised below; this does not certify/publish a real future release.
rm "$WORK/future-database/algocredito_baseline_fingerprints.json" \
   "$WORK/future-database/algocredito_baseline_compatibility.json"
python3 - "$ROOT/deployment/scripts/lib/baseline-compatibility.py" \
  "$DATABASE_DIR" "$WORK/future-database" "$LATEST" <<'PYFIXTURE'
import importlib.util,json,pathlib,sys
module,source,target,previous=sys.argv[1:]; source=pathlib.Path(source); target=pathlib.Path(target)
spec=importlib.util.spec_from_file_location('compat',module);compat=importlib.util.module_from_spec(spec);spec.loader.exec_module(compat)
m=json.load(open(target/'algocredito_baseline.json')); registry=json.load(open(source/'algocredito_baseline_fingerprints.json'))
registry['baselines'][str(m['baselineVersion'])]={k:m[k] for k in ('schemaSha256','dataSha256')}
json.dump(registry,open(target/'algocredito_baseline_fingerprints.json','w'))
p=json.load(open(source/'algocredito_baseline_compatibility.json'))
p['target']={k:m[k] for k in ('baselineVersion','schemaSha256','dataSha256')}
p['baselines'][previous]['upgrade']='PASS'
# Saved after the preflight files are prepared; every mutation is re-bound
# explicitly by this test fixture, never by the production verifier.
json.dump(p,open(target/'algocredito_baseline_compatibility.json','w'))
PYFIXTURE
refresh_future_inventory() {
 python3 - "$ROOT/deployment/scripts/lib/baseline-compatibility.py" "$WORK/future-database" <<'PYFIXTURE'
import importlib.util,json,pathlib,sys
spec=importlib.util.spec_from_file_location('compat',sys.argv[1]);compat=importlib.util.module_from_spec(spec);spec.loader.exec_module(compat)
r=pathlib.Path(sys.argv[2]);p=r/'algocredito_baseline_compatibility.json';d=json.load(open(p));d['migrationInventorySha256']=compat.migration_inventory_digest(r);json.dump(d,open(p,'w'))
PYFIXTURE
}
cat > "$WORK/future-database/algocredito_preflight_${NEXT_PADDED}_future_contract.sql" <<'SQL'
\set ON_ERROR_STOP on
DO $$ BEGIN RAISE EXCEPTION 'preflight futuro bloqueó'; END $$;
SQL
ACTIVE_DATABASE_DIR="$WORK/future-database"
ln -s "$WORK/future-database/algocredito_preflight_${NEXT_PADDED}_future_contract.sql" \
  "$WORK/future-database/algocredito_preflight_${NEXT_PADDED}_duplicate.sql"
if run_migrate future > "$WORK/future-duplicate.log" 2>&1; then
  fail "aceptó preflight duplicado para $NEXT"
fi
grep -q "Más de un preflight para versión $NEXT" "$WORK/future-duplicate.log" \
  || fail "preflight duplicado $NEXT no diagnosticado"
rm "$WORK/future-database/algocredito_preflight_${NEXT_PADDED}_duplicate.sql"
refresh_future_inventory
if run_migrate future > "$WORK/future-preflight.log" 2>&1; then
  fail "no ejecutó preflight $NEXT antes de SQL"
fi
[[ "$(db_psql future -c 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] \
  || fail "preflight $NEXT no frenó antes de mutación"
printf 'SELECT 1;\n' > "$WORK/future-database/algocredito_preflight_${NEXT_PADDED}_future_contract.sql"
refresh_future_inventory
run_migrate future > "$WORK/future.log" 2>&1 \
  || { tail -20 "$WORK/future.log" >&2; fail "upgrade sintético $NEXT falló"; }
grep -q "OK algocredito_verify_${NEXT_PADDED}_future_contract.sql" "$WORK/future.log" \
  || fail "verify $NEXT no se ejecutó"
[[ "$(db_psql future -c 'SELECT max(version) FROM schema_migrations')" == "$NEXT" ]] \
  || fail "upgrade $NEXT no avanzó"
unset ACTIVE_DATABASE_DIR
echo "OK: futura $NEXT descubre preflight, bloquea antes de SQL y verifica al aplicar."
