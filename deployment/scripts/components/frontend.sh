# shellcheck shell=bash
# Frontend (Angular) del release activo: que el index.html sea válido y que
# Nginx sirva exactamente el de current/frontend. Lo usan update.sh y rollback.sh.

# El index.html que va a servirse: existe, monta Angular, enlaza la hoja
# global y no usa carga diferida de CSS que la CSP bloquearía.
frontend_validate_tree() {
  local index="$1/index.html"
  [[ -f "$index" ]] || fail "El frontend no trae index.html."
  grep -q '<app-root' "$index" || fail "El index.html no monta la aplicación Angular."
  grep -Eq '<link[^>]+rel="stylesheet"[^>]+href="styles-[^"]+\.css"' "$index" \
    || fail "El frontend no enlaza la hoja global de estilos."
  if grep -Eq 'media="print"|onload=' "$index"; then
    fail "El frontend contiene carga diferida de CSS incompatible con la CSP."
  fi
}
# Nginx sirve exactamente el index.html de current/frontend.
#
# Se pide por HTTPS a este mismo servidor con el nombre público, como hace
# verify-installation.sh, y se compara byte a byte con el archivo activo. Un
# 200 con otra página (la anterior en caché, el bootstrap de Certbot, un 404
# personalizado) no es un frontend servido.
frontend_verify_served() {
  local domain served expected tls_options=()
  domain="$(node -e 'console.log(new URL(process.env.WEB_URL).hostname)')"
  [[ "${VERIFY_TLS_INSECURE:-false}" == "true" ]] && tls_options+=(--insecure)
  served="$(mktemp "$STATE_ROOT/tmp/frontend-served.XXXXXX")"
  if ! curl --silent --show-error --fail "${tls_options[@]}" \
      --resolve "$domain:443:127.0.0.1" \
      "https://$domain/" >"$served"; then
    rm -f -- "$served"
    echo "Nginx no sirvió el frontend." >&2
    return 1
  fi
  expected="$(app_layout_current_link frontend)/index.html"
  if ! grep -q '<app-root' "$served" || ! cmp -s "$served" "$expected"; then
    rm -f -- "$served"
    echo "Nginx no sirve el index.html del frontend activo." >&2
    return 1
  fi
  rm -f -- "$served"
  echo "Frontend servido por Nginx: index.html del release activo."
}
