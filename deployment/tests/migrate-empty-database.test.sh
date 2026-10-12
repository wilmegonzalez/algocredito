#!/usr/bin/env bash
#
# migrate.sh contra una base PostgreSQL recién creada y vacía.
#
# Incidente: en una instalación nueva la base existe pero no tiene
# schema_migrations. migrate.sh leía la versión con
#   CASE WHEN to_regclass(...) IS NULL THEN 0 ELSE (SELECT ... FROM schema_migrations) END
# y PostgreSQL resuelve la tabla al analizar la sentencia, antes del CASE:
# «relation "schema_migrations" does not exist». El script lo clasificaba como
# database_connection_failed y no llegaba a restaurar el baseline.
#
# Se ejecuta el migrate.sh real, sin root (APP_MIGRATE_SELFTEST=1), con los
# roles que crea Ansible: migrador dueño de la base, sin SUPERUSER, y rol
# runtime aparte. Levanta su propio clúster; no toca ninguna base existente.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
MIGRATE="$REPO_ROOT/deployment/scripts/migrate.sh"
# APP_TEST_DATABASE_DIR permite probar el directorio database/ de un paquete
# (por ejemplo, el que build-artifact.sh arma con un baseline regenerado).
DATABASE_DIR="${APP_TEST_DATABASE_DIR:-$REPO_ROOT/database}"

fail() { printf 'FALLO migrate base vacía: %s\n' "$*" >&2; exit 1; }
info() { printf '[migrate-empty] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_restore sha256sum python3; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA: falta $tool en esta máquina."
    exit 0
  }
done

IFS='|' read -r BASELINE ARTIFACT SCHEMA_SHA < <(
  python3 - "$DATABASE_DIR/algocredito_baseline.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as stream:
    value = json.load(stream)
print(f"{value['baselineVersion']}|{value['artifact']}|{value['schemaSha256']}")
PY
)
[[ -s "$DATABASE_DIR/$ARTIFACT" ]] \
  || fail "falta $ARTIFACT en database/ (artefacto fuera de Git; cópialo antes de probar)."
PADDED="$(printf '%03d' "$BASELINE")"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-migrate-empty.XXXXXX")"
CLUSTER="$WORK_DIR/pg"
PORT="$((57000 + RANDOM % 900))"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null 2>&1 \
  || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -w -l "$WORK_DIR/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" \
  start >/dev/null || fail "PostgreSQL no arrancó."

admin() {
  PGOPTIONS='-c client_min_messages=warning' \
    psql -h 127.0.0.1 -p "$PORT" -U postgres -d "${DB:-postgres}" -X -v ON_ERROR_STOP=1 -Atq "$@"
}
# Igual que el rol postgresql de Ansible: migrador dueño, runtime y base vacía.
admin -c "CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE ROLE algocredito LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE DATABASE algocredito OWNER algocredito_migrator ENCODING 'UTF8'"

MIGRATION_URL="postgresql://algocredito_migrator@127.0.0.1:$PORT/algocredito"
RUNTIME_URL="postgresql://algocredito@127.0.0.1:$PORT/algocredito"
DB=algocredito
[[ "$(DB=algocredito admin -c "SELECT to_regclass('public.schema_migrations') IS NULL")" == t ]] \
  || fail "la base de partida no está vacía."
# El incidente, reproducido: la consulta antigua falla en esta base.
if DB=algocredito admin -c "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL
      THEN 0 ELSE (SELECT coalesce(max(version),0) FROM schema_migrations) END" \
      >/dev/null 2>"$WORK_DIR/old.err"; then
  fail "la consulta antigua ya no falla; la prueba dejó de reproducir el incidente."
fi
grep -Fq 'relation "schema_migrations" does not exist' "$WORK_DIR/old.err" \
  || fail "la consulta antigua falla por otra causa: $(cat "$WORK_DIR/old.err")"
info "base vacía: la lectura antigua falla con relation does not exist."

ETC="$WORK_DIR/etc"
LOGS="$WORK_DIR/log"
mkdir -p "$ETC"
printf 'MIGRATION_DATABASE_URL=%s\n' "$MIGRATION_URL" > "$ETC/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=algocredito\n' "$RUNTIME_URL" > "$ETC/app.env"

run_migrate() {
  env -u DATABASE_URL -u MIGRATION_DATABASE_URL \
    APP_MIGRATE_SELFTEST=1 APP_SLUG=algocredito \
    APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" \
    MIGRATION_ENV="$ETC/migration.env" APP_ENV="$ETC/app.env" \
    MIGRATION_LOG_DIR="$LOGS" \
    bash "$MIGRATE" "$@" "$DATABASE_DIR"
}
summary() {
  python3 - "$LOGS/latest.json" <<'PY'
import json, sys
value = json.load(open(sys.argv[1], encoding='utf-8'))
print('|'.join(str(value.get(key)) for key in ('beforeVersion', 'afterVersion', 'outcome', 'failedStage')))
PY
}

# --check-pending en base vacía: pendiente, no fallo de conexión.
set +e
run_migrate --check-pending > "$WORK_DIR/check.out" 2>&1
status=$?
set -e
[[ $status -eq 0 ]] || { cat "$WORK_DIR/check.out" >&2; fail "--check-pending sobre base vacía terminó con $status."; }
grep -Fq 'Esquema limpio pendiente.' "$WORK_DIR/check.out" \
  || fail "--check-pending no reconoce la base vacía."
info "--check-pending: esquema limpio pendiente."

# Primera ejecución: restaura el baseline canónico.
set +e
run_migrate > "$WORK_DIR/first.out" 2>&1
status=$?
set -e
[[ $status -eq 0 ]] || { cat "$WORK_DIR/first.out" >&2; fail "la primera ejecución terminó con $status."; }
grep -Fq "Restaurando baseline canónico v$BASELINE..." "$WORK_DIR/first.out" \
  || fail "la primera ejecución no restauró el baseline."
grep -Fq "baseline v$BASELINE validado por identidad y checksum; verify de migración no reejecutado." \
  "$WORK_DIR/first.out" \
  || fail "no se reconoció el baseline v$BASELINE como esquema verificado por artefacto."
if grep -q 'database_connection_failed' "$WORK_DIR/first.out" "$LOGS/latest.json"; then
  fail "la base vacía se clasificó como fallo de conexión."
fi
[[ "$(summary)" == "0|$BASELINE|migration_committed|None" ]] \
  || fail "resumen inesperado tras restaurar: $(summary)"
LEDGER="$(DB=algocredito admin -c \
  "SELECT count(*)::text || '|' || max(version)::text || '|' || max(name) || '|' || max(checksum)
        || '|' || max(applied_at)::text FROM schema_migrations")"
[[ "${LEDGER%|*}" == "1|$BASELINE|baseline_v$PADDED|$SCHEMA_SHA" ]] \
  || fail "ledger tras restaurar: ${LEDGER%|*}"
[[ "$(psql "$RUNTIME_URL" -X -Atqc \
  "SELECT count(*) FROM internal_platform_tenant_ids_v074('',NULL,NULL,NULL,NULL,1,0)")" =~ ^[0-9]+$ ]] \
  || fail "el rol runtime no quedó con acceso."
info "primera ejecución: baseline v$BASELINE restaurado y vinculado a su checksum, sin fingir ejecución de la migración; acceso runtime verificado."

# Segunda ejecución: no vuelve a restaurar ni toca el ledger.
set +e
run_migrate > "$WORK_DIR/second.out" 2>&1
status=$?
set -e
[[ $status -eq 0 ]] || { cat "$WORK_DIR/second.out" >&2; fail "la segunda ejecución terminó con $status."; }
if grep -Fq 'Restaurando baseline' "$WORK_DIR/second.out"; then
  fail "la segunda ejecución volvió a restaurar el baseline."
fi
grep -Fq 'Sin cambios de esquema; acceso runtime verificado.' "$WORK_DIR/second.out" \
  || fail "la segunda ejecución no terminó como sin cambios."
[[ "$(DB=algocredito admin -c \
  "SELECT count(*)::text || '|' || max(version)::text || '|' || max(name) || '|' || max(checksum)
        || '|' || max(applied_at)::text FROM schema_migrations")" == "$LEDGER" ]] \
  || fail "la segunda ejecución modificó el ledger."
[[ "$(summary)" == "$BASELINE|$BASELINE|no_change|None" ]] \
  || fail "resumen inesperado en la segunda ejecución: $(summary)"
info "segunda ejecución: sin restaurar, ledger intacto."

# Un fallo de conexión real sigue siendo fallo de conexión.
printf 'MIGRATION_DATABASE_URL=postgresql://algocredito_migrator@127.0.0.1:1/algocredito\n' \
  > "$ETC/migration.env"
set +e
run_migrate > "$WORK_DIR/down.out" 2>&1
status=$?
set -e
[[ $status -eq 69 ]] || { cat "$WORK_DIR/down.out" >&2; fail "sin servidor debía salir con 69; salió con $status."; }
[[ "$(summary)" == *"|migration_not_started|database_connection_failed" ]] \
  || fail "sin servidor, la etapa fue: $(summary)"
info "sin servidor: database_connection_failed."

echo "OK: base vacía restaura baseline v$BASELINE una sola vez y no se confunde con fallo de conexión."
