#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Actualiza la aplicación a la versión de un paquete. Rápido y sin compilar.
#
#   sudo ./update.sh                         desde la carpeta del paquete
#   sudo ./update.sh algocredito-<versión>.tar.gz
#   sudo ./update.sh /ruta/algocredito-<versión>
#
# Opciones:
#   --maintenance-window  detiene el API mientras migra (migraciones largas)
#   --resume-maintenance  reanuda con el API detenido y el esquema ya avanzado
#   --backup              respalda la base aunque no haya migraciones nuevas
#
# Pasos, y qué pasa si algo falla:
#   1. comprueba el paquete (SHA-256 de cada archivo) y la instalación;
#   2. copia el release a /opt/<app>/releases/<id>        (nada en servicio cambia)
#   3. respalda la base si hay migraciones nuevas          (si falla, se detiene)
#   4. aplica las migraciones pendientes                   (PostgreSQL no se revierte solo)
#   5. mueve /opt/<app>/current al release nuevo y reinicia el API
#   6. exige health check del API y que Nginx sirva el frontend nuevo.
#      Si falla y no hubo migraciones, vuelve solo a la versión anterior.
#   7. actualiza los scripts de /usr/local/lib/<app> y borra releases viejos.
#
# Plataforma (PostgreSQL, Nginx, systemd, certificados, ClamAV, Node.js) no se
# toca aquí: si el paquete la cambia, se avisa y se aplica con install.sh.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/package.sh
source "$SCRIPT_DIR/lib/package.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# shellcheck source=lib/compatibility.sh
source "$SCRIPT_DIR/lib/compatibility.sh"
# shellcheck source=lib/scripts.sh
source "$SCRIPT_DIR/lib/scripts.sh"
# shellcheck source=platform/nginx.sh
source "$SCRIPT_DIR/platform/nginx.sh"
# shellcheck source=platform/postgresql.sh
source "$SCRIPT_DIR/platform/postgresql.sh"
# shellcheck source=platform/clamav.sh
source "$SCRIPT_DIR/platform/clamav.sh"
# shellcheck source=platform/certificates.sh
source "$SCRIPT_DIR/platform/certificates.sh"
# shellcheck source=components/frontend.sh
source "$SCRIPT_DIR/components/frontend.sh"
# shellcheck source=components/backend.sh
source "$SCRIPT_DIR/components/backend.sh"
# shellcheck source=components/database.sh
source "$SCRIPT_DIR/components/database.sh"
umask 077

STATE_ROOT="${STATE_ROOT:-$APP_STATE_DIR}"
BACKUP_ROOT="${BACKUP_ROOT:-$APP_BACKUP_DIR}"
LOG_ROOT="${LOG_ROOT:-$APP_LOG_DIR}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
MIGRATION_ENV="${MIGRATION_ENV:-$APP_MIGRATION_ENV_FILE}"
APP_BACKUP_ENV_FILE="${APP_BACKUP_ENV_FILE:-$APP_ETC_DIR/backup.env}"
UPDATE_HISTORY="$LOG_ROOT/updates.jsonl"
UPDATE_LOCK="${UPDATE_LOCK:-/run/lock/$APP_SLUG-update.lock}"
SELFTEST=false
[[ "${APP_DEPLOY_SELFTEST:-}" == "1" ]] && SELFTEST=true

PACKAGE_ARG=""
MAINTENANCE_WINDOW=false
RESUME_MAINTENANCE=false
FORCE_BACKUP=false
API_STOPPED_FOR_MAINTENANCE=false
DEPLOYMENT_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
OPERATOR="${SUDO_USER:-root}"
STAGE="inicio"
RESULT="FAILED"
RELEASE_ID=""
RELEASE_DIR=""
PREVIOUS_RELEASE=""
BACKUP_DIR=""
SCHEMA_VERSION_BEFORE=""
SCHEMA_VERSION_AFTER=""
ACTIVATED=false
ROLLBACK_RESULT="not_required"

usage() { sed -n '4,26p' "$0" | sed 's/^# \{0,1\}//'; }
fail() { echo "ERROR: $*" >&2; exit 1; }

record_update() {
  install -d -o root -g "$APP_GROUP" -m 0750 "$LOG_ROOT" 2>/dev/null || true
  touch "$UPDATE_HISTORY" 2>/dev/null || return 0
  chmod 0640 "$UPDATE_HISTORY" 2>/dev/null || true
  ID_VALUE="$DEPLOYMENT_ID" STARTED_VALUE="$STARTED_AT" OPERATOR_VALUE="$OPERATOR" \
  RESULT_VALUE="$RESULT" STAGE_VALUE="$STAGE" RELEASE_VALUE="$RELEASE_ID" \
  PREVIOUS_VALUE="${PREVIOUS_RELEASE##*/}" BACKUP_VALUE="$BACKUP_DIR" \
  BEFORE_VALUE="$SCHEMA_VERSION_BEFORE" AFTER_VALUE="$SCHEMA_VERSION_AFTER" ROLLBACK_VALUE="$ROLLBACK_RESULT" \
    python3 - "$UPDATE_HISTORY" <<'PY' || true
import json, os, sys
from datetime import datetime, timezone
env = os.environ
entry = {
    "updateId": env["ID_VALUE"], "startedAt": env["STARTED_VALUE"],
    "finishedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
    "operator": env["OPERATOR_VALUE"], "result": env["RESULT_VALUE"],
    "failedStage": None if env["RESULT_VALUE"] in {"SUCCESS", "NO_CHANGE"} else env["STAGE_VALUE"],
    "release": env["RELEASE_VALUE"] or None, "previous": env["PREVIOUS_VALUE"] or None,
    "schemaBefore": env["BEFORE_VALUE"] or None, "schemaAfter": env["AFTER_VALUE"] or None,
    "backupDirectory": env["BACKUP_VALUE"] or None, "rollback": env["ROLLBACK_VALUE"],
}
with open(sys.argv[1], "a", encoding="utf-8") as stream:
    stream.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
PY
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  set +e
  if [[ -n "$SCHEMA_VERSION_BEFORE" && -z "$SCHEMA_VERSION_AFTER" && -n "${DATABASE_URL:-}" ]]; then
    SCHEMA_VERSION_AFTER="$(platform_postgresql_schema_version 2>/dev/null)"
  fi
  if [[ "$status" -ne 0 && "$API_STOPPED_FOR_MAINTENANCE" == "true" && "$ACTIVATED" != "true" ]]; then
    if [[ "$RESUME_MAINTENANCE" != "true" && "$SCHEMA_VERSION_BEFORE" =~ ^[0-9]+$ && "$SCHEMA_VERSION_AFTER" == "$SCHEMA_VERSION_BEFORE" ]]; then
      systemctl start "$APP_API_UNIT" >/dev/null 2>&1
    else
      # A migration may have committed before a later verify/grant failed.
      # Never restart the old release on an advanced or unknown schema.
      ROLLBACK_RESULT="not_safe"
    fi
  fi
  [[ "$STAGE" == "inicio" || "$STAGE" == "paquete" ]] || record_update
  unset DATABASE_URL MIGRATION_DATABASE_URL
  if [[ "$status" -ne 0 && "$STAGE" != "inicio" && "$STAGE" != "paquete" ]]; then
    echo
    echo "Actualización detenida en: $STAGE"
    if [[ "$ACTIVATED" != "true" ]]; then
      if [[ "$ROLLBACK_RESULT" == "not_safe" && "$API_STOPPED_FOR_MAINTENANCE" == "true" ]]; then
        echo "  Aplicación : ${PREVIOUS_RELEASE##*/} permanece detenido; esquema avanzado o desconocido."
      else
        echo "  Aplicación : sin cambios, sigue en servicio ${PREVIOUS_RELEASE##*/}."
      fi
    else
      case "$ROLLBACK_RESULT" in
        restored) echo "  Aplicación : se volvió a ${PREVIOUS_RELEASE##*/}, que responde sano." ;;
        not_safe) echo "  Aplicación : queda $RELEASE_ID. No se volvió atrás: la base ya se migró." ;;
        *) echo "  Aplicación : INDETERMINADA. Revisa: sudo $APP_LIB_DIR/status.sh" ;;
      esac
    fi
    if [[ "$SCHEMA_VERSION_BEFORE" =~ ^[0-9]+$ ]]; then
      echo "  PostgreSQL : esquema ${SCHEMA_VERSION_BEFORE} -> ${SCHEMA_VERSION_AFTER:-desconocido}."
    fi
    [[ -z "$BACKUP_DIR" ]] || echo "  Respaldo   : $BACKUP_DIR"
    if [[ "$SCHEMA_VERSION_AFTER" =~ ^[0-9]+$ && "$SCHEMA_VERSION_BEFORE" =~ ^[0-9]+$ \
          && "$SCHEMA_VERSION_AFTER" -gt "$SCHEMA_VERSION_BEFORE" ]]; then
      echo
      echo "PostgreSQL no se revierte solo, a propósito: deshacer migraciones puede"
      echo "borrar datos escritos después. Lo normal es corregir hacia delante con un"
      echo "paquete nuevo. Restaurar el respaldo (pierde lo escrito desde entonces):"
      echo "  sudo $APP_LIB_DIR/restore.sh --test $BACKUP_DIR/postgresql.dump"
    fi
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

while (($#)); do
  case "$1" in
    --maintenance-window) MAINTENANCE_WINDOW=true; shift ;;
    --resume-maintenance) MAINTENANCE_WINDOW=true; RESUME_MAINTENANCE=true; shift ;;
    --backup) FORCE_BACKUP=true; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; fail "Opción desconocida: $1" ;;
    *) [[ -z "$PACKAGE_ARG" ]] || fail "Indica un solo paquete."; PACKAGE_ARG="$1"; shift ;;
  esac
done
[[ $EUID -eq 0 || "$SELFTEST" == "true" ]] || fail "Ejecuta con sudo."

# ---------------------------------------------------------------------------
# El paquete. Siempre manda el código del paquete nuevo: si este script no es
# el suyo (se pasó un .tar.gz o se llamó al instalado en /usr/local/lib), se
# vuelve a lanzar el update.sh que trae el paquete.
# ---------------------------------------------------------------------------
STAGE="paquete"
OWN_PACKAGE="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
if [[ -z "$PACKAGE_ARG" ]]; then
  [[ -f "$OWN_PACKAGE/RELEASE.json" ]] \
    || fail "Indica el paquete: sudo $0 <app>-<versión>.tar.gz (o ejecuta ./update.sh dentro del paquete)."
  PACKAGE="$OWN_PACKAGE"
elif [[ -f "$PACKAGE_ARG" && "$PACKAGE_ARG" == *.tar.gz ]]; then
  install -d -o root -g root -m 0700 "$STATE_ROOT/tmp" 2>/dev/null || install -d -m 0700 "$STATE_ROOT/tmp"
  PACKAGE="$(app_package_extract "$(cd -- "$(dirname -- "$PACKAGE_ARG")" && pwd)/${PACKAGE_ARG##*/}" \
    "$STATE_ROOT/tmp/update-$DEPLOYMENT_ID")" || fail "No se pudo extraer $PACKAGE_ARG."
elif [[ -d "$PACKAGE_ARG" ]]; then
  PACKAGE="$(cd -- "$PACKAGE_ARG" && pwd)"
else
  fail "No existe el paquete $PACKAGE_ARG."
fi
app_package_verify "$PACKAGE" || fail "El paquete no es íntegro o su firma configurada no es válida."
if [[ "$(readlink -f "$PACKAGE/deployment/scripts/update.sh" 2>/dev/null)" != "$(readlink -f "$0")" ]]; then
  [[ -x "$PACKAGE/deployment/scripts/update.sh" ]] || fail "$PACKAGE no trae deployment/scripts/update.sh."
  args=("$PACKAGE")
  [[ "$MAINTENANCE_WINDOW" == "true" ]] && args+=(--maintenance-window)
  [[ "$RESUME_MAINTENANCE" == "true" ]] && args+=(--resume-maintenance)
  [[ "$FORCE_BACKUP" == "true" ]] && args+=(--backup)
  trap - EXIT INT TERM
  exec "$PACKAGE/deployment/scripts/update.sh" "${args[@]}"
fi
RELEASE_ID="$(app_package_field "$PACKAGE" releaseId)"
PACKAGE_SCHEMA="$(app_package_field "$PACKAGE" schemaVersion)"
PACKAGE_MAX_SCHEMA="$(app_package_field "$PACKAGE" maximumSchemaVersion)"

STAGE="bloqueo"
install -d -m 0755 "$(dirname "$UPDATE_LOCK")"
exec 9>"$UPDATE_LOCK"
flock -n 9 || fail "Ya hay otra actualización o rollback en curso."

# ---------------------------------------------------------------------------
# La instalación existente.
# ---------------------------------------------------------------------------
STAGE="instalacion"
if [[ "$SELFTEST" != "true" ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  [[ "${ID:-}" == debian && "${VERSION_ID%%.*}" =~ ^(12|13)$ ]] || fail "Solo Debian 12 o 13."
fi
for command_name in curl flock node psql pg_dump pg_restore python3 sha256sum systemctl tar nginx; do
  command -v "$command_name" >/dev/null || fail "Falta $command_name. ¿Está instalada la plataforma? Usa install.sh."
done
[[ -r "$APP_ENV" && -r "$MIGRATION_ENV" ]] \
  || fail "No hay una instalación de $APP_DISPLAY_NAME en este servidor. Para instalar: sudo ./install.sh"
[[ "$(app_layout_state)" != "empty" ]] \
  || fail "No hay aplicación activa en $APP_LAYOUT_ROOT. Para instalar: sudo ./install.sh"
[[ "$(stat -c '%a' "$MIGRATION_ENV")" == "600" ]] || fail "$MIGRATION_ENV debe tener permisos 600."
set -a
# shellcheck disable=SC1090
source "$APP_ENV"
# shellcheck disable=SC1090
source "$MIGRATION_ENV"
set +a
: "${DATABASE_URL:?DATABASE_URL es obligatoria}"
: "${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL es obligatoria}"
: "${PORT:=3000}"
: "${WEB_URL:?WEB_URL es obligatoria}"

# Node.js instalado contra lo que exige el paquete (engines del backend).
NODE_MAJOR_INSTALLED="$(node -p 'process.versions.node.split(".")[0]')"
node -e '
  const [min, max] = (require(process.argv[1]).engines?.node || "").match(/\d+/g)?.map(Number) ?? [];
  const major = Number(process.argv[2]);
  if ((min && major < min) || (max && major >= max)) process.exit(1);
' "$PACKAGE/backend/package.json" "$NODE_MAJOR_INSTALLED" \
  || fail "Node.js $NODE_MAJOR_INSTALLED no cumple lo que exige este paquete. Cambia NODE_MAJOR y ejecuta install.sh."

# Plataforma: si el paquete trae otra configuración de Ansible o plantillas,
# esta actualización funciona igual, pero conviene aplicarla con install.sh.
recorded_platform="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("platformHash",""))' \
  "$APP_LAYOUT_ROOT/shared/platform.json" 2>/dev/null || true)"
if [[ -n "$recorded_platform" && "$recorded_platform" != "$(app_platform_hash "$PACKAGE/deployment")" ]]; then
  echo "AVISO: este paquete trae cambios de plataforma (Ansible, Nginx, systemd)."
  echo "  La aplicación se actualiza igual. Para aplicarlos después:"
  echo "    sudo ./install.sh --answers $APP_ETC_DIR/install.answers"
fi

platform_postgresql_require_runtime
platform_postgresql_require_migrator
platform_nginx_require_valid
# El API usa ClamAV para cada documento: si está caído se descubre aquí, antes
# de tocar la base, y no después de migrarla.
platform_clamav_require_active "ClamAV no está activo: resuélvelo antes de actualizar."
SCHEMA_VERSION_BEFORE="$(platform_postgresql_schema_version)"
[[ "$SCHEMA_VERSION_BEFORE" =~ ^[0-9]+$ ]] || fail "No se pudo leer el esquema de PostgreSQL."
((SCHEMA_VERSION_BEFORE <= PACKAGE_MAX_SCHEMA)) \
  || fail "La base está en el esquema $SCHEMA_VERSION_BEFORE y este paquete solo llega al $PACKAGE_MAX_SCHEMA: es más antiguo que lo instalado."

# El anfitrión, antes de copiar o migrar nada: disco, servicios, Nginx y el
# ledger de migraciones. Sus avisos no detienen; sus bloqueos sí.
STAGE="preflight"
preflight_args=(--update)
if [[ "$RESUME_MAINTENANCE" == "true" ]]; then
  PREVIOUS_RELEASE="$(app_layout_current_release)"
  previous_schema="$(app_release_schema_version "$PREVIOUS_RELEASE/database")"
  [[ "$previous_schema" =~ ^[0-9]+$ ]] && (( SCHEMA_VERSION_BEFORE > previous_schema )) \
    || fail "La reanudación requiere que la base haya avanzado más allá del release activo."
  [[ "$(systemctl show "$APP_API_UNIT" -p ActiveState --value)" == inactive ]] \
    || fail "La reanudación requiere que $APP_API_UNIT esté detenido."
  API_STOPPED_FOR_MAINTENANCE=true
  preflight_args+=(--resume-maintenance)
fi
"$SCRIPT_DIR/preflight.sh" "${preflight_args[@]}" \
  || fail "El servidor no está listo. Resuelve los bloqueos y vuelve a intentarlo."

# Certificar la ruta del paquete antes de copiarlo o cambiar el layout. El
# migrador informa el baseline de origen, el esquema aplicado y el destino.
STAGE="compatibilidad_base"
pending=false
if "$SCRIPT_DIR/migrate.sh" --check-pending "$PACKAGE/database"; then
  pending=true
else
  check_status=$?
  case "$check_status" in
    3) ;;
    65) fail "El migrador rechazó la ruta o el historial de la base. Revisa el diagnóstico anterior." ;;
    *) fail "No se pudo consultar el estado de las migraciones. Revisa el diagnóstico anterior." ;;
  esac
fi

# Una instalación con el layout por componente se convierte aquí, una vez.
STAGE="layout"
app_layout_adopt_components
PREVIOUS_RELEASE="$(app_layout_current_release)"

if [[ "${PREVIOUS_RELEASE##*/}" == "$RELEASE_ID" ]]; then
  STAGE="verificacion"
  backend_require_healthy "La versión $RELEASE_ID está activa pero el API no responde."
  [[ "$SELFTEST" == "true" ]] || frontend_verify_served || fail "Nginx no sirve el frontend activo."
  app_scripts_sync "$PACKAGE/deployment/scripts"
  RESULT=NO_CHANGE
  echo "$APP_DISPLAY_NAME ya está en $RELEASE_ID. Nada que actualizar."
  exit 0
fi

echo "Actualizando $APP_DISPLAY_NAME: ${PREVIOUS_RELEASE##*/} -> $RELEASE_ID (esquema $SCHEMA_VERSION_BEFORE -> $PACKAGE_SCHEMA)."

STAGE="copia_release"
RELEASE_DIR="$("$SCRIPT_DIR/install-release.sh" "$PACKAGE" --origin update | tail -1)"
[[ -d "$RELEASE_DIR" ]] || fail "No se pudo instalar el release."
STAGE="configuracion"
backend_validate_env "$RELEASE_DIR/backend" \
  || fail "La configuración de $APP_ENV no carga con la versión nueva. No se cambió nada."
if [[ "$RESUME_MAINTENANCE" == "true" ]]; then
  STAGE="verificacion_reanudacion"
  "$SCRIPT_DIR/migrate.sh" --maintenance-window --verify-only "$RELEASE_DIR/database" \
    || fail "El esquema aplicado todavía no supera su verificación."
fi

# ---------------------------------------------------------------------------
# Base de datos: respaldo si el esquema va a cambiar, y migraciones.
# ---------------------------------------------------------------------------
if [[ "$pending" == "true" || "$FORCE_BACKUP" == "true" ]]; then
  STAGE="backup"
  platform_postgresql_require_backup_space
  database_backup
fi
STAGE="migraciones"
database_migrate "$RELEASE_DIR/database"
SCHEMA_VERSION_AFTER="$(platform_postgresql_schema_version)"

# ---------------------------------------------------------------------------
# Activación: un enlace y un reinicio.
# ---------------------------------------------------------------------------
STAGE="activacion"
"$SCRIPT_DIR/activate-release.sh" "$RELEASE_DIR"
ACTIVATED=true
STAGE="reinicio"
if backend_restart_and_wait && platform_nginx_reload \
   && { [[ "$SELFTEST" == "true" ]] || frontend_verify_served; }; then
  :
else
  echo "La versión nueva no quedó sana." >&2
  if [[ "$RESUME_MAINTENANCE" == "true" || "$SCHEMA_VERSION_AFTER" != "$SCHEMA_VERSION_BEFORE" ]]; then
    ROLLBACK_RESULT="not_safe"
    fail "El API no supera el health check con $RELEASE_ID y la base ya está en $SCHEMA_VERSION_AFTER.
  La versión anterior no conoce ese esquema: no se vuelve atrás automáticamente.
  Revisa: journalctl -u $APP_API_UNIT -n 100"
  fi
  [[ -n "$PREVIOUS_RELEASE" ]] || { ROLLBACK_RESULT="none"; fail "No hay versión anterior a la que volver."; }
  echo "Volviendo a ${PREVIOUS_RELEASE##*/}..." >&2
  app_layout_restore "$PREVIOUS_RELEASE"
  if backend_restart_and_wait && platform_nginx_reload; then
    ROLLBACK_RESULT="restored"
    fail "$RELEASE_ID no arrancó; ${PREVIOUS_RELEASE##*/} vuelve a estar en servicio. Revisa: journalctl -u $APP_API_UNIT -n 100"
  fi
  ROLLBACK_RESULT="failed"
  fail "$RELEASE_ID no arrancó y ${PREVIOUS_RELEASE##*/} tampoco. Revisa: journalctl -u $APP_API_UNIT -n 100"
fi

STAGE="cierre"
anunciar_permisos "$RELEASE_DIR" "$PREVIOUS_RELEASE" || true
app_scripts_sync "$PACKAGE/deployment/scripts"
app_layout_prune
[[ "$SELFTEST" == "true" ]] || platform_certificates_warn_expiry || true
RESULT=SUCCESS
echo
echo "$APP_DISPLAY_NAME actualizado a $RELEASE_ID."
echo "  Esquema PostgreSQL : $SCHEMA_VERSION_BEFORE -> $SCHEMA_VERSION_AFTER"
[[ -z "$BACKUP_DIR" ]] || echo "  Respaldo previo    : $BACKUP_DIR"
echo "  Volver atrás       : sudo $APP_LIB_DIR/rollback.sh"
