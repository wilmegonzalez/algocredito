"""Imprime la CSP que Nginx pone a la aplicación web, renderizada desde su plantilla canónica.

Solo para pruebas locales: permite reproducir en el navegador lo que bloquea producción.
"""
import sys
from pathlib import Path

from jinja2 import Environment

frontend_origin = sys.argv[2] if len(sys.argv) > 2 else 'https://app.example.test'
modal_origin = sys.argv[3] if len(sys.argv) > 3 else None

config = Environment(autoescape=False).from_string(Path(sys.argv[1]).read_text(encoding='utf-8')).render(
    app_frontend_origin=frontend_origin, app_frontend_api_base_url=frontend_origin,
    app_algoback_billing_api_base_url=modal_origin, app_algoback_billing_modal_base_url=modal_origin,
    app_domain='app.example.test', app_api_domain='app.example.test', app_subscription_billing_authority='ALGOBACK' if modal_origin else 'LOCAL',
    app_effective_tls_certificate_path='/etc/ssl/app.pem', app_effective_tls_private_key_path='/etc/ssl/app.key',
    app_app_root='/opt/algocredito', app_slug='algocredito', app_max_upload_bytes=10485760, app_port=3000)
policies = [line.split('"', 2)[1] for line in config.splitlines() if 'add_header Content-Security-Policy ' in line]
policy = next(value for value in policies if value.startswith("default-src 'self'"))
if len(sys.argv)>4:
    from urllib.parse import urlsplit
    acs=urlsplit(sys.argv[4])
    assert acs.scheme=='https' and acs.hostname=='127.0.0.1' and not acs.username and not acs.password and acs.path=='' and not acs.query and not acs.fragment
    # Test-only mapping of the one approved production ACS to a distinct loopback origin.
    policy=policy.replace('https://bpd-msc.mycardplace.com',sys.argv[4])
print(policy)
