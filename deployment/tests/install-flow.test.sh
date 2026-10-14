#!/usr/bin/env bash
#
# `install.sh` ejecutado de verdad, en los escenarios reales.
#
# Esta prueba existe porque faltaba. `install.sh` era el único script sin
# prueba de extremo a extremo, y dos cambios seguidos lo rompieron sin que nada
# avisara hasta que falló sobre un servidor en producción:
#
#   1. Al dejar de exigir `install.conf`, las claves que se consultan bajo otro
#      nombre —DEPLOYMENT_MODE del archivo acaba en la variable MODE— se
#      quedaron sin fuente. Una instalación CLOUD se preparaba como
#      ON_PREMISES.
#   2. Una instalación anterior al ancla `/etc/app-instance.conf` se trataba
#      como nueva, y `install.sh` preguntaba el nombre de la aplicación sobre
#      un servidor que llevaba meses funcionando.
#
# Ninguno de los dos se habría visto revisando el texto del script. Los dos se
# ven ejecutándolo. Por eso esto no comprueba qué dice el archivo: monta una
# instalación falsa en un directorio temporal y corre `install.sh --dry-run`
# contra ella.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
INSTALL="$REPO_ROOT/deployment/scripts/install.sh"

fail() { printf 'FALLO flujo de instalación: %s\n' "$*" >&2; exit 1; }
info() { printf '[install-flow] %s\n' "$*"; }

# ---------------------------------------------------------------------------
# install.sh usa sintaxis de bash 4 (`${MODE^^}`), que es lo normal en Debian.
# macOS trae bash 3.2, así que aquí hace falta uno moderno. Si no lo hay se
# dice y se omite: una prueba que no puede ejecutar el script no puede fingir
# que lo comprobó.
# ---------------------------------------------------------------------------
BASH_MODERNO=""
for candidato in /opt/homebrew/bin/bash /usr/local/bin/bash "$(command -v bash)"; do
  [[ -x "$candidato" ]] || continue
  if [[ "$("$candidato" -c 'echo ${BASH_VERSINFO[0]}')" -ge 4 ]]; then
    BASH_MODERNO="$candidato"
    break
  fi
done
[[ -n "$BASH_MODERNO" ]] || {
  info "OMITIDA: hace falta bash 4 o superior; este sistema tiene ${BASH_VERSION}."
  info "  En Debian se cumple siempre. En macOS: brew install bash."
  exit 0
}

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT

# Si install.sh intenta usar Node antes de Ansible, esta prueba falla. El
# ejecutable falso simula una VM donde el comando aún no existe.
mkdir -p "$TRABAJO/bin"
cat >"$TRABAJO/bin/node" <<'EOF'
#!/usr/bin/env bash
echo "node no debe ejecutarse antes del provisioning" >&2
exit 99
EOF
chmod +x "$TRABAJO/bin/node"

# ---------------------------------------------------------------------------
# El archivo de respuestas que se usa en producción.
# ---------------------------------------------------------------------------
RESPUESTAS="$TRABAJO/install.answers"
cat > "$RESPUESTAS" <<'EOF'
DEPLOYMENT_MODE=CLOUD
DOMAIN=algocredito.ejemplo.com
FRONTEND_API_BASE_URL=https://api-algocredito.ejemplo.com
NODE_MAJOR=24
DATABASE_MODE=local
REMOTE_APP_DB_ROLE=app_app
INTERNAL_PLATFORM_API_ENABLED=true
INTERNAL_PLATFORM_CLIENT_ID=algocredito-control-plane
ALGOBACK_BILLING_API_BASE_URL=https://api-dgii.algoback.com
ALGOBACK_BILLING_MODAL_BASE_URL=https://api-dgii.algoback.com
CERTBOT_ENABLED=true
CERTBOT_EMAIL=alguien@ejemplo.com
CERTBOT_STAGING=false
TLS_CERTIFICATE_PATH=
TLS_PRIVATE_KEY_PATH=
SINGLE_TENANT_ID=
SINGLE_TENANT_NAME=
MANAGE_FIREWALL=true
SSH_PORT=22
EOF

# Monta una instalación existente dentro del directorio de pruebas: el .env, el
# migration.env y, opcionalmente, el ancla.
montar_instalacion() {
  local raiz="$1" con_ancla="$2"
  rm -rf "$raiz"; mkdir -p "$raiz/etc/algocredito"
  cat > "$raiz/etc/algocredito/algocredito.env" <<'EOF'
DEPLOYMENT_MODE=CLOUD
TENANCY_MODE=MULTI_TENANT
WEB_URL=https://algocredito.ejemplo.com
FRONTEND_API_BASE_URL=https://api-algocredito.ejemplo.com
DB_SSL=disable
SINGLE_TENANT_ID=
SINGLE_TENANT_NAME=
INTERNAL_PLATFORM_API_ENABLED=true
INTERNAL_PLATFORM_CLIENT_ID=algocredito-control-plane
INTERNAL_PLATFORM_CURRENT_KEY_ID=control-20260101
INTERNAL_PLATFORM_CURRENT_SECRET=secreto-de-prueba-sin-valor-alguno-0001
INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT=2027-01-01T00:00:00.000Z
INTERNAL_PLATFORM_PREVIOUS_KEY_ID=
INTERNAL_PLATFORM_PREVIOUS_SECRET=
INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT=
JWT_SECRET=jwt-de-prueba-sin-valor-alguno-000000000000000000000001
REFRESH_TOKEN_PEPPER=pepper-de-prueba-sin-valor-alguno-0000000000000000000001
MFA_ENCRYPTION_KEY=mfa-de-prueba-sin-valor-alguno-00000001
DATABASE_URL=postgresql://app_app:clavedeprueba@127.0.0.1:5432/algocredito
EOF
  printf 'MIGRATION_DATABASE_URL=postgresql://app_migrator:clavedeprueba@127.0.0.1:5432/algocredito\nAPP_DB_ROLE=app_app\n' \
    > "$raiz/etc/algocredito/migration.env"
  printf 'DATABASE_URL=postgresql://app_backup:clavedeprueba@127.0.0.1:5432/algocredito\n' \
    > "$raiz/etc/algocredito/backup.env"
  if [[ "$con_ancla" == "si" ]]; then
    printf 'APP_SLUG=algocredito\nAPP_DISPLAY_NAME=AlgoCredito\n' > "$raiz/etc/app-instance.conf"
  fi
}

# Ejecuta install.sh en seco sobre una raíz de pruebas.
correr() {
  local raiz="$1"; shift
  APP_INSTALL_SELFTEST=1 \
  ALGOBACK_BILLING_API_KEY=clave-s2s-de-prueba-sin-valor-alguno \
  ALGOBACK_BILLING_HMAC_SECRET=hmac-de-prueba-sin-valor-alguno-0001 \
  PATH="$TRABAJO/bin:$PATH" \
  APP_ROOT_PREFIX="$raiz" \
  APP_INSTANCE_ANCHOR="$raiz/etc/app-instance.conf" \
    "$BASH_MODERNO" "$INSTALL" --dry-run "$@" 2>&1 || true
}

campo() { sed -nE "s/^[[:space:]]*$1:[[:space:]]+(.*[^[:space:]])[[:space:]]*$/\1/p" <<< "$2" | head -1; }

# ===========================================================================
# 1. Actualización de producción: con --answers y sin install.conf.
#
# Es exactamente el caso que falló: el archivo de respuestas dice CLOUD y el
# script se preparaba como ON_PREMISES.
# ===========================================================================
RAIZ="$TRABAJO/produccion"
montar_instalacion "$RAIZ" si
SALIDA="$(correr "$RAIZ" --answers "$RESPUESTAS")"

grep -q 'Configuración resuelta' <<< "$SALIDA" \
  || fail "no llegó a resolver la configuración:
$SALIDA"

MODALIDAD="$(campo Modalidad "$SALIDA")"
[[ "$MODALIDAD" == "CLOUD" ]] \
  || fail "el archivo de respuestas dice CLOUD y se resolvió '$MODALIDAD'."

DOMINIO="$(campo Dominio "$SALIDA")"
[[ "$DOMINIO" == "algocredito.ejemplo.com" ]] \
  || fail "el dominio del archivo de respuestas se ignoró: '$DOMINIO'."

[[ "$(campo 'API del frontend' "$SALIDA")" == "https://api-algocredito.ejemplo.com" ]] \
  || fail "FRONTEND_API_BASE_URL del archivo de respuestas se ignoró."
[[ "$(campo 'API de AlgoBack' "$SALIDA")" == "https://api-dgii.algoback.com" ]] \
  || fail "ALGOBACK_BILLING_API_BASE_URL del archivo de respuestas no se conservó."
[[ "$(campo 'Modal de pagos' "$SALIDA")" == "https://api-dgii.algoback.com" ]] \
  || fail "ALGOBACK_BILLING_MODAL_BASE_URL del archivo de respuestas no se conservó."

[[ "$(campo 'PostgreSQL' "$SALIDA")" == "local" ]] \
  || fail "DATABASE_MODE del archivo de respuestas se ignoró."
[[ "$(campo 'Node.js' "$SALIDA")" == "24" ]] \
  || fail "NODE_MAJOR del archivo de respuestas se ignoró."
grep -q 'Multiempresa: *MULTI_TENANT' <<< "$SALIDA" \
  || fail "TENANCY_MODE no se tomó de la instalación existente."

grep -qi 'HEREDADA PENDIENTE DE VALIDAR' <<< "$(campo 'Tipo de ejecución' "$SALIDA")" \
  || fail "una instalación legacy sin state file no quedó pendiente de validar."

# Y no puede haber preguntado el nombre de la aplicación.
if grep -q 'Define cómo se llama esta instancia' <<< "$SALIDA"; then
  fail "preguntó el nombre de la aplicación sobre una instalación existente."
fi
info "actualización con --answers: CLOUD, dominio y esquema correctos."

[[ "$(campo 'Contrato API W actualizado' "$SALIDA")" == "true" ]] \
  || fail "el contrato actualizado debe habilitarse por defecto en CLOUD."
for contract_value in true false; do
  sed -i.bak '/^ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=/d' "$RAIZ/etc/algocredito/algocredito.env"
  rm "$RAIZ/etc/algocredito/algocredito.env.bak"
  printf '\nALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=%s\n' "$contract_value" >> "$RAIZ/etc/algocredito/algocredito.env"
  SALIDA="$(correr "$RAIZ" --answers "$RESPUESTAS" --non-interactive)"
  [[ "$(campo 'Contrato API W actualizado' "$SALIDA")" == "$contract_value" ]] \
    || fail "no conservó el contrato instalado: $contract_value."
done
CONTRATO_RESPUESTAS="$TRABAJO/contrato.answers"
cp "$RESPUESTAS" "$CONTRATO_RESPUESTAS"
printf '\nALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true\n' >> "$CONTRATO_RESPUESTAS"
SALIDA="$(correr "$RAIZ" --answers "$CONTRATO_RESPUESTAS" --non-interactive)"
[[ "$(campo 'Contrato API W actualizado' "$SALIDA")" == "true" ]] \
  || fail "la selección explícita no reemplazó el valor instalado."
sed -i.bak '/^ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=/d' "$RAIZ/etc/algocredito/algocredito.env"
rm "$RAIZ/etc/algocredito/algocredito.env.bak"
info "contrato actualizado: default, conservación y override correctos."

# En una instalación nueva AlgoBack usa el origen productivo correcto por
# defecto; ambos valores siguen aceptando overrides explícitos para sandbox.
SIN_ORIGENES="$TRABAJO/sin-origenes.answers"
sed '/^ALGOBACK_BILLING_.*BASE_URL=/d' "$RESPUESTAS" >"$SIN_ORIGENES"
SALIDA="$(correr "$TRABAJO/origenes-default" --answers "$SIN_ORIGENES" --non-interactive)"
[[ "$(campo 'API de AlgoBack' "$SALIDA")" == "https://api-dgii.algoback.com" \
   && "$(campo 'Modal de pagos' "$SALIDA")" == "https://api-dgii.algoback.com" ]] \
  || fail "los valores predeterminados de AlgoBack no apuntan a api-dgii.algoback.com."
info "orígenes AlgoBack: defaults correctos y overrides compatibles."

ORIGENES_INVALIDOS="$TRABAJO/origenes-invalidos.answers"
sed -e 's#^ALGOBACK_BILLING_API_BASE_URL=.*#ALGOBACK_BILLING_API_BASE_URL=https://algocredito.ejemplo.com#' \
    -e 's#^ALGOBACK_BILLING_MODAL_BASE_URL=.*#ALGOBACK_BILLING_MODAL_BASE_URL=https://algocredito.ejemplo.com#' \
    "$RESPUESTAS" >"$ORIGENES_INVALIDOS"
SALIDA="$(correr "$TRABAJO/origenes-invalidos" --answers "$ORIGENES_INVALIDOS" --non-interactive)"
grep -q 'no puede apuntar al frontend/API de AlgoCrédito' <<<"$SALIDA" \
  || fail "se aceptó el frontend de AlgoCrédito como origen AlgoBack."
info "orígenes AlgoBack iguales al frontend: rechazados antes de aplicar cambios."

# Cambiar únicamente el FQDN del API es una actualización soportada. No cambia
# el dominio del frontend ni requiere tratar la instancia como nueva.
API_NUEVA="$TRABAJO/api-nueva.answers"
sed 's#^FRONTEND_API_BASE_URL=.*#FRONTEND_API_BASE_URL=https://api-v2-algocredito.ejemplo.com#' \
  "$RESPUESTAS" >"$API_NUEVA"
SALIDA="$(correr "$RAIZ" --answers "$API_NUEVA" --non-interactive)"
[[ "$(campo Dominio "$SALIDA")" == "algocredito.ejemplo.com" ]] \
  || fail "cambiar el API alteró el dominio del frontend."
[[ "$(campo 'API del frontend' "$SALIDA")" == "https://api-v2-algocredito.ejemplo.com" ]] \
  || fail "una actualización no aceptó el nuevo FQDN del API."
info "actualización de FQDN del API: aceptada sin cambiar frontend."

# ===========================================================================
# 2. Instalación existente SIN el ancla.
#
# Es el estado real del servidor de producción, anterior a que ese archivo
# existiera. Tiene que reconocerse igualmente por su .env.
# ===========================================================================
RAIZ="$TRABAJO/sin-ancla"
montar_instalacion "$RAIZ" no
SALIDA="$(correr "$RAIZ" --answers "$RESPUESTAS")"

grep -qi 'HEREDADA PENDIENTE DE VALIDAR' <<< "$(campo 'Tipo de ejecución' "$SALIDA")" \
  || fail "una instalación con .env y sin state file no quedó pendiente de validar:
$SALIDA"
[[ "$(campo Modalidad "$SALIDA")" == "CLOUD" ]] \
  || fail "sin ancla, la modalidad se resolvió mal."
grep -q 'sin /etc/app-instance.conf' <<< "$SALIDA" \
  || fail "no se avisa de que falta ancla ni de validación heredada."
info "instalación heredada sin ancla: pendiente de verificación, no asumida sana."

# ===========================================================================
# 3. Instalación nueva: nada montado.
# ===========================================================================
RAIZ="$TRABAJO/nueva"; mkdir -p "$RAIZ/etc"
SALIDA="$(correr "$RAIZ" --answers "$RESPUESTAS")"
grep -q 'INSTALACIÓN NUEVA' <<< "$SALIDA" \
  || fail "un directorio vacío no se reconoció como instalación nueva:
$SALIDA"
[[ "$(campo Modalidad "$SALIDA")" == "CLOUD" ]] \
  || fail "en instalación nueva el archivo de respuestas se ignoró."
info "instalación nueva: reconocida, con los valores del archivo de respuestas."

# Producción no acepta HTTP, rutas, credenciales ni parámetros en el origen.
INVALIDAS="$TRABAJO/api-invalida.answers"
sed 's#^FRONTEND_API_BASE_URL=.*#FRONTEND_API_BASE_URL=http://api-algocredito.ejemplo.com/ruta#' \
  "$RESPUESTAS" >"$INVALIDAS"
SALIDA="$(correr "$RAIZ" --answers "$INVALIDAS" --non-interactive)"
grep -q 'El valor de FRONTEND_API_BASE_URL no es válido' <<<"$SALIDA" \
  || fail "--non-interactive aceptó FRONTEND_API_BASE_URL insegura."
info "URL del API insegura: rechazada antes del provisioning."

# ===========================================================================
# 4. Una modalidad que no cuadra con lo instalado se rechaza.
# ===========================================================================
RAIZ="$TRABAJO/conflicto"
montar_instalacion "$RAIZ" si
OTRAS="$TRABAJO/otras.answers"
sed 's/^DEPLOYMENT_MODE=CLOUD/DEPLOYMENT_MODE=ON_PREMISES/' "$RESPUESTAS" > "$OTRAS"
SALIDA="$(correr "$RAIZ" --answers "$OTRAS")"
grep -q 'No se permite cambiar modalidad' <<< "$SALIDA" \
  || fail "cambiar la modalidad sobre una instalación existente no se rechazó:
$SALIDA"
info "cambio de modalidad sobre lo existente: rechazado."

# Y un dominio distinto tampoco.
RAIZ="$TRABAJO/dominio"
montar_instalacion "$RAIZ" si
sed 's/^DOMAIN=.*/DOMAIN=otro.ejemplo.com/' "$RESPUESTAS" > "$OTRAS"
SALIDA="$(correr "$RAIZ" --answers "$OTRAS")"
grep -qiE 'dominio|DOMAIN' <<< "$SALIDA" \
  || fail "un dominio distinto del instalado pasó sin comentario."

# ===========================================================================
# 5. `--dry-run` no puede cambiar nada. Es lo que lo hace útil en producción.
# ===========================================================================
RAIZ="$TRABAJO/intacto"
montar_instalacion "$RAIZ" si
HUELLA_ANTES="$(find "$RAIZ" -type f -exec sha256sum {} + | sort | sha256sum)"
correr "$RAIZ" --answers "$RESPUESTAS" >/dev/null
HUELLA_DESPUES="$(find "$RAIZ" -type f -exec sha256sum {} + | sort | sha256sum)"
[[ "$HUELLA_ANTES" == "$HUELLA_DESPUES" ]] \
  || fail "--dry-run modificó archivos de la instalación."

CUANTOS="$(find "$RAIZ" -type f | wc -l | tr -d ' ')"
[[ "$CUANTOS" == "4" ]] \
  || fail "--dry-run creó o borró archivos: quedan $CUANTOS en vez de 4."
grep -q 'no se cambió nada' <<< "$(correr "$RAIZ" --answers "$RESPUESTAS")" \
  || fail "--dry-run no dice que no cambió nada."
info "--dry-run: la instalación quedó byte a byte igual."

# ===========================================================================
# 6. El gancho de pruebas no sirve para nada sin --dry-run.
# ===========================================================================
SALIDA="$(
  APP_INSTALL_SELFTEST=1 APP_ROOT_PREFIX="$TRABAJO/x" \
    "$BASH_MODERNO" "$INSTALL" --answers "$RESPUESTAS" 2>&1 || true
)"
grep -q 'Ejecuta con sudo' <<< "$SALIDA" \
  || fail "APP_INSTALL_SELFTEST relaja las comprobaciones sin --dry-run."
info "el gancho de pruebas exige --dry-run: no puede usarse para saltarse nada."

# ===========================================================================
# 7. FAILED_PARTIAL nunca se presenta como reinstalación productiva.
# ===========================================================================
RAIZ="$TRABAJO/parcial"
montar_instalacion "$RAIZ" si
cat >"$RAIZ/etc/algocredito/install-state.json" <<'EOF'
{
  "formatVersion": 1,
  "state": "FAILED_PARTIAL",
  "appSlug": "algocredito",
  "releaseIntent": "1.0.0-prueba",
  "operation": "INSTALL",
  "startedAt": "2026-08-30T00:00:00Z",
  "attemptStartedAt": "2026-08-30T00:00:00Z",
  "updatedAt": "2026-08-30T00:01:00Z",
  "lastCompletedStage": "bootstrap_complete",
  "lastFailedStage": "ansible_provisioning",
  "schemaVersionBefore": 0,
  "schemaVersionAfter": 12
}
EOF
chmod 0600 "$RAIZ/etc/algocredito/install-state.json"
estado_antes="$(sha256sum "$RAIZ/etc/algocredito/install-state.json")"
SALIDA="$(correr "$RAIZ" --answers "$RESPUESTAS")"
grep -q 'REANUDACIÓN DE ESTADO PARCIAL' <<< "$SALIDA" \
  || fail "FAILED_PARTIAL se presentó como instalación productiva normal."
grep -q 'Estado persistente:.*FAILED_PARTIAL' <<< "$SALIDA" \
  || fail "dry-run no mostró estado parcial persistido."
[[ "$(sha256sum "$RAIZ/etc/algocredito/install-state.json")" == "$estado_antes" ]] \
  || fail "dry-run modificó state file parcial."
info "FAILED_PARTIAL: visible, reanudable y sin mutaciones en dry-run."

printf 'OK: install.sh ejecutado en 9 escenarios; dry-run no cambió nada.\n'
