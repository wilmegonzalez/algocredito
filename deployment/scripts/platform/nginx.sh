# shellcheck shell=bash
# Plataforma: Nginx. Solo comprobaciones y recarga.
#
# Instalar o reconfigurar Nginx es trabajo del rol Ansible `nginx`, que
# ejecuta install.sh. Un despliegue de aplicación nunca reescribe su
# configuración: como mucho valida, comprueba que esté activo y recarga para
# que tome el release nuevo.

platform_nginx_require_valid() {
  nginx -t >/dev/null 2>&1 || fail "${1:-Configuración Nginx inválida.}"
}

platform_nginx_require_active() {
  systemctl is-active --quiet nginx || fail "Nginx no está activo."
}

platform_nginx_reload() {
  platform_nginx_require_valid "Configuración Nginx inválida."
  systemctl reload nginx
}
