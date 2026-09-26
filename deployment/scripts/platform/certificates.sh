# shellcheck shell=bash
# Plataforma: certificados TLS. Solo lectura.
#
# Emitir o renovar certificados (Certbot o certificado propio) es trabajo del
# rol Ansible `nginx` (install.sh) y del temporizador de Certbot. Un despliegue
# de aplicación no los toca; en `all` solo avisa si el certificado que sirve
# Nginx está por vencer, porque es lo que haría fallar la verificación final.

platform_certificates_served_path() {
  local site="/etc/nginx/sites-enabled/$APP_NGINX_SITE"
  [[ -r "$site" ]] || return 1
  sed -nE 's/^[[:space:]]*ssl_certificate[[:space:]]+([^;]+);.*/\1/p' "$site" | head -1
}

# Aviso, no bloqueo: el vencimiento no lo resuelve un despliegue.
platform_certificates_warn_expiry() {
  local certificate days="${1:-14}"
  certificate="$(platform_certificates_served_path 2>/dev/null || true)"
  [[ -n "$certificate" && -r "$certificate" ]] || return 0
  command -v openssl >/dev/null || return 0
  if ! openssl x509 -checkend $((days * 86400)) -noout -in "$certificate" >/dev/null 2>&1; then
    echo "AVISO: el certificado TLS ($certificate) vence en menos de $days días." >&2
    echo "  Renuévalo con Certbot o vuelve a ejecutar install.sh; el despliegue no lo toca." >&2
  fi
}
