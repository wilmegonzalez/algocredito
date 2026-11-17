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
SNAPSHOT=/root/algocredito-production-e2e-snapshot.json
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
    -addext 'basicConstraints=critical,CA:TRUE' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' \
    -keyout /etc/ssl/algocredito/e2e-ca.key \
    -out /etc/ssl/algocredito/e2e-ca.crt >/dev/null 2>&1
  openssl req -newkey rsa:2048 -sha256 -nodes \
    -subj "/CN=$DOMAIN" \
    -keyout /etc/ssl/algocredito/privkey.pem \
    -out /etc/ssl/algocredito/server.csr >/dev/null 2>&1
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nsubjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$DOMAIN" \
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

  # La VM prueba infraestructura, sin llamadas ni credenciales de AlgoBack.
  # Conserva los orígenes contractuales en configuración/CSP y bloquea su
  # resolución externa exclusivamente en este huésped marcado desechable.
  printf '\n127.0.0.2 api-dgii.algoback.com\n' >>/etc/hosts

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
SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK
ALGOBACK_BILLING_API_BASE_URL=https://api-dgii.algoback.com
ALGOBACK_BILLING_MODAL_BASE_URL=https://api-dgii.algoback.com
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

install_fixture() {
  # Valores sintéticos sólo para esta VM; nunca guardados en answers ni logs.
  ALGOBACK_BILLING_API_KEY=operational-e2e-not-a-real-api-key \
  ALGOBACK_BILLING_HMAC_SECRET=operational-e2e-not-a-real-hmac-secret-0001 \
    "$INSTALL" --answers "$ANSWERS" --non-interactive "$@"
}

snapshot_installation() {
  python3 - "$SNAPSHOT" "${1:-capture}" <<'PY'
import hashlib, json, pathlib, shlex, subprocess, sys
from urllib.parse import urlparse
root = pathlib.Path('/etc/algocredito')
def env_value(file, key):
    raw = next(x.split('=', 1)[1] for x in (root/file).read_text().splitlines()
               if x.startswith(key+'='))
    return shlex.split(raw)[0]
url = env_value('migration.env', 'MIGRATION_DATABASE_URL')
def query(sql, connection=url):
    result = subprocess.run(['psql', connection, '-X', '-At', '-v', 'ON_ERROR_STOP=1',
                             '-c', sql], text=True, capture_output=True)
    assert result.returncode == 0, 'Falló consulta PostgreSQL; conexión omitida del diagnóstico'
    return result.stdout.strip()
def admin_query(sql):
    # Observación administrativa sólo en el PostgreSQL local de esta VM.
    result = subprocess.run(['runuser', '-u', 'postgres', '--', 'psql',
                             '-d', urlparse(url).path.lstrip('/'), '-X', '-At',
                             '-v', 'ON_ERROR_STOP=1', '-c', sql], text=True, capture_output=True)
    assert result.returncode == 0, 'Falló observación administrativa de PostgreSQL'
    return result.stdout.strip()
runtime = env_value('algocredito.env', 'DATABASE_URL')
backup = env_value('backup.env', 'DATABASE_URL')
role_sql = "SELECT rolcanlogin::int||'|'||rolsuper::int||'|'||rolcreatedb::int||'|'||rolcreaterole::int||'|'||rolbypassrls::int FROM pg_roles WHERE rolname=current_user"
assert query(role_sql, runtime) == '1|0|0|0|0', 'Privilegios runtime incorrectos'
assert query(role_sql) == '1|0|0|0|0', 'Privilegios migrator incorrectos'
assert query(role_sql, backup) == '1|0|0|0|1', 'Privilegios backup incorrectos'
assert len({urlparse(x).username for x in (url, runtime, backup)}) == 3
assert query("SELECT count(*) FROM branches", runtime) == '0', 'Runtime sin contexto tenant ve sucursales'
# Mismas tablas globales justificadas en postgres-rls-coverage.test.ts:
# membresías resuelven tenant antes de autenticar; rutas identifican webhooks
# sin sesión; auditoría interna registra control plane incluso sin tenant.
global_tables = {'memberships', 'subscription_webhook_routes', 'internal_platform_audit_log'}
unprotected = set(query("SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped) AND NOT (c.relrowsecurity AND c.relforcerowsecurity) ORDER BY c.relname").splitlines())
assert unprotected == global_tables, 'Catálogo RLS difiere de las excepciones canónicas'
assert query("SELECT count(*) FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relrowsecurity AND NOT EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid)") == '0', 'Tabla RLS sin política'
assert query("SELECT count(*) FROM pg_sequences WHERE schemaname='public' AND NOT (has_sequence_privilege(format('%I.%I',schemaname,sequencename),'USAGE') AND has_sequence_privilege(format('%I.%I',schemaname,sequencename),'SELECT'))", runtime) == '0', 'Grant runtime de secuencia ausente'
files = [root/x for x in ('algocredito.env', 'migration.env', 'backup.env')]
files += sorted(pathlib.Path('/etc/nginx/sites-enabled').glob('*'))
files += sorted(pathlib.Path('/etc/systemd/system').glob('algocredito*'))
values = {'files': {str(p): {'sha256': hashlib.sha256(p.read_bytes()).hexdigest(),
                          'uid': p.stat().st_uid, 'gid': p.stat().st_gid,
                          'mode': p.stat().st_mode & 0o7777}
                    for p in files if p.is_file()},
          'current': str(pathlib.Path('/opt/algocredito/current').resolve()),
          'database_oid': query('SELECT oid FROM pg_database WHERE datname=current_database()'),
          'migrations': query('SELECT json_agg(m ORDER BY version) FROM schema_migrations m'),
          'counts': {}}
# Sólo conteos y hashes; ningún registro ni secreto se imprime.
for table in query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename").splitlines():
    quoted = '"' + table.replace('"', '""') + '"'
    values['counts'][table] = admin_query(f'SELECT count(*) FROM public.{quoted}')
path = pathlib.Path(sys.argv[1])
if sys.argv[2] == 'compare':
    before = json.loads(path.read_text())
    changed = [key for key in values if values[key] != before[key]]
    assert not changed, f'Segunda instalación cambió: {changed}'
else:
    path.write_text(json.dumps(values, sort_keys=True)); path.chmod(0o600)
print('PASS snapshot de DB, migraciones, datos visibles, secretos, ownership, unidades, Nginx y current')
PY
}

verify_http_headers() {
  python3 - "$DOMAIN" <<'PY'
import http.client, json, ssl, sys
domain = sys.argv[1]
edge = {'strict-transport-security': 'max-age=31536000; includeSubDomains',
        'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(), microphone=(), geolocation=()'}
backend = {'cross-origin-opener-policy': 'same-origin',
           # app.ts autoriza el origen antes de fijar CORP para API en otro FQDN.
           'cross-origin-resource-policy': 'cross-origin', 'x-dns-prefetch-control': 'off',
           'x-download-options': 'noopen', 'x-permitted-cross-domain-policies': 'none',
           'x-xss-protection': '0'}
results = {}
for path, expected in [('/', 200), ('/api/health', 200), ('/api/auth/session', 401),
                       ('/runtime-config.json', 200)]:
    c = http.client.HTTPSConnection(domain, timeout=15, context=ssl.create_default_context())
    c.request('GET', path); response = c.getresponse()
    assert response.status == expected, (path, response.status)
    headers = response.getheaders(); response.read(); c.close()
    names = ['content-security-policy', *edge, *backend]
    values = {name: [v for k, v in headers if k.lower() == name] for name in names}
    for name, value in edge.items():
        assert values[name] == [value], (path, name, values[name])
    for name, value in backend.items():
        assert values[name] == ([value] if path.startswith('/api/') else []), (path, name, values[name])
    assert len(values['content-security-policy']) == 1, (path, values['content-security-policy'])
    csp = values['content-security-policy'][0]
    assert '*' not in csp and 'authentication.cardinalcommerce.com' not in csp
    if not path.startswith('/api/'):
        for key in ('connect-src', 'frame-src'):
            directive = next(x.strip() for x in csp.split(';') if x.strip().startswith(key+' '))
            assert directive.split() == [key, "'self'", 'https://api-dgii.algoback.com'] + (['https://bpd-msc.mycardplace.com'] if key=='frame-src' else []), directive
    results[path] = values
c = http.client.HTTPSConnection(domain, timeout=15, context=ssl.create_default_context())
c.request('GET', '/api/health', headers={'Origin': 'https://unauthorized.example.test'})
response = c.getresponse()
assert response.status == 403, 'API permite origen ajeno a la allowlist'
assert response.getheader('Access-Control-Allow-Origin') is None
response.read(); c.close()
print('HTTP_HEADERS=' + json.dumps(results, sort_keys=True))
PY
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
  install_fixture --dry-run
  dpkg_after="$(sha256sum /var/lib/dpkg/status | awk '{print $1}')"
  anchor_after="$(sha256sum /etc/app-instance.conf 2>/dev/null || printf ausente)"
  [[ "$dpkg_before" == "$dpkg_after" && "$anchor_before" == "$anchor_after" ]] \
    || fail "dry-run modificó paquetes o identidad."
  [[ ! -e /etc/algocredito && ! -e /opt/algocredito ]] \
    || fail "dry-run creó rutas de aplicación."
  command -v node >/dev/null 2>&1 && fail "dry-run instaló Node."
  pass "dry-run inmutable sin Node"

  install_fixture
  verify_installed_phase
}

verify_installed_phase() {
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

  expected="$(find "$SOURCE_ROOT/database" -maxdepth 1 \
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
  snapshot_installation
  verify_http_headers
  nginx -t
  /usr/local/lib/algocredito/verify.sh
  /usr/local/lib/algocredito/status.sh
  printf 'VERSIONS Debian=%s Node=%s PostgreSQL=%s Nginx=%s\n' \
    "$VERSION_ID" "$(node --version)" "$(psql --version)" "$(nginx -v 2>&1)"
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
  verify_http_headers
  pass "gate inicial después de reboot"

  install_fixture
  [[ "$(readlink -f /opt/algocredito/current)" == "$CURRENT" ]] \
    || fail "segundo install cambió release sin cambios de fuente."
  [[ "$(ufw status | grep -c '8443/tcp.*ALLOW')" == "$CUSTOM_RULE_COUNT" ]] \
    || fail "segundo install perdió o duplicó regla UFW preexistente."
  [[ "$(awk '$1 == "/swapfile" {count++} END {print count+0}' /etc/fstab)" == 1 ]] \
    || fail "segundo install duplicó /swapfile en fstab."
  "$GATE" --require-ufw-rule 8443/tcp
  snapshot_installation compare
  verify_http_headers
  nginx -t
  /usr/local/lib/algocredito/verify.sh
  /usr/local/lib/algocredito/status.sh
  pass "segundo install idempotente"
}

case "$PHASE" in
  prepare) prepare_fixture ;;
  install) install_phase ;;
  verify-installed) verify_installed_phase ;;
  verify-after-reboot) verify_after_reboot_phase ;;
  *) fail "fase válida: prepare, install, verify-installed, verify-after-reboot." ;;
esac
