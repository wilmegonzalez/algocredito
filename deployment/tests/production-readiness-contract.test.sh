#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
GATE="$ROOT/deployment/scripts/production-readiness.sh"
HOST_E2E="$ROOT/deployment/tests/production-vm-e2e.sh"
GUEST_E2E="$ROOT/deployment/tests/production-install-guest.test.sh"

fail() { echo "FALLO production readiness: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "$(basename "$1") no contiene: $2"; }

bash -n "$GATE" "$HOST_E2E" "$GUEST_E2E"

for required in \
  'INSTALL_STATE_VALUE' 'migrate.sh" --verify-only' 'systemctl --failed' \
  'nginx -t' '127.0.0.1:$PORT' ':5432' 'for family in main daily' \
  'LocalSocket' 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE' 'openssl x509' \
  'APP_GATE_MIN_FREE_MB' 'NTPSynchronized' '/swapfile' \
  'verify-backup-access.sh' 'systemctl start "$APP_BACKUP_UNIT"' \
  'APP_GATE_ALGOBACK_API_BASE_URL' 'authentication.cardinalcommerce.com' \
  'geolocation=()' 'runtime-config conserva headers de seguridad' \
  'lastBackupOk' 'production-gate.conf'; do
  contains "$GATE" "$required"
done
contains "$GATE" "printf 'PASS"
contains "$GATE" "printf 'WARN"
contains "$GATE" "printf 'FAIL"
contains "$GATE" '((FAIL_COUNT == 0))'
contains "$GATE" 'backend_health_request_is_ready "http://127.0.0.1:$PORT/api/health"'
contains "$ROOT/deployment/scripts/verify-installation.sh" 'backend_health_request_is_ready "https://$api_domain/api/health"'

# E2E final debe usar VM/systemd/PostgreSQL/ClamAV reales. Ninguna sustitución
# de comandos, contenedor sin systemd ni servidor PostgreSQL falso.
contains "$HOST_E2E" 'qemu-system-x86_64'
contains "$HOST_E2E" 'gpgv --keyring'
contains "$HOST_E2E" 'sha512sum -c -'
contains "$HOST_E2E" '-m 4096'
contains "$HOST_E2E" 'systemctl reboot'
contains "$GUEST_E2E" 'production-readiness.sh'
contains "$GUEST_E2E" '"$INSTALL" --answers'
contains "$GUEST_E2E" 'ufw allow 8443/tcp'
contains "$GUEST_E2E" 'command -v "$forbidden"'
if grep -Eq 'fake|mock|docker|podman' "$HOST_E2E" "$GUEST_E2E"; then
  fail "E2E contiene infraestructura simulada."
fi

echo 'OK: Production Readiness Gate y E2E QEMU real cumplen contrato.'
