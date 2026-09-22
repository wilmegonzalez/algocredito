#!/usr/bin/env bash
# Ejecutado dentro de VM Debian desechable con servicios reales.
set -Eeuo pipefail
umask 077

# Este guion se ejecuta DENTRO de una VM Debian desechable, no en el portátil
# de quien desarrolla: necesita servicios reales y un dominio de verdad. Sin
# esas variables no hay nada que probar, así que se omite en vez de fallar.
# Un fallo aquí era ruido que tapaba fallos verdaderos en la misma tanda.
if [[ -z "${PRODUCTION_E2E_HOSTNAME:-}" || -z "${PRODUCTION_E2E_DOMAIN:-}" ]]; then
  echo "OMITIDA: requiere PRODUCTION_E2E_HOSTNAME y PRODUCTION_E2E_DOMAIN " \
       "(se ejecuta dentro de una VM Debian desechable)."
  exit 0
fi

PHASE="${1:-}"
SOURCE_ROOT="${PRODUCTION_E2E_SOURCE_ROOT:-/opt/algocredito-source}"
HOSTNAME_EXPECTED="${PRODUCTION_E2E_HOSTNAME:?PRODUCTION_E2E_HOSTNAME requerido}"
DOMAIN="${PRODUCTION_E2E_DOMAIN:?PRODUCTION_E2E_DOMAIN requerido}"
MARKER=/etc/algocredito-production-e2e
ANSWERS=/root/algocredito-install.answers
STATE=/root/algocredito-production-e2e.state
INSTALL="$SOURCE_ROOT/deployment/scripts/install.sh"
GATE=/usr/local/lib/algocredito/production-readiness.sh

fail() { echo "FAIL E2E guest: $*" >&2; exit 1; }
pass() { echo "PASS E2E guest: $*"; }

[[ $EUID -eq 0 ]] || fail "requiere root."
[[ -f "$MARKER" ]] || fail "VM no está marcada como desechable."
source /etc/os-release
[[ "$ID" == debian && "${VERSION_ID%%.*}" =~ ^(12|13)$ ]] \
  || fail "requiere Debian 12/13."
[[ "$(hostname -f)" == "$HOSTNAME_EXPECTED" ]] \
  || fail "hostname $(hostname -f), esperado $HOSTNAME_EXPECTED."

prepare_fixture() {
  # Única preparación de escenario: UFW debe contener una regla ajena antes
  # del instalador y HTTPS usa CA local confiable porque ACME público no puede
  # alcanzar una VM detrás de NAT. Node/PostgreSQL/Ansible siguen ausentes.
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    ufw openssl ca-certificates >/dev/null
  # Evita que apt-daily cambie dpkg durante la ventana exacta donde se prueba
  # inmutabilidad de --dry-run. No sustituye ningún servicio de AlgoCredito.
  systemctl stop apt-daily.timer apt-daily-upgrade.timer 2>/dev/null || true
  systemctl mask apt-daily.service apt-daily-upgrade.service \
    apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true

  ufw allow 22/tcp comment 'SSH E2E' >/dev/null
  ufw allow 8443/tcp comment 'REGLA-PREEXISTENTE-E2E' >/dev/null
  ufw --force enable >/dev/null

  install -d -o root -g root -m 0700 /etc/ssl/algocredito
  openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 365 \
    -subj '/CN=AlgoCredito E2E Root CA' \
    -keyout /etc/ssl/algocredito/e2e-ca.key \
    -out /etc/ssl/algocredito/e2e-ca.crt >/dev/null 2>&1
  openssl req -newkey rsa:2048 -sha256 -nodes \
    -subj "/CN=$DOMAIN" \
    -keyout /etc/ssl/algocredito/privkey.pem \
    -out /etc/ssl/algocredito/server.csr >/dev/null 2>&1
  printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$DOMAIN" \
    >/etc/ssl/algocredito/server.ext
  openssl x509 -req -sha256 -days 120 \
    -in /etc/ssl/algocredito/server.csr \
    -CA /etc/ssl/algocredito/e2e-ca.crt \
    -CAkey /etc/ssl/algocredito/e2e-ca.key -CAcreateserial \
    -extfile /etc/ssl/algocredito/server.ext \
    -out /etc/ssl/algocredito/fullchain.pem >/dev/null 2>&1
  chmod 0600 /etc/ssl/algocredito/*.key /etc/ssl/algocredito/privkey.pem
  chmod 0644 /etc/ssl/algocredito/*.crt /etc/ssl/algocredito/fullchain.pem
  cp /etc/ssl/algocredito/e2e-ca.crt \
    /usr/local/share/ca-certificates/algocredito-e2e.crt
  update-ca-certificates >/dev/null

  cat >"$ANSWERS" <<EOF
APP_SLUG=algocredito
APP_DISPLAY_NAME=AlgoCredito
DEPLOYMENT_MODE=CLOUD
DOMAIN=$DOMAIN
FRONTEND_API_BASE_URL=https://$DOMAIN
NODE_MAJOR=24
DATABASE_MODE=local
INTERNAL_PLATFORM_API_ENABLED=true
INTERNAL_PLATFORM_CLIENT_ID=algocredito-e2e-control
CERTBOT_ENABLED=false
CERTBOT_EMAIL=
CERTBOT_STAGING=false
TLS_CERTIFICATE_PATH=/etc/ssl/algocredito/fullchain.pem
TLS_PRIVATE_KEY_PATH=/etc/ssl/algocredito/privkey.pem
MANAGE_FIREWALL=true
SSH_PORT=22
MANAGE_SWAP=true
EOF
  chmod 0600 "$ANSWERS"
  touch "$MARKER"
  pass "fixture UFW/TLS preparada sin runtime"
}

install_phase() {
  [[ -x "$INSTALL" && -r "$ANSWERS" ]] || fail "artefacto o respuestas ausentes."
  for forbidden in node npm psql pg_dump pg_restore ansible ansible-playbook; do
    command -v "$forbidden" >/dev/null 2>&1 \
      && fail "$forbidden estaba preinstalado antes de install.sh."
  done
  compgen -G '/var/lib/clamav/main.*' >/dev/null \
    && fail "ClamAV ya tenía main antes de instalación limpia."

  memory_mb=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 ))
  ((memory_mb >= 3800 && memory_mb <= 4300)) \
    || fail "VM no tiene aproximadamente 4 GB RAM: $memory_mb MB."
  swap_mb=$(( $(awk '/SwapTotal/ {print $2}' /proc/meminfo) / 1024 ))
  ((swap_mb < 100)) || fail "VM debe iniciar sin swap; encontró $swap_mb MB."

  dpkg_before="$(sha256sum /var/lib/dpkg/status | awk '{print $1}')"
  anchor_before="$(sha256sum /etc/app-instance.conf 2>/dev/null || printf ausente)"
  [[ ! -e /etc/algocredito && ! -e /opt/algocredito ]] \
    || fail "VM no está limpia."
  "$INSTALL" --answers "$ANSWERS" --non-interactive --dry-run
  dpkg_after="$(sha256sum /var/lib/dpkg/status | awk '{print $1}')"
  anchor_after="$(sha256sum /etc/app-instance.conf 2>/dev/null || printf ausente)"
  [[ "$dpkg_before" == "$dpkg_after" && "$anchor_before" == "$anchor_after" ]] \
    || fail "dry-run modificó paquetes o identidad."
  [[ ! -e /etc/algocredito && ! -e /opt/algocredito ]] \
    || fail "dry-run creó rutas de aplicación."
  command -v node >/dev/null 2>&1 && fail "dry-run instaló Node."
  pass "dry-run inmutable sin Node"

  "$INSTALL" --answers "$ANSWERS" --non-interactive
  [[ -x "$GATE" ]] || fail "Production Readiness Gate no quedó instalado."
  grep -q '"state": "INSTALLED"' /etc/algocredito/install-state.json \
    || fail "instalación no terminó INSTALLED."
  grep -qx 'DEPLOYMENT_MODE=CLOUD' /etc/algocredito/algocredito.env \
    || fail "instalación no quedó CLOUD."
  grep -qx 'TENANCY_MODE=MULTI_TENANT' /etc/algocredito/algocredito.env \
    || fail "instalación no quedó MULTI_TENANT."
  installed_swap_mb=$(( $(awk '/SwapTotal/ {print $2}' /proc/meminfo) / 1024 ))
  ((installed_swap_mb >= 3900 && installed_swap_mb <= 4300)) \
    || fail "instalación no dejó aproximadamente 4 GB swap: $installed_swap_mb MB."

  expected="$(find "$SOURCE_ROOT/outputs/algocredito-database" -maxdepth 1 \
    -name 'algocredito_upgrade_*.sql' -printf '%f\n' \
    | sed -nE 's/^algocredito_upgrade_0*([0-9]+).*/\1/p' | sort -n | tail -1)"
  migration_url="$(sed -n 's/^MIGRATION_DATABASE_URL=//p' /etc/algocredito/migration.env)"
  actual="$(psql "$migration_url" -X -Atqc 'SELECT max(version) FROM schema_migrations')"
  [[ "$actual" == "$expected" ]] \
    || fail "schema $actual; esperado $expected."

  current_before="$(readlink -f /opt/algocredito/current)"
  custom_rule_before="$(ufw status | grep -c '8443/tcp.*ALLOW')"
  printf 'CURRENT=%q\nCUSTOM_RULE_COUNT=%q\n' \
    "$current_before" "$custom_rule_before" >"$STATE"
  chmod 0600 "$STATE"
  pass "instalación limpia y schema v$actual"
}

verify_after_reboot_phase() {
  [[ -r "$STATE" ]] || fail "estado de primera instalación ausente."
  # shellcheck disable=SC1090
  source "$STATE"
  for _ in {1..30}; do
    [[ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" == yes ]] && break
    sleep 2
  done
  for _ in {1..45}; do
    curl --silent --fail http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break
    sleep 2
  done
  [[ -z "$(systemctl --failed --no-legend --plain)" ]] \
    || fail "systemd tiene unidades fallidas tras reboot."
  "$GATE" --require-ufw-rule 8443/tcp
  pass "gate inicial después de reboot"

  "$INSTALL" --answers "$ANSWERS" --non-interactive
  [[ "$(readlink -f /opt/algocredito/current)" == "$CURRENT" ]] \
    || fail "segundo install cambió release sin cambios de fuente."
  [[ "$(ufw status | grep -c '8443/tcp.*ALLOW')" == "$CUSTOM_RULE_COUNT" ]] \
    || fail "segundo install perdió o duplicó regla UFW preexistente."
  [[ "$(awk '$1 == "/swapfile" {count++} END {print count+0}' /etc/fstab)" == 1 ]] \
    || fail "segundo install duplicó /swapfile en fstab."
  "$GATE" --require-ufw-rule 8443/tcp
  pass "segundo install idempotente"
}

case "$PHASE" in
  prepare) prepare_fixture ;;
  install) install_phase ;;
  verify-after-reboot) verify_after_reboot_phase ;;
  *) fail "fase válida: prepare, install, verify-after-reboot." ;;
esac
