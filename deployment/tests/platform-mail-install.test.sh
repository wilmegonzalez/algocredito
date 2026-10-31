#!/usr/bin/env bash
#
# Correo de plataforma (recuperación de contraseña) en el instalador:
#
#   PLATFORM_MAIL_MODE PLATFORM_SMTP_HOST PLATFORM_SMTP_PORT PLATFORM_SMTP_SECURE
#   PLATFORM_SMTP_USERNAME PLATFORM_SMTP_FROM_EMAIL PLATFORM_SMTP_FROM_NAME
#   PLATFORM_SMTP_PASSWORD (secreto: solo por entorno o del .env instalado)
#
# 1. install.sh en seco (el script real): disabled por omisión, smtp validado
#    antes de tocar nada, spool rechazado, la contraseña nunca en el archivo
#    de respuestas, y una reinstalación conserva el SMTP ya configurado.
# 2. La plantilla app.env.j2 renderizada: disabled solo escribe el modo; smtp
#    escribe valores entre comillas que se leen bien con `source`.
#
# No abre conexiones SMTP ni usa credenciales reales.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
INSTALL="$REPO_ROOT/deployment/scripts/install.sh"
TEMPLATE="$REPO_ROOT/deployment/env/app.env.j2"

fail() { printf 'FALLO correo de plataforma: %s\n' "$*" >&2; exit 1; }
info() { printf '[platform-mail] %s\n' "$*"; }

PUBLIC_KEYS=(PLATFORM_MAIL_MODE PLATFORM_SMTP_HOST PLATFORM_SMTP_PORT PLATFORM_SMTP_SECURE
  PLATFORM_SMTP_USERNAME PLATFORM_SMTP_FROM_EMAIL PLATFORM_SMTP_FROM_NAME)

# ---------------------------------------------------------------------------
# Contrato estático.
# ---------------------------------------------------------------------------
for key in "${PUBLIC_KEYS[@]}" PLATFORM_SMTP_PASSWORD; do
  lower="$(tr '[:upper:]' '[:lower:]' <<< "$key")"
  grep -q "\"app_${lower}\": " "$INSTALL" || fail "install.sh no pasa $key a Ansible."
  grep -q "app_${lower}" "$TEMPLATE" || fail "app.env.j2 no escribe $key."
  grep -q "app_${lower}:" "$REPO_ROOT/deployment/ansible/site.yml" || fail "site.yml no declara app_${lower}."
done
for key in "${PUBLIC_KEYS[@]}"; do
  grep -q "^${key}=" "$REPO_ROOT/deployment/env/install.conf.example" \
    || fail "install.conf.example no documenta $key."
done
grep -q '^PLATFORM_SMTP_PASSWORD=' "$REPO_ROOT/deployment/env/install.conf.example" \
  && fail "install.conf.example no debe tener la contraseña SMTP."
grep -qE 'PLATFORM_SMTP_FROM_NAME\)$' "$INSTALL" || fail "el archivo de respuestas no admite las claves de correo."
grep -qE '^\s*PLATFORM_SMTP_PASSWORD$' "$INSTALL" || fail "la contraseña SMTP no está entre los secretos de reanudación."
info "install.sh, Ansible, plantilla y ejemplo cubren las claves."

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

CLAVE_SMTP='clave-smtp-de-prueba-sin-valor;&$x'
correr() {  # correr RAIZ ARCHIVO_RESPUESTAS [VAR=valor...] -> SALIDA, ESTADO
  local raiz="$1" respuestas="$2"; shift 2
  set +e
  SALIDA="$(
    env "$@" APP_INSTALL_SELFTEST=1 PATH="$TRABAJO/bin:$PATH" \
    APP_ON_PREMISES_SETUP_TOKEN=token-de-prueba-sin-valor-alguno-0000000001 \
    APP_ROOT_PREFIX="$raiz" APP_INSTANCE_ANCHOR="$raiz/etc/app-instance.conf" \
      "$BASH_MODERNO" "$INSTALL" --dry-run --answers "$respuestas" 2>&1 < /dev/null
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
resuelto() { grep -q 'Configuración resuelta' <<< "$SALIDA" || fail "$1 no llegó a resolver:
$SALIDA"; }

RAIZ="$TRABAJO/nueva"; mkdir -p "$RAIZ/etc"

# a. Sin claves: disabled.
correr "$RAIZ" "$BASE"
resuelto "sin claves"
[[ "$(valor 'Correo de plataforma')" == disabled* ]] || fail "sin claves no quedó disabled: '$(valor 'Correo de plataforma')'."
info "a. sin configuración: disabled."

# b. SMTP completo con autenticación; contraseña solo por entorno.
SMTP_LINEAS=('PLATFORM_MAIL_MODE=smtp' 'PLATFORM_SMTP_HOST=SMTP.Ejemplo.com' 'PLATFORM_SMTP_PORT=587'
  'PLATFORM_SMTP_SECURE=false' 'PLATFORM_SMTP_USERNAME=seguridad@ejemplo.com'
  'PLATFORM_SMTP_FROM_EMAIL=no-responder@ejemplo.com' 'PLATFORM_SMTP_FROM_NAME="Crédito Ejemplo"')
con "$TRABAJO/smtp.answers" "${SMTP_LINEAS[@]}"
correr "$RAIZ" "$TRABAJO/smtp.answers" PLATFORM_SMTP_PASSWORD="$CLAVE_SMTP"
resuelto "SMTP completo"
[[ "$(valor 'Correo de plataforma')" == 'smtp smtp.ejemplo.com:587 (STARTTLS)' ]] \
  || fail "servidor mal resuelto: '$(valor 'Correo de plataforma')'."
[[ "$(valor 'Remitente')" == 'Crédito Ejemplo <no-responder@ejemplo.com>' ]] || fail "remitente: '$(valor 'Remitente')'."
[[ "$(valor 'Autenticación SMTP')" == 'seguridad@ejemplo.com (contraseña configurada)' ]] \
  || fail "autenticación: '$(valor 'Autenticación SMTP')'."
grep -qF "$CLAVE_SMTP" <<< "$SALIDA" && fail "la contraseña SMTP aparece en la salida."
info "b. SMTP con autenticación resuelto; la contraseña no se imprime."

# c. Sin autenticación y nombre de remitente por omisión.
con "$TRABAJO/sin-auth.answers" 'PLATFORM_MAIL_MODE=smtp' 'PLATFORM_SMTP_HOST=relay.ejemplo.com' \
  'PLATFORM_SMTP_PORT=465' 'PLATFORM_SMTP_SECURE=true' 'PLATFORM_SMTP_FROM_EMAIL=no-responder@ejemplo.com'
correr "$RAIZ" "$TRABAJO/sin-auth.answers"
resuelto "SMTP sin autenticación"
[[ "$(valor 'Correo de plataforma')" == 'smtp relay.ejemplo.com:465 (TLS directo)' ]] || fail "TLS directo: '$(valor 'Correo de plataforma')'."
[[ "$(valor 'Remitente')" == 'AlgoCredito <no-responder@ejemplo.com>' ]] || fail "remitente por omisión: '$(valor 'Remitente')'."
[[ "$(valor 'Autenticación SMTP')" == 'sin autenticación' ]] || fail "sin usuario pidió autenticación."
info "c. sin usuario: sin autenticación; remitente con el nombre de la instancia."

# d. Usuario sin contraseña en modo no interactivo: se detiene.
correr "$RAIZ" "$TRABAJO/smtp.answers"
[[ $ESTADO -eq 64 ]] || fail "usuario sin contraseña no se rechazó (salida $ESTADO)."
grep -q 'PLATFORM_SMTP_PASSWORD debe enviarse como variable' <<< "$SALIDA" || fail "mensaje sin contraseña:
$SALIDA"
grep -q 'Configuración resuelta' <<< "$SALIDA" && fail "sin contraseña llegó a resolver."
info "d. usuario sin contraseña: detenido antes de resolver."

# e. Valores inválidos: código 65, antes de tocar nada.
for linea in 'PLATFORM_MAIL_MODE=spool' 'PLATFORM_MAIL_MODE=sendmail' 'PLATFORM_SMTP_HOST=https://smtp.ejemplo.com' \
             'PLATFORM_SMTP_HOST=' 'PLATFORM_SMTP_PORT=70000' 'PLATFORM_SMTP_SECURE=quizas' \
             'PLATFORM_SMTP_FROM_EMAIL=sin-arroba' 'PLATFORM_SMTP_FROM_EMAIL='; do
  clave="${linea%%=*}"
  lineas=('PLATFORM_MAIL_MODE=smtp' 'PLATFORM_SMTP_HOST=smtp.ejemplo.com' 'PLATFORM_SMTP_FROM_EMAIL=no-responder@ejemplo.com')
  lineas=("${lineas[@]/#${clave}=*/}")
  con "$TRABAJO/mala.answers" "${lineas[@]}" "$linea"
  correr "$RAIZ" "$TRABAJO/mala.answers"
  [[ $ESTADO -eq 65 ]] || fail "$linea no se rechazó (salida $ESTADO):
$SALIDA"
  grep -q "$clave" <<< "$SALIDA" || fail "$linea: el rechazo no nombra la clave."
  grep -q 'Configuración resuelta' <<< "$SALIDA" && fail "$linea se rechazó después de resolver."
done
info "e. modo, servidor, puerto, TLS o remitente inválidos: rechazados con 65."

# f. La contraseña nunca entra por el archivo de respuestas.
con "$TRABAJO/clave.answers" "${SMTP_LINEAS[@]}" "PLATFORM_SMTP_PASSWORD=$CLAVE_SMTP"
correr "$RAIZ" "$TRABAJO/clave.answers"
[[ $ESTADO -eq 65 ]] && grep -q "Clave 'PLATFORM_SMTP_PASSWORD' no permitida" <<< "$SALIDA" \
  || fail "la contraseña en install.answers no se rechazó (salida $ESTADO)."
info "f. contraseña en el archivo de respuestas: rechazada."

# g. Instalación existente: sin claves conserva el SMTP y la contraseña del .env;
#    PLATFORM_MAIL_MODE=disabled lo apaga.
RAIZ="$TRABAJO/existente"; mkdir -p "$RAIZ/etc/algocredito"
cat > "$RAIZ/etc/algocredito/algocredito.env" <<EOF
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
PLATFORM_MAIL_MODE=smtp
PLATFORM_SMTP_HOST=smtp.instalado.com
PLATFORM_SMTP_PORT=465
PLATFORM_SMTP_SECURE=true
PLATFORM_SMTP_USERNAME=seguridad@instalado.com
PLATFORM_SMTP_PASSWORD='clave-instalada-sin-valor'
PLATFORM_SMTP_FROM_EMAIL=no-responder@instalado.com
PLATFORM_SMTP_FROM_NAME='Crédito Instalado'
EOF
printf 'MIGRATION_DATABASE_URL=postgresql://app_migrator:clavedeprueba@127.0.0.1:5432/algocredito\nAPP_DB_ROLE=app_app\n' \
  > "$RAIZ/etc/algocredito/migration.env"
printf 'DATABASE_URL=postgresql://app_backup:clavedeprueba@127.0.0.1:5432/algocredito\n' \
  > "$RAIZ/etc/algocredito/backup.env"
printf 'APP_SLUG=algocredito\nAPP_DISPLAY_NAME=AlgoCredito\n' > "$RAIZ/etc/app-instance.conf"
correr "$RAIZ" "$BASE"
resuelto "la reinstalación"
[[ "$(valor 'Correo de plataforma')" == 'smtp smtp.instalado.com:465 (TLS directo)' ]] \
  || fail "la reinstalación no conservó el SMTP: '$(valor 'Correo de plataforma')'."
[[ "$(valor 'Remitente')" == 'Crédito Instalado <no-responder@instalado.com>' ]] || fail "remitente instalado: '$(valor 'Remitente')'."
[[ "$(valor 'Autenticación SMTP')" == 'seguridad@instalado.com (contraseña configurada)' ]] \
  || fail "la contraseña instalada no se reutilizó."
con "$TRABAJO/apagar.answers" 'PLATFORM_MAIL_MODE=disabled'
correr "$RAIZ" "$TRABAJO/apagar.answers"
resuelto "apagar"
[[ "$(valor 'Correo de plataforma')" == disabled* ]] || fail "PLATFORM_MAIL_MODE=disabled no lo apagó."
info "g. existente: sin claves conserva el SMTP; disabled lo apaga."

# ---------------------------------------------------------------------------
# 2. Plantilla renderizada con el filtro `quote` de Ansible (shlex.quote).
# ---------------------------------------------------------------------------
PYTHON_JINJA="${JINJA_PYTHON:-python3}"
if ! "$PYTHON_JINJA" -c 'import jinja2' >/dev/null 2>&1; then
  info "OMITIDO el render de la plantilla: $PYTHON_JINJA no tiene jinja2."
  echo "OK: correo de plataforma leído y validado por install.sh (plantilla sin renderizar)."
  exit 0
fi
render() {  # render JSON_DE_VARIABLES -> bloque de correo renderizado
  "$PYTHON_JINJA" - "$TEMPLATE" "$1" <<'PY'
import json, shlex, sys, jinja2
text = open(sys.argv[1], encoding='utf-8').read()
start = text.index('# Correo de plataforma')
end = text.index('MFA_ENCRYPTION_KEY=')
env = jinja2.Environment(undefined=jinja2.StrictUndefined, keep_trailing_newline=True,
                         trim_blocks=True, lstrip_blocks=False)
env.filters['quote'] = lambda value: shlex.quote(str(value))
print(env.from_string(text[start:end]).render(**json.loads(sys.argv[2])), end='')
PY
}
BLOQUE="$(render '{"app_display_name":"AlgoCredito","app_platform_mail_mode":"disabled"}')"
[[ "$(grep -v '^#' <<< "$BLOQUE" | grep -v '^$')" == 'PLATFORM_MAIL_MODE=disabled' ]] \
  || fail "disabled escribe algo más que el modo:
$BLOQUE"

DATOS="$("$PYTHON_JINJA" - "$CLAVE_SMTP" <<'PY'
import json, sys
print(json.dumps({"app_display_name": "AlgoCredito", "app_platform_mail_mode": "smtp",
  "app_platform_smtp_host": "smtp.ejemplo.com", "app_platform_smtp_port": 465,
  "app_platform_smtp_secure": True, "app_platform_smtp_username": "seguridad@ejemplo.com",
  "app_platform_smtp_password": sys.argv[1], "app_platform_smtp_from_email": "no-responder@ejemplo.com",
  "app_platform_smtp_from_name": "Crédito & Ahorro"}))
PY
)"
BLOQUE="$(render "$DATOS")"
printf '%s\n' "$BLOQUE" > "$TRABAJO/mail.env"
CARGADO="$(set -a; source "$TRABAJO/mail.env"; for key in "${PUBLIC_KEYS[@]}" PLATFORM_SMTP_PASSWORD; do printf '%s=%s\n' "$key" "${!key-}"; done)"
while IFS='|' read -r key esperado; do
  grep -qxF "$key=$esperado" <<< "$CARGADO" || fail "tras source, $key no vale '$esperado':
$CARGADO"
done <<CASOS
PLATFORM_MAIL_MODE|smtp
PLATFORM_SMTP_HOST|smtp.ejemplo.com
PLATFORM_SMTP_PORT|465
PLATFORM_SMTP_SECURE|true
PLATFORM_SMTP_USERNAME|seguridad@ejemplo.com
PLATFORM_SMTP_PASSWORD|$CLAVE_SMTP
PLATFORM_SMTP_FROM_EMAIL|no-responder@ejemplo.com
PLATFORM_SMTP_FROM_NAME|Crédito & Ahorro
CASOS

BLOQUE="$(render '{"app_display_name":"AlgoCredito","app_platform_mail_mode":"smtp","app_platform_smtp_host":"relay.ejemplo.com","app_platform_smtp_port":587,"app_platform_smtp_secure":false,"app_platform_smtp_username":"","app_platform_smtp_password":"","app_platform_smtp_from_email":"no-responder@ejemplo.com","app_platform_smtp_from_name":""}')"
grep -q '^PLATFORM_SMTP_USERNAME=\|^PLATFORM_SMTP_PASSWORD=' <<< "$BLOQUE" && fail "sin usuario escribe credenciales:
$BLOQUE"
grep -qx 'PLATFORM_SMTP_FROM_NAME=AlgoCredito' <<< "$BLOQUE" || fail "remitente por omisión:
$BLOQUE"
grep -qx 'PLATFORM_SMTP_SECURE=false' <<< "$BLOQUE" || fail "STARTTLS:
$BLOQUE"
info "plantilla: disabled solo el modo; smtp entre comillas y legible con source; sin usuario no hay credenciales."

echo "OK: correo de plataforma configurable por el instalador y escrito en el .env."
