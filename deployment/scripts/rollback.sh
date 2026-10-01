#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Vuelve a la versión anterior de la aplicación.
#
#   sudo rollback.sh                     a /opt/<app>/previous
#   sudo rollback.sh --target <id>       a un release concreto de /opt/<app>/releases
#   sudo rollback.sh --list              qué releases hay y cuál está activo
#
# Mueve /opt/<app>/current, reinicia el API y exige health check; si la
# versión de destino no arranca, recupera la que estaba. Volver a ejecutarlo
# deshace el rollback (previous pasa a ser la versión de la que se volvió).
#
# La base de datos no se revierte: deshacer migraciones puede destruir datos
# escritos después. Si la base ya está en un esquema que la versión de
# destino no conoce, se niega (--allow-newer-schema solo si alguien comprobó
# que esa versión lo tolera).
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# shellcheck source=lib/package.sh
source "$SCRIPT_DIR/lib/package.sh"
# shellcheck source=lib/compatibility.sh
source "$SCRIPT_DIR/lib/compatibility.sh"
# shellcheck source=platform/nginx.sh
source "$SCRIPT_DIR/platform/nginx.sh"
# shellcheck source=platform/postgresql.sh
source "$SCRIPT_DIR/platform/postgresql.sh"
# shellcheck source=components/frontend.sh
source "$SCRIPT_DIR/components/frontend.sh"
# shellcheck source=components/backend.sh
source "$SCRIPT_DIR/components/backend.sh"
umask 077

STATE_ROOT="${STATE_ROOT:-$APP_STATE_DIR}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
UPDATE_LOCK="${UPDATE_LOCK:-/run/lock/$APP_SLUG-update.lock}"
SELFTEST=false
[[ "${APP_DEPLOY_SELFTEST:-}" == "1" ]] && SELFTEST=true
TARGET_ID=""
ALLOW_NEWER_SCHEMA=false
LIST=false

fail() { echo "ERROR: $*" >&2; exit 1; }
while (($#)); do
  case "$1" in
    --target) [[ $# -ge 2 ]] || fail "Falta valor para --target."; TARGET_ID="$2"; shift 2 ;;
    --allow-newer-schema) ALLOW_NEWER_SCHEMA=true; shift ;;
    --list) LIST=true; shift ;;
    -h|--help) sed -n '4,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "Opción desconocida: $1" ;;
  esac
done
[[ $EUID -eq 0 || "$SELFTEST" == "true" ]] || fail "Ejecuta con sudo."

CURRENT="$(app_layout_current_release)"
if [[ "$LIST" == "true" ]]; then
  for release in "$(app_layout_releases_dir)"/*/; do
    release="${release%/}"
    [[ -d "$release" ]] || continue
    mark="  "
    [[ "$release" == "$CURRENT" ]] && mark="* "
    [[ "$release" == "$(app_layout_previous_release)" ]] && mark="< "
    printf '%s%-40s %s\n' "$mark" "${release##*/}" "$(app_release_json_field "$release" deployedAt)"
  done
  echo "(* activo, < anterior)"
  exit 0
fi

install -d -m 0755 "$(dirname "$UPDATE_LOCK")"
exec 9>"$UPDATE_LOCK"
flock -n 9 || fail "Hay una actualización o rollback en curso."

[[ -n "$CURRENT" ]] || fail "No hay release activo en $(app_layout_releases_dir)."
if [[ -n "$TARGET_ID" ]]; then
  [[ "$TARGET_ID" =~ ^[A-Za-z0-9._-]+$ ]] || fail "Identificador de release inválido."
  TARGET="$(app_layout_releases_dir)/$TARGET_ID"
else
  TARGET="$(app_layout_previous_release)"
  [[ -n "$TARGET" ]] || fail "No hay versión anterior registrada. Mira las disponibles: rollback.sh --list"
fi
[[ "$TARGET" != "$CURRENT" ]] || fail "${TARGET##*/} ya es la versión activa."
app_layout_release_complete "$TARGET" || fail "El release ${TARGET##*/} no está completo."
app_package_verify_installed_release "$TARGET" || fail "El release ${TARGET##*/} no supera la verificación de integridad."

set -a
# shellcheck disable=SC1090
source "$APP_ENV"
set +a
: "${DATABASE_URL:?DATABASE_URL es obligatoria}"
: "${PORT:=3000}"

applied="$(platform_postgresql_schema_version)"
IFS='|' read -r minimum maximum <<< "$(app_schema_range_of "$TARGET/.release.json")"
verdict="$(app_schema_verdict "$minimum" "$maximum" "$applied")"
case "$verdict" in
  COMPATIBLE) echo "Esquema $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
  BACKEND_TOO_OLD)
    [[ "$ALLOW_NEWER_SCHEMA" == "true" ]] \
      || fail "$(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied").
  La base ya se migró y ${TARGET##*/} no conoce ese esquema. Corrige hacia delante
  con un paquete nuevo, o usa --allow-newer-schema si está comprobado que lo tolera."
    echo "AVISO: --allow-newer-schema: ${TARGET##*/} correrá sobre el esquema $applied." ;;
  *) fail "Rollback no verificable: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
esac

echo "Volviendo de ${CURRENT##*/} a ${TARGET##*/}..."
platform_nginx_require_valid
app_layout_activate "$TARGET"
if backend_restart_and_wait && platform_nginx_reload \
   && { [[ "$SELFTEST" == "true" ]] || frontend_verify_served; }; then
  app_layout_history "$(python3 -c 'import json,sys,datetime;print(json.dumps({"at":datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),"rollbackTo":sys.argv[1],"from":sys.argv[2],"operator":sys.argv[3]}))' \
    "${TARGET##*/}" "${CURRENT##*/}" "${SUDO_USER:-root}")"
  echo "En servicio: ${TARGET##*/}. Para deshacerlo: sudo $0"
  exit 0
fi
echo "${TARGET##*/} no quedó sano. Recuperando ${CURRENT##*/}..." >&2
app_layout_restore "$CURRENT"
if backend_restart_and_wait && platform_nginx_reload; then
  fail "${TARGET##*/} no arrancó; ${CURRENT##*/} vuelve a estar en servicio."
fi
fail "${TARGET##*/} no arrancó y ${CURRENT##*/} tampoco. Revisa: journalctl -u $APP_API_UNIT -n 100"
