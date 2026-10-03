#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/locale.sh
source "$SCRIPT_DIR/lib/locale.sh"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=components/backend.sh
source "$SCRIPT_DIR/components/backend.sh"

APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
EXPECTED_NODE_MAJOR="${EXPECTED_NODE_MAJOR:-$(cat $APP_ETC_DIR/node-major 2>/dev/null || printf '24')}"
TEMP_FILES=()

cleanup() {
  local status=$?
  if ((${#TEMP_FILES[@]})); then
    rm -f -- "${TEMP_FILES[@]}"
  fi
  unset DATABASE_URL
  exit "$status"
}
trap cleanup EXIT INT TERM

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Aviso: se dice, se cuenta y no detiene la verificación.
#
# Hasta ahora aquí todo era fatal. Eso convertía cualquier decisión operativa
# —por ejemplo llevar los respaldos a nivel de máquina virtual en vez de con el
# temporizador local— en una instalación declarada rota. Y como este script
# corre **después** de migrar y activar, la consecuencia no era un aviso: era
# un despliegue que ya había tocado la base y se declaraba fallido.
#
# Lo que no puede volver a pasar es que un mismo requisito se clasifique de
# una forma en preflight.sh y de otra aquí. Ese desajuste, no la severidad, es
# lo que producía el orden malo.
# ---------------------------------------------------------------------------
AVISOS=0
warn() {
  echo "AVISO: $*" >&2
  AVISOS=$((AVISOS + 1))
}

# ---------------------------------------------------------------------------
# Alcance: verify.sh [all|frontend|backend|database|platform]. Sin argumento,
# todo, como siempre. Cada alcance comprueba lo suyo; `all` los recorre todos
# y es lo que usan la instalación y update.sh.
# ---------------------------------------------------------------------------
SCOPE="${1:-all}"
case "$SCOPE" in
  all|frontend|backend|database|platform) ;;
  -h|--help)
    echo "Uso: verify.sh [all|frontend|backend|database|platform]"
    exit 0 ;;
  *) fail "Alcance desconocido: $SCOPE (all, frontend, backend, database o platform)." ;;
esac
in_scope() { [[ "$SCOPE" == all || "$SCOPE" == "$1" ]]; }

# APP_VERIFY_SELFTEST=1 solo salta la comprobación de Debian y locale, para
# ejercitar los alcances en pruebas con comandos simulados.
if [[ "${APP_VERIFY_SELFTEST:-}" != "1" ]]; then
  [[ -r /etc/os-release ]] || fail "No se encontró /etc/os-release."
  # shellcheck disable=SC1091
  source /etc/os-release
  [[ "${ID:-}" == "debian" ]] || fail "Sistema no soportado: ${ID:-desconocido}."
  [[ "${VERSION_ID%%.*}" =~ ^(12|13)$ ]] || fail "Debian ${VERSION_ID:-?} no soportado."

  locale_config_issues="$(app_locale_file_issues /etc/default/locale)"
  [[ -z "$locale_config_issues" ]] \
    || fail "/etc/default/locale contiene valores inválidos: ${locale_config_issues//$'\n'/, }."
  locale_stderr="$(mktemp)"
  TEMP_FILES+=("$locale_stderr")
  if locale charmap >/dev/null 2>"$locale_stderr"; then
    locale_status=0
  else
    locale_status=$?
  fi
  (( locale_status == 0 )) || fail "Locale operativo falló con exit code $locale_status."
  if grep -Eqi 'setting locale failed|warning:.*locale|cannot set.*locale' "$locale_stderr"; then
    fail "El entorno todavía genera warnings de locale."
  fi

fi

[[ -r "$APP_ENV" ]] || fail "No se puede leer $APP_ENV."
permission="$(stat -c '%a' "$APP_ENV")"
[[ "$permission" == "640" || "$permission" == "600" ]] \
  || fail "$APP_ENV tiene permisos inseguros: $permission."

set -a
# shellcheck disable=SC1090
source "$APP_ENV"
set +a

[[ "${HOST:-}" == "127.0.0.1" ]] || fail "HOST debe ser 127.0.0.1."
[[ "${NODE_ENV:-}" == "production" ]] || fail "NODE_ENV debe ser production."
[[ "${MALWARE_SCANNER:-}" == "clamdscan" ]] || fail "ClamAV no está habilitado."
[[ "${SUBSCRIPTION_BILLING_AUTHORITY:-}" == LOCAL \
   || "${SUBSCRIPTION_BILLING_AUTHORITY:-}" == ALGOBACK ]] \
  || fail "SUBSCRIPTION_BILLING_AUTHORITY debe ser LOCAL o ALGOBACK."
[[ "${BILLING_PROVIDER:-}" == NONE ]] \
  || fail "BILLING_PROVIDER debe ser NONE; AlgoCredito no cobra billing web directamente."
if [[ "${DEPLOYMENT_MODE:-}" == CLOUD ]]; then
  [[ "$SUBSCRIPTION_BILLING_AUTHORITY" == ALGOBACK ]] \
    || fail "CLOUD requiere SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK."
elif [[ "${DEPLOYMENT_MODE:-}" == ON_PREMISES ]]; then
  [[ "$SUBSCRIPTION_BILLING_AUTHORITY" == LOCAL ]] \
    || fail "ON_PREMISES requiere SUBSCRIPTION_BILLING_AUTHORITY=LOCAL."
fi
if [[ "$SUBSCRIPTION_BILLING_AUTHORITY" == ALGOBACK ]]; then
  ALGOBACK_BILLING_API_KEY="${ALGOBACK_BILLING_API_KEY:-}"
  ALGOBACK_BILLING_HMAC_SECRET="${ALGOBACK_BILLING_HMAC_SECRET:-}"
  [[ "${ALGOBACK_BILLING_API_BASE_URL:-}" =~ ^https://[A-Za-z0-9.-]+$ ]] \
    || fail "ALGOBACK_BILLING_API_BASE_URL debe ser un origen HTTPS exacto."
  [[ "${ALGOBACK_BILLING_MODAL_BASE_URL:-}" =~ ^https://[A-Za-z0-9.-]+$ ]] \
    || fail "ALGOBACK_BILLING_MODAL_BASE_URL debe ser un origen HTTPS exacto."
  [[ "${ALGOBACK_BILLING_API_BASE_URL,,}" != "${WEB_URL,,}" \
     && "${ALGOBACK_BILLING_API_BASE_URL,,}" != "${FRONTEND_API_BASE_URL,,}" \
     && "${ALGOBACK_BILLING_MODAL_BASE_URL,,}" != "${WEB_URL,,}" \
     && "${ALGOBACK_BILLING_MODAL_BASE_URL,,}" != "${FRONTEND_API_BASE_URL,,}" ]] \
    || fail "Los orígenes AlgoBack no pueden apuntar al frontend/API de AlgoCrédito."
  [[ ${#ALGOBACK_BILLING_API_KEY} -ge 16 && ${#ALGOBACK_BILLING_HMAC_SECRET} -ge 32 ]] \
    || fail "Credenciales S2S AlgoBack incompletas."
fi
: "${CLAMAV_CONFIG_PATH:=/etc/clamav/clamd.conf}"
: "${CLAMAV_DATABASE_PATH:=/var/lib/clamav}"
: "${CLAMAV_MAX_SIGNATURE_AGE_HOURS:=72}"
[[ "$CLAMAV_CONFIG_PATH" == /* ]] || fail "CLAMAV_CONFIG_PATH debe ser absoluta."
[[ "$CLAMAV_DATABASE_PATH" == /* ]] || fail "CLAMAV_DATABASE_PATH debe ser absoluta."
[[ "$CLAMAV_MAX_SIGNATURE_AGE_HOURS" =~ ^[0-9]+$ ]] \
  || fail "CLAMAV_MAX_SIGNATURE_AGE_HOURS debe ser numérico."
# shellcheck source=lib/compatibility.sh
source "$SCRIPT_DIR/lib/compatibility.sh"

backup_timer_detect() {
  [[ -z "${BACKUP_TIMER_HEALTH_REQUIRED:-}" ]] || return 0
  # El temporizador de respaldo se comprueba como cualquier otro servicio. No
  # estaba en esta lista, y una instalación pasó meses verificándose «correcta»
  # sin que nada respaldara la base.
  # Aviso y no error, la misma política que preflight.sh: desplegar sin respaldo
  # automático es una decisión legítima de quien opera, y este script no es quien
  # debe tomarla. Se dice claro y se sigue.
  # `grep -q` al final de una tubería es una trampa con `set -o pipefail`.
  #
  # grep sale en cuanto encuentra la primera coincidencia; systemctl, que sigue
  # escribiendo, muere con SIGPIPE; y `pipefail` hace que la tubería entera
  # devuelva error **habiendo encontrado lo que buscaba**. El resultado era que
  # un temporizador instalado y habilitado se informaba como inexistente.
  #
  # Se captura la salida primero y se busca después: sin tubería, no hay SIGPIPE.
  UNIDADES_RESPALDO="$(systemctl list-unit-files "${APP_SLUG}-backup.timer" 2>/dev/null || true)"
  if grep -q "${APP_SLUG}-backup.timer" <<< "$UNIDADES_RESPALDO"; then
    if systemctl is-enabled --quiet ${APP_SLUG}-backup.timer; then
      systemctl is-active --quiet ${APP_SLUG}-backup.timer \
        || fail "${APP_SLUG}-backup.timer está habilitado pero no activo."
      BACKUP_TIMER_HEALTH_REQUIRED=true
    else
      warn "${APP_SLUG}-backup.timer no está habilitado: no correrá."
      BACKUP_TIMER_HEALTH_REQUIRED=false
    fi
  else
    warn "No existe ${APP_SLUG}-backup.timer: nada respalda esta instalación de forma automática."
    BACKUP_TIMER_HEALTH_REQUIRED=false
  fi
}

# ---------------------------------------------------------------------------
# Plataforma: Node.js, Nginx, ClamAV y su servicio de firmas, unidad systemd,
# almacenamiento privado. Lo instala y mantiene install.sh.
# ---------------------------------------------------------------------------
verify_platform() {
  command -v clamdscan >/dev/null || fail "clamdscan no está instalado."
  command -v freshclam >/dev/null || fail "freshclam no está instalado."

  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  [[ "$node_major" == "$EXPECTED_NODE_MAJOR" ]] \
    || fail "Node.js major esperado $EXPECTED_NODE_MAJOR; encontrado $node_major."

  systemctl is-active --quiet nginx || fail "Nginx no está activo."
  systemctl is-active --quiet clamav-daemon || fail "clamav-daemon no está activo."
  systemctl is-active --quiet clamav-freshclam || fail "clamav-freshclam no está activo."
  backup_timer_detect
  systemctl is-enabled --quiet nginx || fail "Nginx no está habilitado."
  systemctl is-enabled --quiet clamav-daemon || fail "clamav-daemon no está habilitado."
  systemctl is-enabled --quiet clamav-freshclam || fail "clamav-freshclam no está habilitado."

  systemd-analyze verify /etc/systemd/system/${APP_SLUG}-api.service >/dev/null
  nginx -t >/dev/null 2>&1 || fail "Configuración Nginx inválida."

  detected_socket="$(awk '$1 == "LocalSocket" { print $2; exit }' "$CLAMAV_CONFIG_PATH")"
  [[ "$detected_socket" == /* ]] || fail "No se detectó LocalSocket en clamd.conf."
  clamav_socket="${CLAMAV_SOCKET:-$detected_socket}"
  [[ "$clamav_socket" == "$detected_socket" ]] \
    || fail "CLAMAV_SOCKET no coincide con LocalSocket de clamd.conf."
  [[ -S "$clamav_socket" ]] || fail "Socket ClamAV inexistente."
  sudo -u "$APP_USER" test -r "$clamav_socket" \
    || fail "Usuario $APP_USER no puede leer socket ClamAV."
  sudo -u "$APP_USER" test -w "$clamav_socket" \
    || fail "Usuario $APP_USER no puede usar socket ClamAV."

  for directory in $APP_STATE_DIR/tmp $APP_STATE_DIR/private-files; do
    sudo -u "$APP_USER" test -r "$directory" \
      || fail "Usuario $APP_USER no puede leer $directory."
    sudo -u "$APP_USER" test -w "$directory" \
      || fail "Usuario $APP_USER no puede escribir $directory."
    sudo -u "$APP_USER" test -x "$directory" \
      || fail "Usuario $APP_USER no puede acceder a $directory."
  done

  find_valid_clamav_database() {
    local family="$1" candidate
    for candidate in \
      "$CLAMAV_DATABASE_PATH/$family.cvd" \
      "$CLAMAV_DATABASE_PATH/$family.cld"; do
      if [[ -f "$candidate" && -s "$candidate" ]] \
         && sudo -u clamav test -r "$candidate"; then
        printf '%s\n' "$candidate"
        return 0
      fi
    done
    return 1
  }

  main_signature="$(find_valid_clamav_database main || true)"
  daily_signature="$(find_valid_clamav_database daily || true)"
  [[ -n "$main_signature" ]] \
    || fail "Base main de ClamAV ausente, vacía o ilegible para clamav."
  [[ -n "$daily_signature" ]] \
    || fail "Base daily de ClamAV ausente, vacía o ilegible para clamav."

  # main cambia poco y su mtime no representa vigencia. daily sí es la fuente
  # correcta para aplicar el máximo de antigüedad configurado.
  signature_epoch="$(stat -c '%Y' "$daily_signature")"
  current_epoch="$(date +%s)"
  signature_age_seconds=$((current_epoch - signature_epoch))
  ((signature_age_seconds < 0)) && signature_age_seconds=0
  ((signature_age_seconds <= CLAMAV_MAX_SIGNATURE_AGE_HOURS * 3600)) \
    || fail "Firmas ClamAV desactualizadas."

  clean_file="$(mktemp $APP_STATE_DIR/tmp/clamav-clean-check.XXXXXX)"
  eicar_file="$(mktemp $APP_STATE_DIR/tmp/clamav-eicar-check.XXXXXX)"
  TEMP_FILES+=("$clean_file" "$eicar_file")
  printf '%s ClamAV clean health check\n' "$APP_DISPLAY_NAME" >"$clean_file"
  printf '%s%s' \
    'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-' \
    'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*' >"$eicar_file"
  chown "$APP_USER:$APP_USER" "$clean_file" "$eicar_file"
  chmod 0600 "$clean_file" "$eicar_file"

  sudo -u "$APP_USER" clamdscan \
    "--config-file=$CLAMAV_CONFIG_PATH" \
    --no-summary --stream "$clean_file" >/dev/null \
    || fail "ClamAV rechazó un archivo limpio."

  set +e
  eicar_output="$(
    sudo -u "$APP_USER" clamdscan \
      "--config-file=$CLAMAV_CONFIG_PATH" \
      --no-summary --stream "$eicar_file" 2>&1
  )"
  eicar_status=$?
  set -e
  [[ "$eicar_status" -eq 1 && "$eicar_output" == *FOUND* ]] \
    || fail "ClamAV no detectó el archivo EICAR."


  [[ -d $APP_STATE_DIR/private-files ]] || fail "Almacenamiento privado ausente."
  echo "OK plataforma: Node.js, Nginx, ClamAV, systemd y almacenamiento."
}

# ---------------------------------------------------------------------------
# Backend: servicio, puerto solo local, health directo y por Nginx, escáner,
# release completo y compatible con el esquema aplicado, modo de despliegue.
# ---------------------------------------------------------------------------
verify_backend() {
  systemctl is-active --quiet ${APP_SLUG}-api || fail "${APP_SLUG}-api no está activo."
  systemctl is-enabled --quiet ${APP_SLUG}-api || fail "${APP_SLUG}-api no está habilitado."
  # Los puertos en escucha se capturan una vez y se consultan dos veces: sin
  # tubería no hay SIGPIPE, y además no se llama a `ss` dos veces seguidas
  # arriesgando que la respuesta cambie entre una y otra.
  PUERTOS_EN_ESCUCHA="$(ss -ltnH | awk '{print $4}' || true)"
  grep -Eq "^127\\.0\\.0\\.1:${PORT:-3000}$" <<< "$PUERTOS_EN_ESCUCHA" \
    || fail "Backend no escucha en 127.0.0.1:${PORT:-3000}."
  if grep -Eq "^(0\\.0\\.0\\.0|\\[::\\]|\\*):${PORT:-3000}$" <<< "$PUERTOS_EN_ESCUCHA"; then
    fail "Backend expuesto públicamente en puerto ${PORT:-3000}."
  fi

  backend_health_request_is_ready "http://127.0.0.1:${PORT:-3000}/api/health" \
    || fail "Healthcheck directo falló."

  domain="$(node -e 'console.log(new URL(process.env.WEB_URL).hostname)')"
  frontend_api_base_url="${FRONTEND_API_BASE_URL:-$WEB_URL}"
  api_domain="$(FRONTEND_API_BASE_URL="$frontend_api_base_url" node -e \
    'console.log(new URL(process.env.FRONTEND_API_BASE_URL).hostname)')"
  tls_options=()
  [[ "${VERIFY_TLS_INSECURE:-false}" == "true" ]] && tls_options+=(--insecure)
  backend_health_request_is_ready "https://$api_domain/api/health" \
    "${tls_options[@]}" --resolve "$api_domain:443:127.0.0.1" \
    || fail "Healthcheck HTTPS por Nginx falló."

  curl --silent --show-error --fail \
    "http://127.0.0.1:${PORT:-3000}/api/health/scanner" |
    node -e '
      let value = "";
      process.stdin.on("data", chunk => value += chunk);
      process.stdin.on("end", () => {
        const health = JSON.parse(value);
        if (health.status !== "ok" || health.scanner !== "available") process.exit(1);
      });
    ' || fail "Healthcheck específico de ClamAV falló."

  # Backend del release activo (o, antes de adoptarlo, del layout por
  # componente anterior), completo y dentro de su rango de esquema.
  [[ "$(app_layout_state)" != empty ]] || fail "No hay backend activo."
  [[ -f "$(app_layout_active_backend)/dist/server.js" ]] || fail "Backend compilado ausente."
  app_layout_active_ready || fail "El release activo está incompleto."
  local minimum maximum applied verdict
  IFS='|' read -r minimum maximum <<< "$(app_schema_range_of "$(app_layout_active_backend_metadata)")"
  applied="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    'SELECT coalesce(max(version),0) FROM schema_migrations' 2>/dev/null || true)"
  verdict="$(app_schema_verdict "$minimum" "$maximum" "$applied")"
  case "$verdict" in
    COMPATIBLE) ;;
    UNKNOWN) warn "Compatibilidad backend/esquema no verificable: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
    *) fail "Backend incompatible con PostgreSQL: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
  esac

  deployment_json="$(curl --silent --show-error --fail \
    "http://127.0.0.1:${PORT:-3000}/api/platform/config")"
  node -e '
    const value = JSON.parse(process.argv[1]);
    if (value.deploymentMode !== process.env.DEPLOYMENT_MODE) process.exit(1);
    if (value.tenancyMode !== process.env.TENANCY_MODE) process.exit(1);
    if (value.deploymentMode === "ON_PREMISES" && value.publicRegistrationEnabled) process.exit(1);
  ' "$deployment_json" || fail "Modo de despliegue reportado no coincide."

  echo "OK backend: servicio, health, escáner y esquema compatible."
}

# ---------------------------------------------------------------------------
# Frontend: release completo, servido por Nginx exactamente el index.html
# activo y runtime-config apuntando al API.
# ---------------------------------------------------------------------------
verify_frontend() {
  [[ "$(app_layout_state)" != empty ]] || fail "No hay frontend activo."
  [[ -f "$(app_layout_active_frontend)/index.html" ]] || fail "Frontend compilado ausente."
  app_layout_active_ready || fail "El release activo está incompleto."
  domain="$(node -e 'console.log(new URL(process.env.WEB_URL).hostname)')"
  frontend_api_base_url="${FRONTEND_API_BASE_URL:-$WEB_URL}"
  tls_options=()
  [[ "${VERIFY_TLS_INSECURE:-false}" == "true" ]] && tls_options+=(--insecure)
  frontend_file="$(mktemp $APP_STATE_DIR/tmp/frontend-smoke.XXXXXX)"
  TEMP_FILES+=("$frontend_file")
  curl --silent --show-error --fail "${tls_options[@]}" \
    --resolve "$domain:443:127.0.0.1" \
    "https://$domain/" >"$frontend_file" \
    || fail "Smoke test del frontend falló."
  grep -q '<app-root' "$frontend_file" \
    || fail "Nginx no devolvió la aplicación Angular."

  runtime_config_file="$(mktemp $APP_STATE_DIR/tmp/runtime-config.XXXXXX)"
  TEMP_FILES+=("$runtime_config_file")
  curl --silent --show-error --fail "${tls_options[@]}" \
    --resolve "$domain:443:127.0.0.1" \
    "https://$domain/runtime-config.json" >"$runtime_config_file" \
    || fail "No se pudo leer runtime-config.json."
  RUNTIME_CONFIG_FILE="$runtime_config_file" EXPECTED_API_URL="$frontend_api_base_url/api" \
    node -e '
      const fs = require("node:fs");
      const value = JSON.parse(fs.readFileSync(process.env.RUNTIME_CONFIG_FILE, "utf8"));
      if (value.apiBaseUrl !== process.env.EXPECTED_API_URL) process.exit(1);
    ' || fail "runtime-config.json no apunta al FQDN configurado del API."

  cmp -s "$frontend_file" "$(app_layout_active_frontend)/index.html" \
    || fail "Nginx no sirve el index.html del frontend activo."
  echo "OK frontend: servido por Nginx y con runtime-config correcto."
}

# ---------------------------------------------------------------------------
# Base: conexión runtime, esquema igual al del release activo, rol de
# respaldo capaz de leerlo todo y, con temporizador, un respaldo real.
# ---------------------------------------------------------------------------
verify_database() {
  backup_timer_detect
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null \
    || fail "PostgreSQL no responde para usuario runtime."

  # Comprueba rol, grants actuales/futuros, SELECT RLS y un pg_dump real. Un
  # timer enabled no demuestra que su comando pueda leer organizations.
  APP_BACKUP_ENV_FILE="$APP_ETC_DIR/backup.env" \
    "$SCRIPT_DIR/verify-backup-access.sh" >/dev/null \
    || fail "Rol PostgreSQL de respaldo incompleto. Ejecuta verify-backup-access.sh para diagnóstico."

  if [[ "$BACKUP_TIMER_HEALTH_REQUIRED" == "true" ]]; then
    systemctl start "$APP_BACKUP_UNIT" \
      || fail "Servicio de respaldo falló. Revisa: journalctl -u $APP_BACKUP_UNIT -n 50"
    backup_result="$(systemctl show "$APP_BACKUP_UNIT" -p Result --value)"
    backup_exit="$(systemctl show "$APP_BACKUP_UNIT" -p ExecMainStatus --value)"
    [[ "$backup_result" == "success" && "$backup_exit" == "0" ]] \
      || fail "Servicio de respaldo terminó Result=$backup_result, exit=$backup_exit."
    [[ -r "$APP_BACKUP_STATUS_FILE" ]] || fail "Servicio terminó sin estado de respaldo."
    grep -Eq '"lastBackupOk"[[:space:]]*:[[:space:]]*true' "$APP_BACKUP_STATUS_FILE" \
      || fail "Último respaldo registrado no fue exitoso."
  fi

  local applied expected
  applied="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    'SELECT coalesce(max(version),0) FROM schema_migrations')"
  expected="$(app_release_schema_version "$(app_layout_active_database)" 2>/dev/null || true)"
  [[ -z "$expected" || "$applied" == "$expected" ]] \
    || fail "PostgreSQL en el esquema $applied; el release activo trae hasta $expected."
  echo "OK base: esquema $applied, rol de respaldo y respaldo verificados."
}

in_scope platform && verify_platform
in_scope database && verify_database
in_scope backend && verify_backend
in_scope frontend && verify_frontend

# Los avisos se repiten al final: en una salida larga, uno impreso a mitad se
# pierde, y «verificada» a secas se lee como que no había nada que mirar.
alcance="Instalación $APP_DISPLAY_NAME"
[[ "$SCOPE" == all ]] || alcance="$APP_DISPLAY_NAME ($SCOPE)"
if ((AVISOS > 0)); then
  echo "$alcance verificada, con $AVISOS aviso(s)."
  echo "  Revísalos arriba: no impiden funcionar, pero alguien los eligió."
else
  echo "$alcance verificada."
fi
if [[ "${DEPLOYMENT_MODE:-}" == "ON_PREMISES" && -n "${deployment_json:-}" ]]; then
  initial_setup="$(node -e \
    'console.log(JSON.parse(process.argv[1]).initialSetupRequired ? "yes" : "no")' \
    "$deployment_json")"
  if [[ "$initial_setup" == "yes" ]]; then
    echo "Pendiente: crear primer propietario en https://$domain/acceso."
  else
    echo "Primer propietario local ya configurado."
  fi
fi
