#!/usr/bin/env bash
# Verifica contrato de solo lectura del rol PostgreSQL de respaldo.
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/command.sh
source "$SCRIPT_DIR/lib/command.sh"

ENVIRONMENT_FILE="${APP_BACKUP_ENV_FILE:-${APP_ENV_FILE:-$APP_ETC_DIR/backup.env}}"
TEMP_FILES=()

cleanup() {
  local status=$?
  ((${#TEMP_FILES[@]} == 0)) || rm -f -- "${TEMP_FILES[@]}"
  unset DATABASE_URL
  exit "$status"
}
trap cleanup EXIT INT TERM

log() { printf '[backup-verify] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

[[ -r "$ENVIRONMENT_FILE" ]] \
  || fail "No se puede leer el entorno exclusivo de respaldo."
DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENVIRONMENT_FILE" | head -1 | cut -d= -f2- || true)"
DATABASE_URL="${DATABASE_URL#\"}"; DATABASE_URL="${DATABASE_URL%\"}"
DATABASE_URL="${DATABASE_URL#\'}"; DATABASE_URL="${DATABASE_URL%\'}"
[[ -n "$DATABASE_URL" ]] || fail "DATABASE_URL no está definida en backup.env."

run_sql() {
  local query="$1" label="$2" stdout_file stderr_file status output diagnostic
  stdout_file="$(mktemp)"; stderr_file="$(mktemp)"
  TEMP_FILES+=("$stdout_file" "$stderr_file")
  app_command_capture "$stdout_file" "$stderr_file" \
    psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "$query"
  status="$APP_COMMAND_EXIT_CODE"
  output="$(cat "$stdout_file")"
  if (( status != 0 )); then
    diagnostic="$(app_sanitize_diagnostic "$stderr_file" 6)"
    rm -f -- "$stdout_file" "$stderr_file"
    fail "$label falló con exit code $status. ${diagnostic//$'\n'/ }"
  fi
  if [[ -s "$stderr_file" ]]; then
    diagnostic="$(app_sanitize_diagnostic "$stderr_file" 3)"
    log "AVISO: $label terminó correctamente con diagnóstico: ${diagnostic//$'\n'/ }"
  fi
  rm -f -- "$stdout_file" "$stderr_file"
  printf '%s' "$output"
}

role_state="$(run_sql \
  "SELECT rolcanlogin::int || '|' || rolbypassrls::int || '|' ||
          rolsuper::int || '|' || rolcreatedb::int || '|' || rolcreaterole::int
     FROM pg_roles WHERE rolname = current_user" \
  'Consulta de atributos del rol')"
[[ "$role_state" == "1|1|0|0|0" ]] \
  || fail "Rol de respaldo debe ser LOGIN, BYPASSRLS, NOSUPERUSER, NOCREATEDB y NOCREATEROLE; estado $role_state."

schema_usage="$(run_sql "SELECT has_schema_privilege('public','USAGE')::int" 'USAGE de esquema')"
[[ "$schema_usage" == "1" ]] || fail "Rol de respaldo no tiene USAGE sobre schema public."

missing_tables="$(run_sql \
  "SELECT coalesce(string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname), '')
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND NOT has_table_privilege(c.oid, 'SELECT')" \
  'Revisión de SELECT sobre tablas')"
[[ -z "$missing_tables" ]] || fail "Falta SELECT sobre tablas: $missing_tables."

missing_sequences="$(run_sql \
  "SELECT coalesce(string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname), '')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND NOT has_sequence_privilege(format('%I.%I', n.nspname, c.relname), 'SELECT')" \
  'Revisión de SELECT sobre secuencias')"
[[ -z "$missing_sequences" ]] || fail "Falta SELECT sobre secuencias: $missing_sequences."

write_tables="$(run_sql \
  "SELECT coalesce(string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname), '')
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')" \
  'Revisión de escritura sobre tablas')"
[[ -z "$write_tables" ]] || fail "Rol de respaldo tiene privilegios de escritura sobre: $write_tables."

write_sequences="$(run_sql \
  "SELECT coalesce(string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname), '')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND has_sequence_privilege(format('%I.%I', n.nspname, c.relname), 'USAGE,UPDATE')" \
  'Revisión de escritura sobre secuencias')"
[[ -z "$write_sequences" ]] || fail "Rol de respaldo puede usar o modificar secuencias: $write_sequences."

# organizations tiene RLS y es raíz del tenant. SELECT real comprueba a la vez
# grant de tabla y capacidad BYPASSRLS; consultar solo pg_roles no bastaba.
run_sql 'SELECT count(*) FROM public.organizations' \
  'SELECT real sobre public.organizations con RLS' >/dev/null

temporary_root="${APP_STATE_DIR:-/tmp}/tmp"
[[ -d "$temporary_root" && -w "$temporary_root" ]] || temporary_root=/tmp
dump_file="$(mktemp "$temporary_root/$APP_SLUG-backup-verify.XXXXXX.dump")"
dump_stderr="$(mktemp)"
restore_stderr="$(mktemp)"
TEMP_FILES+=("$dump_file" "$dump_stderr" "$restore_stderr")

if pg_dump --format=custom --no-owner --no-privileges \
     --file="$dump_file" "$DATABASE_URL" 2>"$dump_stderr"; then
  dump_status=0
else
  dump_status=$?
fi
if (( dump_status != 0 )); then
  diagnostic="$(app_sanitize_diagnostic "$dump_stderr" 8)"
  fail "pg_dump con rol de respaldo falló con exit code $dump_status. ${diagnostic//$'\n'/ }"
fi
[[ -s "$dump_file" ]] || fail "pg_dump terminó sin crear contenido."
[[ ! -s "$dump_stderr" ]] || log "AVISO: pg_dump terminó correctamente con diagnóstico sanitizado."

if pg_restore --list "$dump_file" >/dev/null 2>"$restore_stderr"; then
  restore_status=0
else
  restore_status=$?
fi
(( restore_status == 0 )) \
  || fail "pg_restore --list falló con exit code $restore_status."

printf 'Acceso PostgreSQL de respaldo verificado: RLS, tablas, secuencias y pg_dump.\n'
