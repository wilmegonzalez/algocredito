#!/usr/bin/env bash
# Dentro de un contenedor Debian DESECHABLE (nunca en un host): instala nginx,
# nftables, systemd y Jinja2 de los repositorios oficiales y valida de verdad
# las plantillas del panel. Uso: admin-debian-guest.sh <server|client> ...
set -Eeuo pipefail
role="${1:?}"
export DEBIAN_FRONTEND=noninteractive
[[ -f /.dockerenv ]] || { echo 'Solo en un contenedor desechable.' >&2; exit 77; }
if [[ "$role" == client ]]; then
  apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends curl ca-certificates >/dev/null
  target="$2"
  probe() { curl -sk -o /dev/null -w '%{http_code}' --connect-timeout 3 "$@" || true; }
  echo "https_root=$(probe "https://$target/")"
  echo "https_api=$(probe "https://$target/admin-api/health")"
  echo "https_api_spoofed=$(probe -H 'X-Forwarded-For: 10.32.200.20' -H 'X-Real-IP: 10.32.200.20' "https://$target/admin-api/health")"
  echo "direct_api=$(probe "http://$target:4310/admin-api/health")"
  echo "postgres_port=$( (timeout 3 bash -c "exec 3<>/dev/tcp/$target/5432" && echo open) 2>/dev/null || echo closed)"
  exit 0
fi

apt-get update -qq >/dev/null
apt-get install -y -qq --no-install-recommends nginx nftables python3 python3-jinja2 openssl systemd iproute2 ca-certificates curl >/dev/null
echo "debian=$(cat /etc/debian_version) nginx=$(nginx -v 2>&1 | sed 's/.*\///') nft=$(nft --version | awk '{print $2}') systemd=$(systemctl --version | head -1 | awk '{print $2}')"
SRC=/src
OUT=/work/out-$(cat /etc/debian_version | cut -d. -f1)
rm -rf "$OUT"; mkdir -p "$OUT/ssl" /var/www/admin
# 1. Prueba de plantillas existente, ahora con nginx -t y nft -c reales.
python3 "$SRC/deployment/tests/admin-network-render.test.py" | tail -3
# 2. Vhost y tabla para esta red aislada: escucha la IP privada del contenedor;
#    solo 10.32.200.0/25 está autorizada (el cliente .200 queda fuera).
self_ip="$(ip -4 -o addr show eth0 | awk '{print $4}' | cut -d/ -f1)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=admin.ensayo.internal" \
  -keyout "$OUT/ssl/key.pem" -out "$OUT/ssl/cert.pem" 2>/dev/null
echo '<!doctype html><title>Admin ensayo</title>' > /var/www/admin/index.html
python3 "$SRC/deployment/admin/scripts/render-admin-network.py" --cidrs 10.32.200.0/25 --listen "$self_ip" \
  --server-name admin.ensayo.internal --tls-cert "$OUT/ssl/cert.pem" --tls-key "$OUT/ssl/key.pem" \
  --static-root /var/www/admin --protect-port 5432 --output-dir "$OUT/net" >/dev/null
python3 "$SRC/deployment/admin/scripts/check-admin-network.py" --dir "$OUT/net" --public-site /dev/null | grep -c PASS | sed 's/^/contract_pass=/'
bash "$SRC/deployment/scripts/platform/validate-nginx-site.sh" "$OUT/net/nginx-admin.conf" algocredito-admin.conf >/dev/null 2>&1 \
  && echo 'validate_nginx_site=PASS' || echo 'validate_nginx_site=FAIL'
nft -c -f "$OUT/net/nftables-admin.nft" && echo 'nft_check=PASS'
# 3. Aplicación real (en el espacio de red del contenedor) con el script del despliegue y su reversión.
mkdir -p /etc/nftables.d
ADMIN_NETWORK_BACKUP_ROOT=/var/backups/algocredito-admin bash "$SRC/deployment/admin/scripts/apply-admin-network.sh" "$OUT/net" --apply 2>&1 | tail -1 || true
nginx -s reload 2>/dev/null || nginx
nft list tables | tr '\n' ' ' | sed 's/^/tables=/'; echo
# API simulada en 0.0.0.0:4310 (peor caso: mal enlazada) y un puerto 5432 abierto: el filtro debe ocultarlos.
python3 - <<'PY' &
import http.server, json, socketserver, threading
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"status": "ok", "service": "algocredito-admin"}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
socketserver.TCPServer.allow_reuse_address = True
threading.Thread(target=socketserver.TCPServer(("0.0.0.0", 5432), H).serve_forever, daemon=True).start()
socketserver.TCPServer(("0.0.0.0", 4310), H).serve_forever()
PY
sleep 1
echo "local_api=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4310/admin-api/health)"
# 4. systemd: la unidad renderizada pasa systemd-analyze verify (binarios de referencia creados vacíos).
install -d /opt/algocredito-admin/current/backend/dist/admin /opt/algocredito-admin/current/deployment/admin/scripts /etc/algocredito-admin
touch /opt/algocredito-admin/current/backend/dist/admin/server.js /opt/algocredito-admin/current/deployment/admin/scripts/admin-health.mjs /etc/algocredito-admin/admin.env
[[ -x /usr/bin/node ]] || { printf '#!/bin/sh\nexit 0\n' > /usr/bin/node; chmod +x /usr/bin/node; }
python3 - "$SRC/deployment/admin/systemd/algocredito-admin.service.j2" /etc/systemd/system/algocredito-admin.service <<'PY'
import sys, jinja2
t = jinja2.Environment(undefined=jinja2.StrictUndefined, keep_trailing_newline=True).from_string(open(sys.argv[1]).read())
open(sys.argv[2], "w").write(t.render(admin_display_name="AlgoCredito Admin", admin_opt_root="/opt/algocredito-admin",
    admin_env_file="/etc/algocredito-admin/admin.env", admin_user="algocredito-admin", admin_group="algocredito-admin",
    admin_state_name="algocredito-admin", app_storage_root="/var/lib/algocredito", admin_unit_name="algocredito-admin.service",
    admin_memory_max="384M", admin_egress_allow=["10.40.0.25/32"]))
PY
useradd --system --no-create-home --shell /usr/sbin/nologin algocredito-admin 2>/dev/null || true
install -d /var/lib/algocredito
if out="$(systemd-analyze verify /etc/systemd/system/algocredito-admin.service 2>&1)"; then echo 'systemd_verify=PASS'
else echo "systemd_verify=FAIL $out"; fi
[[ -z "$out" ]] || echo "systemd_verify_output=$(echo "$out" | tr '\n' ' ' | cut -c1-400)"
echo READY > /work/ready-$(cat /etc/debian_version | cut -d. -f1)
sleep "${GUEST_HOLD_SECONDS:-120}"
# Reversión real del filtro y del vhost.
backup="$(ls -d /var/backups/algocredito-admin/network-* | head -1)"
bash "$SRC/deployment/admin/scripts/apply-admin-network.sh" --revert "$backup" >/dev/null 2>&1 || nginx -t
nft list tables | grep -q algocredito_admin && echo 'revert=FAIL' || echo 'revert=PASS'
