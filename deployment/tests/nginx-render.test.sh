#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$TEST_DIR/../nginx/app.conf.j2"
PYTHON="${PYTHON:-python3}"

if ! "$PYTHON" -c 'import jinja2' >/dev/null 2>&1; then
  echo "OMITIDA: render Nginx requiere Jinja2 (incluido con Ansible)."
  exit 0
fi

"$PYTHON" - "$TEMPLATE" <<'PY'
from pathlib import Path
import sys
from jinja2 import Environment

source = Path(sys.argv[1]).read_text(encoding="utf-8")
template = Environment(autoescape=False).from_string(source)

def render(*, app_origin, frontend_api, algoback_api, payment_origin, authority="ALGOBACK", api_domain=None):
    domain = app_origin.removeprefix("https://")
    return template.render(
        app_frontend_origin=app_origin,
        app_frontend_api_base_url=frontend_api,
        app_domain=domain,
        app_api_domain=api_domain or domain,
        app_subscription_billing_authority=authority,
        app_algoback_billing_api_base_url=algoback_api,
        app_algoback_billing_modal_base_url=payment_origin,
        app_effective_tls_certificate_path=f"/etc/ssl/{domain}/fullchain.pem",
        app_effective_tls_private_key_path=f"/etc/ssl/{domain}/privkey.pem",
        app_app_root="/opt/algocredito",
        app_slug="algocredito",
        app_max_upload_bytes=10485760,
        app_port=3000,
    )

def policies(config):
    return [line.split('"', 2)[1] for line in config.splitlines()
            if 'add_header Content-Security-Policy ' in line]

def assert_policy(config, expected_connect_origins, expected_frame_origins):
    all_policies = policies(config)
    frontend = [value for value in all_policies if value.startswith("default-src 'self'")]
    assert len(frontend) == 2, f"frontend server and runtime-config need the same policy: {frontend}"
    assert frontend[0] == frontend[1], "runtime-config must retain the frontend policy"
    directives = {item.strip().split()[0]: item.strip().split()[1:]
                  for item in frontend[0].split(';')}
    for directive in ("connect-src", "frame-src"):
        values = directives[directive]
        expected_origins = (expected_connect_origins if directive == "connect-src"
                            else expected_frame_origins)
        for origin in expected_origins:
            assert values.count(origin) == 1, f"{directive} must allow {origin} once: {values}"
        assert set(values) == {"'self'", *expected_origins}, f"unexpected origin in {directive}: {values}"
        assert "*" not in values, f"wildcard in {directive}"
        assert len(values) == len(set(values)), f"duplicate origins in {directive}: {values}"
    assert "authentication.cardinalcommerce.com" not in frontend[0]
    permission_policies = [line.split('"', 2)[1]
                           for line in config.splitlines()
                           if 'add_header Permissions-Policy ' in line]
    assert permission_policies and all(
        value == "camera=(), microphone=(), geolocation=()"
        for value in permission_policies
    ), permission_policies

# Producción: el frontend API coincide con el origen de la página; el navegador
# solo recibe una copia de api-dgii en cada lista.
production = render(
    app_origin="https://credito.algoback.com",
    frontend_api="https://credito.algoback.com",
    algoback_api="https://api-dgii.algoback.com",
    payment_origin="https://api-dgii.algoback.com",
)
assert_policy(
    production,
    ["https://api-dgii.algoback.com"],
    ["https://api-dgii.algoback.com", "https://bpd-msc.mycardplace.com"],
)

# Orígenes externos distintos también quedan explícitos y sin duplicados.
split_origins = render(
    app_origin="https://credito.example.test",
    frontend_api="https://api.credito.example.test",
    algoback_api="https://api.algoback.example.test",
    payment_origin="https://pagos.algoback.example.test",
)
assert_policy(
    split_origins,
    [
        "https://api.credito.example.test",
        "https://api.algoback.example.test",
        "https://pagos.algoback.example.test",
    ],
    ["https://api.algoback.example.test", "https://pagos.algoback.example.test", "https://bpd-msc.mycardplace.com"],
)

# LOCAL no hereda ni filtra orígenes AlgoBack.
local = render(
    app_origin="https://credito.example.test",
    frontend_api="https://credito.example.test",
    algoback_api="",
    payment_origin="",
    authority="LOCAL",
)
assert_policy(local, [], [])
assert "algoback.example.test" not in local
assert "mycardplace.com" not in local

print("OK: CSP renderizada para ALGOBACK/LOCAL, hosts únicos, runtime-config y Permissions-Policy estricta.")
PY
