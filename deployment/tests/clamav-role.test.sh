#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
BOOTSTRAP="$ROOT/deployment/scripts/clamav-signature-bootstrap.sh"
ROLE="$ROOT/deployment/ansible/roles/clamav/tasks/main.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() { echo "FALLO ClamAV: $*" >&2; exit 1; }
pass() { echo "OK: $*"; }
contains() { grep -Fq -- "$2" "$1" || fail "$(basename "$1") no contiene: $2"; }

[[ -x "$BOOTSTRAP" ]] || fail "bootstrap de firmas no es ejecutable."

make_fake_freshclam() {
  local target="$1"
  cat >"$target" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
count="$(cat "$FAKE_COUNTER")"
count=$((count + 1))
printf '%s\n' "$count" >"$FAKE_COUNTER"
if [[ "${FAKE_LOCK_ATTEMPTS:-0}" -ge "$count" ]]; then
  echo "ERROR: Database directory is locked" >&2
  exit 75
fi
printf 'main signatures\n' >"$FAKE_DATABASE/main.cvd"
printf 'daily signatures\n' >"$FAKE_DATABASE/daily.cld"
EOF
  chmod +x "$target"
}

run_bootstrap() {
  local database="$1" fake="$2" counter="$3"
  FAKE_DATABASE="$database" FAKE_COUNTER="$counter" \
    "$BOOTSTRAP" --database "$database" --freshclam "$fake" \
      --attempts 4 --delay-seconds 0
}

# Debian limpio: ninguna familia existe.
database="$WORK/empty"
mkdir -p "$database"
counter="$WORK/count-empty"
printf '0\n' >"$counter"
fake="$WORK/freshclam-empty"
make_fake_freshclam "$fake"
run_bootstrap "$database" "$fake" "$counter" >/dev/null
[[ -s "$database/main.cvd" && -s "$database/daily.cld" ]] \
  || fail "no recuperó instalación sin firmas."
pass "instalación limpia recupera main y daily"

# daily presente y main ausente: incidente real.
database="$WORK/daily-only"
mkdir -p "$database"
printf 'daily existente\n' >"$database/daily.cvd"
counter="$WORK/count-daily"
printf '0\n' >"$counter"
fake="$WORK/freshclam-daily"
make_fake_freshclam "$fake"
run_bootstrap "$database" "$fake" "$counter" >/dev/null
[[ -s "$database/main.cvd" && "$(cat "$counter")" == 1 ]] \
  || fail "daily presente ocultó main ausente."
pass "daily sin main fuerza descarga inicial"

# Firmas completas: idempotencia, sin freshclam manual.
database="$WORK/complete"
mkdir -p "$database"
printf 'main\n' >"$database/main.cld"
printf 'daily\n' >"$database/daily.cld"
counter="$WORK/count-complete"
printf '0\n' >"$counter"
fake="$WORK/freshclam-complete"
make_fake_freshclam "$fake"
run_bootstrap "$database" "$fake" "$counter" >/dev/null
run_bootstrap "$database" "$fake" "$counter" >/dev/null
[[ "$(cat "$counter")" == 0 ]] || fail "rerun volvió a ejecutar freshclam."
pass "firmas completas y rerun no descargan de nuevo"

# Lock temporal: dos fallos; tercer intento completa.
database="$WORK/locked"
mkdir -p "$database"
counter="$WORK/count-lock"
printf '0\n' >"$counter"
fake="$WORK/freshclam-lock"
make_fake_freshclam "$fake"
FAKE_LOCK_ATTEMPTS=2 run_bootstrap "$database" "$fake" "$counter" >/dev/null 2>&1
[[ "$(cat "$counter")" == 3 && -s "$database/main.cvd" ]] \
  || fail "lock temporal no se reintentó correctamente."
pass "lock temporal se recupera con reintentos"

# Archivo vacío no satisface condición systemd ni validación propia.
database="$WORK/empty-main"
mkdir -p "$database"
: >"$database/main.cvd"
printf 'daily\n' >"$database/daily.cvd"
if "$BOOTSTRAP" --database "$database" --check-only >/dev/null 2>&1; then
  fail "aceptó main vacío."
fi
pass "firmas vacías son rechazadas"

# Contratos no simulables fuera de systemd: orden, socket y diagnóstico.
contains "$ROLE" "clamav-signature-bootstrap.sh"
contains "$ROLE" "Comprobar bases main y daily antes de iniciar daemon"
contains "$ROLE" "Iniciar daemon solo después de validar firmas"
contains "$ROLE" '$1 == "LocalSocket" { print $2; exit }'
contains "$ROLE" "ConditionResult"
contains "$ROLE" "journalctl"
contains "$ROLE" "become_user: \"{{ app_app_user }}\""
contains "$ROLE" "Confirmar archivo limpio mediante socket real"
contains "$ROLE" "Analizar archivo EICAR mediante socket real"
if grep -Eq '/(var/)?run/clamav/clamd\.ctl' "$ROLE"; then
  fail "role todavía hardcodea socket default."
fi

signature_line="$(grep -n 'Comprobar bases main y daily antes de iniciar daemon' "$ROLE" | cut -d: -f1)"
daemon_line="$(grep -n 'Iniciar daemon solo después de validar firmas' "$ROLE" | cut -d: -f1)"
((signature_line < daemon_line)) || fail "daemon se inicia antes de validar firmas."
pass "role conserva orden seguro, socket dinámico y diagnóstico visible"
