#!/usr/bin/env bash
# Aplica (solo con --apply, como root, en el servidor privado) el vhost y la
# tabla nftables generados por render-admin-network.py, o los revierte.
#
#   apply-admin-network.sh <directorio generado> --apply
#   apply-admin-network.sh --revert <directorio de respaldo de red>
#
# Antes de tocar nada guarda en ADMIN_NETWORK_BACKUP_ROOT (por omisión
# /var/backups/<slug>-admin) el vhost y la tabla vigentes, y escribe allí el
# directorio a usar con --revert. Valida nft -c y nginx -t; si nginx -t falla
# restaura el vhost anterior sin recargar. No toca otras tablas ni el vhost
# público. No se ejecuta desde el repositorio ni en desarrollo.
set -Eeuo pipefail
NGINX_TARGET="${ADMIN_NGINX_TARGET:-/etc/nginx/sites-available/algocredito-admin.conf}"
NGINX_LINK="${ADMIN_NGINX_LINK:-/etc/nginx/sites-enabled/algocredito-admin.conf}"
NFT_TARGET="${ADMIN_NFT_TARGET:-/etc/nftables.d/algocredito-admin.nft}"
NFT_TABLE="inet algocredito_admin"
BACKUP_ROOT="${ADMIN_NETWORK_BACKUP_ROOT:-/var/backups/algocredito-admin}"
[[ "$(id -u)" == "0" ]] || { echo 'Requiere root.' >&2; exit 77; }

if [[ "${1:-}" == "--revert" ]]; then
  FROM="${2:?Indica el directorio de respaldo de red}"
  [[ -f "$FROM/state" ]] || { echo "No es un respaldo de red: $FROM" >&2; exit 64; }
  if [[ -f "$FROM/nginx.conf" ]]; then cp -p "$FROM/nginx.conf" "$NGINX_TARGET"; ln -sfn "$NGINX_TARGET" "$NGINX_LINK"
  else rm -f -- "$NGINX_LINK" "$NGINX_TARGET"; fi
  nginx -t || { echo 'nginx -t falla tras restaurar: revisa manualmente antes de recargar.' >&2; exit 1; }
  if [[ -f "$FROM/table.nft" ]]; then nft -c -f "$FROM/table.nft" && nft -f "$FROM/table.nft"; install -D -m 0640 "$FROM/table.nft" "$NFT_TARGET"
  else nft list table $NFT_TABLE >/dev/null 2>&1 && nft delete table $NFT_TABLE; rm -f -- "$NFT_TARGET"; fi
  systemctl reload nginx
  echo "Red administrativa revertida al estado de $FROM."
  exit 0
fi

SOURCE="${1:-}"
MODE="${2:-}"
[[ -d "$SOURCE" && -f "$SOURCE/nginx-admin.conf" && -f "$SOURCE/nftables-admin.nft" ]] || {
  echo "Uso: $0 <directorio generado> --apply  |  $0 --revert <respaldo>" >&2; exit 64; }
[[ "$MODE" == "--apply" ]] || { echo 'Simulación: añade --apply para instalar.' >&2; exit 0; }
nft -c -f "$SOURCE/nftables-admin.nft"

backup="$BACKUP_ROOT/network-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 0700 "$backup"
[[ -f "$NGINX_TARGET" ]] && cp -p "$NGINX_TARGET" "$backup/nginx.conf"
if nft list table $NFT_TABLE > "$backup/table.current" 2>/dev/null; then
  { echo "table $NFT_TABLE"; echo "delete table $NFT_TABLE"; cat "$backup/table.current"; } > "$backup/table.nft"
fi
rm -f -- "$backup/table.current"
echo "applied-from=$SOURCE" > "$backup/state"

install -m 0644 "$SOURCE/nginx-admin.conf" "$NGINX_TARGET"
ln -sfn "$NGINX_TARGET" "$NGINX_LINK"
if ! nginx -t; then
  echo 'nginx -t falló: se restaura el vhost anterior (sin recargar).' >&2
  if [[ -f "$backup/nginx.conf" ]]; then cp -p "$backup/nginx.conf" "$NGINX_TARGET"; else rm -f "$NGINX_TARGET" "$NGINX_LINK"; fi
  exit 1
fi
install -D -m 0640 "$SOURCE/nftables-admin.nft" "$NFT_TARGET"
nft -f "$NFT_TARGET"
systemctl reload nginx
echo "Vhost administrativo y filtro nftables aplicados. Revertir: admin-deploy.sh revert-network --from $backup"
# Persistencia: /etc/nftables.conf debe incluir /etc/nftables.d/*.nft (include) para conservar
# la tabla tras reiniciar; esta herramienta no edita el archivo principal del host.
