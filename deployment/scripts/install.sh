#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Debe ocurrir antes de Python, Perl, APT o Ansible.
# shellcheck source=lib/locale.sh
source "$SCRIPT_DIR/lib/locale.sh"
DEPLOYMENT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
PROJECT_ROOT="$(cd -- "$DEPLOYMENT_ROOT/.." && pwd)"
CONFIG_FILE="$DEPLOYMENT_ROOT/env/install.conf"
ANSIBLE_DIR="$DEPLOYMENT_ROOT/ansible"
VARS_FILE=""
ANSWERS_FILE=""
CONFIG_EXPLICITO=false
DRY_RUN=false
SAVE_ANSWERS_FILE=""
FORCE_NON_INTERACTIVE=false
INSTALL_STATE_TRACKING=false
INSTALL_FINISHED=false
INSTALL_CURRENT_STAGE="installation_not_started"
INSTALL_RESUME_KIND="NEW"
INSTALL_ORIGINAL_STATE=""

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  set +e
  if [[ "$status" -ne 0 && "$INSTALL_STATE_TRACKING" == "true" \
        && "$INSTALL_FINISHED" != "true" ]]; then
    if declare -F install_current_schema_version >/dev/null 2>&1; then
      detected_schema="$(install_current_schema_version 2>/dev/null || true)"
      [[ -z "$detected_schema" ]] || INSTALL_STATE_SCHEMA_AFTER="$detected_schema"
    fi
    INSTALL_STATE_LAST_FAILED="$INSTALL_CURRENT_STAGE"
    if ! install_state_write FAILED_PARTIAL; then
      echo "No se pudo registrar FAILED_PARTIAL; revisa $APP_INSTALL_STATE_FILE." >&2
    else
      echo "Instalación parcial registrada. Repite install.sh con mismas respuestas." >&2
    fi
  fi
  if [[ -n "$VARS_FILE" && -f "$VARS_FILE" ]]; then
    rm -f -- "$VARS_FILE"
  fi
  unset APP_DATABASE_URL APP_MIGRATION_DATABASE_URL
  unset APP_BACKUP_DATABASE_URL
  unset APP_ON_PREMISES_SETUP_TOKEN
  unset DB_APP_PASSWORD DB_MIGRATION_PASSWORD DB_BACKUP_PASSWORD
  unset JWT_SECRET REFRESH_TOKEN_PEPPER
  unset MFA_ENCRYPTION_KEY ON_PREMISES_SETUP_TOKEN
  unset INTERNAL_PLATFORM_CURRENT_SECRET INTERNAL_PLATFORM_PREVIOUS_SECRET
  unset PLATFORM_SMTP_PASSWORD
  exit "$status"
}
trap cleanup EXIT INT TERM

usage() {
  cat <<'EOF'
Uso:
  sudo ./deployment/scripts/install.sh [opciones]

Sin opciones va preguntando lo que necesita, con validación y valores por
defecto. Al terminar ofrece guardar las respuestas para repetir la instalación.

Opciones:
  --answers RUTA        Lee las respuestas de un archivo y no pregunta nada.
                        No hace falta install.conf: este archivo es la fuente.
  --save-answers RUTA   Guarda las respuestas al terminar. Nunca los secretos.
  --config RUTA         Archivo install.conf heredado, como valores por defecto.
  --dry-run             Resuelve toda la configuración, la muestra y NO cambia
                        nada. Ni escribe archivos, ni instala paquetes, ni
                        ejecuta Ansible. Para comprobar en producción qué haría.
  --non-interactive     Falla en vez de preguntar. Para automatización.

Los secretos no se guardan nunca en ningún archivo de respuestas. Se generan
en el momento o se piden ocultos, y solo viven en /etc/<app>/<app>.env.

install.sh es el orquestador completo: instalación nueva, recuperación,
bootstrap, plataforma (PostgreSQL, Nginx, systemd, certificados, ClamAV,
Node.js, paquetes) y primera instalación de la aplicación. Se ejecuta desde un
paquete generado con package-release.sh: todo llega compilado y probado, el
servidor no compila nada. Para actualizar solo la aplicación:
  sudo ./update.sh
EOF
}

while (($#)); do
  case "$1" in
    --config)
      [[ $# -ge 2 ]] || { echo "Falta ruta para --config." >&2; exit 64; }
      CONFIG_FILE="$2"
      CONFIG_EXPLICITO=true
      shift 2
      ;;
    --answers)
      [[ $# -ge 2 ]] || { echo "Falta ruta para --answers." >&2; exit 64; }
      ANSWERS_FILE="$2"
      shift 2
      ;;
    --save-answers)
      [[ $# -ge 2 ]] || { echo "Falta ruta para --save-answers." >&2; exit 64; }
      SAVE_ANSWERS_FILE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --non-interactive)
      FORCE_NON_INTERACTIVE=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Opción desconocida: $1" >&2
      usage >&2
      exit 64
      ;;
  esac
done

# ---------------------------------------------------------------------------
# Las comprobaciones de entorno pueden relajarse SOLO para probar en seco.
#
# Se exige `--dry-run` a la vez, y `--dry-run` sale antes de escribir nada: ni
# archivos, ni paquetes, ni Ansible, ni base de datos. Aunque alguien pusiera
# esta variable en un servidor real, lo único que conseguiría es un resumen
# impreso.
#
# No se relaja ninguna validación de configuración: la modalidad, el dominio,
# las rutas TLS y las credenciales se comprueban igual. Solo se salta «esto es
# Debian» y «esto corre como root», que es lo que impide ejercitar el script en
# una prueba.
# ---------------------------------------------------------------------------
INSTALL_SELFTEST=false
if [[ "${APP_INSTALL_SELFTEST:-}" == "1" && "$DRY_RUN" == "true" ]]; then
  INSTALL_SELFTEST=true
fi

[[ $EUID -eq 0 || "$INSTALL_SELFTEST" == "true" ]] || {
  echo "Ejecuta con sudo." >&2
  exit 77
}
[[ -r /etc/os-release || "$INSTALL_SELFTEST" == "true" ]] || {
  echo "No se encontró /etc/os-release." >&2
  exit 69
}
if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
elif [[ "$INSTALL_SELFTEST" == "true" ]]; then
  # Probando en seco fuera de Debian. Se finge la versión mínima soportada
  # para poder ejercitar el resto del script; nada de esto llega a un servidor
  # real, porque --dry-run sale antes de escribir.
  ID=debian
  VERSION_ID=12
fi
[[ "${ID:-}" == "debian" ]] || {
  echo "Solo Debian está soportado." >&2
  exit 69
}
case "${VERSION_ID%%.*}" in
  12|13) ;;
  *)
    echo "Debian ${VERSION_ID:-desconocido} no soportado. Usa Debian 12 o 13." >&2
    exit 69
    ;;
esac
# ---------------------------------------------------------------------------
# `install.conf` hace falta solo cuando no hay otra fuente de respuestas.
#
# Antes se exigía siempre, incluso con `--answers`, y los dos archivos llevan
# exactamente los mismos campos. El resultado era que `--answers` —cuya razón
# de ser es no tener que preparar nada más— obligaba igualmente a crear un
# `install.conf` duplicado dentro del árbol de fuentes, que además cambia de
# ruta en cada paquete de actualización. Reinstalar exigía mantener la misma
# información en dos sitios y que ninguno se quedara atrás.
#
# Con `--answers`, ese archivo es la fuente. Con `--config` explícito, se exige
# el que se haya indicado. Sin ninguno de los dos, se sigue pidiendo el de
# siempre.
# ---------------------------------------------------------------------------
if [[ -n "$ANSWERS_FILE" && "$CONFIG_EXPLICITO" != "true" ]]; then
  [[ -r "$CONFIG_FILE" ]] || CONFIG_FILE=""
elif [[ ! -r "$CONFIG_FILE" ]]; then
  echo "Falta $CONFIG_FILE. Copia install.conf.example," >&2
  echo "  o pasa las respuestas con --answers RUTA." >&2
  exit 66
fi
# Un paquete de release: RELEASE.json y todo compilado. El árbol de fuentes no
# se instala directamente: se empaqueta primero (package-release.sh), que es
# donde corren las pruebas y el build.
# shellcheck source=lib/package.sh
source "$SCRIPT_DIR/lib/package.sh"
[[ -f "$PROJECT_ROOT/RELEASE.json" || "$INSTALL_SELFTEST" == "true" ]] || {
  echo "Ejecuta install.sh desde un paquete de release (la carpeta con RELEASE.json)." >&2
  echo "  En tu equipo, desde el repositorio: ./deployment/scripts/package-release.sh" >&2
  echo "  y copia al servidor el .tar.gz y su .sha256." >&2
  exit 66
}

config_value() {
  local key="$1"
  local default_value="${2:-}"
  local value

  # ------------------------------------------------------------------------
  # El archivo de respuestas es una fuente tan válida como install.conf.
  #
  # `--answers` define variables de shell con el nombre de cada clave, pero
  # varias se consultan bajo otro nombre: DEPLOYMENT_MODE del archivo se lee
  # aquí y se guarda en MODE. Mientras install.conf era obligatorio eso no se
  # notaba, porque el valor venía igualmente de ahí. Al dejar de exigirlo, esas
  # claves quedaron sin fuente y el script cayó en sus valores por defecto: una
  # instalación CLOUD se preparaba como ON_PREMISES, y solo la comprobación
  # contra el .env existente evitó que siguiera adelante.
  #
  # Se mira primero la variable ya definida. No es un atajo: es reconocer que
  # el archivo de respuestas ya se leyó y que su valor manda sobre el defecto.
  # ------------------------------------------------------------------------
  if [[ -n "$ANSWERS_FILE" && -n "${!key:-}" ]]; then
    printf '%s' "${!key}"
    return 0
  fi

  [[ -n "$CONFIG_FILE" && -r "$CONFIG_FILE" ]] || { printf '%s' "$default_value"; return 0; }
  value="$(awk -v wanted="$key" '
    /^[[:space:]]*#/ { next }
    {
      line=$0
      sub(/\r$/, "", line)
      split(line, parts, "=")
      current=parts[1]
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", current)
      if (current == wanted) {
        sub(/^[^=]*=/, "", line)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
        print line
        exit
      }
    }
  ' "$CONFIG_FILE")"
  printf '%s' "${value:-$default_value}"
}

env_value() {
  local file="$1"
  local key="$2"
  local value
  value="$(awk -v wanted="$key" '
    index($0, wanted "=") == 1 {
      print substr($0, length(wanted) + 2)
      exit
    }
  ' "$file" 2>/dev/null || true)"
  if [[ "$value" == \'*\' && "$value" == *\' ]]; then
    value="${value:1:${#value}-2}"
  elif [[ "$value" == \"*\" && "$value" == *\" ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}

random_base64url() {
  local bytes="$1"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$bytes" <<'PY'
import base64
import secrets
import sys
print(base64.urlsafe_b64encode(secrets.token_bytes(int(sys.argv[1]))).decode().rstrip("="))
PY
    return
  fi
  head -c "$bytes" /dev/urandom | base64 | tr -d '=\n' | tr '+/' '-_'
}

new_uuid() {
  if [[ -r /proc/sys/kernel/random/uuid ]]; then
    cat /proc/sys/kernel/random/uuid
  elif command -v python3 >/dev/null 2>&1; then
    python3 - <<'PY'
import uuid
print(uuid.uuid4())
PY
  else
    echo "No se pudo generar UUID antes del bootstrap." >&2
    return 69
  fi
}

future_iso_date() {
  local days="$1"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$days" <<'PY'
from datetime import datetime, timedelta, timezone
import sys
value = datetime.now(timezone.utc) + timedelta(days=int(sys.argv[1]))
print(value.isoformat(timespec="milliseconds").replace("+00:00", "Z"))
PY
  else
    date -u -d "+${days} days" '+%Y-%m-%dT%H:%M:%S.000Z'
  fi
}

prompt_secret() {
  local variable_name="$1"
  local prompt="$2"
  local value="${!variable_name:-}"
  if [[ -z "$value" ]]; then
    [[ -t 0 ]] || {
      echo "$variable_name debe enviarse como variable en modo no interactivo." >&2
      exit 64
    }
    read -r -s -p "$prompt" value
    printf '\n'
  fi
  printf -v "$variable_name" '%s' "$value"
}

url_component() {
  local url="$1"
  local component="$2"
  if command -v python3 >/dev/null 2>&1; then
    URL_TO_PARSE="$url" URL_COMPONENT="$component" python3 <<'PY'
import os
import urllib.parse
url = urllib.parse.urlparse(os.environ["URL_TO_PARSE"])
value = getattr(url, os.environ["URL_COMPONENT"])
print(urllib.parse.unquote(value or ""))
PY
    return
  fi

  local authority userinfo raw decoded hex character
  authority="${url#*://}"
  authority="${authority%%/*}"
  userinfo="${authority%@*}"
  case "$component" in
    username) raw="${userinfo%%:*}" ;;
    password) raw=""; [[ "$userinfo" == *:* ]] && raw="${userinfo#*:}" ;;
    hostname)
      authority="${authority##*@}"
      authority="${authority%%:*}"
      printf '%s' "$authority"
      return
      ;;
    *) echo "Componente URL no permitido: $component" >&2; return 64 ;;
  esac

  # Decodificación porcentual sin evaluar el texto como formato ni comando.
  decoded=""
  while [[ -n "$raw" ]]; do
    if [[ "$raw" =~ ^%([0-9A-Fa-f]{2})(.*)$ ]]; then
      hex="${BASH_REMATCH[1]}"
      printf -v character '%b' "\\x$hex"
      decoded+="$character"
      raw="${BASH_REMATCH[2]}"
    else
      decoded+="${raw:0:1}"
      raw="${raw:1}"
    fi
  done
  printf '%s' "$decoded"
}

# ---------------------------------------------------------------------------
# Identidad de la instancia
#
# El nombre se pregunta antes que nada porque de él cuelga todo lo demás:
# /etc/<nombre>, /opt/<nombre>, el usuario de Linux, la base de datos, las
# unidades de systemd y el sitio de Nginx. Preguntarlo después obligaría a
# rehacer rutas ya calculadas.
#
# En una reinstalación no se pregunta: `identity.sh` lee el ancla y la
# instalación conserva su nombre. Cambiarlo sobre un sistema vivo no es una
# opción de configuración —habría que mover directorios, renombrar la base y
# el usuario, y reemitir el certificado—, así que se trata como lo que es:
# una instalación distinta.
# ---------------------------------------------------------------------------
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/prompts.sh
source "$SCRIPT_DIR/lib/prompts.sh"
# shellcheck source=lib/version.sh
source "$SCRIPT_DIR/lib/version.sh"
# shellcheck source=lib/install-state.sh
source "$SCRIPT_DIR/lib/install-state.sh"

ANCHORED_APP_SLUG=""
if [[ -r "$APP_INSTANCE_ANCHOR" ]]; then
  ANCHORED_APP_SLUG="$(sed -nE 's/^APP_SLUG=([a-z0-9]+)$/\1/p' "$APP_INSTANCE_ANCHOR" | head -1)"
fi

[[ "$FORCE_NON_INTERACTIVE" == "true" ]] && PROMPTS_INTERACTIVE=false

# El archivo de respuestas se lee como datos, no se ejecuta: viene de fuera y
# no debe poder correr nada.
if [[ -n "$ANSWERS_FILE" ]]; then
  [[ -r "$ANSWERS_FILE" ]] || { echo "No se puede leer $ANSWERS_FILE." >&2; exit 66; }
  while IFS= read -r answer_line || [[ -n "$answer_line" ]]; do
    answer_line="${answer_line%$'\r'}"
    [[ -z "$answer_line" || "$answer_line" == \#* ]] && continue
    [[ "$answer_line" == *=* ]] || {
      echo "Línea inválida en archivo de respuestas; usa CLAVE=valor." >&2
      exit 65
    }
    answer_key="${answer_line%%=*}"
    answer_value="${answer_line#*=}"
    case "$answer_key" in
      APP_SLUG|APP_DISPLAY_NAME|APP_NAME|DEPLOYMENT_MODE|DOMAIN|FRONTEND_API_BASE_URL|\
      SUBSCRIPTION_BILLING_AUTHORITY|ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED|ALGOBACK_BILLING_API_BASE_URL|ALGOBACK_BILLING_MODAL_BASE_URL|\
      NODE_MAJOR|DATABASE_MODE|REMOTE_APP_DB_ROLE|INTERNAL_PLATFORM_API_ENABLED|INTERNAL_PLATFORM_CLIENT_ID|\
      CERTBOT_ENABLED|CERTBOT_EMAIL|CERTBOT_STAGING|TLS_CERTIFICATE_PATH|TLS_PRIVATE_KEY_PATH|\
      SINGLE_TENANT_ID|SINGLE_TENANT_NAME|MANAGE_FIREWALL|MANAGE_SWAP|SSH_PORT|\
      VENDOR_URL|SUPPORT_HELP_URL|SUPPORT_EMAIL|SUPPORT_ISSUE_URL|LEGAL_PRIVACY_URL|\
      LEGAL_TERMS_URL|LEGAL_COOKIES_URL|LEGAL_LICENSES_URL|\
      PLATFORM_MAIL_MODE|PLATFORM_SMTP_HOST|PLATFORM_SMTP_PORT|PLATFORM_SMTP_SECURE|\
      PLATFORM_SMTP_USERNAME|PLATFORM_SMTP_FROM_EMAIL|PLATFORM_SMTP_FROM_NAME)
        ;;
      *)
        echo "Clave '$answer_key' no permitida en install.answers. Los secretos y variables internas van por entorno seguro." >&2
        exit 65
        ;;
    esac
    # Comillas dobles y simples: quien edite a mano el archivo de respuestas
    # usará unas u otras, y dejar el apóstrofo dentro del valor produce un
    # error donde nadie lo relaciona con este archivo.
    answer_value="${answer_value%\"}"; answer_value="${answer_value#\"}"
    answer_value="${answer_value%\'}"; answer_value="${answer_value#\'}"
    printf -v "$answer_key" '%s' "$answer_value"
  done < "$ANSWERS_FILE"
  PROMPTS_INTERACTIVE=false
fi

# Nombres genéricos nuevos. Los prefijos APP_* siguen aceptados para no
# romper archivos de respuestas, CI ni automatizaciones anteriores.
APP_DATABASE_URL="${APP_DATABASE_URL:-}"
APP_MIGRATION_DATABASE_URL="${APP_MIGRATION_DATABASE_URL:-}"
APP_BACKUP_DATABASE_URL="${APP_BACKUP_DATABASE_URL:-}"
APP_ON_PREMISES_SETUP_TOKEN="${APP_ON_PREMISES_SETUP_TOKEN:-}"
APP_INTERNAL_PLATFORM_SECRET="${APP_INTERNAL_PLATFORM_SECRET:-}"

if [[ -n "$ANCHORED_APP_SLUG" && "$APP_SLUG" != "$ANCHORED_APP_SLUG" ]]; then
  echo "APP_SLUG del archivo de respuestas no coincide con ancla existente." >&2
  exit 65
fi

# APP_SLUG puede venir del archivo de respuestas, leído después de identity.sh.
# Recalcular evita buscar estado y secretos bajo rutas del slug por defecto.
app_identity_load

INSTALL_STATE_PRESENT=false
if [[ -e "$APP_INSTALL_STATE_FILE" ]]; then
  install_state_load
  INSTALL_ORIGINAL_STATE="$INSTALL_STATE_VALUE"
  case "$INSTALL_STATE_VALUE" in
    INSTALLED) INSTALL_RESUME_KIND="INSTALLED" ;;
    UPGRADING) INSTALL_RESUME_KIND="UPGRADE_RESUME" ;;
    NEW|BOOTSTRAPPING|INSTALLING|FAILED_PARTIAL)
      INSTALL_RESUME_KIND="PARTIAL"
      ;;
  esac
fi

# ---------------------------------------------------------------------------
# Clasificación de instalación.
#
# Antes solo el ancla `/etc/app-instance.conf`. Una instalación anterior a que
# ese archivo existiera —como la de producción— se trataba entonces como nueva:
# `install.sh` preguntaba el nombre de la aplicación sobre un servidor que
# llevaba meses funcionando, y solo una comprobación posterior contra el .env
# evitaba que siguiera adelante con la modalidad equivocada.
#
# `.env` o ancla sin state file solo indican instalación heredada o parcial.
# No prueban que exista producto saludable. La adopción como INSTALLED ocurre
# más adelante y solo después de verify.sh.
# ---------------------------------------------------------------------------
INSTALL_IS_REINSTALL=false
INSTALL_LEGACY_CANDIDATE=false
if [[ "$INSTALL_RESUME_KIND" == "INSTALLED" || "$INSTALL_RESUME_KIND" == "UPGRADE_RESUME" ]]; then
  INSTALL_IS_REINSTALL=true
elif [[ "$INSTALL_RESUME_KIND" == "PARTIAL" ]]; then
  INSTALL_IS_REINSTALL=true
elif [[ -r "$APP_INSTANCE_ANCHOR" || -r "$APP_ENV_FILE" ]]; then
  INSTALL_IS_REINSTALL=true
  INSTALL_LEGACY_CANDIDATE=true
  [[ -r "$APP_INSTANCE_ANCHOR" ]] \
    || echo "Instalación heredada sin /etc/app-instance.conf; se validará antes de adoptarla."
fi

if [[ "$INSTALL_RESUME_KIND" == "PARTIAL" || "$INSTALL_RESUME_KIND" == "UPGRADE_RESUME" ]]; then
  prompt_section "Reanudación segura: $APP_DISPLAY_NAME" \
    "Estado $INSTALL_ORIGINAL_STATE; no se considera instalación productiva terminada."
elif [[ "$INSTALL_LEGACY_CANDIDATE" == "true" ]]; then
  prompt_section "Instalación heredada: $APP_DISPLAY_NAME" \
    "Se verificará antes de registrarla como INSTALLED."
elif [[ "$INSTALL_IS_REINSTALL" == "true" ]]; then
  prompt_section "Instalación existente: $APP_DISPLAY_NAME" \
    "Estado INSTALLED; se ejecutará actualización idempotente sobre '$APP_SLUG'."
else
  prompt_section "Nombre de la aplicación" \
    "Define cómo se llama esta instancia en el sistema entero."
  APP_DISPLAY_NAME="${APP_DISPLAY_NAME:-${APP_NAME:-}}"
  prompt_value APP_DISPLAY_NAME \
    "¿Cómo se llamará la aplicación?" "AlgoCredito" valid_display_name \
    "Es el nombre que verán las personas: pantallas, correos y documentos."
  APP_SLUG="${APP_SLUG:-$(app_identity_slugify "$APP_DISPLAY_NAME")}"
  prompt_value APP_SLUG \
    "Identificador en el sistema" "$APP_SLUG" valid_app_slug \
    "Usuario de Linux, base de datos, servicios y rutas. No se puede cambiar después."
  # Se recalcula todo con el nombre elegido.
  app_identity_load
fi

prompt_note "Rutas:      $APP_ETC_DIR, $APP_OPT_DIR, $APP_STATE_DIR"
prompt_note "Base:       $APP_DB_NAME (roles $APP_DB_APP_ROLE, $APP_DB_MIGRATION_ROLE)"
prompt_note "Servicios:  $APP_API_UNIT, $APP_BACKUP_TIMER"
prompt_note "Usuario:    $APP_USER"
printf '\n'

INSTALL_RESUME_SECRET_NAMES=(
  JWT_SECRET REFRESH_TOKEN_PEPPER MFA_ENCRYPTION_KEY
  SINGLE_TENANT_ID ON_PREMISES_SETUP_TOKEN
  INTERNAL_PLATFORM_CURRENT_KEY_ID INTERNAL_PLATFORM_CURRENT_SECRET
  INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT INTERNAL_PLATFORM_PREVIOUS_KEY_ID
  INTERNAL_PLATFORM_PREVIOUS_SECRET INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT
  DB_APP_PASSWORD DB_MIGRATION_PASSWORD DB_BACKUP_PASSWORD APP_DATABASE_URL
  APP_MIGRATION_DATABASE_URL APP_BACKUP_DATABASE_URL
  ALGOBACK_BILLING_API_KEY ALGOBACK_BILLING_HMAC_SECRET
  PLATFORM_SMTP_PASSWORD
)
if [[ -d "$APP_INSTALL_SECRET_DIR" ]]; then
  for resume_name in "${INSTALL_RESUME_SECRET_NAMES[@]}"; do
    if resume_value="$(install_state_secret_load "$resume_name" 2>/dev/null)"; then
      printf -v "$resume_name" '%s' "$resume_value"
    fi
  done
fi

prompt_section "Despliegue" "Modalidad, dominio y base de datos."

MODE="${MODE:-$(config_value DEPLOYMENT_MODE '')}"
prompt_choice MODE "Modalidad" "CLOUD ON_PREMISES" "ON_PREMISES"
MODE="${MODE^^}"
DOMAIN="${DOMAIN:-$(config_value DOMAIN '')}"
DOMAIN="${DOMAIN,,}"
prompt_value DOMAIN "Dominio público" "" valid_domain \
  "El DNS ya debe apuntar aquí si vas a emitir certificado con Certbot."
DOMAIN="${DOMAIN,,}"

# URL pública del API consumida por Angular. Vive fuera del build: cambiarla
# reescribe runtime-config.json y Nginx, sin volver a compilar la aplicación.
EXISTING_FRONTEND_API_BASE_URL=""
if [[ -r "$APP_ENV_FILE" ]]; then
  EXISTING_FRONTEND_API_BASE_URL="$(env_value "$APP_ENV_FILE" FRONTEND_API_BASE_URL)"
fi
FRONTEND_API_BASE_URL="${FRONTEND_API_BASE_URL:-$(config_value FRONTEND_API_BASE_URL '')}"
FRONTEND_API_BASE_URL="${FRONTEND_API_BASE_URL:-$EXISTING_FRONTEND_API_BASE_URL}"
prompt_value FRONTEND_API_BASE_URL "URL pública del API" \
  "https://$DOMAIN" valid_https_origin \
  "Solo origen HTTPS. Ejemplo: https://api-credito.algoback.com"
FRONTEND_API_BASE_URL="${FRONTEND_API_BASE_URL%/}"
FRONTEND_API_BASE_URL="${FRONTEND_API_BASE_URL,,}"
FRONTEND_ORIGIN="https://$DOMAIN"
API_DOMAIN="${FRONTEND_API_BASE_URL#https://}"

EXISTING_BILLING_AUTHORITY=""
if [[ -r "$APP_ENV_FILE" ]]; then
  EXISTING_BILLING_AUTHORITY="$(env_value "$APP_ENV_FILE" SUBSCRIPTION_BILLING_AUTHORITY)"
  ALGOBACK_BILLING_API_BASE_URL="${ALGOBACK_BILLING_API_BASE_URL:-$(env_value "$APP_ENV_FILE" ALGOBACK_BILLING_API_BASE_URL)}"
  ALGOBACK_BILLING_MODAL_BASE_URL="${ALGOBACK_BILLING_MODAL_BASE_URL:-$(env_value "$APP_ENV_FILE" ALGOBACK_BILLING_MODAL_BASE_URL)}"
  ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED="${ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED:-$(env_value "$APP_ENV_FILE" ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED)}"
  ALGOBACK_BILLING_API_KEY="${ALGOBACK_BILLING_API_KEY:-$(env_value "$APP_ENV_FILE" ALGOBACK_BILLING_API_KEY)}"
  ALGOBACK_BILLING_HMAC_SECRET="${ALGOBACK_BILLING_HMAC_SECRET:-$(env_value "$APP_ENV_FILE" ALGOBACK_BILLING_HMAC_SECRET)}"
fi
SUBSCRIPTION_BILLING_AUTHORITY="${SUBSCRIPTION_BILLING_AUTHORITY:-$(config_value SUBSCRIPTION_BILLING_AUTHORITY "$EXISTING_BILLING_AUTHORITY")}"
if [[ "$MODE" == "CLOUD" ]]; then
  prompt_choice SUBSCRIPTION_BILLING_AUTHORITY "Autoridad de suscripciones" \
    "ALGOBACK" "ALGOBACK"
else
  prompt_choice SUBSCRIPTION_BILLING_AUTHORITY "Autoridad de suscripciones" \
    "LOCAL" "LOCAL"
fi
if [[ "$SUBSCRIPTION_BILLING_AUTHORITY" == "ALGOBACK" ]]; then
  ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED="${ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED:-$(config_value ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED true)}"
  [[ "$ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED" == true || "$ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED" == false ]] \
    || prompt_fail "ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED debe ser true o false."
  ALGOBACK_BILLING_API_BASE_URL="${ALGOBACK_BILLING_API_BASE_URL:-$(config_value ALGOBACK_BILLING_API_BASE_URL 'https://api-dgii.algoback.com')}"
  prompt_value ALGOBACK_BILLING_API_BASE_URL "Origen del API AlgoBack" "https://api-dgii.algoback.com" valid_https_origin
  ALGOBACK_BILLING_MODAL_BASE_URL="${ALGOBACK_BILLING_MODAL_BASE_URL:-$(config_value ALGOBACK_BILLING_MODAL_BASE_URL "$ALGOBACK_BILLING_API_BASE_URL")}"
  prompt_value ALGOBACK_BILLING_MODAL_BASE_URL "Origen público del modal AlgoBack" "$ALGOBACK_BILLING_API_BASE_URL" valid_https_origin
  ALGOBACK_BILLING_API_BASE_URL="${ALGOBACK_BILLING_API_BASE_URL%/}"
  ALGOBACK_BILLING_MODAL_BASE_URL="${ALGOBACK_BILLING_MODAL_BASE_URL%/}"
  ALGOBACK_BILLING_API_BASE_URL="${ALGOBACK_BILLING_API_BASE_URL,,}"
  ALGOBACK_BILLING_MODAL_BASE_URL="${ALGOBACK_BILLING_MODAL_BASE_URL,,}"
  for algoback_origin in "$ALGOBACK_BILLING_API_BASE_URL" "$ALGOBACK_BILLING_MODAL_BASE_URL"; do
    if [[ "$algoback_origin" == "$FRONTEND_ORIGIN" || "$algoback_origin" == "$FRONTEND_API_BASE_URL" ]]; then
      prompt_fail "El origen AlgoBack no puede apuntar al frontend/API de AlgoCrédito: $algoback_origin"
    fi
  done
  prompt_secret ALGOBACK_BILLING_API_KEY "API key S2S de AlgoBack"
  prompt_secret ALGOBACK_BILLING_HMAC_SECRET "secreto HMAC S2S de AlgoBack"
else
  ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=false
  ALGOBACK_BILLING_API_BASE_URL=""
  ALGOBACK_BILLING_MODAL_BASE_URL=""
  ALGOBACK_BILLING_API_KEY=""
  ALGOBACK_BILLING_HMAC_SECRET=""
fi

NODE_MAJOR="${NODE_MAJOR:-$(config_value NODE_MAJOR 24)}"
SSH_PORT="${SSH_PORT:-$(config_value SSH_PORT 22)}"
prompt_value SSH_PORT "Puerto SSH en uso" "$SSH_PORT" valid_port \
  "Se abre en el cortafuegos. Cerrarlo por error deja el servidor inaccesible."

DATABASE_MODE="${DATABASE_MODE:-$(config_value DATABASE_MODE '')}"
prompt_choice DATABASE_MODE "PostgreSQL" "local remote" "local"

prompt_section "Certificado TLS" "Nginx es el único punto público."
CERTBOT_ENABLED="${CERTBOT_ENABLED:-$(config_value CERTBOT_ENABLED '')}"
prompt_yes_no CERTBOT_ENABLED "¿Emitir certificado con Certbot (Let's Encrypt)?" true
if [[ "$CERTBOT_ENABLED" == "true" ]]; then
  CERTBOT_EMAIL="${CERTBOT_EMAIL:-$(config_value CERTBOT_EMAIL '')}"
  prompt_value CERTBOT_EMAIL "Correo para avisos de caducidad" "" valid_email \
    "Let's Encrypt avisa ahí si la renovación falla."
  CERTBOT_STAGING="${CERTBOT_STAGING:-$(config_value CERTBOT_STAGING '')}"
  prompt_yes_no CERTBOT_STAGING \
    "¿Usar el entorno de pruebas de Let's Encrypt?" false
  TLS_CERTIFICATE_PATH=""
  TLS_PRIVATE_KEY_PATH=""
else
  # Con certificado propio, la convención es /etc/ssl/<app>/, que también
  # cambia si cambia el nombre de la instancia.
  TLS_CERTIFICATE_PATH="${TLS_CERTIFICATE_PATH:-$(config_value TLS_CERTIFICATE_PATH '')}"
  prompt_value TLS_CERTIFICATE_PATH "Ruta del certificado" \
    "$APP_TLS_DIR/fullchain.pem" valid_absolute_path
  TLS_PRIVATE_KEY_PATH="${TLS_PRIVATE_KEY_PATH:-$(config_value TLS_PRIVATE_KEY_PATH '')}"
  prompt_value TLS_PRIVATE_KEY_PATH "Ruta de la llave privada" \
    "$APP_TLS_DIR/privkey.pem" valid_absolute_path
  CERTBOT_STAGING=false
fi

MANAGE_FIREWALL="${MANAGE_FIREWALL:-$(config_value MANAGE_FIREWALL '')}"
prompt_yes_no MANAGE_FIREWALL \
  "¿Configurar el cortafuegos (ufw) con 80, 443 y SSH?" true

MANAGE_SWAP="${MANAGE_SWAP:-$(config_value MANAGE_SWAP '')}"
prompt_yes_no MANAGE_SWAP \
  "¿Crear 4 GB de swap si la VM tiene menos de 8 GB de RAM?" true

SINGLE_TENANT_NAME="${SINGLE_TENANT_NAME:-$(config_value SINGLE_TENANT_NAME '')}"
CONFIGURED_TENANT_ID="${CONFIGURED_TENANT_ID:-$(config_value SINGLE_TENANT_ID '')}"
if [[ "$MODE" == "ON_PREMISES" ]]; then
  prompt_section "Empresa única" \
    "En modo On-Premises toda la instalación atiende a una sola empresa."
  prompt_value SINGLE_TENANT_NAME "Nombre de la empresa" \
    "${SINGLE_TENANT_NAME:-$APP_DISPLAY_NAME}" valid_display_name
fi
SINGLE_TENANT_NAME="${SINGLE_TENANT_NAME:-Finanzas Local}"

REMOTE_APP_DB_ROLE="${REMOTE_APP_DB_ROLE:-$(config_value REMOTE_APP_DB_ROLE "$APP_DB_APP_ROLE")}"
INTERNAL_PLATFORM_API_ENABLED="${INTERNAL_PLATFORM_API_ENABLED:-$(config_value INTERNAL_PLATFORM_API_ENABLED '')}"
INTERNAL_PLATFORM_CLIENT_ID="${INTERNAL_PLATFORM_CLIENT_ID:-$(config_value INTERNAL_PLATFORM_CLIENT_ID "$APP_SLUG-control-plane")}"

# ---------------------------------------------------------------------------
# Enlaces de la pantalla «Acerca de»: quién desarrolla, dónde pedir ayuda y
# dónde están los documentos legales. Todos opcionales y sin pregunta: lo que
# quede vacío simplemente no se enseña.
#
# Se toman del archivo de respuestas o de install.conf. Si la clave no aparece
# en ninguno de los dos se conserva la del .env instalado, para que repetir la
# instalación sin ellas no borre enlaces ya configurados. Escribir la clave
# vacía (VENDOR_URL=) sí la vacía.
# ---------------------------------------------------------------------------
ABOUT_URL_KEYS=(VENDOR_URL SUPPORT_HELP_URL SUPPORT_ISSUE_URL
  LEGAL_PRIVACY_URL LEGAL_TERMS_URL LEGAL_COOKIES_URL LEGAL_LICENSES_URL)
ABOUT_KEYS=("${ABOUT_URL_KEYS[@]}" SUPPORT_EMAIL)
for about_key in "${ABOUT_KEYS[@]}"; do
  if [[ -n "${!about_key+definida}" ]]; then
    about_value="${!about_key}"
  elif [[ -n "$CONFIG_FILE" && -r "$CONFIG_FILE" ]] \
       && grep -qE "^[[:space:]]*${about_key}[[:space:]]*=" "$CONFIG_FILE"; then
    about_value="$(config_value "$about_key" '')"
  elif [[ -r "$APP_ENV_FILE" ]]; then
    about_value="$(env_value "$APP_ENV_FILE" "$about_key")"
  else
    about_value=""
  fi
  # Sin espacios alrededor: un espacio final copiado de un correo no es parte
  # de la URL.
  about_value="${about_value#"${about_value%%[![:space:]]*}"}"
  about_value="${about_value%"${about_value##*[![:space:]]}"}"
  printf -v "$about_key" '%s' "$about_value"
done
for about_key in "${ABOUT_URL_KEYS[@]}"; do
  [[ -z "${!about_key}" ]] || valid_public_url "${!about_key}" \
    || { echo "$about_key inválida: ${!about_key}" >&2; exit 65; }
done
[[ -z "$SUPPORT_EMAIL" ]] || valid_email "$SUPPORT_EMAIL" \
  || { echo "SUPPORT_EMAIL inválido: $SUPPORT_EMAIL" >&2; exit 65; }

# ---------------------------------------------------------------------------
# Correo de plataforma: recuperación de contraseña y avisos de seguridad de la
# cuenta. Sin pregunta: por omisión queda `disabled` y la recuperación por
# correo no se ofrece. `spool` no se acepta: es solo de desarrollo y el API se
# niega a arrancar con él en producción.
#
# Misma precedencia que los enlaces de «Acerca de»: archivo de respuestas,
# install.conf o, si la clave no aparece en ninguno, lo que ya tenga el .env
# instalado. Así repetir la instalación no apaga un SMTP ya configurado.
#
# La contraseña SMTP es un secreto: nunca va en el archivo de respuestas. Se
# toma de la variable PLATFORM_SMTP_PASSWORD, del .env instalado o se pide
# oculta; en modo no interactivo, sin ella, la instalación se detiene.
# ---------------------------------------------------------------------------
PLATFORM_MAIL_KEYS=(PLATFORM_MAIL_MODE PLATFORM_SMTP_HOST PLATFORM_SMTP_PORT
  PLATFORM_SMTP_SECURE PLATFORM_SMTP_USERNAME PLATFORM_SMTP_FROM_EMAIL
  PLATFORM_SMTP_FROM_NAME)
for mail_key in "${PLATFORM_MAIL_KEYS[@]}"; do
  if [[ -n "${!mail_key+definida}" ]]; then
    mail_value="${!mail_key}"
  elif [[ -n "$CONFIG_FILE" && -r "$CONFIG_FILE" ]] \
       && grep -qE "^[[:space:]]*${mail_key}[[:space:]]*=" "$CONFIG_FILE"; then
    mail_value="$(config_value "$mail_key" '')"
  elif [[ -r "$APP_ENV_FILE" ]]; then
    mail_value="$(env_value "$APP_ENV_FILE" "$mail_key")"
  else
    mail_value=""
  fi
  mail_value="${mail_value#"${mail_value%%[![:space:]]*}"}"
  mail_value="${mail_value%"${mail_value##*[![:space:]]}"}"
  printf -v "$mail_key" '%s' "$mail_value"
done
PLATFORM_MAIL_MODE="${PLATFORM_MAIL_MODE:-disabled}"
PLATFORM_MAIL_MODE="${PLATFORM_MAIL_MODE,,}"
case "$PLATFORM_MAIL_MODE" in
  disabled) ;;
  smtp)
    PLATFORM_SMTP_HOST="${PLATFORM_SMTP_HOST,,}"
    PLATFORM_SMTP_PORT="${PLATFORM_SMTP_PORT:-587}"
    PLATFORM_SMTP_SECURE="${PLATFORM_SMTP_SECURE:-false}"
    PLATFORM_SMTP_SECURE="${PLATFORM_SMTP_SECURE,,}"
    PLATFORM_SMTP_FROM_NAME="${PLATFORM_SMTP_FROM_NAME:-$APP_DISPLAY_NAME}"
    [[ ${#PLATFORM_SMTP_HOST} -le 253 && "$PLATFORM_SMTP_HOST" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] \
      || { echo "PLATFORM_SMTP_HOST inválido: '$PLATFORM_SMTP_HOST' (solo el nombre del servidor)." >&2; exit 65; }
    [[ "$PLATFORM_SMTP_PORT" =~ ^[0-9]+$ ]] && (( PLATFORM_SMTP_PORT >= 1 && PLATFORM_SMTP_PORT <= 65535 )) \
      || { echo "PLATFORM_SMTP_PORT inválido: $PLATFORM_SMTP_PORT" >&2; exit 65; }
    [[ "$PLATFORM_SMTP_SECURE" == true || "$PLATFORM_SMTP_SECURE" == false ]] \
      || { echo "PLATFORM_SMTP_SECURE inválido: debe ser true (TLS directo, 465) o false (STARTTLS, 587)." >&2; exit 65; }
    valid_email "$PLATFORM_SMTP_FROM_EMAIL" 2>/dev/null \
      || { echo "PLATFORM_SMTP_FROM_EMAIL inválido: '$PLATFORM_SMTP_FROM_EMAIL'" >&2; exit 65; }
    [[ "$PLATFORM_SMTP_FROM_NAME" != *[$'\r\n']* && ${#PLATFORM_SMTP_FROM_NAME} -le 120 ]] \
      || { echo "PLATFORM_SMTP_FROM_NAME inválido: una sola línea de hasta 120 caracteres." >&2; exit 65; }
    [[ "$PLATFORM_SMTP_USERNAME" != *[$'\r\n']* ]] \
      || { echo "PLATFORM_SMTP_USERNAME inválido." >&2; exit 65; }
    if [[ -n "$PLATFORM_SMTP_USERNAME" ]]; then
      if [[ -z "${PLATFORM_SMTP_PASSWORD:-}" && -r "$APP_ENV_FILE" ]]; then
        PLATFORM_SMTP_PASSWORD="$(env_value "$APP_ENV_FILE" PLATFORM_SMTP_PASSWORD)"
      fi
      PLATFORM_SMTP_PASSWORD="${PLATFORM_SMTP_PASSWORD:-}"
      prompt_secret PLATFORM_SMTP_PASSWORD "Contraseña SMTP de $PLATFORM_SMTP_USERNAME: "
      [[ -n "$PLATFORM_SMTP_PASSWORD" && "$PLATFORM_SMTP_PASSWORD" != *[$'\r\n']* ]] \
        || { echo "PLATFORM_SMTP_PASSWORD vacía o inválida." >&2; exit 65; }
    else
      PLATFORM_SMTP_PASSWORD=""
    fi
    ;;
  spool)
    echo "PLATFORM_MAIL_MODE=spool solo sirve para desarrollo; usa disabled o smtp." >&2
    exit 65
    ;;
  *)
    echo "PLATFORM_MAIL_MODE inválido: '$PLATFORM_MAIL_MODE' (disabled o smtp)." >&2
    exit 65
    ;;
esac
if [[ "$PLATFORM_MAIL_MODE" != smtp ]]; then
  # Sin SMTP no se escribe nada más: un valor viejo inválido haría fallar
  # la lectura de la configuración de correo en el API.
  PLATFORM_SMTP_HOST="" PLATFORM_SMTP_PORT="" PLATFORM_SMTP_SECURE=""
  PLATFORM_SMTP_USERNAME="" PLATFORM_SMTP_PASSWORD=""
  PLATFORM_SMTP_FROM_EMAIL="" PLATFORM_SMTP_FROM_NAME=""
fi

case "$MODE" in
  CLOUD) TENANCY_MODE=MULTI_TENANT ;;
  ON_PREMISES) TENANCY_MODE=SINGLE_TENANT ;;
  *) echo "DEPLOYMENT_MODE inválido." >&2; exit 65 ;;
esac
[[ "$DATABASE_MODE" == "local" || "$DATABASE_MODE" == "remote" ]] \
  || { echo "DATABASE_MODE debe ser local o remote." >&2; exit 65; }
[[ "$CERTBOT_ENABLED" == "true" || "$CERTBOT_ENABLED" == "false" ]] \
  || { echo "CERTBOT_ENABLED debe ser true o false." >&2; exit 65; }
[[ "$CERTBOT_STAGING" == "true" || "$CERTBOT_STAGING" == "false" ]] \
  || { echo "CERTBOT_STAGING debe ser true o false." >&2; exit 65; }
[[ "$MANAGE_FIREWALL" == "true" || "$MANAGE_FIREWALL" == "false" ]] \
  || { echo "MANAGE_FIREWALL debe ser true o false." >&2; exit 65; }
[[ "$MANAGE_SWAP" == "true" || "$MANAGE_SWAP" == "false" ]] \
  || { echo "MANAGE_SWAP debe ser true o false." >&2; exit 65; }
[[ "$INTERNAL_PLATFORM_API_ENABLED" == "true" || "$INTERNAL_PLATFORM_API_ENABLED" == "false" ]] \
  || { echo "INTERNAL_PLATFORM_API_ENABLED debe ser true o false." >&2; exit 65; }
if [[ "$MODE" == "ON_PREMISES" ]]; then
  INTERNAL_PLATFORM_API_ENABLED=false
fi
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] \
  || { echo "DOMAIN inválido." >&2; exit 65; }
[[ "$NODE_MAJOR" =~ ^[0-9]+$ && "$NODE_MAJOR" -ge 24 ]] \
  || { echo "NODE_MAJOR debe ser 24 o una versión posterior elegida." >&2; exit 65; }
[[ "$SSH_PORT" =~ ^[0-9]+$ && "$SSH_PORT" -ge 1 && "$SSH_PORT" -le 65535 ]] \
  || { echo "SSH_PORT inválido." >&2; exit 65; }
if [[ "$CERTBOT_ENABLED" == "true" ]]; then
  [[ "$CERTBOT_EMAIL" == *@* ]] || { echo "CERTBOT_EMAIL inválido." >&2; exit 65; }
else
  [[ -n "$TLS_CERTIFICATE_PATH" && -n "$TLS_PRIVATE_KEY_PATH" ]] \
    || { echo "TLS manual requiere certificado y llave." >&2; exit 65; }
fi

EXISTING_APP_ENV="$APP_ENV_FILE"
EXISTING_MIGRATION_ENV="$APP_MIGRATION_ENV_FILE"
if [[ -r "$EXISTING_APP_ENV" ]]; then
  existing_mode="$(env_value "$EXISTING_APP_ENV" DEPLOYMENT_MODE)"
  existing_tenancy="$(env_value "$EXISTING_APP_ENV" TENANCY_MODE)"
  [[ "$existing_mode" == "$MODE" && "$existing_tenancy" == "$TENANCY_MODE" ]] || {
    echo "No se permite cambiar modalidad durante una reinstalación." >&2
    exit 65
  }
  existing_domain="$(url_component "$(env_value "$EXISTING_APP_ENV" WEB_URL)" hostname)"
  [[ "$existing_domain" == "$DOMAIN" ]] || {
    echo "DOMAIN no coincide con instalación existente." >&2
    exit 65
  }
  JWT_SECRET="$(env_value "$EXISTING_APP_ENV" JWT_SECRET)"
  REFRESH_TOKEN_PEPPER="$(env_value "$EXISTING_APP_ENV" REFRESH_TOKEN_PEPPER)"
  MFA_ENCRYPTION_KEY="$(env_value "$EXISTING_APP_ENV" MFA_ENCRYPTION_KEY)"
  APP_DATABASE_URL="$(env_value "$EXISTING_APP_ENV" DATABASE_URL)"
  ON_PREMISES_SETUP_TOKEN="$(env_value "$EXISTING_APP_ENV" ON_PREMISES_SETUP_TOKEN)"
  SINGLE_TENANT_ID="$(env_value "$EXISTING_APP_ENV" SINGLE_TENANT_ID)"
  existing_internal_enabled="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_API_ENABLED)"
  if [[ -n "$existing_internal_enabled" ]]; then
    INTERNAL_PLATFORM_API_ENABLED="$existing_internal_enabled"
  fi
  INTERNAL_PLATFORM_CLIENT_ID="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_CLIENT_ID)"
  INTERNAL_PLATFORM_CURRENT_KEY_ID="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_CURRENT_KEY_ID)"
  INTERNAL_PLATFORM_CURRENT_SECRET="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_CURRENT_SECRET)"
  INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT)"
  INTERNAL_PLATFORM_PREVIOUS_KEY_ID="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_PREVIOUS_KEY_ID)"
  INTERNAL_PLATFORM_PREVIOUS_SECRET="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_PREVIOUS_SECRET)"
  INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT="$(env_value "$EXISTING_APP_ENV" INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT)"
  if [[ "$MODE" == "ON_PREMISES" ]]; then
    if [[ -n "$CONFIGURED_TENANT_ID" && "$CONFIGURED_TENANT_ID" != "$SINGLE_TENANT_ID" ]]; then
      echo "SINGLE_TENANT_ID no coincide con instalación existente." >&2
      exit 65
    fi
    SINGLE_TENANT_NAME="$(env_value "$EXISTING_APP_ENV" SINGLE_TENANT_NAME)"
  fi
  existing_db_ssl="$(env_value "$EXISTING_APP_ENV" DB_SSL)"
  if [[ "$DATABASE_MODE" == "local" && "$existing_db_ssl" != "disable" ]] \
    || [[ "$DATABASE_MODE" == "remote" && "$existing_db_ssl" != "require" ]]; then
    echo "DATABASE_MODE no coincide con instalación existente." >&2
    exit 65
  fi
  [[ -r "$EXISTING_MIGRATION_ENV" ]] || {
    if [[ "$INSTALL_RESUME_KIND" == "PARTIAL" || "$INSTALL_RESUME_KIND" == "UPGRADE_RESUME" ]] \
       && [[ -n "${APP_MIGRATION_DATABASE_URL:-}" ]]; then
      echo "migration.env aún no existe; se reutiliza credencial root-only de reanudación."
    else
      echo "Falta migration.env y no existe credencial segura para reanudar." >&2
      exit 66
    fi
  }
  if [[ -r "$EXISTING_MIGRATION_ENV" ]]; then
    APP_MIGRATION_DATABASE_URL="$(
      env_value "$EXISTING_MIGRATION_ENV" MIGRATION_DATABASE_URL
    )"
  fi
  # Una instalación anterior puede no tener rol de respaldo: nació antes de
  # que existiera. Si falta, se genera uno y Ansible lo crea.
  EXISTING_BACKUP_ENV="$APP_ETC_DIR/backup.env"
  if [[ -r "$EXISTING_BACKUP_ENV" ]]; then
    DB_BACKUP_PASSWORD="$(
      url_component "$(env_value "$EXISTING_BACKUP_ENV" DATABASE_URL)" password
    )"
  fi
  [[ -n "${DB_BACKUP_PASSWORD:-}" ]] || DB_BACKUP_PASSWORD="$(random_base64url 32)"
else
  JWT_SECRET="${JWT_SECRET:-$(random_base64url 64)}"
  REFRESH_TOKEN_PEPPER="${REFRESH_TOKEN_PEPPER:-$(random_base64url 64)}"
  MFA_ENCRYPTION_KEY="${MFA_ENCRYPTION_KEY:-$(random_base64url 32)}"
  SINGLE_TENANT_ID="${SINGLE_TENANT_ID:-$CONFIGURED_TENANT_ID}"
  ON_PREMISES_SETUP_TOKEN="${ON_PREMISES_SETUP_TOKEN:-}"
  INTERNAL_PLATFORM_CURRENT_KEY_ID="${INTERNAL_PLATFORM_CURRENT_KEY_ID:-}"
  INTERNAL_PLATFORM_CURRENT_SECRET="${INTERNAL_PLATFORM_CURRENT_SECRET:-}"
  INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT="${INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT:-}"
  INTERNAL_PLATFORM_PREVIOUS_KEY_ID="${INTERNAL_PLATFORM_PREVIOUS_KEY_ID:-}"
  INTERNAL_PLATFORM_PREVIOUS_SECRET="${INTERNAL_PLATFORM_PREVIOUS_SECRET:-}"
  INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT="${INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT:-}"

  if [[ "$MODE" == "ON_PREMISES" ]]; then
    [[ -n "$SINGLE_TENANT_ID" ]] || SINGLE_TENANT_ID="$(new_uuid)"
    ON_PREMISES_SETUP_TOKEN="${ON_PREMISES_SETUP_TOKEN:-${APP_ON_PREMISES_SETUP_TOKEN:-}}"
    prompt_secret ON_PREMISES_SETUP_TOKEN \
      "Token inicial del owner (32+ caracteres; guárdalo): "
    [[ ${#ON_PREMISES_SETUP_TOKEN} -ge 32 ]] || {
      echo "Token inicial requiere 32 caracteres o más." >&2
      exit 65
    }
  fi

  if [[ "$DATABASE_MODE" == "local" ]]; then
    DB_APP_PASSWORD="${DB_APP_PASSWORD:-$(random_base64url 32)}"
    DB_MIGRATION_PASSWORD="${DB_MIGRATION_PASSWORD:-$(random_base64url 32)}"
    # El respaldo usa un rol propio, capaz de leer las filas de todas las
    # empresas. El de la aplicación no puede, y su volcado saldría vacío.
    DB_BACKUP_PASSWORD="${DB_BACKUP_PASSWORD:-$(random_base64url 32)}"
    APP_DATABASE_URL="${APP_DATABASE_URL:-postgresql://${APP_DB_APP_ROLE}:${DB_APP_PASSWORD}@127.0.0.1:5432/${APP_DB_NAME}}"
    APP_MIGRATION_DATABASE_URL="${APP_MIGRATION_DATABASE_URL:-postgresql://${APP_DB_MIGRATION_ROLE}:${DB_MIGRATION_PASSWORD}@127.0.0.1:5432/${APP_DB_NAME}}"
  else
    APP_DATABASE_URL="${APP_DATABASE_URL:-}"
    APP_MIGRATION_DATABASE_URL="${APP_MIGRATION_DATABASE_URL:-}"
    prompt_section "PostgreSQL remoto" \
      "Las URL llevan credenciales: se piden ocultas y no se guardan en el archivo de respuestas."
    prompt_secret APP_DATABASE_URL "URL de runtime (postgresql://...)"
    prompt_secret APP_MIGRATION_DATABASE_URL "URL de migraciones (postgresql://...)"
    # ---------------------------------------------------------------------
    # La tercera credencial: la del respaldo.
    #
    # Con base local el playbook crea el rol de respaldo y arma su URL solo.
    # Con base remota no puede: el servidor de base de datos no es esta
    # máquina y aquí no se administran sus roles. Sin pedirla, el archivo
    # backup.env quedaba con una variable sin definir y el respaldo nocturno
    # fallaba cada noche en un servidor que por lo demás funcionaba.
    #
    # Tiene que ser un rol distinto del de runtime y con BYPASSRLS: el volcado
    # lee las filas de todas las empresas y el rol de la aplicación, por
    # diseño, solo ve las de la suya. Un pg_dump con el rol equivocado no
    # falla: sale casi vacío, y eso solo se descubre al restaurar.
    # ---------------------------------------------------------------------
    APP_BACKUP_DATABASE_URL="${APP_BACKUP_DATABASE_URL:-}"
    prompt_secret APP_BACKUP_DATABASE_URL "URL de respaldo (rol con BYPASSRLS)"
    valid_postgres_url "$APP_DATABASE_URL" \
      || { echo "La URL de runtime no es válida." >&2; exit 65; }
    valid_postgres_url "$APP_MIGRATION_DATABASE_URL" \
      || { echo "La URL de migraciones no es válida." >&2; exit 65; }
    valid_postgres_url "$APP_BACKUP_DATABASE_URL" \
      || { echo "La URL de respaldo no es válida." >&2; exit 65; }
    if [[ "$(url_component "$APP_BACKUP_DATABASE_URL" username)" \
          == "$(url_component "$APP_DATABASE_URL" username)" ]]; then
      echo "El rol de respaldo no puede ser el mismo que el de runtime:" >&2
      echo "  el de la aplicación no debe poder saltarse RLS." >&2
      exit 65
    fi
  fi
fi

if [[ "$MODE" == "ON_PREMISES" ]]; then
  INTERNAL_PLATFORM_API_ENABLED=false
fi
if [[ "$INTERNAL_PLATFORM_API_ENABLED" == "true" ]]; then
  [[ -n "$INTERNAL_PLATFORM_CLIENT_ID" ]] \
    || INTERNAL_PLATFORM_CLIENT_ID="$APP_SLUG-control-plane"
  [[ -n "$INTERNAL_PLATFORM_CURRENT_KEY_ID" ]] \
    || INTERNAL_PLATFORM_CURRENT_KEY_ID="control-$(date -u +%Y%m%d)"
  [[ -n "$INTERNAL_PLATFORM_CURRENT_SECRET" ]] \
    || INTERNAL_PLATFORM_CURRENT_SECRET="${APP_INTERNAL_PLATFORM_SECRET:-$(random_base64url 32)}"
  [[ -n "$INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT" ]] \
    || INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT="$(future_iso_date 365)"
fi

DB_APP_USER="$(url_component "$APP_DATABASE_URL" username)"
if [[ "$DATABASE_MODE" == "local" ]]; then
  DB_APP_PASSWORD="$(url_component "$APP_DATABASE_URL" password)"
  DB_MIGRATION_PASSWORD="$(url_component "$APP_MIGRATION_DATABASE_URL" password)"
else
  DB_APP_PASSWORD=""
  DB_MIGRATION_PASSWORD=""
  DB_BACKUP_PASSWORD=""
  [[ "$DB_APP_USER" == "$REMOTE_APP_DB_ROLE" ]] || {
    echo "REMOTE_APP_DB_ROLE no coincide con usuario de DATABASE_URL." >&2
    exit 65
  }
fi
[[ "$DB_APP_USER" =~ ^[a-z_][a-z0-9_]*$ ]] || {
  echo "Usuario runtime PostgreSQL inválido." >&2
  exit 65
}

# Versión e identidad del release, tal como las fijó el paquete: la versión de
# package.json y la huella de su contenido. Antes de tocar nada se comprueba
# que el paquete está íntegro.
if [[ -f "$PROJECT_ROOT/RELEASE.json" ]]; then
  app_package_verify "$PROJECT_ROOT" || exit 65
fi
if [[ -f "$PROJECT_ROOT/RELEASE.json" ]]; then
  PACKAGE_VERSION="$(app_package_field "$PROJECT_ROOT" version)"
  RELEASE_ID="$(app_package_field "$PROJECT_ROOT" releaseId)"
else
  # Solo en las pruebas del instalador (--dry-run con APP_INSTALL_SELFTEST),
  # que recorren el árbol de fuentes: nunca instala nada.
  PACKAGE_VERSION="$(app_require_consistent_version "$PROJECT_ROOT")" || exit 65
  RELEASE_ID="$PACKAGE_VERSION-selftest"
fi
[[ "$PACKAGE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$RELEASE_ID" == "$PACKAGE_VERSION"-* ]] || {
  echo "RELEASE.json no declara versión y releaseId válidos." >&2
  exit 65
}

# La version de esquema que trae este paquete: el numero mas alto de la cadena
# de migraciones. El backend la compara con la base al arrancar y al reportar
# salud, asi que tiene que salir de los archivos y no de un numero escrito a
# mano, que se queda viejo en cuanto se anade una migracion.
LATEST_SCHEMA_VERSION="$(
  ls "$PROJECT_ROOT/database" |
    sed -nE 's/^algocredito_upgrade_0*([0-9]+).*\.sql$/\1/p' |
    sort -n | tail -1
)"
[[ "$LATEST_SCHEMA_VERSION" =~ ^[0-9]+$ ]] ||
  fail "No se pudo determinar la version de esquema del paquete."

install_current_schema_version() {
  local database_url="${APP_MIGRATION_DATABASE_URL:-}"
  if [[ -z "$database_url" && -r "$APP_MIGRATION_ENV_FILE" ]]; then
    database_url="$(env_value "$APP_MIGRATION_ENV_FILE" MIGRATION_DATABASE_URL)"
  fi
  [[ -n "$database_url" ]] || return 1
  command -v psql >/dev/null 2>&1 || return 1
  psql "$database_url" -X -Atqc \
    "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL
                 THEN 0 ELSE (SELECT coalesce(max(version),0) FROM schema_migrations) END" \
    2>/dev/null
}

install_complete_stage() {
  INSTALL_STATE_LAST_COMPLETED="$1"
  INSTALL_STATE_LAST_FAILED=""
  install_state_write "$INSTALL_STATE_VALUE"
  INSTALL_CURRENT_STAGE="after_$1"
  install_state_test_interrupt "$1"
}

install_write_anchor() {
  local temporary existing_slug
  if [[ -e "$APP_INSTANCE_ANCHOR" ]]; then
    [[ -f "$APP_INSTANCE_ANCHOR" && ! -L "$APP_INSTANCE_ANCHOR" ]] || {
      echo "Ancla existente no es archivo regular; no se sobrescribirá." >&2
      return 73
    }
    existing_slug="$(sed -nE 's/^APP_SLUG=([a-z0-9]+)$/\1/p' "$APP_INSTANCE_ANCHOR" | head -1)"
    [[ "$existing_slug" == "$APP_SLUG" ]] || {
      echo "Ancla existente pertenece a '$existing_slug'; no se sobrescribirá." >&2
      return 65
    }
    return 0
  fi
  temporary="$(mktemp "${APP_INSTANCE_ANCHOR}.XXXXXX")"
  cat >"$temporary" <<ANCHOR
# Identidad de esta instancia. Lo leen todos los scripts de operación.
# No lo edites a mano: cambiar nombre exige migración explícita.
APP_SLUG=$APP_SLUG
APP_DISPLAY_NAME=$APP_DISPLAY_NAME
ANCHOR
  chmod 0644 "$temporary"
  chown root:root "$temporary"
  mv -- "$temporary" "$APP_INSTANCE_ANCHOR"
}

install_persist_resume_secrets() {
  local name
  for name in "${INSTALL_RESUME_SECRET_NAMES[@]}"; do
    install_state_secret_save "$name" "${!name:-}"
  done
}

export LATEST_SCHEMA_VERSION
export MODE TENANCY_MODE DOMAIN FRONTEND_ORIGIN FRONTEND_API_BASE_URL API_DOMAIN
export SUBSCRIPTION_BILLING_AUTHORITY ALGOBACK_BILLING_API_BASE_URL
export ALGOBACK_BILLING_MODAL_BASE_URL ALGOBACK_BILLING_API_KEY
export ALGOBACK_BILLING_HMAC_SECRET ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED
export NODE_MAJOR DATABASE_MODE
export CERTBOT_ENABLED CERTBOT_EMAIL CERTBOT_STAGING
export TLS_CERTIFICATE_PATH TLS_PRIVATE_KEY_PATH MANAGE_FIREWALL MANAGE_SWAP SSH_PORT
export SINGLE_TENANT_ID SINGLE_TENANT_NAME ON_PREMISES_SETUP_TOKEN
export DB_BACKUP_PASSWORD
export JWT_SECRET REFRESH_TOKEN_PEPPER MFA_ENCRYPTION_KEY
export INTERNAL_PLATFORM_API_ENABLED INTERNAL_PLATFORM_CLIENT_ID
export "${ABOUT_KEYS[@]}"
export "${PLATFORM_MAIL_KEYS[@]}" PLATFORM_SMTP_PASSWORD
export INTERNAL_PLATFORM_CURRENT_KEY_ID INTERNAL_PLATFORM_CURRENT_SECRET
export INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT
export INTERNAL_PLATFORM_PREVIOUS_KEY_ID INTERNAL_PLATFORM_PREVIOUS_SECRET
export INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT
APP_DATABASE_URL="$APP_DATABASE_URL"
APP_MIGRATION_DATABASE_URL="$APP_MIGRATION_DATABASE_URL"
APP_BACKUP_DATABASE_URL="$APP_BACKUP_DATABASE_URL"
export APP_DATABASE_URL APP_MIGRATION_DATABASE_URL APP_BACKUP_DATABASE_URL
export APP_DATABASE_URL APP_MIGRATION_DATABASE_URL
export APP_BACKUP_DATABASE_URL
export DB_APP_USER DB_APP_PASSWORD DB_MIGRATION_PASSWORD
export PROJECT_ROOT RELEASE_ID PACKAGE_VERSION

# ---------------------------------------------------------------------------
# El ancla de identidad
#
# Un archivo diminuto en una ruta neutra que nunca se renombra. Resuelve el
# problema de huevo y gallina: la configuración vive en /etc/<nombre>, y sin
# saber el nombre no se puede encontrar. Es lo primero que leen todos los
# scripts operativos.
#
# Se escribe de forma atómica para que un corte a mitad no deje una instalación
# sin identidad y, por tanto, sin forma de encontrar su propia configuración.
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Todo lo de arriba resuelve y valida. A partir de aquí se escribe.
#
# El corte está aquí a propósito: es el último punto en el que este script no
# ha tocado nada. `--dry-run` muestra qué haría y se detiene, que es lo que
# hacía falta para poder comprobar sobre un servidor en producción antes de
# dejarle cambiar algo.
#
# El resumen se imprime siempre, no solo en dry-run: una instalación que no
# dice qué modalidad detectó es una en la que un valor equivocado pasa
# inadvertido hasta que rompe algo.
# ---------------------------------------------------------------------------
echo
echo "Configuración resuelta"
echo "----------------------"
printf '  %-26s %s\n' "Instancia:"        "$APP_SLUG ($APP_DISPLAY_NAME)"
case "$INSTALL_RESUME_KIND" in
  PARTIAL|UPGRADE_RESUME) execution_label="REANUDACIÓN DE ESTADO PARCIAL" ;;
  INSTALLED) execution_label="ACTUALIZACIÓN DE INSTALACIÓN VALIDADA" ;;
  *)
    if [[ "$INSTALL_LEGACY_CANDIDATE" == "true" ]]; then
      execution_label="INSTALACIÓN HEREDADA PENDIENTE DE VALIDAR"
    else
      execution_label="INSTALACIÓN NUEVA"
    fi
    ;;
esac
printf '  %-26s %s\n' "Tipo de ejecución:" "$execution_label"
printf '  %-26s %s\n' "Estado persistente:" \
  "$([[ "$INSTALL_STATE_PRESENT" == "true" ]] && echo "$INSTALL_ORIGINAL_STATE" || echo 'aún no creado')"
printf '  %-26s %s\n' "Modalidad:"        "$MODE"
printf '  %-26s %s\n' "Multiempresa:"     "$TENANCY_MODE"
printf '  %-26s %s\n' "Dominio:"          "$DOMAIN"
printf '  %-26s %s\n' "API del frontend:" "$FRONTEND_API_BASE_URL"
printf '  %-26s %s\n' "Billing SaaS:"      "$SUBSCRIPTION_BILLING_AUTHORITY"
if [[ "$SUBSCRIPTION_BILLING_AUTHORITY" == "ALGOBACK" ]]; then
  printf '  %-26s %s\n' "Contrato API W actualizado:" "$ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED"
  printf '  %-26s %s\n' "API de AlgoBack:" "$ALGOBACK_BILLING_API_BASE_URL"
  printf '  %-26s %s\n' "Modal de pagos:" "$ALGOBACK_BILLING_MODAL_BASE_URL"
fi
printf '  %-26s %s\n' "PostgreSQL:"       "$DATABASE_MODE"
printf '  %-26s %s\n' "Node.js:"          "$NODE_MAJOR"
printf '  %-26s %s\n' "Certbot:"          \
  "$CERTBOT_ENABLED$([[ "$CERTBOT_STAGING" == "true" ]] && echo ' (PRUEBAS)' || true)"
printf '  %-26s %s\n' "Firewall gestionado:" "$MANAGE_FIREWALL (SSH en $SSH_PORT)"
printf '  %-26s %s\n' "Swap gestionado:"     "$MANAGE_SWAP (4 GB si RAM < 8 GB)"
# Públicos: se muestran para poder revisarlos antes de instalar.
for about_key in "${ABOUT_KEYS[@]}"; do
  printf '  %-26s %s\n' "$about_key:" "${!about_key:-(no se muestra)}"
done
if [[ "$PLATFORM_MAIL_MODE" == smtp ]]; then
  printf '  %-26s %s\n' "Correo de plataforma:" \
    "smtp $PLATFORM_SMTP_HOST:$PLATFORM_SMTP_PORT ($([[ "$PLATFORM_SMTP_SECURE" == true ]] && echo 'TLS directo' || echo 'STARTTLS'))"
  printf '  %-26s %s\n' "Remitente:" "$PLATFORM_SMTP_FROM_NAME <$PLATFORM_SMTP_FROM_EMAIL>"
  printf '  %-26s %s\n' "Autenticación SMTP:" \
    "$([[ -n "$PLATFORM_SMTP_USERNAME" ]] && echo "$PLATFORM_SMTP_USERNAME (contraseña configurada)" || echo 'sin autenticación')"
else
  printf '  %-26s %s\n' "Correo de plataforma:" "disabled (sin recuperación de contraseña por correo)"
fi
printf '  %-26s %s\n' "Release:"          "$RELEASE_ID"
printf '  %-26s %s\n' "Esquema del paquete:" "v$LATEST_SCHEMA_VERSION"
printf '  %-26s %s\n' "Respuestas:"       "${ANSWERS_FILE:-ninguna}"
printf '  %-26s %s\n' "install.conf:"     "${CONFIG_FILE:-no se usa}"

# Instalación nueva/parcial: requisitos externos. INSTALLED: preflight completo
# de actualización, porque herramientas administradas ya deben existir.
PREFLIGHT_MODE=--install
[[ "$INSTALL_RESUME_KIND" == "INSTALLED" || "$INSTALL_RESUME_KIND" == "UPGRADE_RESUME" ]] \
  && PREFLIGHT_MODE=--update
PREFLIGHT_MANAGE_SWAP="$MANAGE_SWAP" \
APP_PREFLIGHT_SELFTEST="$([[ "$INSTALL_SELFTEST" == "true" ]] && echo 1 || echo 0)" \
  "$SCRIPT_DIR/preflight.sh" "$PREFLIGHT_MODE"

if [[ "$DRY_RUN" == "true" ]]; then
  echo
  echo "--dry-run: no se cambió nada."
  echo "  No se escribió el ancla, ni el entorno, ni se instalaron paquetes,"
  echo "  ni se ejecutó Ansible, ni se tocó la base de datos."
  echo "  Revisa los valores de arriba y repite sin --dry-run cuando cuadren."
  exit 0
fi

# Mismo cerrojo que deploy/rollback. Impide dos writers de releases, esquema y
# state file. Se adquiere después de dry-run para que éste siga sin modificar.
INSTALL_LOCK="${INSTALL_LOCK:-/run/lock/$APP_SLUG-deploy.lock}"
install -d -o root -g root -m 0755 "$(dirname -- "$INSTALL_LOCK")"
exec 8>"$INSTALL_LOCK"
flock -n 8 || {
  echo "Ya existe instalación, despliegue o rollback en ejecución." >&2
  exit 75
}

# Estado pudo cambiar mientras se resolvían respuestas antes del cerrojo.
state_snapshot="${INSTALL_ORIGINAL_STATE:-ABSENT}"
if [[ -e "$APP_INSTALL_STATE_FILE" ]]; then
  install_state_load
  state_after_lock="$INSTALL_STATE_VALUE"
else
  state_after_lock=ABSENT
fi
[[ "$state_snapshot" == "$state_after_lock" ]] || {
  echo "Estado cambió durante preparación ($state_snapshot -> $state_after_lock). Repite comando." >&2
  exit 75
}

INSTALL_STATE_RELEASE_INTENT="$RELEASE_ID"
INSTALL_STATE_ATTEMPT_STARTED_AT="$(install_state_now)"
schema_before_attempt="$(install_current_schema_version 2>/dev/null || true)"
[[ -z "$schema_before_attempt" ]] || INSTALL_STATE_SCHEMA_BEFORE="$schema_before_attempt"
INSTALL_STATE_SCHEMA_AFTER="${INSTALL_STATE_SCHEMA_BEFORE:-}"

if [[ "$INSTALL_STATE_PRESENT" == "true" ]]; then
  case "$INSTALL_ORIGINAL_STATE" in
    INSTALLED)
      INSTALL_STATE_OPERATION="UPGRADE"
      install_state_write UPGRADING
      ;;
    UPGRADING)
      INSTALL_STATE_OPERATION="UPGRADE"
      INSTALL_STATE_LAST_FAILED="previous_attempt_interrupted"
      install_state_write FAILED_PARTIAL
      install_state_write UPGRADING
      ;;
    *)
      if [[ "${INSTALL_STATE_OPERATION:-}" == "UPGRADE" ]]; then
        INSTALL_STATE_OPERATION="UPGRADE"
        [[ "$INSTALL_STATE_VALUE" == "FAILED_PARTIAL" ]] \
          || { INSTALL_STATE_LAST_FAILED="previous_attempt_interrupted"; install_state_write FAILED_PARTIAL; }
        install_state_write UPGRADING
      else
        INSTALL_STATE_OPERATION="RESUME"
        [[ "$INSTALL_STATE_VALUE" == "FAILED_PARTIAL" ]] \
          || { INSTALL_STATE_LAST_FAILED="previous_attempt_interrupted"; install_state_write FAILED_PARTIAL; }
        install_state_write BOOTSTRAPPING
      fi
      ;;
  esac
elif [[ "$INSTALL_LEGACY_CANDIDATE" == "true" ]]; then
  INSTALL_STATE_OPERATION="UPGRADE"
  INSTALL_CURRENT_STAGE="legacy_installation_verification"
  if [[ -r "$APP_ENV_FILE" && -L "$APP_CURRENT_LINK" ]] \
     && EXPECTED_NODE_MAJOR="$NODE_MAJOR" "$SCRIPT_DIR/verify.sh"; then
    INSTALL_STATE_LAST_COMPLETED="legacy_installation_adopted"
    install_state_write INSTALLED
    install_state_write UPGRADING
  else
    INSTALL_STATE_OPERATION="RESUME"
    INSTALL_STATE_LAST_FAILED="legacy_installation_not_verified"
    install_state_write FAILED_PARTIAL
    install_state_write BOOTSTRAPPING
    echo "Instalación heredada no superó verificación; se reparará como parcial."
  fi
else
  INSTALL_STATE_OPERATION="INSTALL"
  install_state_write NEW
  install_state_write BOOTSTRAPPING
fi
INSTALL_STATE_TRACKING=true

INSTALL_CURRENT_STAGE="persist_resume_secrets"
install_persist_resume_secrets
install_complete_stage secrets_persisted

INSTALL_CURRENT_STAGE="write_identity_anchor"
install_write_anchor
install_complete_stage identity_anchor_written

# Único paso imperativo previo a Ansible. Instala motor de provisioning,
# no runtime ni servicios de aplicación. Repetible durante reanudación.
INSTALL_CURRENT_STAGE="bootstrap_dependencies"
"$SCRIPT_DIR/bootstrap-install.sh" --node-major "$NODE_MAJOR"
install_complete_stage bootstrap_complete

if [[ "$INSTALL_STATE_VALUE" == "BOOTSTRAPPING" ]]; then
  install_state_write INSTALLING
fi

INSTALL_CURRENT_STAGE="generate_ansible_variables"
VARS_FILE="$(mktemp "/tmp/$APP_SLUG-ansible-vars.XXXXXX.json")"
python3 >"$VARS_FILE" <<'PY'
import json
import os
import sys

def value(name, default=""):
    return os.environ.get(name, default)

payload = {
    "app_deployment_mode": value("MODE"),
    "app_tenancy_mode": value("TENANCY_MODE"),
    "app_domain": value("DOMAIN"),
    "app_frontend_origin": value("FRONTEND_ORIGIN"),
    "app_frontend_api_base_url": value("FRONTEND_API_BASE_URL"),
    "app_api_domain": value("API_DOMAIN"),
    "app_subscription_billing_authority": value("SUBSCRIPTION_BILLING_AUTHORITY"),
    "app_algoback_updated_contract_enabled": value("ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED") == "true",
    "app_algoback_billing_api_base_url": value("ALGOBACK_BILLING_API_BASE_URL"),
    "app_algoback_billing_modal_base_url": value("ALGOBACK_BILLING_MODAL_BASE_URL"),
    "app_algoback_billing_api_key": value("ALGOBACK_BILLING_API_KEY"),
    "app_algoback_billing_hmac_secret": value("ALGOBACK_BILLING_HMAC_SECRET"),
    "app_node_major": int(value("NODE_MAJOR")),
    "app_database_mode": value("DATABASE_MODE"),
    "app_certbot_enabled": value("CERTBOT_ENABLED") == "true",
    "app_certbot_email": value("CERTBOT_EMAIL"),
    "app_certbot_staging": value("CERTBOT_STAGING") == "true",
    "app_tls_certificate_path": value("TLS_CERTIFICATE_PATH"),
    "app_tls_private_key_path": value("TLS_PRIVATE_KEY_PATH"),
    "app_manage_firewall": value("MANAGE_FIREWALL") == "true",
    "app_manage_swap": value("MANAGE_SWAP") == "true",
    "app_ssh_port": int(value("SSH_PORT")),
    "app_single_tenant_id": value("SINGLE_TENANT_ID"),
    "app_single_tenant_name": value("SINGLE_TENANT_NAME"),
    "app_on_premises_setup_token": value("ON_PREMISES_SETUP_TOKEN"),
    "app_jwt_secret": value("JWT_SECRET"),
    "app_refresh_token_pepper": value("REFRESH_TOKEN_PEPPER"),
    "app_mfa_encryption_key": value("MFA_ENCRYPTION_KEY"),
    "app_internal_platform_api_enabled": value("INTERNAL_PLATFORM_API_ENABLED") == "true",
    "app_internal_platform_client_id": value("INTERNAL_PLATFORM_CLIENT_ID"),
    "app_internal_platform_current_key_id": value("INTERNAL_PLATFORM_CURRENT_KEY_ID"),
    "app_internal_platform_current_secret": value("INTERNAL_PLATFORM_CURRENT_SECRET"),
    "app_internal_platform_current_secret_expires_at": value("INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT"),
    "app_internal_platform_previous_key_id": value("INTERNAL_PLATFORM_PREVIOUS_KEY_ID"),
    "app_internal_platform_previous_secret": value("INTERNAL_PLATFORM_PREVIOUS_SECRET"),
    "app_internal_platform_previous_secret_expires_at": value("INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT"),
    "app_db_app_user": value("DB_APP_USER"),
    "app_db_app_password": value("DB_APP_PASSWORD"),
    "app_db_migration_password": value("DB_MIGRATION_PASSWORD"),
    "app_db_backup_password": value("DB_BACKUP_PASSWORD"),
    "app_remote_backup_database_url": value("APP_BACKUP_DATABASE_URL"),
    "app_remote_database_url": value("APP_DATABASE_URL"),
    "app_remote_migration_database_url": value("APP_MIGRATION_DATABASE_URL"),
    "app_source_root": value("PROJECT_ROOT"),
    "app_release_id": value("RELEASE_ID"),
    "app_package_version": value("PACKAGE_VERSION"),
    # La identidad de la instancia. Todas las rutas, el usuario del sistema,
    # la base de datos y las unidades de systemd se derivan de aquí.
    "app_slug": value("APP_SLUG"),
    "app_display_name": value("APP_DISPLAY_NAME"),
    # Enlaces opcionales de «Acerca de»; vacíos no se escriben en el .env.
    "app_vendor_url": value("VENDOR_URL"),
    "app_support_help_url": value("SUPPORT_HELP_URL"),
    "app_support_email": value("SUPPORT_EMAIL"),
    "app_support_issue_url": value("SUPPORT_ISSUE_URL"),
    "app_legal_privacy_url": value("LEGAL_PRIVACY_URL"),
    "app_legal_terms_url": value("LEGAL_TERMS_URL"),
    "app_legal_cookies_url": value("LEGAL_COOKIES_URL"),
    "app_legal_licenses_url": value("LEGAL_LICENSES_URL"),
    # Correo de plataforma. Con disabled la plantilla solo escribe el modo.
    "app_platform_mail_mode": value("PLATFORM_MAIL_MODE", "disabled"),
    "app_platform_smtp_host": value("PLATFORM_SMTP_HOST"),
    "app_platform_smtp_port": int(value("PLATFORM_SMTP_PORT") or 587),
    "app_platform_smtp_secure": value("PLATFORM_SMTP_SECURE") == "true",
    "app_platform_smtp_username": value("PLATFORM_SMTP_USERNAME"),
    "app_platform_smtp_password": value("PLATFORM_SMTP_PASSWORD"),
    "app_platform_smtp_from_email": value("PLATFORM_SMTP_FROM_EMAIL"),
    "app_platform_smtp_from_name": value("PLATFORM_SMTP_FROM_NAME"),
    # La version de esquema que traera esta instalacion, leida de la propia
    # cadena de migraciones del paquete. No se escribe a mano en ningun sitio:
    # anadir una migracion nueva la sube sola.
    "app_expected_schema_version": int(value("LATEST_SCHEMA_VERSION")),
}
json.dump(payload, sys.stdout)
PY
chmod 0600 "$VARS_FILE"
install_complete_stage ansible_variables_ready

INSTALL_CURRENT_STAGE="install_ansible_collections"
ansible-galaxy collection install \
  --requirements-file "$ANSIBLE_DIR/requirements.yml"
install_complete_stage ansible_collections_ready

INSTALL_CURRENT_STAGE="ansible_provisioning"
ANSIBLE_CONFIG="$ANSIBLE_DIR/ansible.cfg" \
  ansible-playbook \
  --inventory "$ANSIBLE_DIR/inventory/localhost.ini" \
  "$ANSIBLE_DIR/site.yml" \
  --extra-vars "@$VARS_FILE"
install_complete_stage provisioning_complete

# ---------------------------------------------------------------------------
# Archivo de respuestas
#
# Guarda lo que se contestó para poder repetir la instalación idéntica. Los
# secretos quedan fuera **siempre**: un archivo con la contraseña de la base y
# el pepper de los refresh tokens acabaría en un repositorio o en un correo.
# Con `--answers` se repite configuración pública. Durante instalación parcial,
# secretos sobreviven en almacén root-only hasta verificación final.
# ---------------------------------------------------------------------------
INSTALL_CURRENT_STAGE="save_answers"
if [[ -n "$SAVE_ANSWERS_FILE" ]]; then
  answers_temporary="$(mktemp "${SAVE_ANSWERS_FILE}.XXXXXX")"
  {
    printf '# Respuestas de instalación de %s (%s).\n' "$APP_DISPLAY_NAME" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '# Reutilizable con: sudo install.sh --answers <este archivo>\n'
    printf '# No contiene ningún secreto: se generan o se piden al instalar.\n\n'
    printf 'APP_SLUG=%s\n' "$APP_SLUG"
    printf 'APP_DISPLAY_NAME=%s\n' "$APP_DISPLAY_NAME"
    printf 'DEPLOYMENT_MODE=%s\n' "$MODE"
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'FRONTEND_API_BASE_URL=%s\n' "$FRONTEND_API_BASE_URL"
    printf 'ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=%s\n' "$ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED"
    printf 'SUBSCRIPTION_BILLING_AUTHORITY=%s\n' "$SUBSCRIPTION_BILLING_AUTHORITY"
    printf 'ALGOBACK_BILLING_API_BASE_URL=%s\n' "$ALGOBACK_BILLING_API_BASE_URL"
    printf 'ALGOBACK_BILLING_MODAL_BASE_URL=%s\n' "$ALGOBACK_BILLING_MODAL_BASE_URL"
    printf 'NODE_MAJOR=%s\n' "$NODE_MAJOR"
    printf 'DATABASE_MODE=%s\n' "$DATABASE_MODE"
    printf 'CERTBOT_ENABLED=%s\n' "$CERTBOT_ENABLED"
    printf 'CERTBOT_EMAIL=%s\n' "$CERTBOT_EMAIL"
    printf 'CERTBOT_STAGING=%s\n' "$CERTBOT_STAGING"
    printf 'TLS_CERTIFICATE_PATH=%s\n' "$TLS_CERTIFICATE_PATH"
    printf 'TLS_PRIVATE_KEY_PATH=%s\n' "$TLS_PRIVATE_KEY_PATH"
    printf 'MANAGE_FIREWALL=%s\n' "$MANAGE_FIREWALL"
    printf 'MANAGE_SWAP=%s\n' "$MANAGE_SWAP"
    printf 'SSH_PORT=%s\n' "$SSH_PORT"
    printf 'SINGLE_TENANT_NAME=%s\n' "$SINGLE_TENANT_NAME"
    printf 'INTERNAL_PLATFORM_API_ENABLED=%s\n' "$INTERNAL_PLATFORM_API_ENABLED"
    printf 'INTERNAL_PLATFORM_CLIENT_ID=%s\n' "$INTERNAL_PLATFORM_CLIENT_ID"
    for about_key in "${ABOUT_KEYS[@]}"; do
      printf '%s=%s\n' "$about_key" "${!about_key}"
    done
    # Sin PLATFORM_SMTP_PASSWORD: se pasa por entorno o se conserva del .env.
    for mail_key in "${PLATFORM_MAIL_KEYS[@]}"; do
      printf '%s=%s\n' "$mail_key" "${!mail_key}"
    done
  } >"$answers_temporary"
  chmod 0600 "$answers_temporary"
  mv -f "$answers_temporary" "$SAVE_ANSWERS_FILE"
  echo "Respuestas guardadas en $SAVE_ANSWERS_FILE (sin secretos)."
fi
install_complete_stage answers_processed

# Ansible también verifica. Este segundo pase pertenece al state machine:
# INSTALLED solo se confirma si estado externo continúa sano al regresar del
# playbook y si esquema coincide exactamente con release intentado.
INSTALL_CURRENT_STAGE="final_verification"
EXPECTED_NODE_MAJOR="$NODE_MAJOR" "$SCRIPT_DIR/verify.sh"
install_complete_stage final_verification_complete

INSTALL_CURRENT_STAGE="schema_validation"
schema_after_install="$(install_current_schema_version 2>/dev/null || true)"
[[ "$schema_after_install" =~ ^[0-9]+$ ]] || {
  echo "No se pudo comprobar versión final del esquema." >&2
  exit 69
}
INSTALL_STATE_SCHEMA_AFTER="$schema_after_install"
[[ "$schema_after_install" == "$LATEST_SCHEMA_VERSION" ]] || {
  echo "Esquema final v$schema_after_install; release exige v$LATEST_SCHEMA_VERSION." >&2
  exit 69
}
INSTALL_STATE_LAST_COMPLETED="schema_validated"
INSTALL_STATE_LAST_FAILED=""
install_state_write INSTALLED
INSTALL_FINISHED=true

# Huella de la plataforma aplicada: update.sh la compara para avisar si
# el árbol nuevo trae cambios de Ansible o plantillas que requieren install.sh.
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
if [[ "$DRY_RUN" != "true" ]]; then
  app_platform_record "$(cd -- "$SCRIPT_DIR/.." && pwd)" "$APP_OPT_DIR/shared/platform.json" \
    || echo "AVISO: no se pudo registrar la huella de plataforma; update.sh no podrá avisar de cambios de plataforma." >&2
fi

# Solo se eliminan archivos con marca y nombres creados por instalador.
install_state_secret_cleanup "${INSTALL_RESUME_SECRET_NAMES[@]}"

echo
echo "$APP_DISPLAY_NAME instalado: https://$DOMAIN"
echo
echo "  Identidad:   $APP_SLUG"
echo "  Config:      $APP_ENV_FILE"
echo "  Releases:    $APP_OPT_DIR/{backend,frontend}/releases"
echo "  Base:        $APP_DB_NAME"
echo "  Servicios:   $APP_API_UNIT, $APP_BACKUP_TIMER"
echo
echo "Verificación: sudo EXPECTED_NODE_MAJOR=$NODE_MAJOR $SCRIPT_DIR/verify.sh"
echo "Estado:       sudo $APP_LIB_DIR/status.sh"
if [[ "$MODE" == "ON_PREMISES" ]]; then
  echo
  echo "Primer owner: abre https://$DOMAIN/acceso y usa el token que proporcionaste."
  echo "El token no se mostró ni quedó registrado en ningún log."
fi
