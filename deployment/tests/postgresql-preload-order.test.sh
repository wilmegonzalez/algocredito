#!/usr/bin/env bash
#
# pg_stat_statements en una instalación PostgreSQL limpia.
#
# Incidente: el rol postgresql fijaba shared_preload_libraries y
# pg_stat_statements.track en la misma tarea. El segundo parámetro lo registra
# la librería al cargarse, y la librería solo se carga al arrancar: en un
# clúster recién creado, postgresql_set fallaba con
# «unrecognized configuration parameter "pg_stat_statements.track"».
#
# Dos partes:
#   1. Contrato de los roles: en postgresql el orden es precarga -> reinicio
#      -> comprobación -> track, y el reinicio se decide por lo que el servidor
#      tiene cargado, no solo por `changed`. La extensión no se crea ahí: la
#      crea el rol algocredito después de migrate.sh (ver
#      migrate-empty-database.test.sh).
#   2. PostgreSQL real, clúster temporal: se reproduce el fallo con el orden
#      viejo y se ejecuta la secuencia del rol en limpio, repetida (idempotencia)
#      y tras una ejecución interrumpida antes del reinicio.
#
# `postgresql_set` lee el valor actual antes de escribir; aquí esa lectura es
# `SHOW`, que es donde aparece el error.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
ROLE="$REPO_ROOT/deployment/ansible/roles/postgresql/tasks/main.yml"

fail() { printf 'FALLO pg_stat_statements: %s\n' "$*" >&2; exit 1; }
info() { printf '[pg-preload] %s\n' "$*"; }

# ---------------------------------------------------------------------------
# 1. Contrato del rol.
# ---------------------------------------------------------------------------
line_of() { grep -Fnm1 -- "$1" "$ROLE" | cut -d: -f1; }

TUNING="$(awk '/^- name: Ajustar parámetros PostgreSQL locales/{on=1; next} on && /^- name:/{exit} on' "$ROLE")"
[[ -n "$TUNING" ]] || fail "no se encontró la tarea de parámetros locales."
grep -Fq 'shared_preload_libraries, value: "pg_stat_statements"' <<< "$TUNING" \
  || fail "la tarea de parámetros ya no precarga pg_stat_statements."
if grep -Fq 'pg_stat_statements.track' <<< "$TUNING"; then
  fail "pg_stat_statements.track volvió a fijarse junto a shared_preload_libraries."
fi

PRELOAD="$(line_of 'shared_preload_libraries, value: "pg_stat_statements"')"
RESTART="$(line_of '- name: Reiniciar PostgreSQL tras cambiar escucha o parámetros')"
CHECK="$(line_of '- name: Comprobar que pg_stat_statements quedó precargado')"
TRACK="$(line_of 'name: pg_stat_statements.track')"
for valor in PRELOAD RESTART CHECK TRACK; do
  [[ -n "${!valor}" ]] || fail "falta el paso $valor en el rol."
done
(( PRELOAD < RESTART && RESTART < CHECK && CHECK < TRACK )) \
  || fail "orden inválido: precarga($PRELOAD) reinicio($RESTART) comprobación($CHECK) track($TRACK)."
# Crear la extensión en la base antes de migrar deja objetos en public y
# migrate.sh rechaza la instalación limpia.
if awk '/community.postgresql.postgresql_ext:/{on=1} on && /state: present/{found=1} /^- name:/{on=0} END{exit !found}' "$ROLE"; then
  fail "el rol postgresql vuelve a crear una extensión en la base antes de migrar."
fi

RESTART_TASK="$(awk '/^- name: Reiniciar PostgreSQL tras cambiar escucha o parámetros/{on=1; print; next} on && /^- name:/{exit} on' "$ROLE")"
grep -Fq 'app_postgresql_runtime.query_result[0].pending' <<< "$RESTART_TASK" \
  || fail "el reinicio no considera parámetros pendientes de reinicio."
grep -Fq "'pg_stat_statements' not in" <<< "$RESTART_TASK" \
  || fail "el reinicio no considera si la librería está cargada."
info "rol: precarga, reinicio, comprobación y track en ese orden; sin extensión antes de migrar."

# ---------------------------------------------------------------------------
# 2. PostgreSQL real.
# ---------------------------------------------------------------------------
for tool in initdb pg_ctl psql; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA la parte PostgreSQL: falta $tool en esta máquina."
    echo "OK: contrato de orden de pg_stat_statements (sin PostgreSQL local)."
    exit 0
  }
done

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-pgss.XXXXXX")"
PORT="$((56000 + RANDOM % 900))"
CLUSTER=""
cleanup() {
  [[ -n "$CLUSTER" ]] && pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

new_cluster() {
  [[ -n "$CLUSTER" ]] && pg_ctl -D "$CLUSTER" stop -m fast >/dev/null 2>&1 || true
  CLUSTER="$WORK_DIR/$1"
  initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 \
    || fail "no se pudo inicializar el clúster $1."
  start_cluster
  psql_admin postgres -c 'CREATE DATABASE app' >/dev/null
}
start_cluster() {
  pg_ctl -D "$CLUSTER" -w -l "$CLUSTER.log" \
    -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" \
    start >/dev/null || fail "PostgreSQL no arrancó; ver $CLUSTER.log."
}
restart_cluster() {
  pg_ctl -D "$CLUSTER" -w -m fast stop >/dev/null
  start_cluster
}
psql_admin() {
  local db="$1"; shift
  PGOPTIONS="-c client_min_messages=warning" psql -h 127.0.0.1 -p "$PORT" -U postgres -d "$db" -X -v ON_ERROR_STOP=1 -Atq "$@"
}

# postgresql_set: lee (SHOW), escribe si difiere (ALTER SYSTEM) y recarga.
# Devuelve 0 si cambió, 1 si ya estaba, y falla si el parámetro no existe.
pg_set() {
  local name="$1" value="$2" actual
  actual="$(psql_admin postgres -c "SHOW $name" 2>"$WORK_DIR/show.err")" || return 2
  [[ "$actual" == "$value" ]] && return 1
  psql_admin postgres -c "ALTER SYSTEM SET $name = '$value'" -c 'SELECT pg_reload_conf()' >/dev/null
  return 0
}

preload_running() {
  psql_admin postgres -c "SELECT current_setting('shared_preload_libraries')" \
    | tr ', ' '\n\n' | grep -qx pg_stat_statements
}
pending_restart() {
  [[ "$(psql_admin postgres -c 'SELECT count(*) FROM pg_settings WHERE pending_restart')" != 0 ]]
}

# La secuencia del rol. Deja en RESTARTED si hubo reinicio. Se llama directa,
# no dentro de $(...): un fail en una subshell no detendría la prueba.
RESTARTED=false
role_sequence() {
  local changed=false rc=0 extensions_before
  RESTARTED=false
  extensions_before="$(psql_admin app -c "SELECT count(*) FROM pg_extension WHERE extname = 'pg_stat_statements'")"
  pg_set shared_preload_libraries pg_stat_statements || rc=$?
  [[ $rc -eq 2 ]] && fail "shared_preload_libraries no se pudo leer: $(cat "$WORK_DIR/show.err")"
  [[ $rc -eq 0 ]] && changed=true
  if [[ "$changed" == true ]] || pending_restart || ! preload_running; then
    restart_cluster
    RESTARTED=true
  fi
  preload_running || fail "tras el reinicio pg_stat_statements no está precargado."
  # track se fija sin la extensión: la registra la librería precargada.
  rc=0
  pg_set pg_stat_statements.track all || rc=$?
  [[ $rc -eq 2 ]] && fail "pg_stat_statements.track no existe con la librería precargada: $(cat "$WORK_DIR/show.err")"
  [[ "$(psql_admin postgres -c 'SHOW pg_stat_statements.track')" == all ]] \
    || fail "pg_stat_statements.track no quedó en all."
  [[ "$(psql_admin app -c "SELECT count(*) FROM pg_extension WHERE extname = 'pg_stat_statements'")" == "$extensions_before" ]] \
    || fail "la secuencia del rol postgresql creó la extensión en la base."
  # Después de migrar, el rol algocredito crea la extensión.
  psql_admin app -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements' >/dev/null
  psql_admin app -c 'SELECT count(*) FROM pg_stat_statements' >/dev/null \
    || fail "la vista pg_stat_statements no responde."
}

# 2a. Orden viejo en clúster limpio: reproduce el incidente.
new_cluster viejo
pg_set shared_preload_libraries pg_stat_statements || true
rc=0
pg_set pg_stat_statements.track all || rc=$?
[[ $rc -eq 2 ]] || fail "el orden viejo ya no reproduce el fallo (rc=$rc)."
grep -Fq 'unrecognized configuration parameter "pg_stat_statements.track"' "$WORK_DIR/show.err" \
  || fail "el orden viejo falla con otro error: $(cat "$WORK_DIR/show.err")"
info "orden viejo reproducido: unrecognized configuration parameter."

# 2b. Orden del rol en clúster limpio.
new_cluster limpio
role_sequence
[[ "$RESTARTED" == true ]] || fail "la instalación limpia no reinició tras la precarga."
info "instalación limpia: reinicio, extensión y track=all."

# 2c. Segunda ejecución: nada que reiniciar ni cambiar.
role_sequence
[[ "$RESTARTED" == false ]] || fail "la segunda ejecución volvió a reiniciar."
info "segunda ejecución: idempotente, sin reinicio."

# 2d. Ejecución interrumpida tras escribir la precarga y antes de reiniciar.
new_cluster interrumpido
pg_set shared_preload_libraries pg_stat_statements || true
role_sequence
[[ "$RESTARTED" == true ]] \
  || fail "tras una ejecución interrumpida no se reinició aunque la librería no estaba cargada."
info "ejecución interrumpida: se detecta la librería sin cargar y se reinicia."

echo "OK: pg_stat_statements se precarga, reinicia, crea y configura en orden, de forma idempotente."
