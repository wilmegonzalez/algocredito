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

UNIT="${ADMIN_NETWORK_UNIT:-algocredito-admin-network.service}"
UNIT_FILE="${ADMIN_NETWORK_UNIT_FILE:-/etc/systemd/system/$UNIT}"

restore_network() {
  local from="$1"
  [[ -f "$from/state" ]] || { echo "No es un respaldo de red: $from" >&2; return 64; }
  if [[ -f "$from/nginx.conf" ]]; then cp -p "$from/nginx.conf" "$NGINX_TARGET" || return; else rm -f -- "$NGINX_TARGET" || return; fi
  if [[ -f "$from/link-target" ]]; then ln -sfn "$(cat "$from/link-target")" "$NGINX_LINK" || return
  elif [[ -f "$from/link-file" ]]; then cp -p "$from/link-file" "$NGINX_LINK" || return
  elif [[ ! -f "$from/format2" && -f "$from/nginx.conf" ]]; then ln -sfn "$NGINX_TARGET" "$NGINX_LINK" || return
  else rm -f -- "$NGINX_LINK" || return; fi
  if [[ -f "$from/table.nft" ]]; then nft -c -f "$from/table.nft" && nft -f "$from/table.nft" || return
  elif nft list table $NFT_TABLE >/dev/null 2>&1; then nft delete table $NFT_TABLE || return; fi
  if [[ -f "$from/persisted.nft" ]]; then install -D -m 0640 "$from/persisted.nft" "$NFT_TARGET" || return
  elif [[ ! -f "$from/format2" && -f "$from/table.nft" ]]; then install -D -m 0640 "$from/table.nft" "$NFT_TARGET" || return
  else rm -f -- "$NFT_TARGET" || return; fi
  if [[ -f "$from/format2" ]]; then
    if [[ -f "$from/network.service" ]]; then cp -p "$from/network.service" "$UNIT_FILE" || return; else rm -f -- "$UNIT_FILE" || return; fi
    systemctl daemon-reload || return
    if [[ -f "$from/unit-enabled" ]]; then systemctl enable "$UNIT" || return
    else systemctl disable "$UNIT" >/dev/null 2>&1 || true; fi
  fi
  nginx -t || return
  systemctl reload nginx || return
  echo "Red administrativa restaurada desde $from."
}

if [[ "${1:-}" == "--revert" ]]; then
  restore_network "${2:?Indica el directorio de respaldo de red}"
  exit
fi

SOURCE="${1:-}"
MODE="${2:-}"
[[ -d "$SOURCE" && -f "$SOURCE/nginx-admin.conf" && -f "$SOURCE/nftables-admin.nft" ]] || {
  echo "Uso: $0 <directorio generado> --apply | $0 --revert <respaldo>" >&2; exit 64; }
[[ "$MODE" == "--apply" ]] || { echo 'Simulación: añade --apply para instalar.' >&2; exit 0; }
nft -c -f "$SOURCE/nftables-admin.nft"
install -d -m 0700 "$BACKUP_ROOT"
backup="$(mktemp -d "$BACKUP_ROOT/network-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")"
[[ -f "$NGINX_TARGET" ]] && cp -p "$NGINX_TARGET" "$backup/nginx.conf"
if [[ -L "$NGINX_LINK" ]]; then readlink "$NGINX_LINK" > "$backup/link-target"
elif [[ -f "$NGINX_LINK" ]]; then cp -p "$NGINX_LINK" "$backup/link-file"; fi
[[ -f "$NFT_TARGET" ]] && cp -p "$NFT_TARGET" "$backup/persisted.nft"
[[ -f "$UNIT_FILE" ]] && cp -p "$UNIT_FILE" "$backup/network.service"
if systemctl is-enabled "$UNIT" >/dev/null 2>&1; then touch "$backup/unit-enabled"; fi
if nft list table $NFT_TABLE > "$backup/table.current" 2>/dev/null; then
  { echo "table $NFT_TABLE"; echo "delete table $NFT_TABLE"; cat "$backup/table.current"; } > "$backup/table.nft"
fi
rm -f -- "$backup/table.current"
touch "$backup/format2"
echo "applied-from=$SOURCE" > "$backup/state"
echo "NETWORK_BACKUP=$backup"
failed() {
  local status=$?
  trap - ERR
  echo "Falló la activación; restaurando la red anterior (respaldo $backup)." >&2
  if ! restore_network "$backup"; then echo "RECUPERACIÓN INCOMPLETA: revisar $backup; no dar acceso a usuarios." >&2; fi
  exit "$status"
}
trap failed ERR
install -D -m 0644 "$SOURCE/nginx-admin.conf" "$NGINX_TARGET"
ln -sfn "$NGINX_TARGET" "$NGINX_LINK"
nginx -t
install -D -m 0640 "$SOURCE/nftables-admin.nft" "$NFT_TARGET"
nft -f "$NFT_TARGET"
# Persistencia propia: no se edita ni habilita la política global de nftables del host.
[[ "$UNIT" =~ ^[a-zA-Z0-9_-]+\.service$ && "$NFT_TARGET" =~ ^/[a-zA-Z0-9_./-]+$ ]] || { echo 'Ruta/unidad de persistencia inválida.' >&2; false; }
install -d -m 0755 "$(dirname "$UNIT_FILE")"
cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Filtro privado de AlgoCredito Admin
After=nftables.service network-pre.target
Before=nginx.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f $NFT_TARGET
ExecReload=/usr/sbin/nft -f $NFT_TARGET

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$UNIT_FILE"
systemctl daemon-reload
systemctl enable "$UNIT"
systemctl restart "$UNIT"
systemctl reload nginx
trap - ERR
echo "Vhost privado y filtro persistente aplicados. Revertir: admin-deploy.sh revert-network --from $backup"
