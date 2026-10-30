#!/usr/bin/env python3
"""Contratos del vhost privado y de la tabla nftables generados (no aplica nada).

  check-admin-network.py --dir <salida de render-admin-network.py> [--api-port 4310] [--public-site /etc/nginx/sites-available/<slug>.conf]

Comprueba, sobre los archivos que se aplicarían, que el panel nunca quede
público: escucha solo en direcciones privadas, sin default_server ni escucha
universal, denegación por defecto con allow previos, X-Forwarded-For anulado,
proxy solo a loopback, la tabla no vacía el conjunto del host y protege el
puerto del API fuera de loopback. Si se indica el vhost público instalado,
comprueba que no enruta /admin-api ni el puerto del panel. Las validaciones
nginx -t y nft -c reales las hace admin-deploy.sh check-network en el servidor.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import pathlib
import re
import sys


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", required=True)
    parser.add_argument("--api-port", type=int, default=4310)
    parser.add_argument("--public-site", default="")
    args = parser.parse_args(argv)
    out = pathlib.Path(args.dir)
    nginx = (out / "nginx-admin.conf").read_text(encoding="utf-8")
    nft = (out / "nftables-admin.nft").read_text(encoding="utf-8")
    meta = json.loads((out / "admin-network.json").read_text(encoding="utf-8"))
    failures = 0

    def check(condition: bool, message: str) -> None:
        nonlocal failures
        print(f"    {'PASS' if condition else 'FAIL'} {message}")
        failures += 0 if condition else 1

    directives = "\n".join(line.split("#", 1)[0] for line in nginx.splitlines())
    listens = re.findall(r"^\s*listen\s+([^;]+);", directives, re.M)
    check(bool(listens), "el vhost declara escuchas")
    for listen in listens:
        address = listen.split()[0].rsplit(":", 1)[0].strip("[]")
        try:
            ip = ipaddress.ip_address(address)
            check(not ip.is_global and not ip.is_unspecified, f"escucha {listen.split()[0]} privada")
        except ValueError:
            check(False, f"escucha sin dirección literal: {listen}")
        check("default_server" not in listen, f"{listen.split()[0]} no es default_server")
    check(re.search(r"^\s*listen\s+(80|443|\[::\]:\d+|0\.0\.0\.0:\d+)", directives, re.M) is None, "sin escucha universal")
    allowed = meta["allowedCidrs"]
    check(bool(allowed), "hay redes permitidas explícitas")
    for cidr in allowed:
        check(not ipaddress.ip_network(cidr).is_global, f"{cidr} es una red privada")
    blocks = len(re.findall(r"^\s*deny all;", directives, re.M))
    check(blocks >= 3, "deny all en servidor, API y SPA")
    for cidr in allowed:
        check(directives.count(f"allow {cidr};") == blocks, f"allow {cidr} en cada bloque con deny all")
    check('proxy_set_header X-Forwarded-For "";' in directives and "proxy_set_header X-Real-IP $remote_addr;" in directives,
          "X-Forwarded-For anulado; X-Real-IP lo fija Nginx")
    targets = re.findall(r"proxy_pass\s+([^;]+);", directives)
    check(targets == [f"http://127.0.0.1:{args.api_port}"], f"proxy solo hacia 127.0.0.1:{args.api_port}")
    check("ssl_protocols TLSv1.2 TLSv1.3;" in directives and "ssl_certificate " in directives, "TLS 1.2/1.3 con certificado")
    check("Strict-Transport-Security" in directives and "frame-ancestors 'none'" in directives, "HSTS y CSP sin marcos")
    check("flush ruleset" not in nft and nft.count("table inet ") == 3 and "table inet algocredito_admin" in nft,
          "nftables: solo la tabla propia, sin vaciar el host")
    check(f'iifname != "lo" tcp dport {args.api_port} counter drop' in nft, f"nftables: {args.api_port} solo por loopback")
    check("policy accept" in nft and "policy drop" not in nft, "nftables: añade descartes, no cambia la política del host")
    if args.public_site:
        site = pathlib.Path(args.public_site)
        if site.exists():
            public = site.read_text(encoding="utf-8")
            check("admin-api" not in public and f":{args.api_port}" not in public and "frontend-admin" not in public,
                  f"el vhost público {site} no enruta al panel")
        else:
            print(f"    INFO vhost público {site} no presente aquí")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
