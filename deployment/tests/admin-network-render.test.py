#!/usr/bin/env python3
"""Plantillas de red del panel: Nginx privado y nftables, sin aplicar nada.

  PYTHON=<python con Jinja2> "$PYTHON" deployment/tests/admin-network-render.test.py

Si existe `nginx`, valida además con `nginx -t` en un prefijo temporal; si existe
`nft` (Linux), con `nft -c`. Sin esos binarios la validación sintáctica real se
informa como OMITIDA, nunca como PASS.
"""
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deployment" / "admin" / "scripts"))
try:
    import jinja2  # noqa: F401
except ImportError:
    print("OMITIDA: falta Jinja2 en el Python seleccionado.")
    sys.exit(0)
import importlib.util

spec = importlib.util.spec_from_file_location("render_admin_network", ROOT / "deployment/admin/scripts/render-admin-network.py")
render_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(render_module)

failures = 0


def check(condition, message):
    global failures
    if condition:
        print(f"PASS: {message}")
    else:
        failures += 1
        print(f"FAIL: {message}")


def render(cidrs, listen=("10.32.200.1",), **extra):
    with tempfile.TemporaryDirectory() as out:
        argv = ["--cidrs", cidrs, "--server-name", "admin.algocredito.internal", "--tls-cert", "/etc/ssl/admin/fullchain.pem",
                "--tls-key", "/etc/ssl/admin/privkey.pem", "--static-root", "/opt/algocredito/current/frontend-admin", "--output-dir", out]
        for address in listen:
            argv += ["--listen", address]
        for key, value in extra.items():
            argv += [f"--{key.replace('_', '-')}"] + ([] if value is True else [str(value)])
        code = render_module.main(argv)
        if code != 0:
            return code, None, None
        return 0, (pathlib.Path(out) / "nginx-admin.conf").read_text(), (pathlib.Path(out) / "nftables-admin.nft").read_text()


code, nginx, nft = render("10.32.200.0/24")
check(code == 0, "CIDR inicial 10.32.200.0/24 se acepta")
check(re.search(r"listen 10\.32\.200\.1:443 ssl( http2)?;", nginx) is not None, "escucha solo en la dirección privada")
directives = "\n".join(line.split("#", 1)[0] for line in nginx.splitlines())
check("0.0.0.0" not in directives and "listen 443" not in directives and "[::]:" not in directives and "default_server" not in directives,
      "sin escucha universal ni default_server")
check(nginx.count("allow 10.32.200.0/24;") == 3 and nginx.count("deny all;") == 3, "allow + deny all en servidor, API y SPA")
check(all(nginx.index("allow 10.32.200.0/24;", m.start()) < nginx.index("deny all;", m.start())
          for m in re.finditer(r"allow 10\.32\.200\.0/24;", nginx)), "allow precede a deny all")
check('proxy_set_header X-Forwarded-For "";' in nginx and "proxy_set_header X-Real-IP $remote_addr;" in nginx,
      "X-Forwarded-For anulado y X-Real-IP fijado por Nginx")
check("proxy_pass http://127.0.0.1:4310;" in nginx, "el API solo se alcanza por loopback")
check("elements = { 10.32.200.0/24 }" in nft and "admin_v6" in nft, "nftables con el conjunto IPv4")
check('iifname != "lo" tcp dport 4310 counter drop' in nft, "nftables bloquea el puerto del API fuera de loopback")
check("flush ruleset" not in nft, "nftables no vacía las reglas del host")

code, nginx, nft = render("10.32.200.0/24,10.40.0.0/16")
check(code == 0 and "allow 10.40.0.0/16;" in nginx and "10.40.0.0/16" in nft, "agregar una red")
code, nginx, nft = render("10.40.0.0/16")
check(code == 0 and "10.32.200.0/24" not in nginx and "10.32.200.0/24" not in nft, "sustituir/eliminar una red")
code, nginx, nft = render("10.32.200.0/24,fd00:32:200::/64", listen=("10.32.200.1", "fd00:32:200::1"))
check(code == 0 and "allow fd00:32:200::/64;" in nginx and "listen [fd00:32:200::1]:443 ssl http2;" in nginx, "IPv6 permitido y escucha IPv6 privada")
check("elements = { fd00:32:200::/64 }" in nft, "nftables con el conjunto IPv6")
code, nginx, nft = render("10.32.200.0/24")
check("ip6 daddr @admin_listen_v6" in nft and "elements" not in nft.split("set admin_v6")[1].split("}")[0],
      "IPv6 sin redes permitidas: el conjunto vacío no admite tráfico")

for invalid, why in [("", "lista vacía"), ("10.32.200.1/24", "bits de host"), ("10.32.200.0/33", "prefijo fuera de rango"),
                     ("10.32.200.0", "sin prefijo"), ("admin.example/24", "nombre de host"), ("0.0.0.0/0", "red universal IPv4"),
                     ("::/0", "red universal IPv6"), ("::ffff:10.0.0.0/104", "IPv4 mapeada"), ("10.32.200.0/24,bad", "una inválida invalida todo")]:
    code, _, _ = render(invalid)
    check(code == 2, f"rechaza {why}")
code, _, _ = render("10.32.200.0/24", listen=("0.0.0.0",))
check(code == 2, "rechaza escuchar en todas las interfaces")
code, _, _ = render("10.32.200.0/24", listen=("8.8.8.8",))
check(code == 2, "rechaza escuchar en una dirección pública")
code, _, _ = render("10.32.200.0/24", listen=())
check(code == 2, "exige una dirección de escucha")

code, nginx, nft = render("10.32.200.0/24", protect_port=5432)
check(code == 0 and 'iifname != "lo" tcp dport 5432 counter drop' in nft and 'iifname != "lo" tcp dport 4310 counter drop' in nft,
      "PostgreSQL y el API del panel protegidos fuera de loopback (IPv4 e IPv6, tabla inet)")
check(nft.startswith("#!/usr/sbin/nft -f") and "table inet algocredito_admin" in nft and nft.count("table inet ") == 3,
      "solo la tabla propia (declarar, borrar y recrear) y ninguna otra")
for port in (443, 22, 0):
    code, _, _ = render("10.32.200.0/24", protect_port=port)
    check(code == 2, f"rechaza proteger el puerto de servicio {port}")

# El vhost público no expone el panel.
public = (ROOT / "deployment/nginx/app.conf.j2").read_text()
check("4310" not in public and "admin-api" not in public, "la plantilla pública no enruta al panel")

nginx_bin = shutil.which("nginx")
if nginx_bin:
    code, conf, _ = render("10.32.200.0/24", listen=("127.0.0.1",))
    with tempfile.TemporaryDirectory() as prefix:
        p = pathlib.Path(prefix)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=admin.test",
                        "-keyout", str(p / "k.pem"), "-out", str(p / "c.pem")], check=True, capture_output=True)
        conf = conf.replace("/etc/ssl/admin/fullchain.pem", str(p / "c.pem")).replace("/etc/ssl/admin/privkey.pem", str(p / "k.pem"))
        conf = conf.replace("/var/log/nginx/", str(p) + "/")
        (p / "nginx.conf").write_text(f"pid {p}/nginx.pid; error_log {p}/e.log; events {{}} http {{ access_log off; {conf} }}")
        result = subprocess.run([nginx_bin, "-t", "-p", str(p), "-c", str(p / "nginx.conf")], capture_output=True, text=True)
        check(result.returncode == 0, "nginx -t acepta el vhost generado")
else:
    print("OMITIDA: nginx -t (binario nginx no disponible en este equipo)")
nft_bin = shutil.which("nft")
if nft_bin:
    code, _, nft = render("10.32.200.0/24")
    with tempfile.NamedTemporaryFile("w", suffix=".nft") as handle:
        handle.write(nft); handle.flush()
        check(subprocess.run([nft_bin, "-c", "-f", handle.name]).returncode == 0, "nft -c acepta la tabla generada")
else:
    print("OMITIDA: nft -c (nftables solo existe en Linux; no se afirma que el firewall real funcione)")

print(f"Resultado: {'FAIL' if failures else 'PASS'} ({failures} fallos)")
sys.exit(1 if failures else 0)
