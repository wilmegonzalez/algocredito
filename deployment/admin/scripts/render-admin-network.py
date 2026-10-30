#!/usr/bin/env python3
"""Valida ADMIN_ALLOWED_CIDRS y genera el vhost Nginx y la tabla nftables del panel.

Nunca aplica nada: escribe archivos en --output-dir. Aplicarlos (validación
nginx -t / nft -c y recarga) corresponde al operador con apply-admin-network.sh.

Uso:
  render-admin-network.py --cidrs "10.32.200.0/24,fd00:32:200::/64" \
    --listen 10.32.200.1 --server-name admin.algocredito.internal \
    --tls-cert /etc/ssl/admin/fullchain.pem --tls-key /etc/ssl/admin/privkey.pem \
    --static-root /opt/algocredito/current/frontend-admin --output-dir /tmp/admin-net
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent


class NetworkConfigError(ValueError):
    pass


def parse_cidrs(raw: str, allow_any: bool = False) -> list[ipaddress._BaseNetwork]:
    entries = [item for item in raw.replace(",", " ").split() if item]
    if not entries:
        raise NetworkConfigError("ADMIN_ALLOWED_CIDRS está vacío: no hay red permitida por omisión.")
    if len(entries) > 256:
        raise NetworkConfigError("Demasiadas redes (máximo 256).")
    networks: list[ipaddress._BaseNetwork] = []
    for entry in entries:
        if "/" not in entry:
            raise NetworkConfigError(f"{entry}: se espera dirección/prefijo.")
        try:
            network = ipaddress.ip_network(entry, strict=True)
        except ValueError as error:
            raise NetworkConfigError(f"{entry}: {error}") from error
        if isinstance(network, ipaddress.IPv6Network) and network.network_address.ipv4_mapped:
            raise NetworkConfigError(f"{entry}: usa la forma IPv4 en lugar de ::ffff:.")
        if network.prefixlen == 0 and not allow_any:
            raise NetworkConfigError(f"{entry}: una red universal no está permitida.")
        networks.append(network)
    unique = sorted(set(networks), key=lambda n: (n.version, int(n.network_address), n.prefixlen))
    return unique


def parse_listen(raw: list[str]) -> list[ipaddress._BaseAddress]:
    if not raw:
        raise NetworkConfigError("Indica al menos una dirección privada de escucha (--listen).")
    addresses = []
    for item in raw:
        address = ipaddress.ip_address(item)
        if address.is_unspecified:
            raise NetworkConfigError("El vhost administrativo no puede escuchar en todas las interfaces.")
        if address.is_global:
            raise NetworkConfigError(f"{item}: el vhost administrativo solo escucha en direcciones privadas.")
        addresses.append(address)
    return addresses


def render(args: argparse.Namespace) -> dict[str, str]:
    try:
        import jinja2  # dependencia ya usada por el renderizado Nginx del despliegue
    except ImportError as error:  # pragma: no cover - entorno sin Jinja2
        raise SystemExit("OMITIDA: falta Jinja2 en el Python seleccionado.") from error
    cidrs = parse_cidrs(args.cidrs, allow_any=args.allow_any_network)
    listen = parse_listen(args.listen)
    if not 1024 <= args.api_port <= 65535:
        raise NetworkConfigError("Puerto del API fuera de rango.")
    for port in args.protect_port:
        if not 1 <= port <= 65535 or port in (22, 80, 443):
            raise NetworkConfigError(f"Puerto protegido inválido o de servicio público: {port}.")
    env = jinja2.Environment(loader=jinja2.FileSystemLoader(str(HERE)), undefined=jinja2.StrictUndefined,
                             trim_blocks=True, lstrip_blocks=True, autoescape=False)
    listen_text = [f"[{a}]" if a.version == 6 else str(a) for a in listen]
    nginx = env.get_template("nginx/admin.conf.j2").render(
        admin_listen_addresses=listen_text, admin_server_name=args.server_name,
        admin_allowed_cidrs=[str(c) for c in cidrs], admin_tls_certificate=args.tls_cert,
        admin_tls_key=args.tls_key, admin_static_root=args.static_root, admin_api_port=args.api_port)
    nft = env.get_template("firewall/nftables-admin.nft.j2").render(
        admin_allowed_v4=[str(c) for c in cidrs if c.version == 4], admin_allowed_v6=[str(c) for c in cidrs if c.version == 6],
        admin_listen_v4=[str(a) for a in listen if a.version == 4], admin_listen_v6=[str(a) for a in listen if a.version == 6],
        admin_api_port=args.api_port, admin_protected_ports=sorted({args.api_port, *args.protect_port}))
    return {"nginx-admin.conf": nginx, "nftables-admin.nft": nft,
            "admin-network.json": json.dumps({"allowedCidrs": [str(c) for c in cidrs], "listen": [str(a) for a in listen]}, indent=2)}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cidrs", required=True)
    parser.add_argument("--listen", action="append", default=[])
    parser.add_argument("--server-name", required=True)
    parser.add_argument("--tls-cert", required=True)
    parser.add_argument("--tls-key", required=True)
    parser.add_argument("--static-root", required=True)
    parser.add_argument("--api-port", type=int, default=4310)
    parser.add_argument("--allow-any-network", action="store_true")
    parser.add_argument("--protect-port", type=int, action="append", default=[],
                        help="Puerto TCP local (p. ej. 5432) que no debe alcanzarse fuera de loopback")
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args(argv)
    try:
        files = render(args)
    except NetworkConfigError as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    out = pathlib.Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    for name, content in files.items():
        (out / name).write_text(content, encoding="utf-8")
    print(f"Generado en {out}: {', '.join(sorted(files))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
