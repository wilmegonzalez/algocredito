#!/usr/bin/env bash
#
# Instalación nueva con pg_stat_statements: la extensión no puede adelantarse
# al baseline.
#
# Incidente (VM Debian 13): el rol postgresql creaba pg_stat_statements en la
# base de la aplicación antes de migrate.sh. La extensión deja dos vistas en
# `public` (pg_stat_statements y pg_stat_statements_info); migrate.sh veía una
# base sin schema_migrations pero con objetos y la rechazaba, con razón, como
# fresh_install_policy_rejected.
#
# Dos partes:
#   1. Contrato de los roles: el rol postgresql no crea la extensión en la base
#      y solo retira la que dejó una versión anterior en una base sin ledger;
#      el rol algocredito la crea después de migrate.sh y antes de conceder
#      lectura al respaldo.
#   2. PostgreSQL real con pg_stat_statements precargado y track=all (lo que
#      deja el rol postgresql) y el migrate.sh real:
#        a. base vacía -> migrate restaura el baseline vigente -> se crea la extensión;
#        b. segunda pasada: sin cambios en ledger ni en la extensión;
#        c. base heredada con la extensión creada antes del baseline: migrate
#           la rechaza (política intacta); el retiro del rol la deja vacía y
#           la instalación continúa;
#        d. base con un objeto arbitrario en public: sigue rechazada y el
#           retiro no la toca.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
MIGRATE="$REPO_ROOT/deployment/scripts/migrate.sh"
DATABASE_DIR="$REPO_ROOT/database"
PG_ROLE="$REPO_ROOT/deployment/ansible/roles/postgresql/tasks/main.yml"
APP_ROLE="$REPO_ROOT/deployment/ansible/roles/algocredito/tasks/main.yml"

fail() { printf 'FALLO pg_stat_statements en instalación nueva: %s\n' "$*" >&2; exit 1; }
info() { printf '[fresh-pgss] %s\n' "$*"; }

# ---------------------------------------------------------------------------
# 1. Contrato de los roles.
# ---------------------------------------------------------------------------
task_block() {  # task_block ARCHIVO NOMBRE -> texto de la tarea
  awk -v nombre="- name: $2" '
    index($0, nombre) == 1 { on = 1; print; next }
    on && /^- name:/ { exit }
    on && /^[^ #]/ { exit }
    on' "$1"
}
line_of() { grep -Fnm1 -- "$2" "$1" | cut -d: -f1; }

if awk '/community.postgresql.postgresql_ext:/{ext=1} ext && /state: present/{found=1} /^- name:/{ext=0} END{exit !found}' "$PG_ROLE"; then
  fail "el rol postgresql crea una extensión en la base antes de migrar."
fi
RETIRO="$(task_block "$PG_ROLE" 'Retirar pg_stat_statements de una base sin ledger')"
[[ -n "$RETIRO" ]] || fail "falta el retiro de pg_stat_statements heredado."
grep -Fq 'state: absent' <<< "$RETIRO" || fail "el retiro no usa state: absent."
grep -Fq 'sin_ledger | bool' <<< "$RETIRO" && grep -Fq 'con_extension | bool' <<< "$RETIRO" \
  || fail "el retiro no está limitado a bases sin ledger con la extensión."
grep -Fq "to_regclass('public.schema_migrations') IS NULL AS sin_ledger" "$PG_ROLE" \
  || fail "el rol postgresql no detecta la base sin ledger."

MIGRATE_TASK="$(line_of "$APP_ROLE" '- name: Ejecutar migrate.sh')"
EXT_TASK="$(line_of "$APP_ROLE" '- name: Habilitar pg_stat_statements en la base tras migrar')"
BACKUP_TASK="$(line_of "$APP_ROLE" '- name: Reponer lectura del respaldo sobre las tablas ya migradas')"
for valor in MIGRATE_TASK EXT_TASK BACKUP_TASK; do
  [[ -n "${!valor}" ]] || fail "falta el paso $valor en el rol algocredito."
done
(( MIGRATE_TASK < EXT_TASK && EXT_TASK < BACKUP_TASK )) \
  || fail "orden inválido: migrate($MIGRATE_TASK) extensión($EXT_TASK) respaldo($BACKUP_TASK)."
CREACION="$(task_block "$APP_ROLE" 'Habilitar pg_stat_statements en la base tras migrar')"
grep -Fq 'state: present' <<< "$CREACION" || fail "la creación tras migrar no usa state: present."
info "roles: sin extensión antes de migrar; retiro acotado; creación tras migrate.sh."

# ---------------------------------------------------------------------------
# 2. PostgreSQL real y migrate.sh real.
# ---------------------------------------------------------------------------
for tool in initdb pg_ctl psql pg_restore sha256sum python3; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA la parte PostgreSQL: falta $tool en esta máquina."
    echo "OK: contrato de orden de pg_stat_statements respecto a migrate.sh (sin PostgreSQL local)."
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

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-fresh-pgss.XXXXXX")"
CLUSTER="$WORK_DIR/pg"
PORT="$((57000 + RANDOM % 900))"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null 2>&1 \
  || fail "no se pudo inicializar el clúster."
# Lo que deja el rol postgresql: librería precargada y track=all, sin extensión.
cat >> "$CLUSTER/postgresql.conf" <<'CONF'
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.track = all
CONF
pg_ctl -D "$CLUSTER" -w -l "$WORK_DIR/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" \
  start >/dev/null || fail "PostgreSQL no arrancó."

admin() {  # DB=base admin -c SQL
  PGOPTIONS='-c client_min_messages=warning' \
    psql -h 127.0.0.1 -p "$PORT" -U postgres -d "${DB:-postgres}" -X -v ON_ERROR_STOP=1 -Atq "$@"
}
[[ "$(admin -c 'SHOW pg_stat_statements.track')" == all ]] \
  || fail "el clúster de prueba no tiene pg_stat_statements precargado."
admin -c "CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE ROLE algocredito LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"

ETC="$WORK_DIR/etc"
LOGS="$WORK_DIR/log"
mkdir -p "$ETC"
use_database() {  # Crea una base vacía como el rol postgresql y apunta migrate.sh a ella.
  CURRENT_DB="$1"
  admin -c "CREATE DATABASE $CURRENT_DB OWNER algocredito_migrator ENCODING 'UTF8'"
  printf 'MIGRATION_DATABASE_URL=postgresql://algocredito_migrator@127.0.0.1:%s/%s\n' "$PORT" "$CURRENT_DB" \
    > "$ETC/migration.env"
  printf 'DATABASE_URL=postgresql://algocredito@127.0.0.1:%s/%s\nAPP_DB_ROLE=algocredito\n' "$PORT" "$CURRENT_DB" \
    > "$ETC/app.env"
}
run_migrate() {  # run_migrate SALIDA -> código de salida en MIGRATE_STATUS
  set +e
  env -u DATABASE_URL -u MIGRATION_DATABASE_URL \
    APP_MIGRATE_SELFTEST=1 APP_SLUG=algocredito \
    APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" \
    MIGRATION_ENV="$ETC/migration.env" APP_ENV="$ETC/app.env" \
    MIGRATION_LOG_DIR="$LOGS" \
    bash "$MIGRATE" "$DATABASE_DIR" > "$1" 2>&1
  MIGRATE_STATUS=$?
  set -e
}
failed_stage() {
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["failedStage"])' "$LOGS/latest.json"
}
# Las dos tareas del rol postgresql, en SQL: detectar y retirar.
role_postgresql_cleanup() {
  local state
  state="$(DB="$CURRENT_DB" admin -c \
    "SELECT (to_regclass('public.schema_migrations') IS NULL)::text || '|' ||
            EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements')::text")"
  if [[ "$state" == "true|true" ]]; then
    DB="$CURRENT_DB" admin -c 'DROP EXTENSION IF EXISTS pg_stat_statements'
    echo retirada
  fi
}
# La tarea del rol algocredito tras migrar.
role_app_create_extension() {
  DB="$CURRENT_DB" admin -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements'
}
ledger() {
  DB="$CURRENT_DB" admin -c \
    "SELECT count(*)::text || '|' || max(version)::text || '|' || max(name) || '|' || max(checksum)
          || '|' || max(applied_at)::text FROM schema_migrations"
}
extension_state() {
  DB="$CURRENT_DB" admin -c \
    "SELECT e.oid::text || '|' || e.extversion || '|' || n.nspname
       FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
      WHERE e.extname = 'pg_stat_statements'"
}

# a. Instalación nueva: base vacía, migrate restaura, luego la extensión.
use_database algocredito
[[ -z "$(role_postgresql_cleanup)" ]] || fail "el retiro actuó sobre una base sin extensión."
[[ "$(DB=algocredito admin -c "SELECT count(*) FROM pg_extension WHERE extname = 'pg_stat_statements'")" == 0 ]] \
  || fail "la base nueva ya trae pg_stat_statements antes de migrar."
run_migrate "$WORK_DIR/a.out"
[[ $MIGRATE_STATUS -eq 0 ]] || { cat "$WORK_DIR/a.out" >&2; fail "migrate.sh sobre base nueva salió con $MIGRATE_STATUS ($(failed_stage))."; }
if grep -q 'fresh_install_policy_rejected' "$WORK_DIR/a.out" "$LOGS/latest.json"; then
  fail "la instalación nueva se rechazó como fresh_install_policy_rejected."
fi
grep -Fq "Restaurando baseline canónico v$BASELINE..." "$WORK_DIR/a.out" \
  || fail "no se restauró el baseline."
LEDGER="$(ledger)"
[[ "${LEDGER%|*}" == "1|$BASELINE|baseline_v$PADDED|$SCHEMA_SHA" ]] \
  || fail "ledger tras restaurar: ${LEDGER%|*}"
role_app_create_extension
EXTENSION="$(extension_state)"
[[ "$EXTENSION" == *"|public" ]] || fail "pg_stat_statements no quedó en public: '$EXTENSION'."
[[ "$(DB=algocredito admin -c 'SELECT count(*) >= 0 FROM pg_stat_statements')" == t ]] \
  || fail "la vista pg_stat_statements no responde."
[[ "$(admin -c 'SHOW pg_stat_statements.track')" == all ]] || fail "track dejó de ser all."
info "a. base nueva: baseline v$BASELINE restaurado y pg_stat_statements creado después."

# b. Segunda pasada completa: nada cambia.
[[ -z "$(role_postgresql_cleanup)" ]] || fail "el retiro actuó sobre una base con ledger."
run_migrate "$WORK_DIR/b.out"
[[ $MIGRATE_STATUS -eq 0 ]] || { cat "$WORK_DIR/b.out" >&2; fail "la segunda pasada salió con $MIGRATE_STATUS."; }
grep -Fq 'Restaurando baseline' "$WORK_DIR/b.out" && fail "la segunda pasada volvió a restaurar."
grep -Fq 'Sin cambios de esquema; acceso runtime verificado.' "$WORK_DIR/b.out" \
  || fail "la segunda pasada no terminó sin cambios."
role_app_create_extension
[[ "$(ledger)" == "$LEDGER" ]] || fail "la segunda pasada cambió el ledger."
[[ "$(extension_state)" == "$EXTENSION" ]] || fail "la segunda pasada recreó o cambió la extensión."
info "b. segunda pasada: ledger y extensión idénticos."

# c. Base heredada: extensión creada antes del baseline por la versión anterior.
use_database heredada
DB=heredada admin -c 'CREATE EXTENSION pg_stat_statements'
run_migrate "$WORK_DIR/c1.out"
# Objetos sin ledger que no son la v1 canónica: migrate.sh los rechaza como
# esquema heredado no reconocido (D-007), nunca restaura encima.
[[ $MIGRATE_STATUS -eq 65 && "$(failed_stage)" == legacy_schema_unrecognized ]] \
  || fail "la base con extensión previa debía rechazarse (salió $MIGRATE_STATUS, $(failed_stage))."
[[ "$(role_postgresql_cleanup)" == retirada ]] || fail "el retiro no actuó sobre la base heredada."
run_migrate "$WORK_DIR/c2.out"
[[ $MIGRATE_STATUS -eq 0 ]] || { cat "$WORK_DIR/c2.out" >&2; fail "tras el retiro migrate.sh salió con $MIGRATE_STATUS."; }
role_app_create_extension
[[ -n "$(extension_state)" ]] || fail "la base heredada terminó sin pg_stat_statements."
info "c. base heredada: rechazada, extensión retirada, baseline restaurado y extensión recreada."

# d. Objeto arbitrario en public: la política no se relaja.
use_database ajena
DB=ajena admin -c 'CREATE TABLE public.ajena (id int)'
[[ -z "$(role_postgresql_cleanup)" ]] || fail "el retiro actuó sobre una base sin la extensión."
run_migrate "$WORK_DIR/d.out"
[[ $MIGRATE_STATUS -eq 65 && "$(failed_stage)" == legacy_schema_unrecognized ]] \
  || fail "un objeto arbitrario en public no se rechazó (salió $MIGRATE_STATUS, $(failed_stage))."
[[ "$(DB=ajena admin -c "SELECT to_regclass('public.ajena') IS NOT NULL")" == t ]] \
  || fail "algo retiró el objeto ajeno."
info "d. objeto arbitrario en public: sigue rechazado como esquema no reconocido."

echo "OK: pg_stat_statements se crea tras el baseline; la instalación nueva no se rechaza y repetir no cambia nada."
