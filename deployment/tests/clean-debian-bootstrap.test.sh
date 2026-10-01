#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$ROOT/deployment/scripts"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() { echo "FALLO bootstrap Debian limpio: $*" >&2; exit 1; }
pass() { echo "OK: $*"; }

# Debian 12 y 13: dry-run del bootstrap no escribe ni requiere Node.
for version in 12 13; do
  os="$WORK/os-$version"
  printf 'ID=debian\nVERSION_ID=%s\n' "$version" >"$os"
  before="$(sha256sum "$os")"
  output="$(APP_BOOTSTRAP_SELFTEST=1 APP_OS_RELEASE_FILE="$os" \
    "$SCRIPTS/bootstrap-install.sh" --dry-run)"
  after="$(sha256sum "$os")"
  [[ "$before" == "$after" ]] || fail "bootstrap --dry-run modificó Debian $version."
  grep -q 'no modificó nada' <<<"$output" || fail "dry-run no confirma inmutabilidad."
done
pass "bootstrap dry-run inmutable en Debian 12 y 13"

# La versión del release se valida incluso si no existen python3 ni node.
json_bin="$WORK/json-bin"
mkdir -p "$json_bin"
ln -s "$(command -v awk)" "$json_bin/awk"
version="$(
  PATH="$json_bin" /bin/bash -c \
    'source "$1"; app_require_consistent_version "$2"' _ \
    "$SCRIPTS/lib/version.sh" "$ROOT"
)"
[[ -n "$version" ]] || fail "fallback awk no pudo leer package.json/package-lock."
pass "versión validada sin Node.js ni Python"

# NodeSource: dos formatos y dos Signed-By diferentes deben desaparecer sin
# tocar repositorios ajenos. Segundo pase: byte a byte idéntico.
apt_root="$WORK/apt-root"
mkdir -p "$apt_root/etc/apt/sources.list.d" "$apt_root/etc/apt/keyrings" \
  "$apt_root/usr/share/keyrings"
cat >"$apt_root/etc/apt/sources.list" <<'EOF'
deb http://deb.debian.org/debian bookworm main
deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main
EOF
cat >"$apt_root/etc/apt/sources.list.d/vendor.sources" <<'EOF'
Types: deb
URIs: https://deb.nodesource.com/node_24.x
Suites: nodistro
Components: main
Signed-By: /etc/apt/keyrings/otra-nodesource.gpg

Types: deb
URIs: https://packages.example.invalid/debian
Suites: stable
Components: main
EOF
: >"$apt_root/etc/apt/keyrings/nodesource.gpg"
NODESOURCE_APT_ROOT="$apt_root" "$SCRIPTS/normalize-nodesource.sh" >/dev/null
if rg -i 'deb\.nodesource\.com|nodesource-repo' "$apt_root/etc" >/dev/null; then
  fail "quedó una definición NodeSource conflictiva."
fi
grep -q 'deb.debian.org' "$apt_root/etc/apt/sources.list" || fail "se borró Debian."
grep -q 'packages.example.invalid' "$apt_root/etc/apt/sources.list.d/vendor.sources" \
  || fail "se borró un proveedor ajeno."
first_hash="$(find "$apt_root" -type f -exec sha256sum {} + | sort | sha256sum)"
NODESOURCE_APT_ROOT="$apt_root" "$SCRIPTS/normalize-nodesource.sh" >/dev/null
second_hash="$(find "$apt_root" -type f -exec sha256sum {} + | sort | sha256sum)"
[[ "$first_hash" == "$second_hash" ]] || fail "normalización NodeSource no es idempotente."

cat >"$apt_root/etc/apt/sources.list.d/nodesource.list" <<'EOF'
deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_24.x nodistro main
deb [signed-by=/otro/keyring.gpg] https://deb.nodesource.com/node_24.x nodistro main
deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_20.x nodistro main
EOF
NODESOURCE_APT_ROOT="$apt_root" "$SCRIPTS/normalize-nodesource.sh" --node-major 24 >/dev/null
[[ "$(grep -c 'deb.nodesource.com' "$apt_root/etc/apt/sources.list.d/nodesource.list")" == "1" ]] \
  || fail "no quedó exactamente una fuente NodeSource canónica."
grep -q 'node_24.x' "$apt_root/etc/apt/sources.list.d/nodesource.list" \
  || fail "se conservó un major NodeSource incorrecto."
canonical_hash="$(sha256sum "$apt_root/etc/apt/sources.list.d/nodesource.list")"
NODESOURCE_APT_ROOT="$apt_root" "$SCRIPTS/normalize-nodesource.sh" --node-major 24 >/dev/null
[[ "$canonical_hash" == "$(sha256sum "$apt_root/etc/apt/sources.list.d/nodesource.list")" ]] \
  || fail "fuente canónica cambió durante rerun."
pass "NodeSource queda único y rerun no cambia nada"

# 4 GB RAM sin swap: instalación administrada continúa con plan explícito;
# desactivarla bloquea antes de instalar.
meminfo="$WORK/meminfo"
printf 'MemTotal:       4194304 kB\nSwapTotal:             0 kB\n' >"$meminfo"
PREFLIGHT_MANAGE_SWAP=true APP_PREFLIGHT_SELFTEST=1 \
APP_MEMINFO_FILE="$meminfo" "$SCRIPTS/preflight.sh" --install \
  >"$WORK/preflight-ok" 2>&1 \
  || fail "preflight bloqueó swap que Ansible administrará."
grep -q 'creará 4 GB de swap' "$WORK/preflight-ok" \
  || fail "preflight no explicó el plan de swap."
if PREFLIGHT_MANAGE_SWAP=false APP_PREFLIGHT_SELFTEST=1 \
   APP_MEMINFO_FILE="$meminfo" "$SCRIPTS/preflight.sh" --install --quiet \
   >"$WORK/preflight-fail" 2>&1; then
  fail "preflight aceptó VM pequeña sin swap y sin gestión automática."
fi
grep -q 'MANAGE_SWAP=true' "$WORK/preflight-fail" || fail "mensaje de swap no es accionable."
pass "VM de 4 GB se resuelve o bloquea antes de instalar"

# Bootstrap incompleto: primer apt install falla; segundo intento continúa sin
# limpieza manual. Los binarios posteriores están simulados porque esta prueba
# no debe modificar la máquina que la ejecuta.
fakebin="$WORK/fakebin"
mkdir -p "$fakebin"
counter="$WORK/apt-counter"
printf '0\n' >"$counter"
cat >"$fakebin/apt-get" <<'EOF'
#!/usr/bin/env bash
count=$(cat "$BOOTSTRAP_TEST_COUNTER")
count=$((count + 1))
printf '%s\n' "$count" >"$BOOTSTRAP_TEST_COUNTER"
[[ "$count" -eq 2 ]] && exit 42
exit 0
EOF
for command_name in ansible-playbook ansible-galaxy; do
  cat >"$fakebin/$command_name" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
done
chmod +x "$fakebin"/*
os="$WORK/os-bootstrap"
printf 'ID=debian\nVERSION_ID=12\n' >"$os"
fixture="$WORK/bootstrap-root"
mkdir -p "$fixture/etc/apt/sources.list.d"
printf 'deb https://deb.nodesource.com/node_18.x nodistro main\n' \
  >"$fixture/etc/apt/sources.list.d/nodesource.list"
if PATH="$fakebin:$PATH" BOOTSTRAP_TEST_COUNTER="$counter" \
   APP_BOOTSTRAP_SELFTEST=1 APP_OS_RELEASE_FILE="$os" \
   NODESOURCE_APT_ROOT="$fixture" "$SCRIPTS/bootstrap-install.sh" >/dev/null 2>&1; then
  fail "fallo simulado de apt no abortó bootstrap."
fi
PATH="$fakebin:$PATH" BOOTSTRAP_TEST_COUNTER="$counter" \
APP_BOOTSTRAP_SELFTEST=1 APP_OS_RELEASE_FILE="$os" \
NODESOURCE_APT_ROOT="$fixture" "$SCRIPTS/bootstrap-install.sh" >/dev/null
[[ "$(cat "$counter")" == "4" ]] || fail "rerun no repitió update/install completo."
pass "bootstrap reanuda tras fallo parcial"

grep -q 'app_manage_swap' "$ROOT/deployment/ansible/site.yml" \
  || fail "playbook no recibe política de swap."
grep -q 'No sobrescribir un swapfile existente' \
  "$ROOT/deployment/ansible/roles/common/tasks/main.yml" \
  || fail "playbook puede sobrescribir swap activo."
pass "contrato de swap idempotente presente"
