#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Despliegue de la aplicación por componentes y artifacts.
#
#   sudo deploy.sh frontend   [ARTIFACT.tar.gz]
#   sudo deploy.sh backend    [ARTIFACT.tar.gz]
#   sudo deploy.sh database   [ARTIFACT.tar.gz] [--maintenance-window]
#   sudo deploy.sh deployment  ARTIFACT.tar.gz
#   sudo deploy.sh all                              (desde el árbol de fuentes)
#
# Con ARTIFACT se despliega ese archivo tal cual, tras comprobar su .sha256 y
# su ARTIFACT.json: el servidor no necesita el código fuente, ni los demás
# componentes, ni compilar nada (salvo `npm ci --omit=dev` del backend).
# Sin ARTIFACT, deploy.sh genera el artifact desde el árbol de fuentes en que
# vive —con build-artifact.sh, como usuario de compilación— y lo despliega
# por el mismo camino. Un componente cuyo código no cambió no se recompila.
#
# Frontend y backend tienen releases independientes (frontend/releases,
# backend/releases) con su propio `current`, y rollback.sh vuelve atrás cada
# uno por separado. La base no es un release: se respalda, se migra y queda
# registrado con qué artifact (database/applied); PostgreSQL nunca se revierte
# solo. La plataforma (PostgreSQL 17, Nginx, systemd, certificados, ClamAV,
# paquetes del sistema) la instala y reconfigura install.sh; aquí solo se
# comprueba (platform/*.sh).
#
# La primera ejecución sobre una instalación con el layout anterior
# (/opt/<slug>/releases + current) lo adopta sin tocar la release activa.
# ---------------------------------------------------------------------------

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/version.sh
source "$SCRIPT_DIR/lib/version.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/artifact.sh
source "$SCRIPT_DIR/lib/artifact.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# shellcheck source=lib/compatibility.sh
source "$SCRIPT_DIR/lib/compatibility.sh"
for module in \
  platform/nginx.sh platform/postgresql.sh platform/clamav.sh platform/certificates.sh \
  components/frontend.sh components/backend.sh components/database.sh components/deployment.sh; do
  # shellcheck source=/dev/null
  source "$SCRIPT_DIR/$module"
done
umask 077

DEPLOYMENT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
PROJECT_ROOT="${APP_PROJECT_ROOT:-$(cd -- "$DEPLOYMENT_ROOT/.." && pwd)}"

APP_ROOT="$APP_LAYOUT_ROOT"
STATE_ROOT="${STATE_ROOT:-$APP_STATE_DIR}"
# La identidad que compila. Ver `lib/identity.sh`: no pertenece al grupo de la
# aplicación, y por eso no alcanza el entorno ni los documentos privados.
BUILD_USER="$APP_BUILD_USER"
BUILD_GROUP="$APP_BUILD_GROUP"
BUILD_ROOT="$APP_BUILD_DIR"
BACKUP_ROOT="${BACKUP_ROOT:-$APP_BACKUP_DIR}"
LOG_ROOT="${LOG_ROOT:-$APP_LOG_DIR}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
MIGRATION_ENV="${MIGRATION_ENV:-$APP_MIGRATION_ENV_FILE}"
APP_BACKUP_ENV_FILE="${APP_BACKUP_ENV_FILE:-$APP_ETC_DIR/backup.env}"
DEPLOY_HISTORY="$LOG_ROOT/deployments.jsonl"
DEPLOY_LOCK="${DEPLOY_LOCK:-/run/lock/$APP_SLUG-deploy.lock}"

TARGET=""
ARTIFACT=""
PLAN=false
REQUESTED_VERSION=""
MAINTENANCE_WINDOW=false
API_STOPPED_FOR_MAINTENANCE=false
SCHEMA_VERSION_BEFORE=""
SCHEMA_VERSION_AFTER_FAILURE=""
DATABASE_ADVANCED=false
DEPLOYMENT_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
OPERATOR="${SUDO_USER:-root}"
STAGE="inicio"
RESULT="FAILED"
COMPONENTS=""
BUILT_COMPONENTS=""
RELEASES_DEPLOYED=""
STAGING_ROOT=""
INCOMING_DIR=""
BACKUP_DIR=""
COMPONENT_RELEASE=""
COMPONENT_ARTIFACT=""
DATABASE_ARTIFACT_ID=""
BACKEND_ACTIVATED=false
FRONTEND_ACTIVATED=false
ROLLBACK_RESULT="not_required"

usage() {
  cat <<'EOF'
Uso:
  sudo deploy.sh frontend   [ARTIFACT.tar.gz]
  sudo deploy.sh backend    [ARTIFACT.tar.gz]
  sudo deploy.sh database   [ARTIFACT.tar.gz] [--maintenance-window]
  sudo deploy.sh deployment  ARTIFACT.tar.gz
  sudo deploy.sh all        [--maintenance-window]      (desde el árbol de fuentes)
  sudo deploy.sh --plan [componente] [ARTIFACT]         (qué se desplegaría; no cambia nada)

  frontend    Estáticos de Angular en un release nuevo; Nginx valida, recarga y
              se comprueba que sirve el index.html nuevo. No toca API ni base.
  backend     Instala dependencias (npm ci --omit=dev), valida configuración y
              esquema, activa, reinicia y exige health check; si falla, vuelve
              solo al backend anterior. No compila Angular ni migra.
  database    Respaldo, migraciones pendientes, privilegios y esquema final.
              Exige el baseline del artifact. No hay rollback de base.
  deployment  Scripts y plantillas: deployment/current y /usr/local/lib/<slug>.
  all         database, backend y frontend desde el árbol de fuentes, con los
              mismos módulos; compila solo lo que cambió.

Genera artifacts con: deployment/scripts/build-artifact.sh <componente>
Cada artifact exige su .sha256 al lado. Vuelve atrás con: rollback.sh frontend|backend
La plataforma se cambia con install.sh, no con este script.
EOF
}

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

deploys() { [[ " $COMPONENTS " == *" $1 "* ]]; }

record_deployment() {
  install -d -o root -g "$APP_USER" -m 0750 "$LOG_ROOT" 2>/dev/null || true
  touch "$DEPLOY_HISTORY" 2>/dev/null || return 0
  chmod 0640 "$DEPLOY_HISTORY" 2>/dev/null || true
  chown "root:$APP_USER" "$DEPLOY_HISTORY" 2>/dev/null || true
  DEPLOYMENT_ID_VALUE="$DEPLOYMENT_ID" STARTED_AT_VALUE="$STARTED_AT" \
  FINISHED_AT_VALUE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" OPERATOR_VALUE="$OPERATOR" \
  RESULT_VALUE="$RESULT" STAGE_VALUE="$STAGE" TARGET_VALUE="$TARGET" \
  BUILT_VALUE="$BUILT_COMPONENTS" RELEASES_VALUE="$RELEASES_DEPLOYED" \
  ARTIFACT_VALUE="${ARTIFACT##*/}" BACKUP_DIR_VALUE="$BACKUP_DIR" \
  ROLLBACK_RESULT_VALUE="$ROLLBACK_RESULT" \
    python3 - "$DEPLOY_HISTORY" <<'PY' || true
import json, os, sys
env = os.environ
releases = dict(item.split("=", 1) for item in env["RELEASES_VALUE"].split() if "=" in item)
entry = {
    "deploymentId": env["DEPLOYMENT_ID_VALUE"],
    "startedAt": env["STARTED_AT_VALUE"],
    "finishedAt": env["FINISHED_AT_VALUE"],
    "operator": env["OPERATOR_VALUE"],
    "result": env["RESULT_VALUE"],
    "failedStage": None if env["RESULT_VALUE"] in {"SUCCESS", "NO_CHANGE"} else env["STAGE_VALUE"],
    "target": env["TARGET_VALUE"],
    "artifact": env["ARTIFACT_VALUE"] or None,
    "builtComponents": env["BUILT_VALUE"].split(),
    # Qué release quedó de cada componente desplegado.
    "releases": releases,
    "release": releases.get("backend") or releases.get("frontend") or releases.get("database"),
    "backupDirectory": env["BACKUP_DIR_VALUE"] or None,
    "rollback": env["ROLLBACK_RESULT_VALUE"],
}
with open(sys.argv[1], "a", encoding="utf-8") as stream:
    stream.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
PY
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM

  if [[ "$status" -ne 0 && "$SCHEMA_VERSION_BEFORE" =~ ^[0-9]+$
     && -n "${DATABASE_URL:-}" ]]; then
    SCHEMA_VERSION_AFTER_FAILURE="$(psql "$DATABASE_URL" -X -Atqc \
      'SELECT coalesce(max(version),0) FROM schema_migrations' 2>/dev/null || true)"
    if [[ "$SCHEMA_VERSION_AFTER_FAILURE" =~ ^[0-9]+$
       && "$SCHEMA_VERSION_AFTER_FAILURE" -gt "$SCHEMA_VERSION_BEFORE" ]]; then
      DATABASE_ADVANCED=true
    fi
  fi

  if [[ "$status" -ne 0 && "$MAINTENANCE_WINDOW" == "true"
     && "$DATABASE_ADVANCED" == "true" && "$BACKEND_ACTIVATED" != "true" ]]; then
    systemctl stop "$APP_API_UNIT" >/dev/null 2>&1 || true
    ROLLBACK_RESULT="database_advanced_fix_forward_required"
    echo "ERROR: PostgreSQL avanzó durante la ventana de mantenimiento." >&2
    echo "El API queda detenido: el backend anterior puede ser incompatible." >&2
    echo "No restaures migraciones destructivas automáticamente. Corrige hacia" >&2
    echo "adelante y vuelve a ejecutar deploy.sh --maintenance-window." >&2
  elif [[ "$status" -ne 0 && "$API_STOPPED_FOR_MAINTENANCE" == "true" ]]; then
    systemctl start "$APP_API_UNIT" >/dev/null 2>&1 || true
  fi

  # Lo que quedó a medio instalar no es un release: fuera.
  if [[ -n "$INCOMING_DIR" && -d "$INCOMING_DIR" ]]; then
    case "$INCOMING_DIR" in
      "$APP_ROOT"/*/.incoming-*|"$APP_ROOT"/database/artifacts/.incoming-*) rm -rf -- "$INCOMING_DIR" ;;
    esac
  fi
  if [[ -n "$STAGING_ROOT" && -d "$STAGING_ROOT" ]]; then
    case "$STAGING_ROOT" in
      "$BUILD_ROOT"/tmp/deploy-*) rm -rf -- "$STAGING_ROOT" ;;
    esac
  fi

  # --plan no despliega nada: tampoco deja rastro en el historial.
  [[ "$PLAN" == "true" ]] || record_deployment
  unset DATABASE_URL MIGRATION_DATABASE_URL

  if [[ "$status" -ne 0 ]]; then
    # -----------------------------------------------------------------------
    # Qué quedó en qué estado. Frontend, backend y base avanzan por separado,
    # y un fallo puede dejarlos desacoplados. Una migración que falla en la
    # número 4 de 6 ya aplicó tres, y esas tres siguen ahí.
    # -----------------------------------------------------------------------
    echo
    echo "Despliegue detenido en etapa: $STAGE"
    echo
    echo "Estado en que quedó el servidor:"
    local component activated
    for component in backend frontend; do
      deploys "$component" || continue
      activated=false
      [[ "$component" == backend ]] && activated="$BACKEND_ACTIVATED"
      [[ "$component" == frontend ]] && activated="$FRONTEND_ACTIVATED"
      if [[ "$activated" == "true" ]]; then
        case "$ROLLBACK_RESULT" in
          "${component}_restored")
            echo "  $component : el anterior, recuperado y verificado. El nuevo no quedó activo." ;;
          *failed_manual_intervention)
            echo "  $component : INDETERMINADO. La recuperación automática falló."
            echo "               Compruébalo con: $SCRIPT_DIR/status.sh" ;;
          *)
            echo "  $component : el nuevo quedó activo." ;;
        esac
      else
        echo "  $component : el anterior, sin cambios. El release nuevo nunca se activó."
      fi
    done
    if deploys database; then
      case "$STAGE" in
        migraciones)
          echo "  PostgreSQL : versión antes ${SCHEMA_VERSION_BEFORE:-desconocida};"
          echo "               versión después ${SCHEMA_VERSION_AFTER_FAILURE:-desconocida}."
          echo "               Consulta el resumen root-only de migrate.sh."
          ;;
        *)
          if [[ "$DATABASE_ADVANCED" == "true" ]]; then
            echo "  PostgreSQL : las migraciones de este despliegue se aplicaron."
            echo "               Versión $SCHEMA_VERSION_BEFORE a $SCHEMA_VERSION_AFTER_FAILURE."
          elif [[ "$SCHEMA_VERSION_BEFORE" =~ ^[0-9]+$ \
               && "$SCHEMA_VERSION_AFTER_FAILURE" == "$SCHEMA_VERSION_BEFORE" ]]; then
            echo "  PostgreSQL : versión verificada sin cambio ($SCHEMA_VERSION_BEFORE)."
          else
            echo "  PostgreSQL : estado no demostrado; consulta migrate.sh --diagnose."
          fi
          ;;
      esac
      [[ -n "$BACKUP_DIR" ]] && echo "  Respaldo   : $BACKUP_DIR"
      echo
      echo "PostgreSQL no se revierte solo, y a propósito: deshacer migraciones"
      echo "automáticamente puede destruir datos escritos después de aplicarlas."
      echo "Antes de restaurar nada:"
      echo "  1. Mira hasta dónde llegó el esquema:"
      echo "     sudo -u postgres psql -d $APP_DB_NAME -Atqc \\"
      echo "       'SELECT max(version) FROM schema_migrations'"
      echo "  2. Lee el error de arriba: dice qué migración falló y por qué."
      echo "  3. Comprueba que el respaldo existe y se puede restaurar:"
      echo "     $SCRIPT_DIR/restore.sh --test <archivo.dump>"
      echo "  4. Solo entonces decide entre corregir hacia delante (lo normal)"
      echo "     o restaurar el respaldo (pierde lo escrito desde que se hizo)."
    fi
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

while (($#)); do
  case "$1" in
    frontend|backend|database|deployment|all)
      [[ -z "$TARGET" ]] || fail "Indica un solo componente: frontend, backend, database, deployment o all."
      TARGET="$1"; shift ;;
    --version)
      [[ $# -ge 2 ]] || fail "Falta valor para --version."
      REQUESTED_VERSION="$2"; shift 2 ;;
    --maintenance-window) MAINTENANCE_WINDOW=true; shift ;;
    --plan) PLAN=true; shift ;;
    platform)
      # La plataforma no se despliega por aquí: la aplica install.sh, que es
      # idempotente y reutiliza las respuestas guardadas.
      RESULT=NO_CHANGE
      echo "La plataforma (PostgreSQL, Nginx, systemd, certificados, ClamAV, SO) no se" >&2
      echo "despliega con deploy.sh. Para aplicar cambios de plataforma:" >&2
      echo "  sudo ./deployment/scripts/install.sh --answers $APP_ETC_DIR/install.answers" >&2
      echo "Para ver si hay cambios pendientes: sudo $SCRIPT_DIR/deploy.sh --plan" >&2
      exit 64 ;;
    -h|--help) usage; RESULT=NO_CHANGE; exit 0 ;;
    -*) usage >&2; fail "Opción desconocida: $1" ;;
    *)
      [[ -n "$TARGET" && -z "$ARTIFACT" ]] || { usage >&2; fail "Argumento inesperado: $1"; }
      ARTIFACT="$1"; shift ;;
  esac
done
# Sin componente, como siempre: todo.
TARGET="${TARGET:-all}"
case "$TARGET" in
  all) COMPONENTS="database backend frontend" ;;
  *) COMPONENTS="$TARGET" ;;
esac
[[ "$TARGET" != all || -z "$ARTIFACT" ]] \
  || fail "all se despliega desde el árbol de fuentes; con artifacts, uno por componente."
[[ "$TARGET" != deployment || -n "$ARTIFACT" ]] \
  || fail "deployment se despliega desde su artifact: build-artifact.sh deployment."
if [[ "$MAINTENANCE_WINDOW" == "true" ]] && ! deploys database; then
  fail "--maintenance-window solo tiene sentido con database o all."
fi
[[ -z "$REQUESTED_VERSION" || ( -z "$ARTIFACT" && "$TARGET" != all ) ]] \
  || fail "--version etiqueta un release compilado aquí; un artifact ya trae su identificador."
[[ -z "$REQUESTED_VERSION" ]] || [[ "$REQUESTED_VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] \
  || fail "Versión inválida. Usa letras, números, punto, guion o guion bajo."
if [[ -n "$ARTIFACT" ]]; then
  [[ -f "$ARTIFACT" ]] || fail "No existe el artifact $ARTIFACT."
  ARTIFACT="$(cd -- "$(dirname -- "$ARTIFACT")" && pwd)/$(basename -- "$ARTIFACT")"
fi

# APP_DEPLOY_SELFTEST=1 solo salta root y Debian, para ejercitar el
# orquestador en pruebas con comandos simulados. Nunca en un servidor.
DEPLOY_SELFTEST=false
[[ "${APP_DEPLOY_SELFTEST:-}" == "1" ]] && DEPLOY_SELFTEST=true
[[ $EUID -eq 0 || "$DEPLOY_SELFTEST" == "true" ]] || fail "Ejecuta este script con sudo."

if [[ "$PLAN" == "true" ]]; then
  STAGE="plan"
  # shellcheck source=lib/plan.sh
  source "$SCRIPT_DIR/lib/plan.sh"
  app_deploy_plan
  RESULT=NO_CHANGE
  exit 0
fi

STAGE="bloqueo"
install -d -o root -g root -m 0755 "$(dirname "$DEPLOY_LOCK")"
exec 9>"$DEPLOY_LOCK"
flock -n 9 || fail "Ya existe otro despliegue o rollback en ejecución."

STAGE="validaciones_previas"
if [[ "$DEPLOY_SELFTEST" != "true" ]]; then
  [[ -r /etc/os-release ]] || fail "No se encontró /etc/os-release."
  # shellcheck disable=SC1091
  source /etc/os-release
  [[ "${ID:-}" == "debian" ]] || fail "Solo Debian está soportado."
  case "${VERSION_ID%%.*}" in
    12|13) ;;
    *) fail "Debian ${VERSION_ID:-desconocido} no soportado." ;;
  esac
fi

# Lo que hace falta para lo que se va a desplegar, y nada más.
required_commands=(
  curl df du flock id node python3 readlink rsync sha256sum sudo systemctl tar
)
deploys frontend && required_commands+=(nginx)
deploys backend && required_commands+=(npm psql)
deploys database && required_commands+=(pg_dump pg_restore psql)
[[ -z "$ARTIFACT" ]] && required_commands+=(npm)
for command_name in "${required_commands[@]}"; do
  command -v "$command_name" >/dev/null || fail "Falta dependencia: $command_name."
done
id "$APP_USER" >/dev/null 2>&1 || fail "No existe el usuario de servicio $APP_USER."
[[ -d "$STATE_ROOT/tmp" && -d "$BACKUP_ROOT" ]] \
  || fail "La estructura persistente de $APP_DISPLAY_NAME está incompleta."

# ---------------------------------------------------------------------------
# Layout. Una instalación con el layout anterior se adopta aquí, antes de
# tocar nada más: se copian la release activa (y la anterior) a backend/ y
# frontend/, y `current` pasa a ser el directorio de compatibilidad por el que
# systemd y Nginx siguen llegando a lo mismo.
# ---------------------------------------------------------------------------
STAGE="layout"
case "$(app_layout_state)" in
  component) app_layout_ensure_dirs ;;
  legacy) app_layout_adopt_legacy ;;
  *) fail "No existe instalación estable. Usa install.sh primero." ;;
esac
for component in backend frontend; do
  app_layout_release_ready "$component" "$(app_layout_current "$component")" \
    || fail "El $component activo está incompleto."
done

[[ -r "$APP_ENV" && -r "$MIGRATION_ENV" ]] || fail "Faltan archivos de entorno."
app_permission="$(stat -c '%a' "$APP_ENV")"
migration_permission="$(stat -c '%a' "$MIGRATION_ENV")"
[[ "$app_permission" == "640" || "$app_permission" == "600" ]] \
  || fail "$APP_ENV tiene permisos inseguros: $app_permission."
[[ "$migration_permission" == "600" ]] \
  || fail "$MIGRATION_ENV debe tener permisos 600."

set -a
# Archivos root-owned creados por Ansible. Nunca forman parte de un artifact.
# shellcheck disable=SC1090
source "$APP_ENV"
# shellcheck disable=SC1090
source "$MIGRATION_ENV"
set +a

# ---------------------------------------------------------------------------
# Comprobación del anfitrión. `preflight.sh` consulta el ledger de PostgreSQL,
# así que corre cuando se despliega la base; frontend y backend comprueban
# abajo solo lo suyo. Sus avisos no detienen el despliegue; sus bloqueos sí.
# ---------------------------------------------------------------------------
if deploys database; then
  STAGE="preflight"
  "$SCRIPT_DIR/preflight.sh" \
    || fail "El anfitrión no está listo. Resuelve los bloqueos y vuelve a intentarlo."
fi

STAGE="validaciones_previas"
: "${DATABASE_URL:?DATABASE_URL es obligatoria}"
: "${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL es obligatoria}"
: "${PORT:=3000}"
: "${WEB_URL:?WEB_URL es obligatoria}"
: "${FRONTEND_API_BASE_URL:=$WEB_URL}"
: "${NODE_ENV:?NODE_ENV es obligatorio}"
: "${HOST:?HOST es obligatorio}"
: "${MALWARE_SCANNER:?MALWARE_SCANNER es obligatorio}"
: "${FILE_STORAGE_ROOT:?FILE_STORAGE_ROOT es obligatorio}"
[[ "$NODE_ENV" == "production" ]] || fail "NODE_ENV debe ser production."
[[ "$HOST" == "127.0.0.1" ]] || fail "HOST debe ser 127.0.0.1."
[[ "$FRONTEND_API_BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ ]] \
  || fail "FRONTEND_API_BASE_URL debe ser un origen HTTPS sin ruta."
[[ "$MALWARE_SCANNER" == "clamdscan" ]] || fail "Producción requiere ClamAV."

if deploys backend; then
  case "$FILE_STORAGE_ROOT" in
    "$STATE_ROOT"/*) ;;
    *) fail "FILE_STORAGE_ROOT debe estar dentro de $STATE_ROOT para respetar systemd." ;;
  esac
  install -d -o "$APP_USER" -g "$APP_USER" -m 0700 "$FILE_STORAGE_ROOT"
  sudo -u "$APP_USER" test -r "$FILE_STORAGE_ROOT" \
    && sudo -u "$APP_USER" test -w "$FILE_STORAGE_ROOT" \
    || fail "El usuario $APP_USER no puede leer y escribir FILE_STORAGE_ROOT."
fi

# Node.js instala dependencias del backend y compila en modo fuente.
if deploys backend || [[ -z "$ARTIFACT" ]]; then
  expected_node_major="$(cat "$APP_ETC_DIR/node-major" 2>/dev/null || printf '24')"
  actual_node_major="$(node -p 'process.versions.node.split(".")[0]')"
  [[ "$expected_node_major" =~ ^[0-9]+$ && "$expected_node_major" -ge 24 ]] \
    || fail "Configuración de Node.js inválida."
  [[ "$actual_node_major" == "$expected_node_major" ]] \
    || fail "Node.js esperado $expected_node_major; encontrado $actual_node_major."
fi

if deploys frontend; then
  platform_nginx_require_valid
  platform_nginx_require_active
fi
if deploys backend || deploys database; then
  systemctl is-active --quiet ${APP_SLUG}-api || fail "La versión estable no está activa."
  platform_postgresql_require_runtime
  backend_require_healthy
fi
if deploys backend; then
  platform_clamav_require_active
  platform_clamav_require_scanner_health
fi
if deploys database; then
  platform_nginx_require_valid
  platform_nginx_require_active
  # El API en marcha usa ClamAV; si está caído, la verificación final fallaría
  # con la base ya migrada. Se descubre antes de migrar.
  platform_clamav_require_active
  platform_clamav_require_scanner_health
  platform_postgresql_require_migrator
  platform_postgresql_require_backup_space
fi
[[ "$TARGET" == "all" ]] && platform_certificates_warn_expiry

# ---------------------------------------------------------------------------
# Artifact de un componente generado desde el árbol de fuentes. Deja la ruta en
# COMPONENT_ARTIFACT, o vacía si el código es el mismo que el del componente
# activo: no hay nada que compilar ni que desplegar.
# ---------------------------------------------------------------------------
current_source_hash() {
  local component="$1" current
  if [[ "$component" == database ]]; then
    current="$(readlink -f "$(app_layout_database_applied)" 2>/dev/null || true)"
    if [[ -n "$current" && -f "$current.source-hash" ]]; then
      cat "$current.source-hash"
    else
      printf -- '-'
    fi
    return 0
  fi
  current="$(app_layout_current "$component")"
  [[ -n "$current" ]] || { printf -- '-'; return 0; }
  python3 -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get("sourceHash") or "-")
except Exception: print("-")' "$(app_layout_metadata_path "$component" "$current")"
}

source_artifact() {
  local component="$1" source_hash
  COMPONENT_ARTIFACT=""
  "${component}_require_source"
  [[ "$component" != database ]] || database_require_baseline
  source_hash="$("${component}_source_hash")"
  if [[ "$source_hash" == "$(current_source_hash "$component")" ]]; then
    echo "Sin cambios en $component respecto al activo."
    return 0
  fi
  STAGE="dependencias_build_pruebas"
  # El staging vive en el área del usuario de compilación, no en la de la
  # aplicación: lo que se compila y lo que se ejecuta no comparten directorio
  # ni identidad. Solo se copia lo que el componente necesita.
  STAGING_ROOT="$BUILD_ROOT/tmp/deploy-$DEPLOYMENT_ID"
  rm -rf -- "$STAGING_ROOT"
  install -d -o "$BUILD_USER" -g "$BUILD_GROUP" -m 0750 "$STAGING_ROOT" "$BUILD_ROOT/artifacts"
  "${component}_stage"
  chown -R "$BUILD_USER:$BUILD_GROUP" "$STAGING_ROOT"
  # El staging no es un repositorio: el commit se lee aquí, del árbol de
  # fuentes, y viaja al manifest. Nunca se inventa: sin Git queda vacío.
  local git_commit="" git_dirty=""
  if command -v git >/dev/null 2>&1 \
     && git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git_commit="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || true)"
    if [[ -n "$(git -C "$PROJECT_ROOT" status --porcelain -- "$component" 2>/dev/null)" ]]; then
      git_dirty=true
    else
      git_dirty=false
    fi
  else
    git_commit="$(app_source_package_commit "$PROJECT_ROOT")"
    [[ -z "$git_commit" ]] || git_dirty=false
  fi
  COMPONENT_ARTIFACT="$(
    sudo -u "$BUILD_USER" env \
      HOME="$BUILD_ROOT" TMPDIR="$BUILD_ROOT/tmp" \
      npm_config_cache="$BUILD_ROOT/npm-cache" CI=true \
      APP_GIT_COMMIT="$git_commit" APP_GIT_DIRTY="$git_dirty" \
      "$SCRIPT_DIR/build-artifact.sh" "$component" \
        --source "$STAGING_ROOT" --output "$BUILD_ROOT/artifacts" | tail -1
  )"
  rm -rf -- "$STAGING_ROOT"
  STAGING_ROOT=""
  [[ -f "$COMPONENT_ARTIFACT" ]] || fail "build-artifact.sh no produjo el artifact de $component."
  BUILT_COMPONENTS+=" $component"
}

# Respaldo, migración, privilegios y esquema con un directorio de base.
database_apply() {
  local directory="$1"
  STAGE="backup"
  database_backup
  STAGE="migraciones"
  database_migrate "$directory"
  # La ventana de mantenimiento detuvo el API; vuelve a arrancar aquí salvo
  # que a continuación se despliegue un backend nuevo, que lo arranca él.
  if [[ "$API_STOPPED_FOR_MAINTENANCE" == "true" ]] && ! deploys backend; then
    STAGE="reinicio_backend"
    backend_restart_and_wait || fail "El API no volvió a arrancar tras la ventana de mantenimiento."
  fi
}

# ---------------------------------------------------------------------------
# Un componente, de artifact a activo. Todo lo que puede fallar ocurre antes
# de mover current; lo que se comprueba después (health check, que Nginx sirva
# el index) vuelve solo al anterior si falla.
# ---------------------------------------------------------------------------
deploy_component() {
  local component="$1" artifact="$2" fields release_id minimum_schema maximum_schema before
  STAGE="verificacion_artifact_$component"
  fields="$(app_artifact_verify "$artifact" "$component")" \
    || fail "El artifact ${artifact##*/} no es válido."
  IFS='|' read -r _ release_id _ _ minimum_schema maximum_schema _ _ <<< "$fields"
  if [[ -n "$REQUESTED_VERSION" ]]; then
    # `--version` etiqueta el release; no reescribe la versión del código, que
    # queda en packageVersion. Se avisa si no coinciden, y se continúa.
    app_warn_release_label "$REQUESTED_VERSION" "${release_id%%-*}"
    release_id="$REQUESTED_VERSION"
  fi
  echo "Artifact $component: ${artifact##*/} (SHA-256 verificado)."

  case "$component" in
    frontend)
      if [[ "$(app_layout_current frontend)" == "$(app_layout_releases frontend)/$release_id" ]]; then
        echo "El frontend $release_id ya está activo."
        frontend_verify_served || fail "El frontend activo no se sirve correctamente."
        return 0
      fi
      STAGE="instalacion_frontend"
      frontend_install_release "$artifact" "$release_id"
      STAGE="activacion_frontend"
      frontend_activate "$COMPONENT_RELEASE"
      RELEASES_DEPLOYED+=" frontend=$release_id"
      app_layout_prune frontend
      ;;
    backend)
      if [[ "$(app_layout_current backend)" == "$(app_layout_releases backend)/$release_id" ]]; then
        echo "El backend $release_id ya está activo."
        backend_require_healthy "El backend activo no supera el health check."
        return 0
      fi
      STAGE="compatibilidad_esquema"
      backend_require_schema_compatible "$minimum_schema" "$maximum_schema"
      STAGE="instalacion_backend"
      backend_install_release "$artifact" "$release_id"
      STAGE="validacion_entorno_release"
      backend_require_complete "$COMPONENT_RELEASE"
      backend_validate_env "$COMPONENT_RELEASE"
      platform_clamav_require_active "ClamAV dejó de estar disponible antes de activar."
      STAGE="activacion_backend"
      before="$(app_layout_current backend)"
      backend_activate "$COMPONENT_RELEASE"
      RELEASES_DEPLOYED+=" backend=$release_id"
      app_layout_prune backend
      STAGE="aviso_permisos"
      anunciar_permisos "$COMPONENT_RELEASE" "$before"
      ;;
    database)
      DATABASE_ARTIFACT_ID="$release_id"
      STAGE="instalacion_database"
      database_install_artifact "$artifact" "$release_id"
      database_apply "$COMPONENT_RELEASE"
      RELEASES_DEPLOYED+=" database=$release_id"
      # La huella de la fuente queda junto al artifact aplicado para reconocer
      # después que el árbol no cambió.
      app_artifact_metadata "$artifact" \
        | python3 -c 'import json,sys;print(json.load(sys.stdin)["sourceHash"])' \
        > "$COMPONENT_RELEASE.source-hash"
      app_layout_prune database
      ;;
    deployment)
      STAGE="instalacion_deployment"
      deployment_install_release "$artifact" "$release_id"
      STAGE="activacion_deployment"
      deployment_activate "$COMPONENT_RELEASE"
      RELEASES_DEPLOYED+=" deployment=$release_id"
      app_layout_prune deployment
      ;;
  esac
}

if [[ -n "$ARTIFACT" ]]; then
  deploy_component "$TARGET" "$ARTIFACT"
else
  # Primero se compila todo lo que cambió: un fallo de compilación o de
  # pruebas se descubre antes de respaldar o migrar nada.
  declare -A SOURCE_ARTIFACTS=()
  for component in $COMPONENTS; do
    source_artifact "$component"
    SOURCE_ARTIFACTS[$component]="$COMPONENT_ARTIFACT"
  done
  changed=false
  for component in $COMPONENTS; do
    [[ -n "${SOURCE_ARTIFACTS[$component]}" ]] && changed=true
  done
  if [[ "$changed" == "true" ]]; then
    for component in $COMPONENTS; do
      if [[ -n "${SOURCE_ARTIFACTS[$component]}" ]]; then
        deploy_component "$component" "${SOURCE_ARTIFACTS[$component]}"
      elif [[ "$component" == database && "$TARGET" == all ]]; then
        # `all` respalda y pasa siempre por migrate.sh (reconcilia privilegios)
        # cuando despliega algo, aunque el esquema no cambie: con el artifact de
        # base ya aplicado.
        applied="$(readlink -f "$(app_layout_database_applied)" 2>/dev/null || true)"
        [[ -n "$applied" && -f "$applied/algocredito_baseline.json" ]] \
          || fail "No hay artifact de base aplicado con el que reconciliar."
        database_apply "$applied"
      fi
    done
  fi
fi

STAGE="verificacion_final"
if [[ -z "$RELEASES_DEPLOYED" ]]; then
  case "$TARGET" in
    frontend) frontend_verify_served || fail "El frontend activo no se sirve correctamente." ;;
    all) "$SCRIPT_DIR/verify.sh" all ;;
    deployment) : ;;
    *) "$SCRIPT_DIR/verify.sh" "$TARGET" ;;
  esac
  RESULT=NO_CHANGE
  echo "Sin cambios en $TARGET; verificado."
  exit 0
fi
# Verificación final del alcance desplegado: verify.sh comprueba lo mismo que
# la instalación, limitado a los componentes que cambiaron.
case "$TARGET" in
  all) "$SCRIPT_DIR/verify.sh" all ;;
  deployment) : ;;
  *) "$SCRIPT_DIR/verify.sh" "$TARGET" ;;
esac

STAGE="completado"
RESULT=SUCCESS
echo
echo "Despliegue correcto ($TARGET):${RELEASES_DEPLOYED}"
[[ -z "$BUILT_COMPONENTS" ]] || echo "Compilado aquí:$BUILT_COMPONENTS"
[[ -n "$BACKUP_DIR" ]] && echo "Backup: $BACKUP_DIR"
echo "Estado: sudo $SCRIPT_DIR/status.sh"
