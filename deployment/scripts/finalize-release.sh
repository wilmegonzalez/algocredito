#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Propietarios y permisos de un release recién construido.
#
# Una sola implementación para los dos caminos que crean releases: la
# instalación (rol Ansible `algocredito`, lanzado por install.sh) y deploy.sh.
# Antes cada uno lo hacía a su manera, y al separar compilar de ejecutar al
# playbook se le olvidó volver a dejar el directorio del release atravesable:
# systemd no encontraba dist/server.js y el API quedaba caído con el release
# ya activado.
#
# El release nace del usuario de compilación. Aquí pasa a root con el grupo de
# la aplicación, el directorio raíz queda 0755 para que el API y Nginx puedan
# atravesarlo, backend y database se endurecen sin tocar los modos de
# node_modules (lib/release.sh) y el frontend queda legible para Nginx.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"

RELEASE_DIR="${1:-}"
[[ $EUID -eq 0 || "${APP_DEPLOY_SELFTEST:-}" == "1" ]] || {
  echo "finalize-release.sh debe ejecutarse como root." >&2
  exit 77
}
[[ -n "$RELEASE_DIR" && -d "$RELEASE_DIR/backend" && -d "$RELEASE_DIR/database" \
   && -d "$RELEASE_DIR/frontend" ]] || {
  echo "Uso: finalize-release.sh RUTA_RELEASE (con backend/, frontend/ y database/)." >&2
  exit 64
}

chown -R "root:$APP_USER" "$RELEASE_DIR"
chmod 0755 "$RELEASE_DIR"
endurecer_release "$RELEASE_DIR"
chown -R root:www-data "$RELEASE_DIR/frontend"
find "$RELEASE_DIR/frontend" -type d -exec chmod 0755 {} +
find "$RELEASE_DIR/frontend" -type f -exec chmod 0644 {} +
