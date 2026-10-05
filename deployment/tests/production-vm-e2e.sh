#!/usr/bin/env bash
# Orquesta VM QEMU real y descartable para Debian 12/13.
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
DEBIAN_VERSION=""
VM_HOSTNAME=""
KEEP=false
PACKAGE_ARCHIVE=""
CACHE_ROOT="${PRODUCTION_E2E_CACHE:-$ROOT/.cache/production-readiness}"
WORK=""
QEMU_PID=""
SSH_PORT=""

usage() {
  echo "Uso: $0 --debian 12|13 --package PAQUETE.tar.gz [--hostname NOMBRE] [--keep]"
}
while (($#)); do
  case "$1" in
    --debian) DEBIAN_VERSION="${2:-}"; shift 2 ;;
    --package) [[ $# -ge 2 ]] || { usage >&2; exit 64; }; PACKAGE_ARCHIVE="$2"; shift 2 ;;
    --hostname) VM_HOSTNAME="${2:-}"; shift 2 ;;
    --keep) KEEP=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; exit 64 ;;
  esac
done
[[ "$DEBIAN_VERSION" == 12 || "$DEBIAN_VERSION" == 13 ]] \
  || { usage >&2; exit 64; }
VM_HOSTNAME="${VM_HOSTNAME:-algocredito-debian-$DEBIAN_VERSION.example.test}"
[[ "$VM_HOSTNAME" =~ ^[a-z0-9.-]+$ ]] || { echo "Hostname inválido." >&2; exit 64; }
[[ -f "$PACKAGE_ARCHIVE" && -f "$PACKAGE_ARCHIVE.sha256" ]] \
  || { echo "Se requiere paquete sellado y checksum externo; no se instalan fuentes." >&2; exit 66; }
PACKAGE_ARCHIVE="$(cd "$(dirname "$PACKAGE_ARCHIVE")" && pwd)/$(basename "$PACKAGE_ARCHIVE")"
# Verifica el mismo artefacto que recibirá el instalador, antes de crear la VM.
source "$ROOT/deployment/scripts/lib/package.sh"
PACKAGE_CHECK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-vm-package.XXXXXX")"
if ! PACKAGE_ROOT="$(app_package_extract "$PACKAGE_ARCHIVE" "$PACKAGE_CHECK/extracted")" \
  || ! app_package_verify "$PACKAGE_ROOT"; then
  rm -rf -- "$PACKAGE_CHECK"
  exit 65
fi
PACKAGE_NAME="$(basename "$PACKAGE_ROOT")"
if [[ "$(basename "$PACKAGE_ARCHIVE")" != "$PACKAGE_NAME.tar.gz" ]] \
  || ! python3 - "$PACKAGE_ROOT/RELEASE.json" <<'PY'
import json, re, sys
manifest = json.load(open(sys.argv[1]))
assert manifest.get('gitDirty') is False, 'El release debe proceder de un checkout limpio'
assert re.fullmatch(r'[0-9a-f]{40}', manifest.get('gitCommit', '')), 'Commit exacto ausente'
assert manifest.get('builtAt'), 'builtAt ausente'
PY
then
  rm -rf -- "$PACKAGE_CHECK"
  echo "Se requiere un release reproducible con nombre, commit y builtAt válidos." >&2
  exit 65
fi
rm -rf -- "$PACKAGE_CHECK"

for command_name in qemu-system-x86_64 qemu-img cloud-localds curl gpgv \
  ssh scp ssh-keygen tar sha512sum python3; do
  command -v "$command_name" >/dev/null \
    || { echo "Falta herramienta host: $command_name" >&2; exit 69; }
done

mkdir -p "$CACHE_ROOT"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-vm-$DEBIAN_VERSION.XXXXXX")"
cleanup() {
  local status=$?
  if [[ -n "$QEMU_PID" ]] && kill -0 "$QEMU_PID" 2>/dev/null; then
    kill "$QEMU_PID" 2>/dev/null || true
    wait "$QEMU_PID" 2>/dev/null || true
  fi
  if [[ "$KEEP" == true ]]; then
    echo "VM conservada en $WORK" >&2
  else
    rm -rf -- "$WORK"
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

case "$DEBIAN_VERSION" in
  12) codename=bookworm; image=debian-12-genericcloud-amd64.qcow2 ;;
  13) codename=trixie; image=debian-13-genericcloud-amd64.qcow2 ;;
esac
base_url="https://cloud.debian.org/images/cloud/$codename/latest"
base_image="$CACHE_ROOT/$image"
checksums="$CACHE_ROOT/$codename-SHA512SUMS"
signature="$CACHE_ROOT/$codename-SHA512SUMS.sign"

curl --fail --location --retry 4 --silent --show-error \
  "$base_url/SHA512SUMS" -o "$checksums"
curl --fail --location --retry 4 --silent --show-error \
  "$base_url/SHA512SUMS.sign" -o "$signature"
verified_signature=false
for keyring in /usr/share/keyrings/debian-cloud-keyring.gpg \
               /usr/share/keyrings/debian-archive-keyring.gpg; do
  [[ -r "$keyring" ]] || continue
  if gpgv --keyring "$keyring" "$signature" "$checksums" >/dev/null 2>&1; then
    verified_signature=true
    break
  fi
done
[[ "$verified_signature" == true ]] \
  || { echo "No se pudo verificar firma oficial de imagen Debian." >&2; exit 65; }

checksum_line="$(grep -E "[[:space:]*]${image}$" "$checksums" | head -1)"
[[ -n "$checksum_line" ]] || { echo "Checksum de $image ausente." >&2; exit 65; }
expected_checksum="${checksum_line%%[[:space:]]*}"
actual_checksum="$(sha512sum "$base_image" 2>/dev/null | awk '{print $1}' || true)"
if [[ "$actual_checksum" != "$expected_checksum" ]]; then
  curl --fail --location --retry 4 --silent --show-error \
    "$base_url/$image" -o "$base_image.tmp"
  mv "$base_image.tmp" "$base_image"
fi
(cd "$CACHE_ROOT" && printf '%s\n' "$checksum_line" | sha512sum -c -)

ssh-keygen -q -t ed25519 -N '' -f "$WORK/id_e2e"
public_key="$(cat "$WORK/id_e2e.pub")"
cat >"$WORK/user-data" <<EOF
#cloud-config
hostname: ${VM_HOSTNAME%%.*}
fqdn: $VM_HOSTNAME
manage_etc_hosts: true
users:
  - name: e2e
    groups: [sudo]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - $public_key
growpart:
  mode: auto
  devices: ['/']
resize_rootfs: true
timezone: Etc/UTC
runcmd:
  - [touch, /etc/algocredito-production-e2e]
EOF
cat >"$WORK/meta-data" <<EOF
instance-id: algocredito-$DEBIAN_VERSION-$(date +%s)
local-hostname: ${VM_HOSTNAME%%.*}
EOF
cloud-localds "$WORK/seed.iso" "$WORK/user-data" "$WORK/meta-data"
qemu-img create -q -f qcow2 -F qcow2 -b "$base_image" "$WORK/disk.qcow2"
qemu-img resize -q "$WORK/disk.qcow2" 45G

SSH_PORT="$(python3 - <<'PY'
import socket
s = socket.socket(); s.bind(('127.0.0.1', 0)); print(s.getsockname()[1]); s.close()
PY
)"
accel=tcg
cpu=max
if [[ -r /dev/kvm && -w /dev/kvm ]]; then
  accel=kvm
  cpu=host
fi
qemu-system-x86_64 \
  -name "algocredito-debian-$DEBIAN_VERSION" -machine accel="$accel" \
  -cpu "$cpu" -smp 2 -m 4096 \
  -drive "file=$WORK/disk.qcow2,if=virtio,format=qcow2" \
  -drive "file=$WORK/seed.iso,if=virtio,format=raw,readonly=on" \
  -device virtio-net-pci,netdev=net0 \
  -netdev "user,id=net0,hostfwd=tcp:127.0.0.1:$SSH_PORT-:22" \
  -nographic -serial "file:$WORK/serial.log" -monitor none \
  -pidfile "$WORK/qemu.pid" >"$WORK/qemu.out" 2>&1 &
QEMU_PID=$!

ssh_options=(-i "$WORK/id_e2e" -p "$SSH_PORT" -o BatchMode=yes \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o ConnectTimeout=5)
scp_options=(-i "$WORK/id_e2e" -P "$SSH_PORT" -o BatchMode=yes \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o ConnectTimeout=5)
wait_for_ssh() {
  local attempts="${1:-120}"
  for ((i=1; i<=attempts; i++)); do
    kill -0 "$QEMU_PID" 2>/dev/null || {
      tail -80 "$WORK/serial.log" >&2 || true
      return 1
    }
    if ssh "${ssh_options[@]}" e2e@127.0.0.1 true >/dev/null 2>&1; then
      return 0
    fi
    sleep 3
  done
  return 1
}
wait_for_ssh || { echo "VM no aceptó SSH." >&2; exit 1; }
ssh "${ssh_options[@]}" e2e@127.0.0.1 \
  'cloud-init status --wait >/dev/null && sudo test -f /etc/algocredito-production-e2e'

# Transfiere el archivo original, sin construir ni alterar el release.
scp "${scp_options[@]}" "$PACKAGE_ARCHIVE" "$PACKAGE_ARCHIVE.sha256" \
  "$ROOT/deployment/scripts/lib/package.sh" \
  "$SCRIPT_DIR/production-install-guest.test.sh" \
  e2e@127.0.0.1:/tmp/
ssh "${ssh_options[@]}" e2e@127.0.0.1 \
  'sudo install -d -m 0700 /root/algocredito-e2e && sudo install -m 0700 /tmp/production-install-guest.test.sh /root/algocredito-e2e/production-install-guest.test.sh'

remote_test=/root/algocredito-e2e/production-install-guest.test.sh
run_guest() {
  local phase="$1"
  ssh "${ssh_options[@]}" e2e@127.0.0.1 \
    "sudo PRODUCTION_E2E_HOSTNAME='$VM_HOSTNAME' PRODUCTION_E2E_DOMAIN='$VM_HOSTNAME' PRODUCTION_E2E_SOURCE_ROOT='/opt/algocredito-e2e-package/$PACKAGE_NAME' bash '$remote_test' '$phase'" \
    | tee "$WORK/guest-$phase.log"
}
run_guest prepare
# UFW prepara Python como dependencia. La imagen base no tiene por qué
# incluirlo antes; la verificación del archivo sellado sigue siendo obligatoria.
ssh "${ssh_options[@]}" e2e@127.0.0.1 \
  "sudo bash -c 'source /tmp/package.sh; package_root=\$(app_package_extract /tmp/$(basename "$PACKAGE_ARCHIVE") /opt/algocredito-e2e-package); app_package_verify \"\$package_root\"'"
run_guest install

ssh "${ssh_options[@]}" e2e@127.0.0.1 'sudo systemctl reboot' >/dev/null 2>&1 || true
sleep 5
wait_for_ssh 160 || { echo "VM no volvió después de reboot." >&2; exit 1; }
run_guest verify-after-reboot

echo "PASS E2E: Debian $DEBIAN_VERSION, instalación limpia, reboot y rerun."
