#!/usr/bin/env bash
# Real HTTP/curl; no systemd or production endpoint needed.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
for tool in python3 curl; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
WORK="$(mktemp -d /tmp/algocredito-health-contract.XXXXXX)"
SERVER_PID=""
cleanup() {
  [[ -z "$SERVER_PID" ]] || { kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; }
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
python3 - "$WORK/port" <<'PY' &
from http.server import HTTPServer,BaseHTTPRequestHandler
from pathlib import Path
import sys
responses={
 '/healthy':(200,'{"status":"ok"}'), '/created':(201,'{"status":"ok"}'),
 '/booting':(200,'{"status":"booting"}'), '/html':(200,'<html>OK</html>'),
 '/empty':(200,''), '/array':(200,'[{"status":"ok"}]'), '/number':(200,'1'),
 '/null':(200,'null'), '/bad':(200,'{'), '/missing':(200,'{}'),
 '/error':(503,'{"status":"ok"}'), '/redirect':(302,'{"status":"ok"}')}
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  code,body=responses[self.path]
  self.send_response(code);self.end_headers();self.wfile.write(body.encode())
 def log_message(self,*args): pass
server=HTTPServer(('127.0.0.1',0),Handler)
Path(sys.argv[1]).write_text(str(server.server_port))
server.serve_forever()
PY
SERVER_PID=$!
for _ in {1..100}; do [[ ! -s "$WORK/port" ]] || break; sleep 0.05; done
[[ -s "$WORK/port" ]] || { echo 'FAIL: servidor de prueba no inició.'; exit 1; }
# shellcheck source=../scripts/components/backend.sh
source "$ROOT/deployment/scripts/components/backend.sh"
BASE="http://127.0.0.1:$(cat "$WORK/port")"
for path in healthy created; do
  backend_health_request_is_ready "$BASE/$path" || { echo "FAIL: $path"; exit 1; }
done
for path in booting html empty array number null bad missing error redirect; do
  if backend_health_request_is_ready "$BASE/$path"; then echo "FAIL: aceptó $path"; exit 1; fi
done
kill "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null || true; SERVER_PID=""
if backend_health_request_is_ready "$BASE/healthy" 2>"$WORK/stderr"; then
  echo 'FAIL: aceptó servicio detenido.'; exit 1
fi
[[ ! -s "$WORK/stderr" ]] || { echo 'FAIL: ruido curl transitorio.'; exit 1; }
echo 'PASS: health HTTP/JSON real, 2xx/3xx/503/HTML/malformed/array/null/startup y conexión rechazada silenciosa.'
