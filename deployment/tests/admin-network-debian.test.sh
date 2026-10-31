#!/usr/bin/env bash
# Red privada del panel en Debian REAL (contenedores desechables, imágenes oficiales
# debian:bookworm y debian:trixie), nunca en el host:
#   - plantillas con nginx -t y nft -c reales (admin-network-render.test.py);
#   - vhost validado junto a la configuración activa de Debian (validate-nginx-site.sh);
#   - apply-admin-network.sh aplica vhost + tabla en el espacio de red del contenedor;
#   - red aislada 10.32.200.0/24: cliente autorizado (.20, dentro de /25) llega por HTTPS
#     al SPA y al API; cliente no autorizado (.200) no llega a nada; el puerto del API y
#     5432 quedan ocultos aunque el proceso escuche en 0.0.0.0; revert-network restaura;
#   - systemd-analyze verify de la unidad Admin renderizada.
# No prueba systemd como PID 1, IPv6 real, la VPN ni el servidor productivo.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo 'OMITIDA: Docker no disponible.'; exit 0; }
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ac-admin-net.XXXXXX")"; chmod 777 "$WORK"
NET="acadmin-net-$$"
cleanup() { docker rm -f "acadmin-srv-$$" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; [[ -n "${KEEP:-}" ]] || rm -rf "$WORK"; }
trap cleanup EXIT
FAILS=0
expect() { if [[ "$2" == "$3" ]]; then echo "PASS $1: $2"; else echo "FAIL $1: $2 (se esperaba $3)"; FAILS=$((FAILS + 1)); fi; }
docker network create --subnet 10.32.200.0/24 "$NET" >/dev/null
for image in ${ADMIN_DEBIAN_IMAGES:-debian:bookworm debian:trixie}; do
  echo "== $image"
  rm -f "$WORK"/ready-*
  rm -f "$WORK/clients-done"
  docker run -d --name "acadmin-srv-$$" --network "$NET" --ip 10.32.200.10 --cap-add NET_ADMIN \
    -e GUEST_HOLD_SECONDS=600 -v "$ROOT/deployment:/src/deployment:ro" -v "$WORK:/work" "$image" \
    bash /src/deployment/tests/helpers/admin-debian-guest.sh server >/dev/null
  for _ in $(seq 1 240); do
    ls "$WORK"/ready-* >/dev/null 2>&1 && break
    [[ "$(docker inspect -f '{{.State.Running}}' "acadmin-srv-$$")" == true ]] || break
    sleep 1
  done
  ls "$WORK"/ready-* >/dev/null 2>&1 || { docker logs "acadmin-srv-$$" | tail -30; echo "FAIL $image: el servidor no quedó listo"; exit 1; }
  docker run --rm --network "$NET" --ip 10.32.200.20 -v "$ROOT/deployment:/src/deployment:ro" "$image" \
    bash /src/deployment/tests/helpers/admin-debian-guest.sh client 10.32.200.10 > "$WORK/allowed.txt"
  docker run --rm --network "$NET" --ip 10.32.200.200 -v "$ROOT/deployment:/src/deployment:ro" "$image" \
    bash /src/deployment/tests/helpers/admin-debian-guest.sh client 10.32.200.10 > "$WORK/denied.txt"
  touch "$WORK/clients-done"
  docker wait "acadmin-srv-$$" >/dev/null
  docker logs "acadmin-srv-$$" > "$WORK/server.txt" 2>&1
  docker rm "acadmin-srv-$$" >/dev/null
  value() { sed -nE "s/^$2=(.*)$/\1/p" "$WORK/$1" | head -1; }
  grep -m1 '^debian=' "$WORK/server.txt" || true
  grep -E '^Resultado:' "$WORK/server.txt" | head -1
  expect "plantillas (nginx -t, nft -c reales)" "$(grep -E '^Resultado:' "$WORK/server.txt" | head -1 | awk '{print $2}')" PASS
  expect "validate-nginx-site.sh con nginx.conf de Debian" "$(value server.txt validate_nginx_site)" PASS
  expect "nft -c de la tabla generada" "$(value server.txt nft_check)" PASS
  for item in configure_simulation configure_network configure_multiple_networks configure_rollback configure_nginx_rollback configure_bad_ip configure_bad_tls network_persistence; do
    expect "$item" "$(value server.txt "$item")" PASS
  done
  expect "HTTPS con certificado verificado (sin -k)" "$(value server.txt trusted_https)" 200
  expect "se entrega el frontend Admin esperado" "$(value server.txt private_frontend)" PASS
  expect "API local por loopback" "$(value server.txt local_api)" 200
  expect "autorizado: SPA por HTTPS" "$(value allowed.txt https_root)" 200
  expect "autorizado: API por el proxy" "$(value allowed.txt https_api)" 200
  expect "autorizado: puerto Node directo" "$(value allowed.txt direct_api)" 000
  expect "autorizado: PostgreSQL directo" "$(value allowed.txt postgres_port)" closed
  expect "no autorizado: SPA" "$(value denied.txt https_root)" 000
  expect "no autorizado: API" "$(value denied.txt https_api)" 000
  expect "no autorizado: cabeceras falsificadas" "$(value denied.txt https_api_spoofed)" 000
  expect "no autorizado: puerto Node directo" "$(value denied.txt direct_api)" 000
  expect "no autorizado: PostgreSQL directo" "$(value denied.txt postgres_port)" closed
  expect "systemd-analyze verify de la unidad Admin" "$(value server.txt systemd_verify | cut -d' ' -f1)" PASS
  expect "revert-network restaura (tabla retirada)" "$(value server.txt revert)" PASS
  grep -E '^systemd_verify_output=' "$WORK/server.txt" || true
done
echo "Resultado: $([[ "$FAILS" == 0 ]] && echo PASS || echo FAIL) ($FAILS fallos)"
[[ "$FAILS" == 0 ]]
