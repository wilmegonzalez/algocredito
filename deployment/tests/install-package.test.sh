#!/usr/bin/env bash
#
# install.sh se ejecuta desde un paquete de release, no desde el árbol de
# fuentes:
#   - en seco, sobre un paquete sellado, toma versión y releaseId de
#     RELEASE.json (no de etiquetas de Git ni de un hash calculado aquí);
#   - un paquete alterado se rechaza antes de tocar nada;
#   - fuera del modo de prueba, sin RELEASE.json se niega y explica cómo
#     generar el paquete (comprobado en el código: requiere root).
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
fail() { printf 'FALLO instalación desde paquete: %s\n' "$*" >&2; exit 1; }
info() { printf '[install-package] %s\n' "$*"; }

BASH_MODERNO=""
for candidato in /opt/homebrew/bin/bash /usr/local/bin/bash "$(command -v bash)"; do
  [[ -x "$candidato" ]] || continue
  if [[ "$("$candidato" -c 'echo ${BASH_VERSINFO[0]}')" -ge 4 ]]; then BASH_MODERNO="$candidato"; break; fi
done
[[ -n "$BASH_MODERNO" ]] || { info "OMITIDA: hace falta bash 4 o superior."; exit 0; }
for tool in python3 openssl; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool."; exit 0; }
done

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$TRABAJO/release-private.pem" 2>/dev/null
openssl pkey -in "$TRABAJO/release-private.pem" -pubout -out "$TRABAJO/release-public.pem" 2>/dev/null
export APP_RELEASE_SIGNING_KEY="$TRABAJO/release-private.pem" APP_RELEASE_PUBLIC_KEY="$TRABAJO/release-public.pem"
mkdir -p "$TRABAJO/raiz/etc/algocredito"
cp "$APP_RELEASE_PUBLIC_KEY" "$TRABAJO/raiz/etc/algocredito/release-signing.pub"
mkdir -p "$TRABAJO/bin"
printf '#!/bin/sh\necho "node no debe ejecutarse antes del provisioning" >&2\nexit 99\n' > "$TRABAJO/bin/node"
chmod +x "$TRABAJO/bin/node"

# Un paquete con el deployment/ real y piezas mínimas del resto.
PAQUETE="$TRABAJO/algocredito-9.9.9"
mkdir -p "$PAQUETE/backend/dist" "$PAQUETE/backend/node_modules/dep" "$PAQUETE/frontend" "$PAQUETE/database"
cp -R "$REPO_ROOT/deployment" "$PAQUETE/deployment"
rm -rf "$PAQUETE/deployment/tests"
echo '// servidor' > "$PAQUETE/backend/dist/server.js"
echo 'module.exports = 1;' > "$PAQUETE/backend/node_modules/dep/index.js"
printf '{"name":"backend","version":"9.9.9","dependencies":{"dep":"1.0.0"}}\n' > "$PAQUETE/backend/package.json"
echo '<html><app-root></app-root></html>' > "$PAQUETE/frontend/index.html"
cp "$REPO_ROOT"/database/algocredito_upgrade_*.sql "$PAQUETE/database/"
echo '{"baselineVersion":144}' > "$PAQUETE/database/algocredito_baseline.json"
# shellcheck source=/dev/null
source "$REPO_ROOT/deployment/scripts/lib/identity.sh"
# shellcheck source=/dev/null
source "$REPO_ROOT/deployment/scripts/lib/package.sh"
RELEASE_ID="$(app_package_seal "$PAQUETE" 9.9.9 144 144 144 144 24 '' '' true)"
openssl dgst -sha256 -sign "$APP_RELEASE_SIGNING_KEY" -out "$PAQUETE/RELEASE.sig" "$PAQUETE/RELEASE.json"

RESPUESTAS="$TRABAJO/install.answers"
cat > "$RESPUESTAS" <<'EOF'
DEPLOYMENT_MODE=CLOUD
DOMAIN=algocredito.ejemplo.com
FRONTEND_API_BASE_URL=https://api-algocredito.ejemplo.com
NODE_MAJOR=24
DATABASE_MODE=local
REMOTE_APP_DB_ROLE=app_app
INTERNAL_PLATFORM_API_ENABLED=false
ALGOBACK_BILLING_API_BASE_URL=https://billing-api.ejemplo.com
ALGOBACK_BILLING_MODAL_BASE_URL=https://billing.ejemplo.com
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
correr() {
  local paquete="$1"; shift
  APP_INSTALL_SELFTEST="${SELFTEST:-1}" \
  ALGOBACK_BILLING_API_KEY=clave-s2s-de-prueba-sin-valor-alguno \
  ALGOBACK_BILLING_HMAC_SECRET=hmac-de-prueba-sin-valor-alguno-0001 \
  PATH="$TRABAJO/bin:$PATH" APP_ROOT_PREFIX="$TRABAJO/raiz" APP_INSTANCE_ANCHOR="$TRABAJO/raiz/etc/app-instance.conf" \
    "$BASH_MODERNO" "$paquete/deployment/scripts/install.sh" --dry-run --answers "$RESPUESTAS" --non-interactive "$@" 2>&1 || true
}

# 1. Paquete íntegro: el release es el del paquete.
SALIDA="$(correr "$PAQUETE")"
grep -Eq "Release:[[:space:]]+$RELEASE_ID" <<< "$SALIDA" || { printf '%s\n' "$SALIDA" | tail -30 >&2; fail "el release no es $RELEASE_ID."; }
grep -q -- '--dry-run: no se aplicaron cambios\|dry-run' <<< "$SALIDA" || fail "la ejecución en seco no terminó como tal."
info "paquete íntegro: release $RELEASE_ID tomado de RELEASE.json."

# La firma es opcional, pero si RELEASE.json la exige no se puede quitar.
mv "$PAQUETE/RELEASE.sig" "$TRABAJO/RELEASE.sig"
SALIDA="$(correr "$PAQUETE")"
grep -q 'exige una firma' <<< "$SALIDA" \
  || { mv "$TRABAJO/RELEASE.sig" "$PAQUETE/RELEASE.sig"; fail "se aceptó un paquete al que quitaron la firma requerida."; }
mv "$TRABAJO/RELEASE.sig" "$PAQUETE/RELEASE.sig"
info "firma requerida ausente: rechazada."

# 2. Una firma alterada se rechaza incluso si SHA256SUMS coincide.
cp "$PAQUETE/RELEASE.sig" "$TRABAJO/RELEASE.sig"
printf 'firma alterada\n' > "$PAQUETE/RELEASE.sig"
SALIDA="$(correr "$PAQUETE")"
grep -q 'firma de RELEASE.json' <<< "$SALIDA" \
  || { printf '%s\n' "$SALIDA" | tail -10 >&2; fail "una firma inválida no se rechazó."; }
mv "$TRABAJO/RELEASE.sig" "$PAQUETE/RELEASE.sig"
info "firma alterada: rechazada."

# 2b. Sin firma, basta la integridad SHA-256 del contenido.
rm "$PAQUETE/RELEASE.sig"
RELEASE_ID="$(app_package_seal "$PAQUETE" 9.9.9 144 144 144 144 24)"
SALIDA="$(correr "$PAQUETE")"
grep -Eq "Release:[[:space:]]+$RELEASE_ID" <<< "$SALIDA" \
  || { printf '%s\n' "$SALIDA" | tail -10 >&2; fail "se rechazó un paquete íntegro sin firma."; }
info "paquete sin firma: aceptado con SHA-256."

# 3. Paquete alterado: se rechaza antes de cualquier otra cosa.
echo '// alterado' >> "$PAQUETE/backend/dist/server.js"
SALIDA="$(correr "$PAQUETE")"
grep -q 'no coincide con SHA256SUMS' <<< "$SALIDA" || { printf '%s\n' "$SALIDA" | tail -10 >&2; fail "un paquete alterado no se rechazó."; }
grep -q 'Release:' <<< "$SALIDA" && fail "un paquete alterado llegó a resolverse."
info "paquete alterado: rechazado."

# 3. Sin RELEASE.json solo se pasa en el modo de prueba (que nunca instala):
#    en un servidor (root) se niega y explica cómo generar el paquete. Sin root
#    aquí no se llega a esa línea, así que se comprueba en el código.
INSTALL="$REPO_ROOT/deployment/scripts/install.sh"
grep -q '\[\[ -f "$PROJECT_ROOT/RELEASE.json" || "$INSTALL_SELFTEST" == "true" \]\]' "$INSTALL" \
  || fail "install.sh admite instalar sin paquete fuera del modo de prueba."
grep -q 'package-release.sh' "$INSTALL" || fail "install.sh no explica cómo generar el paquete."
info "árbol sin paquete: solo en modo de prueba."
echo "install.sh desde paquete OK"
