# shellcheck shell=bash
# AlgoCrédito Admin — identidad, rutas y utilidades del despliegue independiente.
#
# Se incluye con `source`. Deriva todo de la identidad pública (identity.sh:
# ancla /etc/app-instance.conf) para no duplicar el nombre de la instancia:
#
#   /opt/<slug>-admin/releases/<id>/   un release del panel (inmutable)
#   /opt/<slug>-admin/current|previous enlaces atómicos, como el API público
#   /etc/<slug>-admin/admin.env        entorno del panel, 0640 root:<slug>-admin
#   /etc/<slug>-admin/admin-db.env     credencial del dueño Admin, 0600 root
#   /var/lib/<slug>-admin              estado (spool de correo, salud)
#   /var/backups/<slug>-admin          respaldos del despliegue Admin
#   usuario/grupo Linux <slug>-admin   nunca miembro del grupo público
#   <slug>-admin.service               unidad systemd propia
#   base <slug>_admin; roles <slug>_admin_owner/_admin_runtime/_admin_integration
#
# Compatible con bash 3.2 (pruebas locales en macOS) y bash 5 (Debian).

ADMIN_LIB_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ADMIN_SCRIPTS_DIR="$(cd -- "$ADMIN_LIB_DIR/.." && pwd)"
ADMIN_DEPLOYMENT_DIR="$(cd -- "$ADMIN_SCRIPTS_DIR/.." && pwd)"
# En el repositorio: <raíz>/deployment/admin; en un paquete: <paquete>/deployment/admin.
ADMIN_SOURCE_ROOT="$(cd -- "$ADMIN_DEPLOYMENT_DIR/../.." && pwd)"
# shellcheck source=../../../scripts/lib/identity.sh
source "$ADMIN_SOURCE_ROOT/deployment/scripts/lib/identity.sh"

ADMIN_PACKAGE_FORMAT=1
ADMIN_NAME="${APP_SLUG}-admin"
__admin_prefix="${APP_ROOT_PREFIX:-}"
ADMIN_OPT_DIR="${ADMIN_OPT_DIR:-$__admin_prefix/opt/$ADMIN_NAME}"
ADMIN_ETC_DIR="${ADMIN_ETC_DIR:-$__admin_prefix/etc/$ADMIN_NAME}"
ADMIN_STATE_DIR="${ADMIN_STATE_DIR:-$__admin_prefix/var/lib/$ADMIN_NAME}"
ADMIN_BACKUP_DIR="${ADMIN_BACKUP_DIR:-$__admin_prefix/var/backups/$ADMIN_NAME}"
ADMIN_LIB_INSTALL_DIR="${ADMIN_LIB_INSTALL_DIR:-$__admin_prefix/usr/local/lib/$ADMIN_NAME}"
ADMIN_SYSTEMD_DIR="${ADMIN_SYSTEMD_DIR:-$__admin_prefix/etc/systemd/system}"
ADMIN_ENV_FILE="$ADMIN_ETC_DIR/admin.env"
ADMIN_DB_ENV_FILE="$ADMIN_ETC_DIR/admin-db.env"
ADMIN_RELEASES_DIR="$ADMIN_OPT_DIR/releases"
ADMIN_CURRENT_LINK="$ADMIN_OPT_DIR/current"
ADMIN_PREVIOUS_LINK="$ADMIN_OPT_DIR/previous"
ADMIN_USER="${ADMIN_USER:-$ADMIN_NAME}"
ADMIN_GROUP="${ADMIN_GROUP:-$ADMIN_NAME}"
ADMIN_UNIT="$ADMIN_NAME.service"
# 001_preflight.sql exige un nombre ^algocredito_admin($|_): otra instancia lleva sufijo.
if [[ "$APP_SLUG" == "algocredito" ]]; then ADMIN_DB_NAME="${ADMIN_DB_NAME:-algocredito_admin}"
else ADMIN_DB_NAME="${ADMIN_DB_NAME:-algocredito_admin_${APP_SLUG}}"; fi
ADMIN_DB_OWNER="${ADMIN_DB_OWNER:-${APP_SLUG}_admin_owner}"
ADMIN_DB_RUNTIME="${ADMIN_DB_RUNTIME:-${APP_SLUG}_admin_runtime}"
ADMIN_DB_INTEGRATION="${ADMIN_DB_INTEGRATION:-${APP_SLUG}_admin_integration}"
ADMIN_DB_HOST="${ADMIN_DB_HOST:-127.0.0.1}"
ADMIN_DB_PORT="${ADMIN_DB_PORT:-5432}"
ADMIN_API_PORT="${ADMIN_API_PORT:-4310}"
ADMIN_KEEP_RELEASES="${ADMIN_KEEP_RELEASES:-3}"
# Esquema principal que exige el puente del panel (backend/src/admin/server.ts).
ADMIN_REQUIRED_PRINCIPAL_SCHEMA=180
ADMIN_SCHEMA_TARGET=3
unset __admin_prefix

admin_info() { printf '[%s] %s\n' "$ADMIN_NAME" "$*"; }
admin_warn() { printf '[%s] AVISO: %s\n' "$ADMIN_NAME" "$*" >&2; }
admin_fail() { printf '[%s] ERROR: %s\n' "$ADMIN_NAME" "$*" >&2; exit "${2:-1}"; }

# Modo de prueba (APP_DEPLOY_SELFTEST=1, misma convención que update.sh): se
# omiten root, Debian, usuarios Linux y chown. Nunca se activa por omisión.
admin_selftest() { [[ "${APP_DEPLOY_SELFTEST:-}" == "1" ]]; }

admin_require_root() {
  admin_selftest && return 0
  [[ $EUID -eq 0 ]] || admin_fail "Esta operación modifica el servidor: ejecútala como root." 77
}

admin_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# chown que en modo de prueba no exige usuarios Linux reales.
admin_chown() { admin_selftest && return 0; chown "$@"; }

# Valor de una variable KEY=VALUE de un archivo de entorno (sin ejecutarlo).
admin_env_value() {
  local file="$1" key="$2"
  [[ -r "$file" ]] || return 0
  python3 - "$file" "$key" <<'PY'
import sys
path, key = sys.argv[1], sys.argv[2]
value = ""
with open(path, encoding="utf-8") as stream:
    for line in stream:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, raw = line.split("=", 1)
        if name.strip() == key:
            raw = raw.strip()
            if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "\"'":
                raw = raw[1:-1]
            value = raw
print(value)
PY
}

# Componente de una URL postgresql:// (user, password, host, port, dbname) sin imprimir el resto.
admin_url_part() {
  python3 - "$1" "$2" <<'PY'
import sys, urllib.parse
url = urllib.parse.urlsplit(sys.argv[1])
part = sys.argv[2]
values = {"user": urllib.parse.unquote(url.username or ""), "password": urllib.parse.unquote(url.password or ""),
          "host": url.hostname or "", "port": str(url.port or 5432), "dbname": url.path.lstrip("/")}
print(values[part])
PY
}

# Superusuario PostgreSQL para provisión. Por omisión, peer local como `postgres`
# (servidor Debian). ADMIN_SUPERUSER_URL (sin base) permite un clúster remoto
# administrado o un clúster desechable de pruebas.
admin_superuser_psql() {
  local database="$1"; shift
  if [[ -n "${ADMIN_SUPERUSER_URL:-}" ]]; then
    psql "${ADMIN_SUPERUSER_URL%/}/$database" -X -v ON_ERROR_STOP=1 -P pager=off "$@"
  else
    runuser -u postgres -- psql -d "$database" -X -v ON_ERROR_STOP=1 -P pager=off "$@"
  fi
}

# URL de conexión de un rol sin contraseña embebida: la contraseña viaja por PGPASSWORD.
admin_role_url() { printf 'postgresql://%s@%s:%s/%s' "$1" "$ADMIN_DB_HOST" "$ADMIN_DB_PORT" "$2"; }

# Conexión del puente/runtime/owner leyendo la contraseña de los archivos de entorno root-only.
admin_psql_as() {
  local url="$1"; shift
  psql "$url" -X -v ON_ERROR_STOP=1 -P pager=off "$@"
}

# Release activo (ruta real dentro de releases/) o vacío.
admin_resolve_release() {
  local link="$1" target
  [[ -L "$link" ]] || return 0
  target="$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$link")"
  case "$target" in "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$ADMIN_RELEASES_DIR")"/*) printf '%s' "$target" ;; esac
}
admin_current_release() { admin_resolve_release "$ADMIN_CURRENT_LINK"; }
admin_previous_release() { admin_resolve_release "$ADMIN_PREVIOUS_LINK"; }

admin_swap_link() {
  local link="$1" target="$2" temporary
  temporary="$(dirname "$link")/.$(basename "$link").next.$$"
  rm -f -- "$temporary"
  ln -s "$target" "$temporary"
  python3 -c 'import os,sys;os.replace(sys.argv[1],sys.argv[2])' "$temporary" "$link"
}

admin_release_complete() {
  local release="$1"
  [[ -d "$release" && -f "$release/.ready" && -f "$release/ADMIN-RELEASE.json" && -f "$release/SHA256SUMS" \
     && -f "$release/backend/dist/admin/server.js" && -f "$release/backend/dist/admin/cli.js" \
     && -d "$release/backend/node_modules" && -f "$release/frontend-admin/index.html" \
     && -f "$release/database-admin/manifest.json" ]]
}

admin_history() {
  local file="$ADMIN_OPT_DIR/history.jsonl"
  touch "$file"; chmod 0640 "$file"
  printf '%s\n' "$1" >> "$file"
}

# Campo de un JSON (vacío si falta).
admin_json_field() {
  python3 - "$1" "$2" <<'PY' 2>/dev/null || true
import json, sys
value = json.load(open(sys.argv[1], encoding="utf-8"))
for part in sys.argv[2].split("."):
    value = value.get(part) if isinstance(value, dict) else None
print("" if value is None else str(value).lower() if isinstance(value, bool) else value)
PY
}

# Confirmación inequívoca para operaciones que cambian el servidor.
admin_require_confirmation() {
  local expected="$ADMIN_NAME" provided="${ADMIN_CONFIRM:-}"
  [[ "$provided" == "$expected" ]] || admin_fail "Operación con efectos: repite con --apply --confirm $expected." 64
}
