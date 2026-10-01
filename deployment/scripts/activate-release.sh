#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Pone en servicio un release instalado: /opt/<slug>/current -> releases/<id>.
#
#   activate-release.sh /opt/<slug>/releases/<id>
#
# Antes de mover nada comprueba que el release puede arrancar. El cambio es
# un rename(2) del enlace: atómico. `previous` queda en el release que estaba,
# para rollback.sh. No reinicia el API: lo hace quien llama (Ansible o
# update.sh), que también decide qué hacer si no queda sano.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# shellcheck source=lib/package.sh
source "$SCRIPT_DIR/lib/package.sh"

RELEASE_DIR="${1:-}"
[[ $EUID -eq 0 || "${APP_DEPLOY_SELFTEST:-}" == "1" ]] || {
  echo "activate-release.sh debe ejecutarse como root." >&2
  exit 77
}
[[ -n "$RELEASE_DIR" && -d "$RELEASE_DIR" ]] || { echo "Uso: activate-release.sh RUTA_RELEASE" >&2; exit 64; }
RELEASE_DIR="$(readlink -f "$RELEASE_DIR")"
app_layout_release_complete "$RELEASE_DIR" || {
  echo "Release incompleto: $RELEASE_DIR (falta .ready, metadata, backend, frontend o database)." >&2
  exit 66
}
app_package_verify_installed_release "$RELEASE_DIR"

# La marca `.ready` dice que la copia terminó, no que arranque. Un
# node_modules incompleto deja el API muriendo en bucle con el enlace ya
# movido y la versión anterior fuera de servicio: se comprueba aquí, que es el
# último punto en el que no activar todavía no cuesta nada.
missing="$(app_release_missing_backend_dependencies "$RELEASE_DIR/backend")"
[[ -z "$missing" ]] || {
  echo "El release está incompleto y no se activa." >&2
  echo "  Dependencias que faltan: $missing" >&2
  echo "  La versión actual sigue activa." >&2
  exit 66
}

release_id="${RELEASE_DIR##*/}"
app_layout_adopt_components
if [[ "$(app_layout_current_release)" == "$RELEASE_DIR" ]]; then
  echo "Release ya activo: $release_id"
  exit 0
fi
before="$(app_layout_current_release)"
app_layout_activate "$RELEASE_DIR"
app_layout_history "$(python3 -c 'import json,sys,datetime;print(json.dumps({"at":datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),"release":sys.argv[1],"previous":sys.argv[2] or None,"operator":sys.argv[3]}))' \
  "$release_id" "${before##*/}" "${SUDO_USER:-root}")"
echo "Release activo: $release_id${before:+ (anterior: ${before##*/})}"
