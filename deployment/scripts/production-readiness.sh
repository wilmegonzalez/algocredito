#!/usr/bin/env bash
# Gate local. Ejecuta pruebas controladas de ClamAV y un respaldo real.
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# Se carga explícitamente para que esta dependencia no quede oculta detrás de
# identity.sh y los validadores de arquitectura puedan comprobarla.
# shellcheck source=lib/locale.sh
source "$SCRIPT_DIR/lib/locale.sh"
# shellcheck source=lib/install-state.sh
source "$SCRIPT_DIR/lib/install-state.sh"
# shellcheck source=components/backend.sh
source "$SCRIPT_DIR/components/backend.sh"

GATE_CONFIG="${APP_GATE_CONFIG_FILE:-$APP_ETC_DIR/production-gate.conf}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
MIGRATION_ENV="${MIGRATION_ENV:-$APP_MIGRATION_ENV_FILE}"
EXTRA_UFW_RULES=()
PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0
TEMP_ROOT=""
CLAM_TEST_ROOT=""

usage() {
  cat <<'EOF'
Uso: sudo production-readiness.sh [--require-ufw-rule PUERTO/tcp]

Entrega PASS, WARN y FAIL. Cualquier FAIL devuelve código distinto de cero.
--require-ufw-rule puede repetirse para reglas propias que deban preservarse.
EOF
}

while (($#)); do
  case "$1" in
    --require-ufw-rule)
      [[ $# -ge 2 && "$2" =~ ^[0-9]{1,5}/(tcp|udp)$ ]] || {
        echo "Regla UFW inválida; usa PUERTO/tcp o PUERTO/udp." >&2
        exit 64
      }
      EXTRA_UFW_RULES+=("$2")
      shift 2
      ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; usage >&2; exit 64 ;;
  esac
done

pass() { printf 'PASS  %s\n' "$*"; PASS_COUNT=$((PASS_COUNT + 1)); }
warn() { printf 'WARN  %s\n' "$*"; WARN_COUNT=$((WARN_COUNT + 1)); }
fail() { printf 'FAIL  %s\n' "$*" >&2; FAIL_COUNT=$((FAIL_COUNT + 1)); }

cleanup() {
  local status=$?
  [[ -z "$TEMP_ROOT" ]] || rm -rf -- "$TEMP_ROOT"
  [[ -z "$CLAM_TEST_ROOT" ]] || rm -rf -- "$CLAM_TEST_ROOT"
  unset DATABASE_URL MIGRATION_DATABASE_URL JWT_SECRET REFRESH_TOKEN_PEPPER
  unset MFA_ENCRYPTION_KEY INTERNAL_PLATFORM_CURRENT_SECRET
  unset ALGOBACK_BILLING_API_KEY ALGOBACK_BILLING_HMAC_SECRET
  exit "$status"
}
trap cleanup EXIT INT TERM

safe_mode() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null
}

root_owned_secret() {
  local path="$1" mode owner
  [[ -f "$path" && ! -L "$path" ]] || return 1
  owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
  mode="$(safe_mode "$path")"
  [[ "$owner" == 0 && ("$mode" == 600 || "$mode" == 640) ]]
}

config_value() {
  local key="$1" default_value="${2:-}" value
  value="$(awk -F= -v wanted="$key" '$1 == wanted { sub(/^[^=]*=/, ""); print; exit }' "$GATE_CONFIG")"
  printf '%s' "${value:-$default_value}"
}

[[ $EUID -eq 0 ]] || { echo "Ejecuta Production Readiness Gate con sudo." >&2; exit 77; }
TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/$APP_SLUG-production-gate.XXXXXX")"

printf '%s Production Readiness Gate\n' "$APP_DISPLAY_NAME"
printf '%s\n' '================================='

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  if [[ "${ID:-}" == debian && "${VERSION_ID%%.*}" =~ ^(12|13)$ ]]; then
    pass "Debian $VERSION_ID soportado"
  else
    fail "Sistema no soportado: ${ID:-desconocido} ${VERSION_ID:-?}"
  fi
else
  fail "/etc/os-release ausente"
fi

if root_owned_secret "$GATE_CONFIG"; then
  pass "Configuración del gate protegida"
else
  fail "$GATE_CONFIG debe ser root-owned 0600/0640 y archivo regular"
fi

APP_GATE_DATABASE_MODE="$(config_value APP_GATE_DATABASE_MODE 2>/dev/null || true)"
APP_GATE_DOMAIN="$(config_value APP_GATE_DOMAIN 2>/dev/null || true)"
APP_GATE_API_DOMAIN="$(config_value APP_GATE_API_DOMAIN 2>/dev/null || true)"
APP_GATE_FRONTEND_API_BASE_URL="$(config_value APP_GATE_FRONTEND_API_BASE_URL 2>/dev/null || true)"
APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY="$(config_value APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY 2>/dev/null || true)"
APP_GATE_ALGOBACK_API_BASE_URL="$(config_value APP_GATE_ALGOBACK_API_BASE_URL 2>/dev/null || true)"
APP_GATE_ALGOBACK_MODAL_BASE_URL="$(config_value APP_GATE_ALGOBACK_MODAL_BASE_URL 2>/dev/null || true)"
APP_GATE_NODE_MAJOR="$(config_value APP_GATE_NODE_MAJOR 2>/dev/null || true)"
APP_GATE_EXPECTED_SCHEMA_VERSION="$(config_value APP_GATE_EXPECTED_SCHEMA_VERSION 2>/dev/null || true)"
APP_GATE_CERTBOT_ENABLED="$(config_value APP_GATE_CERTBOT_ENABLED 2>/dev/null || true)"
APP_GATE_TLS_CERTIFICATE_PATH="$(config_value APP_GATE_TLS_CERTIFICATE_PATH 2>/dev/null || true)"
APP_GATE_TLS_PRIVATE_KEY_PATH="$(config_value APP_GATE_TLS_PRIVATE_KEY_PATH 2>/dev/null || true)"
APP_GATE_MANAGE_FIREWALL="$(config_value APP_GATE_MANAGE_FIREWALL 2>/dev/null || true)"
APP_GATE_REQUIRED_UFW_RULES="$(config_value APP_GATE_REQUIRED_UFW_RULES 2>/dev/null || true)"
APP_GATE_MIN_FREE_MB="$(config_value APP_GATE_MIN_FREE_MB 2>/dev/null || printf 2048)"
APP_GATE_MIN_CERTIFICATE_DAYS="$(config_value APP_GATE_MIN_CERTIFICATE_DAYS 2>/dev/null || printf 21)"
APP_GATE_MAX_CLAMAV_SIGNATURE_AGE_HOURS="$(config_value APP_GATE_MAX_CLAMAV_SIGNATURE_AGE_HOURS 2>/dev/null || printf 72)"

[[ "$APP_GATE_DATABASE_MODE" == local || "$APP_GATE_DATABASE_MODE" == remote ]] \
  || fail "APP_GATE_DATABASE_MODE inválido"
[[ "$APP_GATE_DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] \
  || fail "APP_GATE_DOMAIN inválido"
[[ "$APP_GATE_API_DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] \
  || fail "APP_GATE_API_DOMAIN inválido"
[[ "$APP_GATE_FRONTEND_API_BASE_URL" == "https://$APP_GATE_API_DOMAIN" ]] \
  || fail "APP_GATE_FRONTEND_API_BASE_URL inválido"
[[ "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" == LOCAL \
   || "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" == ALGOBACK ]] \
  || fail "APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY inválido"
if [[ "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" == ALGOBACK ]]; then
  [[ "$APP_GATE_ALGOBACK_API_BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ ]] \
    || fail "APP_GATE_ALGOBACK_API_BASE_URL inválido"
  [[ "$APP_GATE_ALGOBACK_MODAL_BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ ]] \
    || fail "APP_GATE_ALGOBACK_MODAL_BASE_URL inválido"
  [[ "${APP_GATE_ALGOBACK_API_BASE_URL,,}" != "https://$APP_GATE_DOMAIN" \
     && "${APP_GATE_ALGOBACK_API_BASE_URL,,}" != "${APP_GATE_FRONTEND_API_BASE_URL,,}" \
     && "${APP_GATE_ALGOBACK_MODAL_BASE_URL,,}" != "https://$APP_GATE_DOMAIN" \
     && "${APP_GATE_ALGOBACK_MODAL_BASE_URL,,}" != "${APP_GATE_FRONTEND_API_BASE_URL,,}" ]] \
    || fail "Los orígenes AlgoBack no pueden apuntar al frontend/API de AlgoCrédito"
fi
[[ "$APP_GATE_CERTBOT_ENABLED" == true || "$APP_GATE_CERTBOT_ENABLED" == false ]] \
  || fail "APP_GATE_CERTBOT_ENABLED inválido"
[[ "$APP_GATE_MANAGE_FIREWALL" == true || "$APP_GATE_MANAGE_FIREWALL" == false ]] \
  || fail "APP_GATE_MANAGE_FIREWALL inválido"
for numeric_name in APP_GATE_NODE_MAJOR APP_GATE_EXPECTED_SCHEMA_VERSION \
  APP_GATE_MIN_FREE_MB APP_GATE_MIN_CERTIFICATE_DAYS \
  APP_GATE_MAX_CLAMAV_SIGNATURE_AGE_HOURS; do
  if [[ ! "${!numeric_name:-}" =~ ^[0-9]+$ ]]; then
    fail "$numeric_name debe ser numérico"
    printf -v "$numeric_name" '%s' 0
  fi
done

if install_state_load >"$TEMP_ROOT/state.out" 2>"$TEMP_ROOT/state.err"; then
  if [[ "$INSTALL_STATE_VALUE" == INSTALLED ]]; then
    pass "Estado de instalación INSTALLED"
  else
    fail "Estado de instalación $INSTALL_STATE_VALUE; no publicable"
  fi
else
  fail "Estado de instalación ausente o inválido"
fi

for secret_file in "$APP_ENV" "$MIGRATION_ENV" "$APP_ETC_DIR/backup.env"; do
  if root_owned_secret "$secret_file"; then
    pass "Secreto protegido: $secret_file"
  else
    fail "Secreto inseguro o ausente: $secret_file"
  fi
done

if root_owned_secret "$APP_ENV" && root_owned_secret "$MIGRATION_ENV"; then
  set -a
  # shellcheck disable=SC1090
  source "$APP_ENV"
  # shellcheck disable=SC1090
  source "$MIGRATION_ENV"
  set +a
else
  DATABASE_URL=""
  MIGRATION_DATABASE_URL=""
fi
: "${PORT:=3000}"

if [[ "${SUBSCRIPTION_BILLING_AUTHORITY:-}" != "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" ]]; then
  fail "La autoridad de suscripciones activa no coincide con la declarada por el despliegue"
elif [[ "${DEPLOYMENT_MODE:-}" == CLOUD \
     && "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" != ALGOBACK ]]; then
  fail "CLOUD requiere AlgoBack como autoridad de billing web"
elif [[ "${DEPLOYMENT_MODE:-}" == ON_PREMISES \
     && "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" != LOCAL ]]; then
  fail "ON_PREMISES requiere autoridad LOCAL con SaaS deshabilitado"
elif [[ "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" == ALGOBACK ]]; then
  ALGOBACK_BILLING_API_KEY="${ALGOBACK_BILLING_API_KEY:-}"
  ALGOBACK_BILLING_HMAC_SECRET="${ALGOBACK_BILLING_HMAC_SECRET:-}"
  if [[ "${BILLING_PROVIDER:-}" == NONE ]]; then
    pass "AlgoBack es autoridad única; billing local está desactivado"
  else
    fail "ALGOBACK exige BILLING_PROVIDER=NONE"
  fi
if [[ "${ALGOBACK_BILLING_MODAL_BASE_URL:-}" == "$APP_GATE_ALGOBACK_MODAL_BASE_URL" \
     && "$APP_GATE_ALGOBACK_MODAL_BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ \
     && "${ALGOBACK_BILLING_MODAL_BASE_URL,,}" != "${WEB_URL,,}" \
     && "${ALGOBACK_BILLING_MODAL_BASE_URL,,}" != "${APP_GATE_FRONTEND_API_BASE_URL,,}" ]]; then
    pass "Origen público AlgoBack coincide con el despliegue"
  else
    fail "Origen público AlgoBack ausente, inseguro o distinto del esperado"
  fi
  if [[ "${ALGOBACK_BILLING_API_BASE_URL:-}" == "$APP_GATE_ALGOBACK_API_BASE_URL" \
     && "$APP_GATE_ALGOBACK_API_BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ \
     && "${ALGOBACK_BILLING_API_BASE_URL,,}" != "${WEB_URL,,}" \
     && "${ALGOBACK_BILLING_API_BASE_URL,,}" != "${APP_GATE_FRONTEND_API_BASE_URL,,}" ]]; then
    pass "API S2S AlgoBack coincide y no apunta a AlgoCrédito"
  else
    fail "API S2S AlgoBack ausente, insegura, distinta o apunta a AlgoCrédito"
  fi
  [[ ${#ALGOBACK_BILLING_API_KEY} -ge 16 && ${#ALGOBACK_BILLING_HMAC_SECRET} -ge 32 ]] \
    && pass "Credenciales S2S AlgoBack presentes" \
    || fail "Credenciales S2S AlgoBack incompletas"
else
  pass "Autoridad local de suscripciones confirmada"
fi

# Backend y frontend activos, cada uno con su release completo.
current_release=""
if [[ "$(app_layout_state)" != empty ]]; then
  if app_layout_active_ready; then
    current_release="$(app_layout_active_backend)"
    pass "Backend y frontend activos apuntan a releases completos"
  else
    fail "El backend o el frontend activos están incompletos"
  fi
else
  fail "No hay backend ni frontend activos"
fi

if command -v node >/dev/null 2>&1; then
  node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  [[ "$node_major" == "$APP_GATE_NODE_MAJOR" ]] \
    && pass "Node.js major $node_major" \
    || fail "Node.js major ${node_major:-?}; requerido $APP_GATE_NODE_MAJOR"
else
  fail "Node.js ausente"
fi

expected_schema="$APP_GATE_EXPECTED_SCHEMA_VERSION"
if [[ -n "$current_release" && -r "$(app_layout_active_backend_metadata)" ]]; then
  manifest_schema="$(python3 - "$(app_layout_active_backend_metadata)" <<'PY' 2>/dev/null || true
import json, sys
with open(sys.argv[1], encoding="utf-8") as stream:
    print(json.load(stream).get("schemaVersion", ""))
PY
)"
  [[ "$manifest_schema" == "$expected_schema" ]] \
    && pass "Manifiesto requiere esquema v$expected_schema" \
    || fail "Esquema de manifiesto ${manifest_schema:-?}; gate requiere $expected_schema"
fi

if [[ -n "${MIGRATION_DATABASE_URL:-}" ]]; then
  actual_schema="$(psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 0
                 ELSE (SELECT coalesce(max(version),0) FROM schema_migrations) END" \
    2>"$TEMP_ROOT/schema.err" || true)"
  [[ "$actual_schema" == "$expected_schema" ]] \
    && pass "Schema actual v$actual_schema coincide exactamente" \
    || fail "Schema actual ${actual_schema:-no consultable}; requerido v$expected_schema"

  if [[ -n "$current_release" ]] && MIGRATION_ENV="$MIGRATION_ENV" APP_ENV="$APP_ENV" \
     "$SCRIPT_DIR/migrate.sh" --verify-only "$(app_layout_active_database)" \
       >"$TEMP_ROOT/migrations.out" 2>"$TEMP_ROOT/migrations.err"; then
    pass "Ledger sin gaps, checksums y verificaciones válidos"
  else
    fail "Ledger de migraciones inválido; usa migrate.sh --diagnose"
  fi
else
  fail "Credencial de migración no disponible"
fi

required_services=("$APP_API_UNIT" nginx clamav-daemon clamav-freshclam "$APP_BACKUP_TIMER")
[[ "$APP_GATE_DATABASE_MODE" == local ]] && required_services+=(postgresql)
[[ "$APP_GATE_CERTBOT_ENABLED" == true ]] && required_services+=(certbot.timer)
for service in "${required_services[@]}"; do
  systemctl is-enabled --quiet "$service" \
    && pass "Servicio $service habilitado" \
    || fail "Servicio $service no habilitado"
  systemctl is-active --quiet "$service" \
    && pass "Servicio $service activo" \
    || fail "Servicio $service no activo"
done

failed_units="$(systemctl --failed --no-legend --plain 2>/dev/null || true)"
[[ -z "${failed_units//[[:space:]]/}" ]] \
  && pass "systemctl --failed = 0" \
  || fail "Existen unidades systemd fallidas"

nginx -t >"$TEMP_ROOT/nginx.out" 2>"$TEMP_ROOT/nginx.err" \
  && pass "Configuración Nginx válida" \
  || fail "nginx -t falló"

listeners="$(ss -ltnH 2>/dev/null || true)"
api_listeners="$(awk -v port=":$PORT" '$4 ~ port"$" {print $4}' <<<"$listeners")"
if [[ -n "$api_listeners" ]] \
   && ! grep -Evq '^127\.0\.0\.1:' <<<"$api_listeners"; then
  pass "API escucha solo en loopback"
else
  fail "API debe escuchar únicamente en 127.0.0.1:$PORT"
fi
if [[ "$APP_GATE_DATABASE_MODE" == local ]]; then
  db_listeners="$(awk '$4 ~ /:5432$/ {print $4}' <<<"$listeners")"
  if [[ -n "$db_listeners" ]] \
     && ! grep -Evq '^(127\.0\.0\.1:|\[::1\]:)' <<<"$db_listeners"; then
    pass "PostgreSQL local escucha solo en loopback"
  else
    fail "PostgreSQL local ausente o expuesto fuera de loopback"
  fi
fi

backend_health_request_is_ready "http://127.0.0.1:$PORT/api/health" \
  && pass "API health correcto" \
  || fail "API health falló"

# 3C.2: independent process, separate worker/business signals, no user token.
if systemctl is-enabled --quiet "$APP_SLUG-supervision.timer" \
   && systemctl is-active --quiet "$APP_SLUG-supervision.timer"; then
  pass "Temporizador de supervisión independiente activo"
else
  fail "Supervisión independiente no programada"
fi
if [[ -n "${OPERATIONAL_SNAPSHOT_PATH:-}" && "$expected_schema" =~ ^[0-9]+$ ]] \
   && python3 "$SCRIPT_DIR/lib/accounts-readiness-probe.py" \
      --url "http://127.0.0.1:$PORT/api/health/readiness" \
      --expected-schema "$expected_schema" --signal "$OPERATIONAL_SNAPSHOT_PATH" \
      --state "/var/lib/$APP_SLUG-supervision/state.json" >"$TEMP_ROOT/supervision.json"; then
  pass "Readiness, workers y observación financiera sin incidencias"
else
  fail "Supervisión no saludable: consultar journal de $APP_SLUG-supervision"
fi

if curl --silent --show-error --fail \
   --dump-header "$TEMP_ROOT/frontend.headers" \
   --resolve "$APP_GATE_DOMAIN:443:127.0.0.1" \
   "https://$APP_GATE_DOMAIN/" >"$TEMP_ROOT/frontend.html" 2>"$TEMP_ROOT/https.err"; then
  pass "HTTPS válido para $APP_GATE_DOMAIN"
  grep -q '<app-root' "$TEMP_ROOT/frontend.html" \
    && pass "Frontend Angular servido" \
    || fail "HTTPS no devolvió frontend Angular"
else
  fail "HTTPS o confianza TLS falló para $APP_GATE_DOMAIN"
fi

if [[ "$APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY" == ALGOBACK ]]; then
  if python3 - "$TEMP_ROOT/frontend.headers" "$APP_GATE_ALGOBACK_API_BASE_URL" "$APP_GATE_ALGOBACK_MODAL_BASE_URL" <<'PY'
import sys

headers = open(sys.argv[1], encoding="utf-8", errors="replace").read().splitlines()
values = [line.split(":", 1)[1].strip() for line in headers
          if line.lower().startswith("content-security-policy:")]
if len(values) != 1:
    raise SystemExit(1)
directives = {}
directive_names = []
for item in values[0].split(";"):
    parts = item.strip().split()
    if parts:
        directive_names.append(parts[0])
        directives[parts[0]] = parts[1:]
if len(directive_names) != len(set(directive_names)):
    raise SystemExit(1)
api_origin, modal_origin = (origin.lower() for origin in sys.argv[2:4])
for directive in ("connect-src", "frame-src"):
    origins = directives.get(directive, [])
    if api_origin not in origins or modal_origin not in origins:
        raise SystemExit(1)
    if len(origins) != len(set(origins)):
        raise SystemExit(1)
if any(origin in directives.get("script-src", []) for origin in (api_origin, modal_origin)):
    raise SystemExit(1)
if "*" in directives.get("connect-src", []) or "*" in directives.get("frame-src", []):
    raise SystemExit(1)
acs = "https://bpd-msc.mycardplace.com"
if acs not in directives.get("frame-src", []) or any(acs in directives.get(key, []) for key in ("connect-src", "script-src", "form-action")):
    raise SystemExit(1)
if "https://authentication.cardinalcommerce.com" in directives.get("frame-src", []):
    raise SystemExit(1)
permissions = [line.split(":", 1)[1].strip() for line in headers
               if line.lower().startswith("permissions-policy:")]
if permissions != ["camera=(), microphone=(), geolocation=()"]:
    raise SystemExit(1)
required_headers = {
    "strict-transport-security", "x-content-type-options", "x-frame-options",
    "referrer-policy", "permissions-policy",
}
present_headers = {line.split(":", 1)[0].lower() for line in headers if ":" in line}
if not required_headers.issubset(present_headers):
    raise SystemExit(1)
PY
  then
    pass "CSP permite los orígenes AlgoBack exactos, sin duplicar cabeceras ni relajar permisos"
  else
    fail "CSP/Permissions-Policy AlgoBack ausente, duplicada o excesivamente amplia"
  fi
fi

if curl --silent --show-error --fail \
   --resolve "$APP_GATE_API_DOMAIN:443:127.0.0.1" \
   "https://$APP_GATE_API_DOMAIN/api/health" \
   >"$TEMP_ROOT/api-fqdn-health.json" 2>"$TEMP_ROOT/api-fqdn-health.err"; then
  pass "API HTTPS válida para $APP_GATE_API_DOMAIN"
else
  fail "API HTTPS falló para $APP_GATE_API_DOMAIN"
fi

if curl --silent --show-error --fail \
   --resolve "$APP_GATE_DOMAIN:443:127.0.0.1" \
   --dump-header "$TEMP_ROOT/runtime-config.headers" \
   "https://$APP_GATE_DOMAIN/runtime-config.json" \
   >"$TEMP_ROOT/runtime-config.json" 2>"$TEMP_ROOT/runtime-config.err" \
   && RUNTIME_CONFIG_FILE="$TEMP_ROOT/runtime-config.json" \
      EXPECTED_API_URL="$APP_GATE_FRONTEND_API_BASE_URL/api" node -e '
        const fs = require("node:fs");
        const value = JSON.parse(fs.readFileSync(process.env.RUNTIME_CONFIG_FILE, "utf8"));
        if (value.apiBaseUrl !== process.env.EXPECTED_API_URL) process.exit(1);
      '; then
  pass "Configuración runtime del API coincide"
  if python3 - "$TEMP_ROOT/runtime-config.headers" <<'PY'
import sys
headers = open(sys.argv[1], encoding="utf-8", errors="replace").read().splitlines()
required = {
    "strict-transport-security", "x-content-type-options", "x-frame-options",
    "referrer-policy", "permissions-policy", "content-security-policy",
}
present = {line.split(":", 1)[0].lower() for line in headers if ":" in line}
if not required.issubset(present):
    raise SystemExit(1)
if sum(line.lower().startswith("content-security-policy:") for line in headers) != 1:
    raise SystemExit(1)
if not any(line.lower() == "permissions-policy: camera=(), microphone=(), geolocation=()"
           for line in headers):
    raise SystemExit(1)
PY
  then
    pass "runtime-config conserva headers de seguridad y CSP única"
  else
    fail "runtime-config perdió headers de seguridad o tiene CSP duplicada"
  fi
else
  fail "runtime-config.json ausente o apunta a otro API"
fi

if [[ -n "${DATABASE_URL:-}" ]] \
   && psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc 'SELECT 1' \
      >"$TEMP_ROOT/runtime-db.out" 2>"$TEMP_ROOT/runtime-db.err"; then
  pass "PostgreSQL runtime accesible"
else
  fail "PostgreSQL runtime no accesible"
fi

if [[ -x "$SCRIPT_DIR/verify-backup-access.sh" ]] \
   && APP_BACKUP_ENV_FILE="$APP_ETC_DIR/backup.env" \
      "$SCRIPT_DIR/verify-backup-access.sh" \
        >"$TEMP_ROOT/backup.out" 2>"$TEMP_ROOT/backup.err"; then
  pass "Rol y dump de respaldo válidos"
else
  fail "Subsistema de respaldo no supera verificación real"
fi
if systemctl start "$APP_BACKUP_UNIT" \
   && [[ "$(systemctl show "$APP_BACKUP_UNIT" -p Result --value)" == success ]] \
   && [[ "$(systemctl show "$APP_BACKUP_UNIT" -p ExecMainStatus --value)" == 0 ]] \
   && [[ -r "$APP_BACKUP_STATUS_FILE" ]] \
   && grep -Eq '"lastBackupOk"[[:space:]]*:[[:space:]]*true' "$APP_BACKUP_STATUS_FILE"; then
  pass "Servicio de respaldo ejecutó copia real correctamente"
else
  fail "Servicio de respaldo no completó copia real"
fi

if [[ -r "$APP_GATE_TLS_CERTIFICATE_PATH" ]] \
   && openssl x509 -in "$APP_GATE_TLS_CERTIFICATE_PATH" -noout \
      -checkend "$((APP_GATE_MIN_CERTIFICATE_DAYS * 86400))" >/dev/null 2>&1; then
  pass "Certificado TLS vigente por más de $APP_GATE_MIN_CERTIFICATE_DAYS días"
else
  fail "Certificado TLS ausente, inválido o próximo a expirar"
fi
for certificate_host in "$APP_GATE_DOMAIN" "$APP_GATE_API_DOMAIN"; do
  openssl x509 -in "$APP_GATE_TLS_CERTIFICATE_PATH" -noout \
    -checkhost "$certificate_host" >/dev/null 2>&1 \
    && pass "Certificado cubre $certificate_host" \
    || fail "Certificado no cubre $certificate_host"
done
if root_owned_secret "$APP_GATE_TLS_PRIVATE_KEY_PATH"; then
  pass "Llave TLS protegida"
else
  fail "Llave TLS debe ser root-owned 0600/0640"
fi
if [[ "$APP_GATE_CERTBOT_ENABLED" == true ]]; then
  command -v certbot >/dev/null 2>&1 \
    && certbot certificates >"$TEMP_ROOT/certbot.out" 2>"$TEMP_ROOT/certbot.err" \
    && grep -Fq "Certificate Name: $APP_GATE_DOMAIN" "$TEMP_ROOT/certbot.out" \
    && pass "Certbot reconoce certificado" \
    || fail "Certbot no reconoce certificado configurado"
else
  pass "TLS manual configurado; Certbot no requerido"
fi

CLAMAV_CONFIG_PATH="${CLAMAV_CONFIG_PATH:-/etc/clamav/clamd.conf}"
CLAMAV_DATABASE_PATH="${CLAMAV_DATABASE_PATH:-/var/lib/clamav}"
clam_socket="$(awk '$1 == "LocalSocket" {print $2; exit}' "$CLAMAV_CONFIG_PATH" 2>/dev/null || true)"
if [[ "$clam_socket" == /* && -S "$clam_socket" ]]; then
  pass "LocalSocket ClamAV real: $clam_socket"
else
  fail "LocalSocket ClamAV no disponible"
fi
if [[ -n "$clam_socket" ]] \
   && runuser -u "$APP_USER" -- test -r "$clam_socket" \
   && runuser -u "$APP_USER" -- test -w "$clam_socket"; then
  pass "Usuario de aplicación puede usar ClamAV"
else
  fail "Usuario de aplicación sin acceso al socket ClamAV"
fi

now_epoch="$(date +%s)"
for family in main daily; do
  signature=""
  for candidate in "$CLAMAV_DATABASE_PATH/$family.cvd" "$CLAMAV_DATABASE_PATH/$family.cld"; do
    [[ -s "$candidate" ]] && signature="$candidate" && break
  done
  if [[ -n "$signature" ]]; then
    if [[ "$family" == main ]]; then
      pass "Firma ClamAV main presente y no vacía"
    else
      age_hours=$(( (now_epoch - $(stat -c %Y "$signature")) / 3600 ))
      if ((age_hours <= APP_GATE_MAX_CLAMAV_SIGNATURE_AGE_HOURS)); then
        pass "Firma ClamAV daily reciente (${age_hours} h)"
      else
        fail "Firma ClamAV daily tiene ${age_hours} h"
      fi
    fi
  else
    fail "Firma ClamAV $family ausente o vacía"
  fi
done

# Logs/entornos quedan privados de root. Sólo los dos fixtures de escaneo
# pertenecen a la aplicación; el daemon recibe bytes por streaming, igual
# que shared/malware-scanner.ts, y no necesita acceso a archivos privados.
CLAM_TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/$APP_SLUG-clam-gate.XXXXXX")"
chown "$APP_USER:$APP_GROUP" "$CLAM_TEST_ROOT"
chmod 0700 "$CLAM_TEST_ROOT"
clean_file="$CLAM_TEST_ROOT/clean.txt"
eicar_file="$CLAM_TEST_ROOT/eicar.txt"
printf 'AlgoCredito production readiness clean file\n' >"$clean_file"
printf '%s' 'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*' >"$eicar_file"
chown "$APP_USER:$APP_GROUP" "$clean_file" "$eicar_file"
chmod 0600 "$clean_file" "$eicar_file"
if runuser -u "$APP_USER" -- clamdscan --config-file="$CLAMAV_CONFIG_PATH" \
   --stream --no-summary "$clean_file" >"$TEMP_ROOT/clam-clean.out" 2>"$TEMP_ROOT/clam-clean.err"; then
  pass "ClamAV acepta archivo limpio"
else
  fail "ClamAV no pudo analizar archivo limpio"
fi
set +e
runuser -u "$APP_USER" -- clamdscan --config-file="$CLAMAV_CONFIG_PATH" \
  --stream --no-summary "$eicar_file" >"$TEMP_ROOT/clam-eicar.out" 2>"$TEMP_ROOT/clam-eicar.err"
eicar_status=$?
set -e
if [[ "$eicar_status" -eq 1 ]] \
   && grep -q 'FOUND' "$TEMP_ROOT/clam-eicar.out" "$TEMP_ROOT/clam-eicar.err"; then
  pass "ClamAV detecta EICAR"
else
  fail "ClamAV no detectó EICAR correctamente (exit $eicar_status)"
fi

if [[ "$APP_GATE_MANAGE_FIREWALL" == true ]]; then
  ufw_output="$(ufw status 2>"$TEMP_ROOT/ufw.err" || true)"
  grep -q '^Status: active' <<<"$ufw_output" \
    && pass "UFW activo" \
    || fail "UFW no activo"
  IFS=',' read -r -a required_ufw <<<"$APP_GATE_REQUIRED_UFW_RULES"
  required_ufw+=("${EXTRA_UFW_RULES[@]}")
  for rule in "${required_ufw[@]}"; do
    [[ -n "$rule" ]] || continue
    if grep -Eq "^${rule//\//\\/}[[:space:]]+ALLOW" <<<"$ufw_output"; then
      pass "Regla UFW presente: $rule"
    else
      fail "Regla UFW declarada ausente: $rule"
    fi
  done
  for forbidden_port in 3000 5432; do
    if grep -Eq "^${forbidden_port}(/tcp)?[[:space:]]+ALLOW" <<<"$ufw_output"; then
      fail "UFW expone puerto interno $forbidden_port"
    else
      pass "UFW no expone puerto interno $forbidden_port"
    fi
  done
else
  warn "Firewall no gestionado; valida reglas externas por separado"
fi

timezone="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
[[ "$timezone" == UTC || "$timezone" == Etc/UTC ]] \
  && pass "Timezone del servidor UTC" \
  || fail "Timezone del servidor debe ser UTC; actual $timezone"
ntp_sync="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
[[ "$ntp_sync" == yes ]] \
  && pass "Reloj NTP sincronizado" \
  || fail "Reloj NTP no sincronizado"

locale_stderr="$TEMP_ROOT/locale.err"
if locale >/dev/null 2>"$locale_stderr" \
   && ! grep -Eqi 'setting locale failed|warning:.*locale|cannot set.*locale' "$locale_stderr"; then
  pass "Locale consistente sin warnings"
else
  fail "Locale inconsistente o genera warnings"
fi
locale_file_issues="$(app_locale_file_issues /etc/default/locale)"
[[ -z "$locale_file_issues" ]] \
  && pass "/etc/default/locale consistente" \
  || fail "/etc/default/locale contiene valores inválidos"

memory_mb=$(( $(awk '/MemTotal/ {print $2; exit}' /proc/meminfo) / 1024 ))
swap_mb=$(( $(awk '/SwapTotal/ {print $2; exit}' /proc/meminfo) / 1024 ))
if ((memory_mb >= 8192 || swap_mb >= 3584)); then
  pass "Memoria/swap suficiente (${memory_mb} MB RAM, ${swap_mb} MB swap)"
else
  fail "Swap insuficiente para ${memory_mb} MB RAM: ${swap_mb} MB"
fi
if [[ -e /swapfile ]]; then
  fstab_swap_count="$(awk '$1 == "/swapfile" {count++} END {print count+0}' /etc/fstab)"
  [[ "$fstab_swap_count" == 1 ]] \
    && pass "/swapfile aparece una vez en fstab" \
    || fail "/swapfile aparece $fstab_swap_count veces en fstab"
fi

for path in "$APP_OPT_DIR" "$APP_STATE_DIR" "$APP_BACKUP_DIR"; do
  if [[ -d "$path" ]]; then
    free_mb=$(( $(df -Pk "$path" | awk 'NR == 2 {print $4}') / 1024 ))
    ((free_mb >= APP_GATE_MIN_FREE_MB)) \
      && pass "Espacio libre en $path: ${free_mb} MB" \
      || fail "Espacio libre insuficiente en $path: ${free_mb} MB"
  else
    fail "Ruta requerida ausente: $path"
  fi
done

printf '\nResumen: PASS=%d WARN=%d FAIL=%d\n' "$PASS_COUNT" "$WARN_COUNT" "$FAIL_COUNT"
((FAIL_COUNT == 0))
