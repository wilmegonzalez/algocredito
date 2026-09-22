#!/usr/bin/env bash
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
# shellcheck source=lib/version.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/version.sh"
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYMENT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
PROJECT_ROOT="$(cd -- "$DEPLOYMENT_ROOT/.." && pwd)"

APP_ROOT="${APP_ROOT:-$APP_OPT_DIR}"
RELEASE_ROOT="$APP_ROOT/releases"
CURRENT_LINK="$APP_ROOT/current"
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

REQUESTED_VERSION=""
MAINTENANCE_WINDOW=false
API_STOPPED_FOR_MAINTENANCE=false
SCHEMA_VERSION_BEFORE=""
SCHEMA_VERSION_AFTER_FAILURE=""
DATABASE_ADVANCED=false
DEPLOYMENT_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
FINISHED_AT=""
OPERATOR="${SUDO_USER:-root}"
STAGE="inicio"
RESULT="FAILED"
RELEASE_ID=""
RELEASE_DIR=""
PREVIOUS_RELEASE=""
STAGING_ROOT=""
BACKUP_DIR=""
ACTIVATED=false
ROLLBACK_RESULT="not_required"
FRONTEND_SOURCE_HASH=""
DATABASE_SOURCE_HASH=""
REUSE_FRONTEND=false
REUSE_DATABASE=false

usage() {
  cat <<'EOF'
Uso:
  sudo ./deployment/scripts/deploy.sh [--version VERSION] [--maintenance-window]

Construye un release nuevo, respalda PostgreSQL y configuración, aplica solo
migraciones pendientes y activa el release mediante un symlink atómico.
`--maintenance-window` detiene el API después del backup y permite migraciones
destructivas; nunca se usa para un rolling deployment.
EOF
}

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

record_deployment() {
  FINISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  install -d -o root -g "$APP_USER" -m 0750 "$LOG_ROOT" 2>/dev/null || true
  touch "$DEPLOY_HISTORY" 2>/dev/null || return 0
  chmod 0640 "$DEPLOY_HISTORY" 2>/dev/null || true
  chown "root:$APP_USER" "$DEPLOY_HISTORY" 2>/dev/null || true

  DEPLOYMENT_ID_VALUE="$DEPLOYMENT_ID" \
  STARTED_AT_VALUE="$STARTED_AT" \
  FINISHED_AT_VALUE="$FINISHED_AT" \
  OPERATOR_VALUE="$OPERATOR" \
  RESULT_VALUE="$RESULT" \
  STAGE_VALUE="$STAGE" \
  RELEASE_ID_VALUE="$RELEASE_ID" \
PACKAGE_VERSION_VALUE="$package_version" \
SCHEMA_VERSION_VALUE="$(
  ls "$RELEASE_DIR/database"/algocredito_upgrade_*.sql 2>/dev/null \
    | sed -nE 's/.*algocredito_upgrade_0*([0-9]+)_.*/\1/p' \
    | sort -n | tail -1
)" \
NODE_MAJOR_VALUE="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)" \
PERMISSIONS_HASH_VALUE="$(
  [[ -r "$RELEASE_DIR/.permissions.json" ]] \
    && sha256sum "$RELEASE_DIR/.permissions.json" | cut -c1-16 || true
)" \
PERMISSIONS_COUNT_VALUE="$(
  [[ -r "$RELEASE_DIR/.permissions.json" ]] \
    && node -p "require(process.argv[1]).count" "$RELEASE_DIR/.permissions.json" 2>/dev/null || true
)" \
FRONTEND_VERSION_VALUE="$frontend_version" \
  PREVIOUS_RELEASE_VALUE="${PREVIOUS_RELEASE##*/}" \
  BACKUP_DIR_VALUE="$BACKUP_DIR" \
  ROLLBACK_RESULT_VALUE="$ROLLBACK_RESULT" \
    python3 - "$DEPLOY_HISTORY" <<'PY' || true
import json
import os
import sys

entry = {
    "deploymentId": os.environ["DEPLOYMENT_ID_VALUE"],
    "startedAt": os.environ["STARTED_AT_VALUE"],
    "finishedAt": os.environ["FINISHED_AT_VALUE"],
    "operator": os.environ["OPERATOR_VALUE"],
    "result": os.environ["RESULT_VALUE"],
    "failedStage": None if os.environ["RESULT_VALUE"] in {"SUCCESS", "NO_CHANGE"} else os.environ["STAGE_VALUE"],
    "release": os.environ["RELEASE_ID_VALUE"] or None,
    "previousRelease": os.environ["PREVIOUS_RELEASE_VALUE"] or None,
    "backupDirectory": os.environ["BACKUP_DIR_VALUE"] or None,
    "rollback": os.environ["ROLLBACK_RESULT_VALUE"],
}
with open(sys.argv[1], "a", encoding="utf-8") as stream:
    stream.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
PY
}

# ---------------------------------------------------------------------------
# Endurecimiento de permisos, sin tocar node_modules.
#
# Antes esto era `find "$RELEASE_DIR/backend" -type f -exec chmod 0640`, y
# dentro de backend vive el node_modules que acaba de instalar `npm ci`.
# Ese chmod le quitaba el bit de ejecución a todos los binarios y scripts que
# npm había dejado ejecutables a propósito. Una dependencia que se invoque
# como programa deja de funcionar, y el fallo aparece en ejecución, no aquí.
#
# npm ya crea sus archivos con modos correctos. Lo que hay que endurecer es lo
# que pone la aplicación, que es esto y nada más. El aislamiento de node_modules
# lo da el directorio que lo contiene: 0750 de root:<grupo-app>, así que nadie
# de fuera entra aunque los archivos de dentro sean 0644.
# ---------------------------------------------------------------------------
endurecer_release() {
  local raiz="$1"
  chmod 0750 "$raiz/backend" "$raiz/database"

  # Directorios y archivos controlados por la aplicación: dist/, database/ y la
  # metadata del release. `-prune` sobre node_modules es lo que impide entrar.
  find "$raiz/backend" -name node_modules -prune -o -type d -exec chmod 0750 {} +
  find "$raiz/backend" -name node_modules -prune -o -type f -exec chmod 0640 {} +
  find "$raiz/database" -type d -exec chmod 0750 {} +
  find "$raiz/database" -type f -exec chmod 0640 {} +

  # ------------------------------------------------------------------------
  # node_modules: legible para el grupo, sin tocar los bits de ejecución.
  #
  # Aquí hubo dos errores encadenados, y el segundo lo causó arreglar el
  # primero.
  #
  # Antes esto era un `chmod 0750` recursivo sobre todo el backend. Eso le
  # quitaba el bit de ejecución a los binarios que npm deja ejecutables a
  # propósito, así que lo excluí. Lo que no vi es que ese mismo chmod era lo
  # único que hacía `node_modules` legible para el grupo: npm crea los
  # directorios de cada paquete en 0700, y el usuario de la aplicación no está
  # en el grupo de quien compila. El API arrancaba y moría con
  # «Cannot find module .../dotenv/config» —que es lo que Node dice cuando no
  # puede leer, no solo cuando no existe— y systemd lo reintentaba en bucle.
  #
  # `g+rX` con X mayúscula es exactamente lo que hace falta: añade lectura al
  # grupo, y ejecución **solo donde ya la había o es un directorio**. Ni quita
  # los bits que npm puso, ni se los da a un archivo que no debe tenerlos.
  # `o-rwx` deja fuera a todos los demás.
  # ------------------------------------------------------------------------
  if [[ -d "$raiz/backend/node_modules" ]]; then
    chmod 0750 "$raiz/backend/node_modules"
    chmod -R g+rX,o-rwx "$raiz/backend/node_modules"
  fi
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

  if [[ "$status" -ne 0 && "$ACTIVATED" == "true" && -n "$PREVIOUS_RELEASE"
     && ( "$MAINTENANCE_WINDOW" != "true" || "$DATABASE_ADVANCED" != "true" ) ]]; then
    echo
    echo "Fallo posterior a la activación. Restaurando release anterior..."
    set +e
    APP_DEPLOY_LOCK_HELD=1 \
      "$SCRIPT_DIR/rollback.sh" --target "$PREVIOUS_RELEASE"
    rollback_status=$?
    set -e
    if [[ "$rollback_status" -eq 0 ]]; then
      ROLLBACK_RESULT="application_restored"
      echo "Aplicación anterior restaurada."
    else
      ROLLBACK_RESULT="failed_manual_intervention"
      echo "ERROR: rollback automático falló. Intervención manual requerida." >&2
    fi
  fi

  if [[ "$status" -ne 0 && "$MAINTENANCE_WINDOW" == "true"
     && "$DATABASE_ADVANCED" == "true" ]]; then
    systemctl stop "$APP_API_UNIT" >/dev/null 2>&1 || true
    ROLLBACK_RESULT="database_advanced_fix_forward_required"
    echo "ERROR: PostgreSQL avanzó durante la ventana de mantenimiento." >&2
    echo "El API queda detenido: el release anterior puede ser incompatible." >&2
    echo "No restaures migraciones destructivas automáticamente. Corrige hacia" >&2
    echo "adelante y vuelve a ejecutar deploy.sh --maintenance-window." >&2
  fi

  if [[ "$status" -ne 0 && "$API_STOPPED_FOR_MAINTENANCE" == "true" \
     && "$ACTIVATED" != "true" && "$DATABASE_ADVANCED" != "true" ]]; then
    systemctl start "$APP_API_UNIT" >/dev/null 2>&1 || true
  fi

  if [[ -n "$STAGING_ROOT" && -d "$STAGING_ROOT" ]]; then
    case "$STAGING_ROOT" in
      "$BUILD_ROOT"/tmp/deploy-*) rm -rf -- "$STAGING_ROOT" ;;
    esac
  fi

  if [[ "$status" -ne 0 && -n "$RELEASE_DIR" && -d "$RELEASE_DIR" && "$ACTIVATED" != "true" ]]; then
    case "$RELEASE_DIR" in
      "$RELEASE_ROOT"/*) rm -rf -- "$RELEASE_DIR" ;;
    esac
  fi

  record_deployment
  unset DATABASE_URL MIGRATION_DATABASE_URL

  if [[ "$status" -ne 0 ]]; then
    # -----------------------------------------------------------------------
    # Qué quedó en qué estado. Los tres no van juntos.
    #
    # El release, la aplicación en marcha y la base de datos avanzan por
    # separado, y un fallo puede dejarlos desacoplados. El mensaje anterior
    # decía «La base no se revierte automáticamente» y poco más, que es cierto
    # pero no responde a lo único que importa a las tres de la mañana: si la
    # base quedó tocada o no. Una migración que falla en la número 4 de 6 ya
    # aplicó tres, y esas tres siguen ahí.
    # -----------------------------------------------------------------------
    echo
    echo "Despliegue detenido en etapa: $STAGE"
    echo

    echo "Estado en que quedó el servidor:"
    if [[ "$ACTIVATED" == "true" ]]; then
      case "$ROLLBACK_RESULT" in
        application_restored)
          echo "  Aplicación : la anterior, restaurada. El release nuevo no quedó activo."
          ;;
        failed_manual_intervention)
          echo "  Aplicación : INDETERMINADA. El rollback automático falló."
          echo "               Compruébalo con: $SCRIPT_DIR/status.sh"
          ;;
        *)
          echo "  Aplicación : el release nuevo llegó a activarse."
          ;;
      esac
    else
      echo "  Aplicación : la anterior, sin cambios. El release nuevo nunca se activó."
    fi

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

    if [[ "$STAGE" == "migraciones" || "$ACTIVATED" == "true" ]]; then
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
    --version)
      [[ $# -ge 2 ]] || fail "Falta valor para --version."
      REQUESTED_VERSION="$2"
      shift 2
      ;;
    --maintenance-window)
      MAINTENANCE_WINDOW=true
      shift
      ;;
    -h|--help)
      usage
      RESULT=NO_CHANGE
      exit 0
      ;;
    *)
      usage >&2
      fail "Opción desconocida: $1"
      ;;
  esac
done

[[ $EUID -eq 0 ]] || fail "Ejecuta este script con sudo."

STAGE="bloqueo"
install -d -o root -g root -m 0755 "$(dirname "$DEPLOY_LOCK")"
exec 9>"$DEPLOY_LOCK"
flock -n 9 || fail "Ya existe otro despliegue o rollback en ejecución."

STAGE="validaciones_previas"
[[ -r /etc/os-release ]] || fail "No se encontró /etc/os-release."
# shellcheck disable=SC1091
source /etc/os-release
[[ "${ID:-}" == "debian" ]] || fail "Solo Debian está soportado."
case "${VERSION_ID%%.*}" in
  12|13) ;;
  *) fail "Debian ${VERSION_ID:-desconocido} no soportado." ;;
esac

required_commands=(
  curl df du flock id nginx node npm pg_dump pg_restore psql python3 readlink rsync
  sha256sum sudo systemctl tar
)
for command_name in "${required_commands[@]}"; do
  command -v "$command_name" >/dev/null || fail "Falta dependencia: $command_name."
done

[[ -L "$CURRENT_LINK" ]] || fail "No existe instalación estable. Usa install.sh primero."
id "$APP_USER" >/dev/null 2>&1 || fail "No existe el usuario de servicio $APP_USER."
[[ -d "$RELEASE_ROOT" && -d "$STATE_ROOT/tmp" && -d "$BACKUP_ROOT" ]] \
  || fail "La estructura persistente de $APP_DISPLAY_NAME está incompleta."
PREVIOUS_RELEASE="$(readlink -f "$CURRENT_LINK")"
case "$PREVIOUS_RELEASE" in
  "$RELEASE_ROOT"/*) ;;
  *) fail "El symlink current apunta fuera de releases." ;;
esac
[[ -f "$PREVIOUS_RELEASE/.ready" ]] || fail "El release estable está incompleto."

[[ -r "$APP_ENV" && -r "$MIGRATION_ENV" ]] || fail "Faltan archivos de entorno."
app_permission="$(stat -c '%a' "$APP_ENV")"
migration_permission="$(stat -c '%a' "$MIGRATION_ENV")"
[[ "$app_permission" == "640" || "$app_permission" == "600" ]] \
  || fail "$APP_ENV tiene permisos inseguros: $app_permission."
[[ "$migration_permission" == "600" ]] \
  || fail "$MIGRATION_ENV debe tener permisos 600."

set -a
# Archivos root-owned creados por Ansible.
# shellcheck disable=SC1090
source "$APP_ENV"
# shellcheck disable=SC1090
source "$MIGRATION_ENV"
set +a

# ---------------------------------------------------------------------------
# Comprobación del anfitrión.
#
# `preflight.sh` reúne lo que las guías de instalación manual habían aprendido
# a fuerza de despliegues fallidos y solo existía como prosa: swap suficiente
# para compilar Angular, disco para el release y el respaldo, servicios vivos,
# puertos sin exponer, huecos en las migraciones y si alguien probó alguna vez
# a restaurar un respaldo.
#
# Va aquí, antes de compilar nada: descubrir que no hay memoria a mitad del
# build de Angular cuesta veinte minutos y deja basura que limpiar.
#
# Sus avisos no detienen el despliegue; sus bloqueos sí.
# ---------------------------------------------------------------------------
STAGE="preflight"
"$SCRIPT_DIR/preflight.sh" \
  || fail "El anfitrión no está listo. Resuelve los bloqueos y vuelve a intentarlo." 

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
case "$FILE_STORAGE_ROOT" in
  "$STATE_ROOT"/*) ;;
  *) fail "FILE_STORAGE_ROOT debe estar dentro de $STATE_ROOT para respetar systemd." ;;
esac
install -d -o "$APP_USER" -g "$APP_USER" -m 0700 "$FILE_STORAGE_ROOT"
sudo -u "$APP_USER" test -r "$FILE_STORAGE_ROOT" \
  && sudo -u "$APP_USER" test -w "$FILE_STORAGE_ROOT" \
  || fail "El usuario $APP_USER no puede leer y escribir FILE_STORAGE_ROOT."

for source_file in \
  "$PROJECT_ROOT/outputs/algocredito-backend/package-lock.json" \
  "$PROJECT_ROOT/outputs/algocredito-frontend/package-lock.json" \
  "$PROJECT_ROOT/outputs/algocredito-database/algocredito_baseline.json"; do
  [[ -f "$source_file" ]] || fail "Fuente incompleta: $source_file"
done

BASELINE_SOURCE_ARTIFACT="$(python3 - \
  "$PROJECT_ROOT/outputs/algocredito-database/algocredito_baseline.json" <<'PY'
import json
import sys
with open(sys.argv[1], encoding='utf-8') as stream:
    print(json.load(stream)['artifact'])
PY
)"
[[ "$BASELINE_SOURCE_ARTIFACT" =~ ^algocredito_baseline_v[0-9]{3,}\.backup$ \
   && -f "$PROJECT_ROOT/outputs/algocredito-database/$BASELINE_SOURCE_ARTIFACT" ]] \
  || fail "El manifiesto apunta a un baseline ausente o inválido."

nginx -t >/dev/null 2>&1 || fail "Configuración Nginx inválida."
expected_node_major="$(cat $APP_ETC_DIR/node-major 2>/dev/null || printf '24')"
actual_node_major="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$expected_node_major" =~ ^[0-9]+$ && "$expected_node_major" -ge 24 ]] \
  || fail "Configuración de Node.js inválida."
[[ "$actual_node_major" == "$expected_node_major" ]] \
  || fail "Node.js esperado $expected_node_major; encontrado $actual_node_major."
systemctl is-active --quiet ${APP_SLUG}-api || fail "La versión estable no está activa."
systemctl is-active --quiet nginx || fail "Nginx no está activo."
systemctl is-active --quiet clamav-daemon || fail "ClamAV no está disponible."
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null \
  || fail "PostgreSQL runtime no responde."
psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null \
  || fail "PostgreSQL de migraciones no responde."
database_size_bytes="$(
  psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT pg_database_size(current_database())"
)"
[[ "$database_size_bytes" =~ ^[0-9]+$ ]] || fail "No se pudo calcular tamaño PostgreSQL."
backup_free_bytes="$(
  df -Pk "$BACKUP_ROOT" | awk 'NR == 2 { printf "%.0f\n", $4 * 1024 }'
)"
minimum_backup_bytes=$((database_size_bytes + 536870912))
((backup_free_bytes >= minimum_backup_bytes)) \
  || fail "Espacio insuficiente para backup PostgreSQL y margen de seguridad."
source_size_kib="$(
  du -sk \
    --exclude=node_modules \
    --exclude=dist \
    --exclude=.angular \
    --exclude=var \
    "$PROJECT_ROOT/outputs/algocredito-backend" \
    "$PROJECT_ROOT/outputs/algocredito-frontend" \
    "$PROJECT_ROOT/outputs/algocredito-database" |
    awk '{ total += $1 } END { print total }'
)"
release_free_kib="$(df -Pk "$RELEASE_ROOT" | awk 'NR == 2 { print $4 }')"
minimum_release_kib=$((source_size_kib * 4 + 524288))
((release_free_kib >= minimum_release_kib)) \
  || fail "Espacio insuficiente para staging, dependencias y release."
curl --silent --show-error --fail \
  "http://127.0.0.1:$PORT/api/health" >/dev/null \
  || fail "La versión estable no supera el health check."
curl --silent --show-error --fail \
  "http://127.0.0.1:$PORT/api/health/scanner" >/dev/null \
  || fail "El health check de ClamAV falló."

STAGE="identificacion_release"
# La versión sale de un solo sitio y tiene que decir lo mismo en los cinco
# archivos que la declaran. Antes se leía solo el package.json del backend,
# y los package-lock decían 1.0.7 mientras aquel decía 1.0.10.
package_version="$(app_require_consistent_version "$PROJECT_ROOT")" \
  || fail "Un package-lock declara una versión distinta de su package.json."
frontend_version="$(
  app_component_version "$PROJECT_ROOT/outputs/algocredito-frontend"
)"
[[ "$frontend_version" == "$package_version" ]] \
  || echo "Versiones independientes: backend $package_version, frontend $frontend_version."
source_hash="$(
  cd "$PROJECT_ROOT"
  find \
    outputs/algocredito-backend \
    outputs/algocredito-frontend \
    outputs/algocredito-database \
    -type f \
    ! -path '*/node_modules/*' \
    ! -path '*/dist/*' \
    ! -path '*/.angular/*' \
    ! -path '*/var/*' \
    ! -name '.env' \
    ! -name '*.backup' \
    -print0 |
    LC_ALL=C sort -z |
    xargs -0 sha256sum |
    sha256sum |
    awk '{print substr($1,1,16)}'
)"
component_hash() {
  local component_path="$1"
  find "$component_path" \
    -type f \
    ! -path '*/node_modules/*' \
    ! -path '*/dist/*' \
    ! -path '*/.angular/*' \
    ! -path '*/var/*' \
    ! -name '.env' \
    ! -name '*.backup' \
    -print0 |
    LC_ALL=C sort -z |
    xargs -0 sha256sum |
    sha256sum |
    awk '{print $1}'
}
FRONTEND_SOURCE_HASH="$(component_hash "$PROJECT_ROOT/outputs/algocredito-frontend")"
DATABASE_SOURCE_HASH="$(component_hash "$PROJECT_ROOT/outputs/algocredito-database")"
# `--version` es opcional y etiqueta el release; no reescribe la versión del
# código.
#
# Antes sustituía el número entero sin dejar rastro: `--version 1.0.11` con el
# código en 1.0.10 producía un release llamado 1.0.11 que llevaba 1.0.10
# dentro, y `.release.json` guardaba solo ese número. Ahora la metadata separa
# `packageVersion` de `releaseId`, así que la etiqueta puede ser lo que haga
# falta —una reconstrucción, un rc, una emergencia— y la versión real sigue
# siendo consultable. Se avisa si no coinciden, y se continúa.
[[ -n "$REQUESTED_VERSION" ]] \
  && app_warn_release_label "$REQUESTED_VERSION" "$package_version"
RELEASE_ID="${REQUESTED_VERSION:-$package_version-$source_hash}"
[[ "$RELEASE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] \
  || fail "Versión inválida. Usa letras, números, punto, guion o guion bajo."
RELEASE_DIR="$RELEASE_ROOT/$RELEASE_ID"

if [[ "$(readlink -f "$CURRENT_LINK")" == "$RELEASE_DIR" && -f "$RELEASE_DIR/.ready" ]]; then
  STAGE="verificacion_sin_cambios"
  "$SCRIPT_DIR/verify.sh"
  RESULT=NO_CHANGE
  echo "Release $RELEASE_ID ya estaba activo y fue verificado."
  exit 0
fi
[[ ! -e "$RELEASE_DIR" ]] \
  || fail "El release $RELEASE_ID ya existe y no se sobrescribirá."

previous_component_hashes="$(
  python3 - "$PREVIOUS_RELEASE/.release.json" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as stream:
        release = json.load(stream)
except (FileNotFoundError, json.JSONDecodeError, OSError):
    release = {}
print(release.get("frontendSourceHash") or "-")
print(release.get("databaseSourceHash") or "-")
PY
)"
previous_frontend_hash="$(printf '%s\n' "$previous_component_hashes" | sed -n '1p')"
previous_database_hash="$(printf '%s\n' "$previous_component_hashes" | sed -n '2p')"
if [[ "$previous_frontend_hash" == "$FRONTEND_SOURCE_HASH" \
  && -f "$PREVIOUS_RELEASE/frontend/index.html" ]]; then
  REUSE_FRONTEND=true
fi
if [[ "$previous_database_hash" == "$DATABASE_SOURCE_HASH" \
  && -f "$PREVIOUS_RELEASE/database/algocredito_baseline.json" ]]; then
  REUSE_DATABASE=true
fi

STAGE="staging"
# El staging vive en el área del usuario de compilación, no en la del usuario
# de la aplicación. Lo que se compila y lo que se ejecuta no comparten
# directorio ni identidad.
STAGING_ROOT="$BUILD_ROOT/tmp/deploy-$DEPLOYMENT_ID"
install -d -o "$BUILD_USER" -g "$BUILD_GROUP" -m 0750 \
  "$STAGING_ROOT/outputs/algocredito-backend" \
  "$STAGING_ROOT/outputs/algocredito-frontend" \
  "$STAGING_ROOT/outputs/algocredito-database" \
  "$STAGING_ROOT/deployment"
# ---------------------------------------------------------------------------
# Lo que NO viaja al servidor.
#
# Antes se excluían node_modules, dist, .env y var. Todo lo demás subía: los
# `.DS_Store` que deja macOS en cada carpeta, `coverage/` de la última
# ejecución de pruebas, `.git` con el historial entero, y —lo que de verdad
# importa— `archive/` con treinta volcados históricos de la base, 9 MB de
# datos que no pintan nada en un servidor de producción.
#
# Las claves y certificados están aquí por si acaso, no porque se hayan visto:
# el día que alguien deje un `.pem` en el árbol de fuentes, que no acabe
# copiado a un directorio de compilación.
# ---------------------------------------------------------------------------
rsync -a --delete \
  --exclude node_modules --exclude dist --exclude .env --exclude var \
  --exclude .git --exclude .DS_Store --exclude coverage --exclude .angular \
  --exclude '*.backup' --exclude 'archive/' --exclude '*.dump' \
  --exclude '*.pem' --exclude '*.key' --exclude '.env.*' \
  "$PROJECT_ROOT/outputs/algocredito-backend/" \
  "$STAGING_ROOT/outputs/algocredito-backend/"
if [[ "$REUSE_FRONTEND" != "true" ]]; then
  rsync -a --delete \
    --exclude node_modules --exclude dist --exclude .env --exclude var \
    --exclude .git --exclude .DS_Store --exclude coverage --exclude .angular \
    --exclude '*.backup' --exclude 'archive/' --exclude '*.dump' \
    --exclude '*.pem' --exclude '*.key' --exclude '.env.*' \
    "$PROJECT_ROOT/outputs/algocredito-frontend/" \
    "$STAGING_ROOT/outputs/algocredito-frontend/"
else
  # No se recompila, pero una prueba del backend lee el código Angular.
  rsync -a --delete \
    "$PROJECT_ROOT/outputs/algocredito-frontend/src/" \
    "$STAGING_ROOT/outputs/algocredito-frontend/src/"
fi
if [[ "$REUSE_DATABASE" != "true" ]]; then
  # `archive/` guarda volcados históricos: 9 MB de datos que no forman parte
  # del esquema y no tienen por qué salir de la máquina de quien despliega.
  rsync -a --delete \
    --include 'algocredito_baseline_v*.backup' \
    --exclude '*.backup' --exclude 'archive/' --exclude '*.dump' \
    --exclude .DS_Store --exclude .git \
    "$PROJECT_ROOT/outputs/algocredito-database/" \
    "$STAGING_ROOT/outputs/algocredito-database/"
fi
# Varias pruebas del backend comprueban que el código y el esquema no se
# contradigan: leen las migraciones, el cliente móvil y `migrate.sh`. Sin
# ellos en la zona de preparación, `npm test` falla con ENOENT y el
# despliegue se detiene sin que nada esté realmente mal.
# Varias pruebas del backend comprueban que el código y el esquema no se
# contradigan: leen las migraciones y `migrate.sh`. Sin ellos en la zona de
# preparación fallan con ENOENT y el despliegue se detiene sin que nada esté
# realmente mal.
#
# El cliente móvil no entra aquí: es un proyecto independiente y no se
# despliega con el servidor. La única prueba que lo lee se omite sola cuando
# no está, y explica por qué.
rsync -a --delete \
  "$PROJECT_ROOT/deployment/" \
  "$STAGING_ROOT/deployment/"
chown -R "$BUILD_USER:$BUILD_GROUP" "$STAGING_ROOT"

# El release nace del usuario de compilación y cambia de dueño al terminar.
# Mientras se construye, el usuario de la aplicación no necesita —ni debe—
# poder escribir dentro.
install -d -o "$BUILD_USER" -g "$BUILD_GROUP" -m 0750 "$RELEASE_DIR"
STAGE="dependencias_build_pruebas"
sudo -u "$BUILD_USER" env \
  HOME="$BUILD_ROOT" \
  npm_config_cache="$BUILD_ROOT/npm-cache" \
  CI=true \
  PREVIOUS_RELEASE="$PREVIOUS_RELEASE" \
  REUSE_FRONTEND="$REUSE_FRONTEND" \
  REUSE_DATABASE="$REUSE_DATABASE" \
  "$SCRIPT_DIR/build-release.sh" "$STAGING_ROOT" "$RELEASE_DIR"

chown -R "root:$APP_USER" "$RELEASE_DIR"
chmod 0755 "$RELEASE_DIR"
endurecer_release "$RELEASE_DIR"
chown -R root:www-data "$RELEASE_DIR/frontend"
find "$RELEASE_DIR/frontend" -type d -exec chmod 0755 {} +
find "$RELEASE_DIR/frontend" -type f -exec chmod 0644 {} +

RELEASE_ID_VALUE="$RELEASE_ID" \
SOURCE_HASH_VALUE="$source_hash" \
FRONTEND_SOURCE_HASH_VALUE="$FRONTEND_SOURCE_HASH" \
DATABASE_SOURCE_HASH_VALUE="$DATABASE_SOURCE_HASH" \
REUSE_FRONTEND_VALUE="$REUSE_FRONTEND" \
REUSE_DATABASE_VALUE="$REUSE_DATABASE" \
OPERATOR_VALUE="$OPERATOR" \
  python3 - "$RELEASE_DIR/.release.json" <<'PY'
import json
import os
import sys
from datetime import datetime, timezone

payload = {
    # `version` se conserva con su nombre de siempre para no romper a quien ya
    # lo lee, pero ya no es la única respuesta: `packageVersion` dice qué
    # código lleva dentro y `releaseId` cómo se llama este release concreto.
    # Con un solo campo no se podían distinguir, y ahí es donde un release
    # podía decir 1.0.11 llevando 1.0.10.
    "version": os.environ["RELEASE_ID_VALUE"],
    "releaseId": os.environ["RELEASE_ID_VALUE"],
    "packageVersion": os.environ["PACKAGE_VERSION_VALUE"],
    # El frontend se versiona por su cuenta y puede ir por delante o por
    # detrás. Sin este campo, `.release.json` decía una sola versión para dos
    # componentes que no tienen por qué coincidir.
    "frontendVersion": os.environ.get("FRONTEND_VERSION_VALUE") or None,
    "sourceHash": os.environ["SOURCE_HASH_VALUE"],
    "frontendSourceHash": os.environ["FRONTEND_SOURCE_HASH_VALUE"],
    "databaseSourceHash": os.environ["DATABASE_SOURCE_HASH_VALUE"],
    "reusedFrontend": os.environ.get("REUSE_FRONTEND_VALUE") == "true",
    "reusedDatabase": os.environ.get("REUSE_DATABASE_VALUE") == "true",
    "builtAt": datetime.now(timezone.utc).isoformat(),
    "deployedBy": os.environ["OPERATOR_VALUE"],
    # ----------------------------------------------------------------------
    # Lo que hace falta para responder «¿qué hay corriendo aquí?» sin entrar a
    # mirar archivos sueltos por el servidor.
    #
    # `schemaVersion` es la migración más alta que trae este release. Sirve
    # para lo que antes obligaba a abrir psql: saber si la base está donde el
    # código espera. `nodeMajor` explica un arranque fallido tras cambiar de
    # versión de Node. `permissionsHash` cambia si cambia el catálogo de
    # permisos, y `permissionsCount` da la magnitud de un vistazo.
    #
    # Nada de esto es secreto: son versiones y huellas del propio código.
    # ----------------------------------------------------------------------
    "schemaVersion": int(os.environ["SCHEMA_VERSION_VALUE"])
        if os.environ.get("SCHEMA_VERSION_VALUE", "").isdigit() else None,
    "nodeMajor": os.environ.get("NODE_MAJOR_VALUE") or None,
    "permissionsHash": os.environ.get("PERMISSIONS_HASH_VALUE") or None,
    "permissionsCount": int(os.environ["PERMISSIONS_COUNT_VALUE"])
        if os.environ.get("PERMISSIONS_COUNT_VALUE", "").isdigit() else None,
}
with open(sys.argv[1], "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY
chown "root:$APP_USER" "$RELEASE_DIR/.release.json"
chmod 0640 "$RELEASE_DIR/.release.json"

STAGE="validacion_entorno_release"
sudo -u "$APP_USER" /bin/bash -c '
  set -Eeuo pipefail
  set -a
  # shellcheck disable=SC1090
  source "$1"
  set +a
  cd "$2/backend"
  # Comillas dobles escapadas, nunca simples: este bloque entero viaja dentro
  # de un bash -c entrecomillado con comillas simples, y cualquier comilla
  # simple de aquí dentro lo cerraría. La ruta llegaba desnuda a Node, que
  # moría con Unexpected token. El comentario tampoco puede llevarlas.
  node --input-type=module -e "await import(\"./dist/core/config/environment.js\")"
' _ "$APP_ENV" "$RELEASE_DIR"

STAGE="backup"
BACKUP_DIR="$BACKUP_ROOT/$DEPLOYMENT_ID"
install -d -o root -g root -m 0700 "$BACKUP_DIR"

# ---------------------------------------------------------------------------
# Con qué rol se vuelca la base.
#
# No sirve el rol de migraciones. La base fuerza seguridad por fila en 66
# tablas, y `FORCE ROW LEVEL SECURITY` alcanza también al dueño: PostgreSQL
# rechaza el volcado con «query would be affected by row-level security
# policy». Es la protección funcionando —sin ella el respaldo saldría vacío y
# nadie lo notaría hasta el día de restaurarlo—, pero el respaldo necesita un
# rol que sí pueda leerlo todo.
#
# Se prueban dos, en orden, y se comprueba antes de volcar que el elegido
# puede evitar RLS. Si ninguno sirve, se detiene: es preferible no desplegar a
# migrar sin respaldo.
# ---------------------------------------------------------------------------
puede_evitar_rls() {
  local url="$1"
  [[ -n "$url" ]] || return 1
  local respuesta
  respuesta="$(
    psql "$url" -X -Atqc \
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user" \
      2>/dev/null || true
  )"
  [[ "$respuesta" == "t" ]]
}

BACKUP_DATABASE_URL=""
BACKUP_ROLE_ORIGIN=""
BACKUP_ENV_FILE="$APP_ETC_DIR/backup.env"
if [[ -r "$BACKUP_ENV_FILE" ]]; then
  candidato="$(
    grep -E '^DATABASE_URL=' "$BACKUP_ENV_FILE" | head -1 | cut -d= -f2- || true
  )"
  candidato="${candidato%\"}"; candidato="${candidato#\"}"
  candidato="${candidato%\'}"; candidato="${candidato#\'}"
  if puede_evitar_rls "$candidato"; then
    BACKUP_DATABASE_URL="$candidato"
    BACKUP_ROLE_ORIGIN="rol de respaldo de $BACKUP_ENV_FILE"
  fi
fi

if [[ -z "$BACKUP_DATABASE_URL" ]] && command -v pg_dump >/dev/null \
  && id postgres >/dev/null 2>&1 \
  && sudo -u postgres psql -X -Atqc "SELECT 1" >/dev/null 2>&1; then
  BACKUP_ROLE_ORIGIN="superusuario postgres por socket local"
fi

if [[ -z "$BACKUP_DATABASE_URL" && -z "$BACKUP_ROLE_ORIGIN" ]]; then
  fail "No hay ningún rol capaz de respaldar la base completa.

La base fuerza seguridad por fila, así que el rol de migraciones no puede
volcarla: el respaldo saldría incompleto o PostgreSQL lo rechazaría.

Crea un rol de respaldo y su archivo de entorno:

  CREATE ROLE ${APP_DB_BACKUP_ROLE} LOGIN PASSWORD '<clave-larga>' BYPASSRLS;
  GRANT CONNECT ON DATABASE ${APP_DB_NAME} TO ${APP_DB_BACKUP_ROLE};
  GRANT USAGE ON SCHEMA public TO ${APP_DB_BACKUP_ROLE};
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${APP_DB_BACKUP_ROLE};
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT ON TABLES TO ${APP_DB_BACKUP_ROLE};

Y escribe su DATABASE_URL en $BACKUP_ENV_FILE."
fi

echo "Respaldo con $BACKUP_ROLE_ORIGIN."
if [[ -n "$BACKUP_DATABASE_URL" ]]; then
  pg_dump \
    --format=custom \
    --compress=6 \
    --file="$BACKUP_DIR/postgresql.dump" \
    "$BACKUP_DATABASE_URL"
else
  # La salida se redirige en lugar de usar `--file`: el directorio es
  # root:root 0700 y el usuario postgres no puede escribir dentro. Con la
  # redirección el archivo lo crea root, que es de quien debe ser.
  sudo -u postgres pg_dump \
    --format=custom \
    --compress=6 \
    "$APP_DB_NAME" >"$BACKUP_DIR/postgresql.dump"
fi
chmod 0600 "$BACKUP_DIR/postgresql.dump"
tar --acls --xattrs --numeric-owner \
  -C /etc -czf "$BACKUP_DIR/configuration.tar.gz" "$(basename "$APP_ETC_DIR")"
chmod 0600 "$BACKUP_DIR/configuration.tar.gz"

# ---------------------------------------------------------------------------
# Este archivo lleva secretos en claro.
#
# `/etc/<slug>` contiene la credencial de PostgreSQL, el secreto de firma de
# los tokens y la clave con la que se cifran los segundos factores. Aquí, en el
# propio servidor y en 0600 de root, eso es razonable: quien pueda leerlo ya
# tiene la máquina.
#
# Lo que no es razonable es que salga de aquí tal cual. Una copia fuera del
# servidor —que es justo lo que hay que tener— convertiría este archivo en las
# llaves del sistema guardadas en un tercero.
#
# APP_BACKUP_ENCRYPT_CMD recibe el archivo por la entrada estándar y escribe
# el resultado cifrado. APP_BACKUP_ENCRYPT_CMD sigue como alias.
# escribe el resultado cifrado por la salida. Sirve cualquier herramienta:
#
#   age -r age1...            gpg --encrypt -r ...            un cliente de KMS
#
# Sin configurar, no se cifra y se deja dicho. No se elige una herramienta por
# el operador: la gestión de claves es suya, y una que no controle es peor que
# ninguna.
# ---------------------------------------------------------------------------
BACKUP_ENCRYPT_CMD="${APP_BACKUP_ENCRYPT_CMD:-${APP_BACKUP_ENCRYPT_CMD:-}}"
if [[ -n "$BACKUP_ENCRYPT_CMD" ]]; then
  if "$SHELL" -c "$BACKUP_ENCRYPT_CMD" \
       < "$BACKUP_DIR/configuration.tar.gz" \
       > "$BACKUP_DIR/configuration.tar.gz.enc" 2>/dev/null \
     && [[ -s "$BACKUP_DIR/configuration.tar.gz.enc" ]]; then
    chmod 0600 "$BACKUP_DIR/configuration.tar.gz.enc"
    shred -u "$BACKUP_DIR/configuration.tar.gz" 2>/dev/null \
      || rm -f "$BACKUP_DIR/configuration.tar.gz"
    echo "Configuración cifrada: configuration.tar.gz.enc"
  else
    # Un cifrado que falla en silencio deja el archivo en claro creyendo que
    # está protegido. Eso es peor que no cifrar, así que se detiene.
    rm -f "$BACKUP_DIR/configuration.tar.gz.enc"
    fail "APP_BACKUP_ENCRYPT_CMD falló; no se deja la configuración en claro creyendo que está cifrada."
  fi
else
  echo "AVISO: configuration.tar.gz lleva secretos SIN CIFRAR."
  echo "  Es aceptable dentro del servidor (root, 0600). NO lo copies fuera así."
  echo "  Para cifrarlo, define APP_BACKUP_ENCRYPT_CMD (age, gpg, KMS...)."
fi
RELEASE_ID_VALUE="$RELEASE_ID" \
PREVIOUS_RELEASE_VALUE="${PREVIOUS_RELEASE##*/}" \
OPERATOR_VALUE="$OPERATOR" \
CREATED_AT_VALUE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  python3 - "$BACKUP_DIR/metadata.json" <<'PY'
import json
import os
import sys

payload = {
    "createdAt": os.environ["CREATED_AT_VALUE"],
    "operator": os.environ["OPERATOR_VALUE"],
    "targetRelease": os.environ["RELEASE_ID_VALUE"],
    "activeReleaseAtBackup": os.environ["PREVIOUS_RELEASE_VALUE"],
}
with open(sys.argv[1], "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY
chmod 0600 "$BACKUP_DIR/metadata.json"
# Nombres relativos, no rutas absolutas.
#
# `sha256sum --check` busca la ruta tal como está escrita en el manifiesto. Con
# rutas absolutas, mover el respaldo a otro sitio —a un disco externo, a otra
# máquina, a la copia fuera del servidor— rompía la comprobación de archivos
# que estaban perfectos; y si en la ruta original quedaba otra cosa, verificaba
# esa. Con el nombre a secas, el respaldo entero se puede llevar a donde haga
# falta y comprobarse desde su propio directorio.
( cd "$BACKUP_DIR" \
  && sha256sum postgresql.dump metadata.json \
       "$(
         # La configuración puede estar cifrada o no, según haya o no una
         # herramienta configurada. Se firma la que exista: listar la que no
         # está dejaría un manifiesto que no se puede comprobar.
         [[ -f configuration.tar.gz.enc ]] \
           && printf 'configuration.tar.gz.enc' \
           || printf 'configuration.tar.gz'
       )" > SHA256SUMS )
chmod 0600 "$BACKUP_DIR/SHA256SUMS"
pg_restore --list "$BACKUP_DIR/postgresql.dump" >/dev/null \
  || fail "El backup PostgreSQL no se puede leer."
tar -tzf "$BACKUP_DIR/configuration.tar.gz" >/dev/null \
  || fail "El backup de configuración no se puede leer."

STAGE="migraciones"
MIGRATION_MODE_ARGS=()
if [[ "$MAINTENANCE_WINDOW" == "true" ]]; then
  systemctl stop "$APP_API_UNIT"
  systemctl is-active --quiet "$APP_API_UNIT" \
    && fail "El API no se detuvo para la ventana de mantenimiento."
  API_STOPPED_FOR_MAINTENANCE=true
  MIGRATION_MODE_ARGS+=(--maintenance-window)
fi
SCHEMA_VERSION_BEFORE="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
  "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL
               THEN 0 ELSE (SELECT coalesce(max(version),0) FROM schema_migrations) END")"
if "$SCRIPT_DIR/migrate.sh" "${MIGRATION_MODE_ARGS[@]}" \
     --check-pending "$RELEASE_DIR/database"; then
  "$SCRIPT_DIR/migrate.sh" "${MIGRATION_MODE_ARGS[@]}" "$RELEASE_DIR/database"
else
  migration_check_status=$?
  [[ "$migration_check_status" -eq 3 ]] \
    || fail "No se pudo determinar si existen migraciones pendientes."
  echo "Sin migraciones nuevas; reconciliando privilegios y verificando runtime."
  "$SCRIPT_DIR/migrate.sh" "${MIGRATION_MODE_ARGS[@]}" "$RELEASE_DIR/database"
fi

latest_schema_version="$(
  find "$RELEASE_DIR/database" -maxdepth 1 -type f -name 'algocredito_upgrade_*.sql' -printf '%f\n' |
    sed -nE 's/^algocredito_upgrade_([0-9]+).*$/\1/p' |
    sort -n | tail -1 | sed 's/^0*//'
)"
[[ "$latest_schema_version" =~ ^[0-9]+$ ]] \
  || fail "No se pudo determinar la versión de esquema del release."
actual_schema_version="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
  'SELECT coalesce(max(version),0) FROM schema_migrations')"
[[ "$actual_schema_version" == "$latest_schema_version" ]] \
  || fail "Esquema PostgreSQL $actual_schema_version; release requiere $latest_schema_version."

# Las migraciones pueden crear tablas o secuencias nuevas. Los privilegios por
# defecto del migrador deben hacerlas legibles inmediatamente para el rol de
# respaldo; comprobarlo aqui evita activar un release cuya base ya no puede
# respaldarse. Este control usa backup.env y nunca el rol runtime/migrador.
STAGE="verificacion_acceso_respaldo"
APP_BACKUP_ENV_FILE="$APP_BACKUP_ENV_FILE" \
  "$SCRIPT_DIR/verify-backup-access.sh" \
  || fail "El rol de respaldo no puede leer íntegramente el esquema migrado. El release no fue activado."

APP_ENV_PATH="$APP_ENV" APP_SLUG_VALUE="$APP_SLUG" \
EXPECTED_VERSION_VALUE="$latest_schema_version" python3 - <<'PY'
import os
import re
import tempfile

path = os.environ['APP_ENV_PATH']
expected = os.environ['EXPECTED_VERSION_VALUE']
stat = os.stat(path)
with open(path, encoding='utf-8') as stream:
    content = stream.read()
replacement = f'EXPECTED_SCHEMA_VERSION={expected}'
if re.search(r'^EXPECTED_SCHEMA_VERSION=.*$', content, flags=re.MULTILINE):
    content = re.sub(r'^EXPECTED_SCHEMA_VERSION=.*$', replacement, content, flags=re.MULTILINE)
else:
    content = content.rstrip('\n') + '\n' + replacement + '\n'
directory = os.path.dirname(path)
fd, temporary = tempfile.mkstemp(prefix=f'.{os.environ["APP_SLUG_VALUE"]}.env.', dir=directory, text=True)
try:
    with os.fdopen(fd, 'w', encoding='utf-8') as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(temporary, stat.st_mode & 0o777)
    os.chown(temporary, stat.st_uid, stat.st_gid)
    os.replace(temporary, path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY

STAGE="validacion_preactivacion"
nginx -t >/dev/null 2>&1 || fail "Nginx dejó de ser válido antes de activar."
systemctl is-active --quiet clamav-daemon \
  || fail "ClamAV dejó de estar disponible antes de activar."
if [[ "$MAINTENANCE_WINDOW" != "true" ]]; then
  curl --silent --show-error --fail \
    "http://127.0.0.1:$PORT/api/health/scanner" >/dev/null \
    || fail "ClamAV no superó el health check antes de activar."
fi
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null \
  || fail "PostgreSQL runtime no responde después de las migraciones."

STAGE="activacion"
"$SCRIPT_DIR/activate-release.sh" "$RELEASE_DIR"
ACTIVATED=true

STAGE="reinicio_backend"
systemctl daemon-reload
systemctl restart ${APP_SLUG}-api
API_STOPPED_FOR_MAINTENANCE=false
for _attempt in {1..18}; do
  if systemctl is-active --quiet ${APP_SLUG}-api \
    && curl --silent --show-error --fail \
      "http://127.0.0.1:$PORT/api/health" >/dev/null; then
    break
  fi
  sleep 5
done
systemctl is-active --quiet ${APP_SLUG}-api \
  || fail "El backend nuevo no inició."
curl --silent --show-error --fail \
  "http://127.0.0.1:$PORT/api/health" >/dev/null \
  || fail "El backend nuevo no superó el health check."

STAGE="recarga_nginx"
nginx -t >/dev/null 2>&1 || fail "Configuración Nginx inválida."
systemctl reload nginx

STAGE="verificacion_final"
"$SCRIPT_DIR/verify.sh"

STAGE="completado"
RESULT=SUCCESS
echo
echo "Despliegue correcto: $RELEASE_ID"
echo "Release anterior: ${PREVIOUS_RELEASE##*/}"
echo "Backup: $BACKUP_DIR"
echo "Estado: sudo $SCRIPT_DIR/status.sh"

# ---------------------------------------------------------------------------
# Permisos que este release estrena.
#
# Un permiso nuevo no se asigna solo a ningún rol: eso sería conceder acceso
# sin que nadie lo decida. El efecto secundario es que la función existe pero
# no aparece en pantalla, y quien la esperaba cree que el despliegue falló.
#
# Se comparan los permisos que declara el código con los del release anterior,
# que sigue en disco. No se consulta la base a propósito: `roles` tiene RLS
# forzada y por empresa, así que un recuento global exigiría recorrer todos los
# tenants para un aviso informativo. El diff entre releases responde justo lo
# que hace falta saber: qué es nuevo.
# ---------------------------------------------------------------------------
STAGE="aviso_permisos"
# ---------------------------------------------------------------------------
# Permisos nuevos: se avisa, no se asignan.
#
# Esto comparaba `backend/src/core/security/permissions.ts` entre el release
# nuevo y el anterior. Nunca funcionó: la release **no lleva `src/`** —solo
# package.json, package-lock.json y dist/— así que las dos lecturas fallaban,
# la comparación se saltaba entera y el aviso no se imprimió jamás. Parecía una
# función y era código muerto.
#
# Ahora se comparan los catálogos que `build-release.sh` extrae al compilar y
# deja en `.permissions.json`, que sí viajan con la release.
#
# Lo que no cambia, y es deliberado: **no se asigna nada a ningún rol**. Un
# despliegue que reparte permisos por su cuenta decide quién puede hacer qué en
# una empresa de préstamos, y esa no es decisión de un script a las tres de la
# mañana. Se dice qué hay nuevo y quien corresponda lo concede.
# ---------------------------------------------------------------------------
permisos_del_release() {
  local manifiesto="$1/.permissions.json"
  [[ -r "$manifiesto" ]] || return 1
  node -p "
    const dato = require(process.argv[1]);
    Array.isArray(dato.permissions) ? dato.permissions.join(String.fromCharCode(10)) : '';
  " "$manifiesto" 2>/dev/null | sed '/^$/d' | sort
}

anunciar_permisos() {
  local nuevo_dir="$1" anterior_dir="$2"
  local nuevos anteriores agregados retirados

  nuevos="$(permisos_del_release "$nuevo_dir")" || {
    echo "AVISO: el release nuevo no trae catálogo de permisos; no se comparó." >&2
    return 0
  }

  # Primera instalación, o un release anterior compilado antes de que existiera
  # el catálogo. No es un error: no hay con qué comparar.
  if [[ -z "$anterior_dir" ]] || ! anteriores="$(permisos_del_release "$anterior_dir")"; then
    echo
    echo "Catálogo de permisos: $(grep -c . <<< "$nuevos") permisos en este release."
    echo "  No hay release anterior con catálogo, así que no se puede decir"
    echo "  cuáles son nuevos. Revisa las asignaciones en Equipo > Roles."
    return 0
  fi

  agregados="$(comm -23 <(printf '%s\n' "$nuevos") <(printf '%s\n' "$anteriores"))"
  retirados="$(comm -13 <(printf '%s\n' "$nuevos") <(printf '%s\n' "$anteriores"))"

  if [[ -z "$agregados" && -z "$retirados" ]]; then
    echo "Permisos: sin cambios respecto al release anterior."
    return 0
  fi

  if [[ -n "$agregados" ]]; then
    echo
    echo "Permisos nuevos en este release; ningún rol los tiene todavía:"
    printf '%s\n' "$agregados" | sed 's/^/  - /'
    echo "  Asígnalos desde Equipo > Roles a quien corresponda. Hasta entonces"
    echo "  esas funciones no aparecerán en la interfaz de nadie."
  fi

  if [[ -n "$retirados" ]]; then
    echo
    echo "Permisos que este release ya no declara:"
    printf '%s\n' "$retirados" | sed 's/^/  - /'
    echo "  Si algún rol los tenía asignados, esa asignación quedó sin efecto."
    echo "  No se retira ninguna automáticamente: podría dejar a alguien sin"
    echo "  acceso a algo que sigue existiendo con otro nombre."
  fi
}

anunciar_permisos "$RELEASE_DIR" "$PREVIOUS_RELEASE"
