#!/usr/bin/env bash
#
# Enlaces opcionales de «Acerca de» en install.answers y en algocredito.env.
#
#   VENDOR_URL SUPPORT_HELP_URL SUPPORT_EMAIL SUPPORT_ISSUE_URL
#   LEGAL_PRIVACY_URL LEGAL_TERMS_URL LEGAL_COOKIES_URL LEGAL_LICENSES_URL
#
# 1. install.sh (en seco, el script real): los lee del archivo de respuestas,
#    acepta vacíos, rechaza URL o correo mal escritos antes de tocar nada,
#    conserva los instalados si la clave no aparece y los quita si aparece
#    vacía.
# 2. La plantilla app.env.j2, renderizada: con valor escribe la línea entre
#    comillas (el archivo también se carga con `source`); vacía no la escribe,
#    porque `VENDOR_URL=` llegaba al backend como texto vacío y el API no
#    arrancaba.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
INSTALL="$REPO_ROOT/deployment/scripts/install.sh"
TEMPLATE="$REPO_ROOT/deployment/env/app.env.j2"

fail() { printf 'FALLO enlaces «Acerca de»: %s\n' "$*" >&2; exit 1; }
info() { printf '[about-links] %s\n' "$*"; }

KEYS=(VENDOR_URL SUPPORT_HELP_URL SUPPORT_EMAIL SUPPORT_ISSUE_URL
  LEGAL_PRIVACY_URL LEGAL_TERMS_URL LEGAL_COOKIES_URL LEGAL_LICENSES_URL)

# ---------------------------------------------------------------------------
# Contrato estático: install.sh las lee, las pasa a Ansible y las guarda.
# ---------------------------------------------------------------------------
for key in "${KEYS[@]}"; do
  lower="$(tr '[:upper:]' '[:lower:]' <<< "$key")"
  grep -q "\"app_${lower}\": value(\"${key}\")" "$INSTALL" \
    || fail "install.sh no pasa $key a Ansible como app_${lower}."
  grep -q "('${key}', app_${lower} | default('', true))" "$TEMPLATE" \
    || fail "app.env.j2 no escribe $key."
  grep -q "^${key}=" "$REPO_ROOT/deployment/env/install.conf.example" \
    || fail "install.conf.example no documenta $key."
  grep -q "^${key}=" "$REPO_ROOT/deployment/OPERACION.md" \
    || fail "el ejemplo de install.answers en OPERACION.md no incluye $key."
done
grep -q 'export "${ABOUT_KEYS\[@\]}"' "$INSTALL" || fail "install.sh no exporta los enlaces."
info "install.sh, plantilla y documentación cubren las ocho claves."

# ---------------------------------------------------------------------------
# 1. install.sh en seco.
# ---------------------------------------------------------------------------
BASH_MODERNO=""
for candidato in /opt/homebrew/bin/bash /usr/local/bin/bash "$(command -v bash)"; do
  [[ -x "$candidato" ]] || continue
  if [[ "$("$candidato" -c 'echo ${BASH_VERSINFO[0]}')" -ge 4 ]]; then
    BASH_MODERNO="$candidato"; break
  fi
done
[[ -n "$BASH_MODERNO" ]] || fail "hace falta bash 4 o superior para ejecutar install.sh."

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT
mkdir -p "$TRABAJO/bin"
printf '#!/usr/bin/env bash\nexit 99\n' > "$TRABAJO/bin/node"; chmod +x "$TRABAJO/bin/node"

BASE="$TRABAJO/base.answers"
cat > "$BASE" <<'EOF'
DEPLOYMENT_MODE=ON_PREMISES
DOMAIN=algocredito.ejemplo.com
FRONTEND_API_BASE_URL=https://api-algocredito.ejemplo.com
NODE_MAJOR=24
DATABASE_MODE=local
INTERNAL_PLATFORM_API_ENABLED=false
CERTBOT_ENABLED=true
CERTBOT_EMAIL=alguien@ejemplo.com
CERTBOT_STAGING=false
TLS_CERTIFICATE_PATH=
TLS_PRIVATE_KEY_PATH=
SINGLE_TENANT_ID=
SINGLE_TENANT_NAME=Finanzas Local
MANAGE_FIREWALL=true
MANAGE_SWAP=true
SSH_PORT=22
EOF

correr() {  # correr RAIZ ARCHIVO_RESPUESTAS -> salida; estado en ESTADO
  local raiz="$1" respuestas="$2"
  set +e
  SALIDA="$(
    APP_INSTALL_SELFTEST=1 PATH="$TRABAJO/bin:$PATH" \
    APP_ON_PREMISES_SETUP_TOKEN=token-de-prueba-sin-valor-alguno-0000000001 \
    APP_ROOT_PREFIX="$raiz" APP_INSTANCE_ANCHOR="$raiz/etc/app-instance.conf" \
      "$BASH_MODERNO" "$INSTALL" --dry-run --answers "$respuestas" 2>&1
  )"
  ESTADO=$?
  set -e
}
valor() { sed -nE "s/^[[:space:]]*$1:[[:space:]]+(.*[^[:space:]])[[:space:]]*$/\1/p" <<< "$SALIDA" | head -1; }
con() {  # con ARCHIVO LINEAS... -> base + líneas
  local destino="$1"; shift
  cp "$BASE" "$destino"
  printf '%s\n' "$@" >> "$destino"
}

# a. Todas definidas.
RAIZ="$TRABAJO/nueva"; mkdir -p "$RAIZ/etc"
con "$TRABAJO/todas.answers" \
  'VENDOR_URL=https://algoback.com' \
  'SUPPORT_HELP_URL=https://ayuda.algoback.com' \
  'SUPPORT_EMAIL=soporte@algoback.com' \
  'SUPPORT_ISSUE_URL=https://soporte.algoback.com/nuevo-caso?origen=app&v=1' \
  'LEGAL_PRIVACY_URL=https://algoback.com/privacidad' \
  'LEGAL_TERMS_URL=https://algoback.com/terminos' \
  'LEGAL_COOKIES_URL=https://algoback.com/cookies' \
  'LEGAL_LICENSES_URL="https://algoback.com/algocredito/licencias"'
correr "$RAIZ" "$TRABAJO/todas.answers"
grep -q 'Configuración resuelta' <<< "$SALIDA" || fail "no llegó a resolver la configuración:
$SALIDA"
[[ "$(valor SUPPORT_EMAIL)" == soporte@algoback.com ]] || fail "SUPPORT_EMAIL no se leyó."
[[ "$(valor SUPPORT_ISSUE_URL)" == 'https://soporte.algoback.com/nuevo-caso?origen=app&v=1' ]] \
  || fail "SUPPORT_ISSUE_URL con parámetros no se leyó entera: '$(valor SUPPORT_ISSUE_URL)'."
[[ "$(valor LEGAL_LICENSES_URL)" == https://algoback.com/algocredito/licencias ]] \
  || fail "LEGAL_LICENSES_URL entre comillas no se leyó."
info "a. definidas en install.answers: leídas tal cual."

# b. Vacías o ausentes en instalación nueva: permitidas.
con "$TRABAJO/vacias.answers" 'VENDOR_URL=' 'SUPPORT_EMAIL=' 'LEGAL_TERMS_URL=  '
correr "$RAIZ" "$TRABAJO/vacias.answers"
grep -q 'Configuración resuelta' <<< "$SALIDA" || fail "valores vacíos impidieron resolver:
$SALIDA"
for key in "${KEYS[@]}"; do
  [[ "$(valor "$key")" == '(no se muestra)' ]] || fail "$key vacía no quedó sin valor: '$(valor "$key")'."
done
info "b. vacías o ausentes: permitidas."

# c. Inválidas: se detiene antes de tocar nada.
for linea in 'VENDOR_URL=algoback.com' 'LEGAL_TERMS_URL=https://algo back.com' \
             'SUPPORT_ISSUE_URL=ftp://soporte.algoback.com' 'LEGAL_PRIVACY_URL=https://user:clave@algoback.com' \
             'SUPPORT_EMAIL=soporte-sin-arroba' "LEGAL_COOKIES_URL=https://algoback.com/$(printf 'x%.0s' {1..300})"; do
  con "$TRABAJO/mala.answers" "$linea"
  correr "$RAIZ" "$TRABAJO/mala.answers"
  clave="${linea%%=*}"
  [[ $ESTADO -eq 65 ]] || fail "$linea no se rechazó (salida $ESTADO)."
  grep -q "^$clave inválid" <<< "$SALIDA" || fail "$linea: el rechazo no nombra la clave:
$SALIDA"
  grep -q 'Configuración resuelta' <<< "$SALIDA" && fail "$linea se rechazó después de resolver."
done
info "c. URL o correo inválidos: rechazados con código 65."

# d. Instalación existente: ausente conserva, vacía quita.
RAIZ="$TRABAJO/existente"; mkdir -p "$RAIZ/etc/algocredito"
cat > "$RAIZ/etc/algocredito/algocredito.env" <<'EOF'
DEPLOYMENT_MODE=ON_PREMISES
TENANCY_MODE=SINGLE_TENANT
WEB_URL=https://algocredito.ejemplo.com
FRONTEND_API_BASE_URL=https://api-algocredito.ejemplo.com
DB_SSL=disable
SINGLE_TENANT_ID=0b8f5c1e-2d7a-4e8f-9c3b-1a2b3c4d5e6f
SINGLE_TENANT_NAME='Finanzas Local'
JWT_SECRET=jwt-de-prueba-sin-valor-alguno-000000000000000000000001
REFRESH_TOKEN_PEPPER=pepper-de-prueba-sin-valor-alguno-0000000000000000000001
MFA_ENCRYPTION_KEY=mfa-de-prueba-sin-valor-alguno-00000001
ON_PREMISES_SETUP_TOKEN=token-de-prueba-sin-valor-alguno-0000000001
DATABASE_URL=postgresql://app_app:clavedeprueba@127.0.0.1:5432/algocredito
VENDOR_URL='https://instalado.algoback.com'
LEGAL_COOKIES_URL='https://instalado.algoback.com/cookies'
EOF
printf 'MIGRATION_DATABASE_URL=postgresql://app_migrator:clavedeprueba@127.0.0.1:5432/algocredito\nAPP_DB_ROLE=app_app\n' \
  > "$RAIZ/etc/algocredito/migration.env"
printf 'DATABASE_URL=postgresql://app_backup:clavedeprueba@127.0.0.1:5432/algocredito\n' \
  > "$RAIZ/etc/algocredito/backup.env"
printf 'APP_SLUG=algocredito\nAPP_DISPLAY_NAME=AlgoCredito\n' > "$RAIZ/etc/app-instance.conf"
con "$TRABAJO/parcial.answers" 'LEGAL_COOKIES_URL='
correr "$RAIZ" "$TRABAJO/parcial.answers"
grep -q 'Configuración resuelta' <<< "$SALIDA" || fail "la instalación existente no resolvió:
$SALIDA"
[[ "$(valor VENDOR_URL)" == https://instalado.algoback.com ]] \
  || fail "una clave ausente no conservó el valor instalado: '$(valor VENDOR_URL)'."
[[ "$(valor LEGAL_COOKIES_URL)" == '(no se muestra)' ]] \
  || fail "una clave escrita vacía no quitó el valor instalado: '$(valor LEGAL_COOKIES_URL)'."
info "d. existente: la clave ausente se conserva y la vacía se quita."

# ---------------------------------------------------------------------------
# 2. Plantilla renderizada. Se usa el mismo filtro `quote` de Ansible
#    (shlex.quote). Hace falta Jinja2; sin él, solo queda el contrato estático.
# ---------------------------------------------------------------------------
PYTHON_JINJA="${JINJA_PYTHON:-python3}"
if ! "$PYTHON_JINJA" -c 'import jinja2' >/dev/null 2>&1; then
  info "OMITIDO el render de la plantilla: $PYTHON_JINJA no tiene jinja2."
  echo "OK: enlaces «Acerca de» leídos, validados y documentados (plantilla sin renderizar)."
  exit 0
fi
render() {  # render JSON_DE_VARIABLES -> bloque de «Acerca de» renderizado
  "$PYTHON_JINJA" - "$TEMPLATE" "$1" <<'PY'
import json, shlex, sys, jinja2
text = open(sys.argv[1], encoding='utf-8').read()
start = text.index('VENDOR_NAME=')
end = text.index('JWT_ISSUER=')
env = jinja2.Environment(undefined=jinja2.StrictUndefined, keep_trailing_newline=True,
                         trim_blocks=True, lstrip_blocks=False)
env.filters['quote'] = lambda value: shlex.quote(str(value))
print(env.from_string(text[start:end]).render(**json.loads(sys.argv[2])), end='')
PY
}
VACIAS='{"app_vendor_name":"ALGOBACK","app_vendor_url":"","app_support_help_url":"","app_support_email":"","app_support_issue_url":"","app_legal_privacy_url":"","app_legal_terms_url":"","app_legal_cookies_url":"","app_legal_licenses_url":""}'
BLOQUE="$(render "$VACIAS")"
for key in "${KEYS[@]}"; do
  grep -q "^$key=" <<< "$BLOQUE" && fail "la plantilla escribe $key vacía:
$BLOQUE"
done
grep -q '^VENDOR_NAME=ALGOBACK$' <<< "$BLOQUE" || fail "VENDOR_NAME desapareció del bloque."

LLENAS='{"app_vendor_name":"ALGOBACK","app_vendor_url":"https://algoback.com","app_support_help_url":"https://ayuda.algoback.com","app_support_email":"soporte@algoback.com","app_support_issue_url":"https://soporte.algoback.com/nuevo-caso?origen=app&v=1","app_legal_privacy_url":"https://algoback.com/privacidad","app_legal_terms_url":"https://algoback.com/terminos","app_legal_cookies_url":"https://algoback.com/cookies","app_legal_licenses_url":"https://algoback.com/algocredito/licencias"}'
BLOQUE="$(render "$LLENAS")"
printf '%s\n' "$BLOQUE" > "$TRABAJO/about.env"
CARGADO="$(set -a; source "$TRABAJO/about.env"; for key in "${KEYS[@]}"; do printf '%s=%s\n' "$key" "${!key-}"; done)"
while IFS='|' read -r key esperado; do
  grep -qxF "$key=$esperado" <<< "$CARGADO" \
    || fail "tras cargar el .env con source, $key no vale '$esperado':
$CARGADO"
done <<'CASOS'
VENDOR_URL|https://algoback.com
SUPPORT_EMAIL|soporte@algoback.com
SUPPORT_ISSUE_URL|https://soporte.algoback.com/nuevo-caso?origen=app&v=1
LEGAL_TERMS_URL|https://algoback.com/terminos
LEGAL_LICENSES_URL|https://algoback.com/algocredito/licencias
CASOS
info "plantilla: vacías no se escriben; con valor, entre comillas y legibles con source."

echo "OK: enlaces «Acerca de» leídos de install.answers, validados y escritos en el .env."
