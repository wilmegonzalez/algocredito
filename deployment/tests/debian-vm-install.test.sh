#!/usr/bin/env bash
set -Eeuo pipefail

# Smoke test destructivo para una VM Debian desechable con systemd. No se
# ejecuta accidentalmente en una estación ni en producción.
if [[ "${APP_CLEAN_VM_TEST:-}" != "1" ]]; then
  echo "OMITIDA: define APP_CLEAN_VM_TEST=1 dentro de una VM Debian limpia."
  exit 0
fi

[[ $EUID -eq 0 ]] || { echo "FALLO: ejecuta como root dentro de la VM." >&2; exit 77; }
[[ -n "${APP_TEST_ANSWERS:-}" && -r "$APP_TEST_ANSWERS" ]] || {
  echo "FALLO: define APP_TEST_ANSWERS con un archivo válido." >&2
  exit 64
}
[[ -e /etc/algocredito-clean-vm-test ]] || {
  echo "FALLO: crea /etc/algocredito-clean-vm-test para confirmar que la VM es desechable." >&2
  exit 77
}

source /etc/os-release
[[ "$ID" == debian && "${VERSION_ID%%.*}" =~ ^(12|13)$ ]] || exit 69
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
INSTALL="$ROOT/deployment/scripts/install.sh"
test_app_slug="$(awk -F= '$1 == "APP_SLUG" { print $2; exit }' "$APP_TEST_ANSWERS")"
[[ "$test_app_slug" =~ ^[a-z][a-z0-9]{1,30}$ ]] || {
  echo "FALLO: archivo de prueba debe declarar APP_SLUG válido." >&2
  exit 64
}

# Una VM limpia puede no tener Node; el dry-run debe funcionar igual y no
# crear el ancla ni directorios persistentes.
anchor_before="$(sha256sum /etc/app-instance.conf 2>/dev/null || echo ausente)"
"$INSTALL" --answers "$APP_TEST_ANSWERS" --dry-run
anchor_after="$(sha256sum /etc/app-instance.conf 2>/dev/null || echo ausente)"
[[ "$anchor_before" == "$anchor_after" ]] || { echo "dry-run modificó el sistema." >&2; exit 1; }

# Aprovisiona solo el bootstrap, ejecuta common y falla deliberadamente. El
# install completo posterior debe reanudar sin limpieza manual.
"$ROOT/deployment/scripts/bootstrap-install.sh"
ansible-galaxy collection install -r "$ROOT/deployment/ansible/requirements.yml"
if ANSIBLE_ROLES_PATH="$ROOT/deployment/ansible/roles" ansible-playbook \
   -i localhost, "$ROOT/deployment/tests/ansible/fail-after-common.yml" \
   -e "test_app_slug=$test_app_slug"; then
  echo "FALLO: escenario de interrupción no falló." >&2
  exit 1
fi

# Interrumpe después de cada frontera persistida. Cada siguiente ejecución debe
# detectar FAILED_PARTIAL, conservar secretos y continuar sin limpieza manual.
interrupt_stages=(
  secrets_persisted identity_anchor_written bootstrap_complete
  ansible_variables_ready ansible_collections_ready provisioning_complete
  answers_processed final_verification_complete
)
resume_secret_hash=""
for interrupt_stage in "${interrupt_stages[@]}"; do
  set +e
  APP_INSTALL_TEST_HOOKS=1 \
  APP_INSTALL_INTERRUPT_AFTER="$interrupt_stage" \
  INSTALL_TEST_MARKER=/etc/algocredito-clean-vm-test \
    "$INSTALL" --answers "$APP_TEST_ANSWERS"
  interrupted_status=$?
  set -e
  [[ "$interrupted_status" -eq 99 ]] || {
    echo "FALLO: interrupción $interrupt_stage devolvió $interrupted_status." >&2
    exit 1
  }
  state_file="/etc/$test_app_slug/install-state.json"
  grep -q '"state": "FAILED_PARTIAL"' "$state_file" \
    || { echo "FALLO: $interrupt_stage no dejó FAILED_PARTIAL." >&2; exit 1; }
  [[ "$(stat -c '%a' "$state_file")" == 600 ]] \
    || { echo "FALLO: state file no es 0600." >&2; exit 1; }
  current_secret_hash="$(sha256sum "/etc/$test_app_slug/.install-resume-secrets/JWT_SECRET" | awk '{print $1}')"
  [[ -z "$resume_secret_hash" || "$resume_secret_hash" == "$current_secret_hash" ]] \
    || { echo "FALLO: JWT_SECRET cambió durante resume." >&2; exit 1; }
  resume_secret_hash="$current_secret_hash"
done

"$INSTALL" --answers "$APP_TEST_ANSWERS"
app_slug="$(sed -nE 's/^APP_SLUG=([a-z0-9]+)$/\1/p' /etc/app-instance.conf | head -1)"
[[ -n "$app_slug" ]] || { echo "FALLO: instalación no creó identidad." >&2; exit 1; }
"/usr/local/lib/$app_slug/verify.sh"
grep -q '"state": "INSTALLED"' "/etc/$app_slug/install-state.json" \
  || { echo "FALLO: instalación final no quedó INSTALLED." >&2; exit 1; }
[[ ! -e "/etc/$app_slug/.install-resume-secrets" ]] \
  || { echo "FALLO: secretos temporales no se retiraron al verificar." >&2; exit 1; }

# Incidente real: daily existe, main falta. El rerun debe recuperar main antes
# de arrancar daemon, sin limpieza manual. Solo corre en VM marcada desechable.
signature_backup="$(mktemp -d)"
systemctl stop clamav-daemon clamav-freshclam
for signature in /var/lib/clamav/main.cvd /var/lib/clamav/main.cld; do
  [[ -e "$signature" ]] && mv "$signature" "$signature_backup/"
done
[[ -n "$(find /var/lib/clamav -maxdepth 1 -type f \
  \( -name daily.cvd -o -name daily.cld \) -size +0c -print -quit)" ]] \
  || { echo "FALLO: escenario requiere daily presente." >&2; exit 1; }
"$INSTALL" --answers "$APP_TEST_ANSWERS"
[[ -n "$(find /var/lib/clamav -maxdepth 1 -type f \
  \( -name main.cvd -o -name main.cld \) -size +0c -print -quit)" ]] \
  || { echo "FALLO: rerun no recuperó main." >&2; exit 1; }
rm -rf "$signature_backup"
"/usr/local/lib/$app_slug/verify.sh"

# Daemon detenido, socket no predeterminado y usuario sin grupo. Un único rerun
# debe restaurar servicio, detectar nueva ruta y reparar permisos.
systemctl stop clamav-daemon
custom_socket="/var/run/clamav/${app_slug}-integration.ctl"
sed -i -E "s|^[[:space:]]*LocalSocket[[:space:]]+.*$|LocalSocket $custom_socket|" \
  /etc/clamav/clamd.conf
gpasswd -d "$app_slug" clamav >/dev/null 2>&1 || true
"$INSTALL" --answers "$APP_TEST_ANSWERS"
[[ -S "$custom_socket" ]] || { echo "FALLO: socket detectado no fue creado." >&2; exit 1; }
id -nG "$app_slug" | tr ' ' '\n' | grep -qx clamav \
  || { echo "FALLO: rerun no restauró grupo clamav." >&2; exit 1; }
"/usr/local/lib/$app_slug/verify.sh"

# Segundo pase: prueba idempotencia completa y recuperación del estado ya
# provisionado.
"$INSTALL" --answers "$APP_TEST_ANSWERS"
"/usr/local/lib/$app_slug/verify.sh"

nodesource_entries="$(grep -RhsE '^[^#].*deb\.nodesource\.com' \
  /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources \
  2>/dev/null | wc -l)"
[[ "$nodesource_entries" -eq 1 ]] || {
  echo "FALLO: hay $nodesource_entries fuentes NodeSource activas; se esperaba 1." >&2
  exit 1
}

memory_mb=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 ))
swap_mb=$(( $(awk '/SwapTotal/ {print $2}' /proc/meminfo) / 1024 ))
if ((memory_mb < 8192)); then
  ((swap_mb >= 3584)) || { echo "FALLO: swap insuficiente tras instalar." >&2; exit 1; }
fi

echo "OK: instalación y segundo pase verificados en Debian $VERSION_ID."
