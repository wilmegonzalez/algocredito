#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Bootstrap también debe funcionar antes de que Ansible repare /etc/default/locale.
# shellcheck source=lib/locale.sh
source "$SCRIPT_DIR/lib/locale.sh"
DRY_RUN=false
NODE_MAJOR=""
while (($#)); do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --node-major)
      [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || { echo "Major Node.js inválido." >&2; exit 64; }
      NODE_MAJOR="$2"
      shift 2
      ;;
    *) echo "Uso: bootstrap-install.sh [--dry-run] [--node-major N]" >&2; exit 64 ;;
  esac
done

[[ $EUID -eq 0 || "${APP_BOOTSTRAP_SELFTEST:-${APP_BOOTSTRAP_SELFTEST:-}}" == "1" ]] || {
  echo "Ejecuta el bootstrap con sudo." >&2
  exit 77
}

os_release="${APP_OS_RELEASE_FILE:-${APP_OS_RELEASE_FILE:-/etc/os-release}}"
[[ -r "$os_release" ]] || { echo "No se encontró $os_release." >&2; exit 69; }
# shellcheck disable=SC1090
source "$os_release"
[[ "${ID:-}" == "debian" ]] || { echo "Solo Debian está soportado." >&2; exit 69; }
case "${VERSION_ID%%.*}" in 12|13) ;; *) echo "Debian ${VERSION_ID:-?} no soportado." >&2; exit 69 ;; esac

packages=(ansible-core python3 python3-apt rsync ca-certificates)
if [[ "$DRY_RUN" == "true" ]]; then
  echo "PLAN: normalizar NodeSource antes de actualizar APT."
  echo "PLAN: instalar bootstrap mínimo: ${packages[*]}."
  echo "--dry-run: bootstrap no modificó nada."
  exit 0
fi

normalizer_arguments=()
[[ -z "$NODE_MAJOR" ]] || normalizer_arguments+=(--node-major "$NODE_MAJOR")
"$SCRIPT_DIR/normalize-nodesource.sh" "${normalizer_arguments[@]}"

old_debian_frontend="${DEBIAN_FRONTEND-}"
cleanup() {
  local status=$?
  if [[ -n "$old_debian_frontend" ]]; then
    export DEBIAN_FRONTEND="$old_debian_frontend"
  else
    unset DEBIAN_FRONTEND
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends "${packages[@]}"

for required in ansible-playbook ansible-galaxy python3 rsync; do
  command -v "$required" >/dev/null 2>&1 || {
    echo "Bootstrap incompleto: falta $required después de instalar paquetes." >&2
    exit 69
  }
done

echo "Bootstrap mínimo listo. Node.js, PostgreSQL y servicios quedan a cargo de Ansible."
