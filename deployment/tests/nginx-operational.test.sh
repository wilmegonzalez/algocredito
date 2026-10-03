#!/usr/bin/env bash
# Real Nginx/TLS on loopback, rendered canonical template and actual Express.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PYTHON="${PYTHON:-python3}"
NGINX_TEST_BINARY="${NGINX_TEST_BINARY:-$(command -v nginx || true)}"
if [[ ! -x "$NGINX_TEST_BINARY" ]]; then
  echo 'OMITIDA: nginx-operational requiere NGINX_TEST_BINARY o nginx instalado.'; exit 0
fi
if ! "$PYTHON" -c 'import jinja2' >/dev/null 2>&1; then
  echo 'OMITIDA: nginx-operational requiere Python con Jinja2.'; exit 0
fi
for tool in node openssl; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
"$PYTHON" "$ROOT/deployment/tests/nginx-operational.py" "$ROOT" "$NGINX_TEST_BINARY"
