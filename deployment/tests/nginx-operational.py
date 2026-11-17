"""Exercise the canonical site with only ports/paths adapted for loopback."""
import gzip
import http.client
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from jinja2 import Environment, StrictUndefined

root, binary = Path(sys.argv[1]), sys.argv[2]
source = (root / 'deployment/nginx/app.conf.j2').read_text()
policies = {
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
}


def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


with tempfile.TemporaryDirectory(prefix='algocredito-nginx-') as directory:
    work = Path(directory)
    ready = work / 'ready.json'
    key, cert = work / 'key.pem', work / 'cert.pem'
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=credito.algoback.com', '-addext',
                    'subjectAltName=DNS:credito.algoback.com,DNS:api.algocredito.test,IP:127.0.0.1',
                    '-keyout', str(key), '-out', str(cert)], check=True, capture_output=True)
    key.chmod(0o600)
    frontend = work / 'current/frontend'
    frontend.mkdir(parents=True)
    (frontend / 'index.html').write_text('<html>SPA operational fixture</html>')
    (frontend / 'main-HASH.js').write_text('// operational fixture\n' * 300)
    (work / 'runtime-config.json').write_text('{"apiBaseUrl":"https://credito.algoback.com"}')
    env = {**os.environ, 'DOTENV_CONFIG_PATH': '/dev/null', 'NODE_ENV': 'test',
           'APP_OPERATIONAL_SELFTEST': '1', 'OPS_READY': str(ready),
           'DATABASE_URL': 'postgresql://build@127.0.0.1:1/build',
           'JWT_SECRET': 'operational-isolated-tests-never-production-0001',
           'SUBSCRIPTION_BILLING_AUTHORITY': 'LOCAL', 'BILLING_PROVIDER': 'NONE'}
    with (work / 'backend.log').open('w') as log:
        backend = subprocess.Popen(['node', '--import', 'tsx', 'test/fixtures/operational-upstream.ts'],
                                   cwd=root / 'backend', env=env, stdout=log, stderr=log)
    nginx = None
    try:
        for _ in range(100):
            if ready.exists():
                break
            assert backend.poll() is None, (work / 'backend.log').read_text()
            time.sleep(0.1)
        assert ready.exists(), 'Upstream did not start'
        upstream = json.loads(ready.read_text())['port']
        for split in (False, True):
            http_port, tls_port = port(), port()
            rendered = Environment(undefined=StrictUndefined).from_string(source).render(
                app_frontend_origin='https://credito.algoback.com',
                app_frontend_api_base_url='https://credito.algoback.com',
                app_domain='credito.algoback.com',
                app_api_domain='api.algocredito.test' if split else 'credito.algoback.com',
                app_subscription_billing_authority='ALGOBACK',
                app_algoback_billing_api_base_url='https://api-dgii.algoback.com',
                app_algoback_billing_modal_base_url='https://api-dgii.algoback.com',
                app_effective_tls_certificate_path=str(cert), app_effective_tls_private_key_path=str(key),
                app_app_root=str(work), app_slug='algocredito', app_max_upload_bytes=10485760,
                app_port=upstream,
            )
            rendered = rendered.replace('listen 80;', f'listen 127.0.0.1:{http_port};')
            rendered = rendered.replace('listen [::]:80;', '')
            rendered = rendered.replace('listen 443 ssl http2;', f'listen 127.0.0.1:{tls_port} ssl http2;')
            rendered = rendered.replace('listen [::]:443 ssl http2;', '')
            rendered = rendered.replace('/var/www/algocredito/runtime-config.json', str(work / 'runtime-config.json'))
            config = work / 'nginx.conf'
            config.write_text(f'pid {work}/nginx.pid; error_log {work}/error.log;\n'
                              'events {}\nhttp {\n'
                              'types { text/html html; application/javascript js; text/css css; }\n'
                              f'access_log off; client_body_temp_path {work}/body; '
                              f'proxy_temp_path {work}/proxy;\n{rendered}\n}}')
            check = subprocess.run([binary, '-p', str(work) + '/', '-t', '-c', str(config)],
                                   capture_output=True, text=True)
            assert check.returncode == 0, check.stderr
            nginx = subprocess.Popen([binary, '-p', str(work) + '/', '-c', str(config), '-g', 'daemon off;'],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            context = ssl.create_default_context(cafile=str(cert))

            def request(path, host='credito.algoback.com', secure=True, headers=None):
                conn = (http.client.HTTPSConnection('127.0.0.1', tls_port, timeout=3, context=context)
                        if secure else http.client.HTTPConnection('127.0.0.1', http_port, timeout=3))
                conn.request('GET', path, headers={'Host': host, **(headers or {})})
                response = conn.getresponse()
                result = response.status, response.getheaders(), response.read()
                conn.close()
                return result

            for _ in range(100):
                try:
                    request('/')
                    break
                except OSError:
                    assert nginx.poll() is None, 'Nginx exited'
                    time.sleep(0.05)

            def check_headers(headers, api=False):
                for name, value in policies.items():
                    values = [v for k, v in headers if k.lower() == name]
                    assert values == [value], (name, values)
                csp = [v for k, v in headers if k.lower() == 'content-security-policy']
                assert len(csp) == 1, csp
                assert ("default-src 'none'" if api else "default-src 'self'") in csp[0]
                if api:
                    assert 'api-dgii' not in csp[0], csp
                else:
                    assert "connect-src 'self' https://api-dgii.algoback.com" in csp[0]
                    assert "frame-src 'self' https://api-dgii.algoback.com" in csp[0]
                    assert "frame-src 'self' https://api-dgii.algoback.com https://bpd-msc.mycardplace.com" in csp[0]
                    assert 'cardinalcommerce' not in csp[0]

            for path in ('/', '/nested/spa/route', '/index.html', '/runtime-config.json', '/main-HASH.js', '/missing.js'):
                status, headers, body = request(path, headers={'Accept-Encoding': 'gzip'})
                assert status == (404 if path == '/missing.js' else 200), (path, status)
                check_headers(headers)
                values = dict((k.lower(), v) for k, v in headers)
                if path == '/main-HASH.js':
                    assert 'immutable' in values['cache-control']
                    assert values.get('content-encoding') == 'gzip'
                    assert gzip.decompress(body).startswith(b'// operational')
                if path == '/runtime-config.json':
                    assert 'no-store' in values['cache-control']
            api_hosts = ['credito.algoback.com'] + (['api.algocredito.test'] if split else [])
            for host in api_hosts:
                for path in ('/api/health/live', '/api/document-fixture', '/internal/platform/missing'):
                    status, headers, body = request(path, host, headers={'Accept-Encoding': 'gzip'})
                    assert status in (200, 401, 404), (path, status)
                    check_headers(headers, api=True)
                    assert not any(k.lower() == 'content-encoding' for k, _ in headers), headers
                    if path.endswith('document-fixture'):
                        assert dict((k.lower(), v) for k, v in headers)['content-security-policy'] == (
                            "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'")
                    if path.endswith('health/live'):
                        for name in ('cross-origin-opener-policy', 'cross-origin-resource-policy',
                                     'x-dns-prefetch-control', 'x-download-options',
                                     'x-permitted-cross-domain-policies', 'x-xss-protection'):
                            assert len([v for k, v in headers if k.lower() == name]) == 1, name
            status, headers, _ = request('/nested', secure=False)
            assert status == 301
            assert dict((k.lower(), v) for k, v in headers)['location'] == 'https://credito.algoback.com/nested'
            for version in (ssl.TLSVersion.TLSv1_2, ssl.TLSVersion.TLSv1_3):
                context.minimum_version = context.maximum_version = version
                assert request('/')[0] == 200
            context = ssl.create_default_context(cafile=str(cert))
            if split:
                assert request('/', 'api.algocredito.test')[0] == 404
                backend.terminate()
                backend.wait(timeout=10)
                status, headers, _ = request('/api/health/live')
                assert status == 502
                check_headers(headers, api=True)
            nginx.terminate()
            nginx.wait(timeout=10)
            nginx = None
            print(f'PASS Nginx real: split={split}, nginx -t, SPA/API/headers/cache/gzip/redirect/TLS1.2/1.3')
    finally:
        for process in (nginx, backend):
            if process and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
