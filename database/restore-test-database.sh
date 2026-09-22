#!/usr/bin/env bash
#
# Rehace la base de pruebas local desde el baseline canónico.
#
# La base de pruebas no guarda nada que valga la pena conservar —cada prueba
# siembra su empresa y la borra—, así que recrearla es la forma normal de
# dejarla en un estado conocido. El que sale de aquí es además el más fiel:
# el mismo que recibe una instalación nueva.
#
# La anterior no se destruye hasta que la nueva ya existe y quedó restaurada:
# el baseline se restaura en una base provisional, se comprueba, y solo
# entonces se sustituye la vieja. Si algo falla antes, la base de pruebas
# sigue donde estaba.
#
# Necesita un rol con permiso para crear bases. El rol de la aplicación no lo
# tiene a propósito, así que este script pide el superusuario:
#
#   PGPASSWORD=<clave de postgres> APP_PASSWORD=<clave de algocredito> \
#     ./restore-test-database.sh
#
# APP_PASSWORD puede omitirse si ~/.pgpass ya conoce al rol de la aplicación.
# Ninguna clave tiene valor por omisión.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HOST="${PGHOST:-localhost}"
PORT="${PGPORT:-5432}"
ADMIN_USER="${ADMIN_USER:-postgres}"
APP_USER="${APP_USER:-algocredito}"
DATABASE="${TEST_DATABASE:-algocredito_test}"
NEXT="${DATABASE}__next"

fail() { printf 'ERROR: %s\n' "$1" >&2; exit "${2:-1}"; }
admin() {
  psql -h "$HOST" -p "$PORT" -U "$ADMIN_USER" -d postgres -X -v ON_ERROR_STOP=1 -Atq "$@"
}
as_app() {
  # El PGPASSWORD del entorno es el del superusuario; no se le pasa al rol de
  # la aplicación.
  if [[ -n "${APP_PASSWORD:-}" ]]; then
    env PGPASSWORD="$APP_PASSWORD" "$@"
  else
    env -u PGPASSWORD "$@"
  fi
}
database_of_url() {
  # postgresql://usuario:clave@host:puerto/base?opciones -> base
  local sin_query="${1%%\?*}"
  printf '%s' "${sin_query##*/}"
}

# ---------------------------------------------------------------------------
# 1. El objetivo es de verdad la base de pruebas.
# ---------------------------------------------------------------------------
[[ "$DATABASE" =~ ^[a-z][a-z0-9_]*_test$ ]] \
  || fail "«${DATABASE}» no se llama como una base de pruebas (tiene que terminar en _test)." 64

APP_ENV="$SCRIPT_DIR/../algocredito-backend/.env"
DEVELOPMENT_URL="${DATABASE_URL:-}"
if [[ -z "$DEVELOPMENT_URL" && -r "$APP_ENV" ]]; then
  DEVELOPMENT_URL="$(sed -nE 's/^DATABASE_URL=[[:space:]]*"?([^"]*)"?[[:space:]]*$/\1/p' "$APP_ENV" | head -1)"
fi
if [[ -n "$DEVELOPMENT_URL" ]]; then
  DEVELOPMENT_DATABASE="$(database_of_url "$DEVELOPMENT_URL")"
  [[ "$DEVELOPMENT_DATABASE" != "$DATABASE" ]] \
    || fail "«${DATABASE}» es la base de DATABASE_URL: no se toca la base de desarrollo." 64
fi
if [[ -n "${APP_TEST_DATABASE_URL:-}" ]]; then
  [[ "$(database_of_url "$APP_TEST_DATABASE_URL")" == "$DATABASE" ]] \
    || fail "APP_TEST_DATABASE_URL apunta a otra base que «${DATABASE}»." 64
fi

# ---------------------------------------------------------------------------
# 2. El baseline es íntegro y legible antes de tocar nada.
# ---------------------------------------------------------------------------
MANIFEST="$SCRIPT_DIR/algocredito_baseline.json"
[[ -r "$MANIFEST" ]] || fail "No encuentro el manifiesto del baseline." 66
ARTIFACT="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['artifact'])" "$MANIFEST")"
EXPECTED_VERSION="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['baselineVersion'])" "$MANIFEST")"
BASELINE="$SCRIPT_DIR/$ARTIFACT"
[[ -s "$BASELINE" ]] || fail "No encuentro $ARTIFACT." 66
(cd "$SCRIPT_DIR" && shasum -a 256 -c "$ARTIFACT.sha256" >/dev/null) \
  || fail "El baseline no coincide con su checksum." 65
pg_restore --list "$BASELINE" >/dev/null \
  || fail "pg_restore no puede leer $ARTIFACT (¿versión de PostgreSQL?)." 65

# ---------------------------------------------------------------------------
# 3. Hay credenciales y capacidad para recrearla.
# ---------------------------------------------------------------------------
admin -c 'SELECT 1' >/dev/null 2>&1 \
  || fail "No puedo conectar como $ADMIN_USER. Indica PGPASSWORD." 77
[[ "$(admin -c "SELECT rolcreatedb OR rolsuper FROM pg_roles WHERE rolname = current_user")" == t ]] \
  || fail "$ADMIN_USER no puede crear bases de datos." 77
[[ "$(admin -c "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$APP_USER')")" == t ]] \
  || fail "El rol $APP_USER no existe." 78
as_app psql -h "$HOST" -p "$PORT" -U "$APP_USER" -d postgres -X -Atqc 'SELECT 1' >/dev/null 2>&1 \
  || fail "No puedo conectar como $APP_USER. Indica APP_PASSWORD o configura ~/.pgpass." 77
[[ "$(admin -c "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = '$NEXT')")" == f ]] \
  || fail "Queda una base provisional «${NEXT}» de un intento anterior; revísala y bórrala a mano." 75

# ---------------------------------------------------------------------------
# 4. Restaurar primero en una base provisional. La anterior sigue intacta.
# ---------------------------------------------------------------------------
cleanup_next() {
  admin -c "DROP DATABASE IF EXISTS $NEXT" >/dev/null 2>&1 || true
}
trap cleanup_next EXIT

echo "Restaurando $ARTIFACT en la base provisional."
admin -c "CREATE DATABASE $NEXT OWNER $APP_USER" >/dev/null
as_app pg_restore --exit-on-error --single-transaction \
  --no-owner --no-privileges \
  -h "$HOST" -p "$PORT" -U "$APP_USER" -d "$NEXT" "$BASELINE"

RESTORED_VERSION="$(as_app psql -h "$HOST" -p "$PORT" -U "$APP_USER" -d "$NEXT" -X -Atqc \
  'SELECT max(version) FROM schema_migrations')"
[[ "$RESTORED_VERSION" == "$EXPECTED_VERSION" ]] \
  || fail "La restauración quedó en el esquema $RESTORED_VERSION; el manifiesto dice $EXPECTED_VERSION." 70

# ---------------------------------------------------------------------------
# 5. Solo ahora se sustituye la anterior.
# ---------------------------------------------------------------------------
echo "Sustituyendo $DATABASE."
admin -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE datname = '$DATABASE' AND pid <> pg_backend_pid()" >/dev/null
admin -c "DROP DATABASE IF EXISTS $DATABASE" >/dev/null
admin -c "ALTER DATABASE $NEXT RENAME TO $DATABASE" >/dev/null
trap - EXIT

as_app psql -h "$HOST" -p "$PORT" -U "$APP_USER" -d "$DATABASE" -X -Atqc \
  "SELECT 'esquema ' || max(version) FROM schema_migrations
   UNION ALL SELECT 'denominaciones ' || count(*) FROM currency_denominations
   UNION ALL SELECT 'planes ' || count(*) FROM plans"
