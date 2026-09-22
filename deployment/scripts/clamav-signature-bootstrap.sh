#!/usr/bin/env bash
set -Eeuo pipefail

DATABASE_DIR="/var/lib/clamav"
FRESHCLAM_BIN="/usr/bin/freshclam"
ATTEMPTS=6
DELAY_SECONDS=10
CHECK_ONLY=false

usage() {
  cat <<'EOF'
Uso: clamav-signature-bootstrap.sh [opciones]

  --database RUTA       Directorio de firmas (por defecto /var/lib/clamav)
  --freshclam RUTA      Binario freshclam (por defecto /usr/bin/freshclam)
  --attempts N          Intentos ante locks o fallos temporales (por defecto 6)
  --delay-seconds N     Espera entre intentos (por defecto 10)
  --check-only          Solo valida main y daily; no descarga
EOF
}

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

while (($#)); do
  case "$1" in
    --database) DATABASE_DIR="${2:-}"; shift 2 ;;
    --freshclam) FRESHCLAM_BIN="${2:-}"; shift 2 ;;
    --attempts) ATTEMPTS="${2:-}"; shift 2 ;;
    --delay-seconds) DELAY_SECONDS="${2:-}"; shift 2 ;;
    --check-only) CHECK_ONLY=true; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Opción desconocida: $1" ;;
  esac
done

[[ "$DATABASE_DIR" == /* ]] || fail "El directorio de firmas debe ser absoluto."
[[ "$ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || fail "--attempts debe ser mayor que cero."
[[ "$DELAY_SECONDS" =~ ^[0-9]+$ ]] || fail "--delay-seconds debe ser numérico."
[[ -d "$DATABASE_DIR" ]] || fail "No existe el directorio de firmas: $DATABASE_DIR"

valid_database_file() {
  local family="$1"
  local candidate
  for candidate in "$DATABASE_DIR/$family.cvd" "$DATABASE_DIR/$family.cld"; do
    if [[ -f "$candidate" && -s "$candidate" && -r "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

database_complete() {
  valid_database_file main >/dev/null && valid_database_file daily >/dev/null
}

print_database_state() {
  local family candidate found=false
  for family in main daily; do
    found=false
    for candidate in "$DATABASE_DIR/$family.cvd" "$DATABASE_DIR/$family.cld"; do
      if [[ -e "$candidate" ]]; then
        found=true
        printf '  %s: tamaño=%s legible=%s\n' \
          "$candidate" "$(stat -c '%s' "$candidate" 2>/dev/null || printf '?')" \
          "$([[ -r "$candidate" ]] && printf sí || printf no)"
      fi
    done
    $found || printf '  %s: ausente (.cvd y .cld)\n' "$family"
  done
}

if database_complete; then
  echo "Firmas ClamAV completas; freshclam inicial no es necesario."
  exit 0
fi

if $CHECK_ONLY; then
  echo "Firmas ClamAV incompletas:" >&2
  print_database_state >&2
  exit 1
fi

[[ -x "$FRESHCLAM_BIN" ]] || fail "freshclam no es ejecutable: $FRESHCLAM_BIN"

echo "Firmas ClamAV incompletas; iniciando descarga controlada."
print_database_state

for ((attempt = 1; attempt <= ATTEMPTS; attempt++)); do
  echo "freshclam: intento $attempt de $ATTEMPTS"
  set +e
  "$FRESHCLAM_BIN" --stdout
  freshclam_status=$?
  set -e

  # Algunas versiones descargan las bases y luego terminan con una advertencia.
  # La evidencia autoritativa es main+daily válidas, no el texto de versión.
  if database_complete; then
    echo "Firmas ClamAV iniciales listas."
    exit 0
  fi

  echo "freshclam terminó con código $freshclam_status y las firmas siguen incompletas." >&2
  if ((attempt < ATTEMPTS)); then
    echo "Se reintentará; esto cubre locks y fallos temporales de red." >&2
    sleep "$DELAY_SECONDS"
  fi
done

echo "Firmas ClamAV incompletas después de $ATTEMPTS intentos:" >&2
print_database_state >&2
exit 1
