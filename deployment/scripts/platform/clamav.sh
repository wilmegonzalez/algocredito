# shellcheck shell=bash
# Plataforma: ClamAV. Solo comprobaciones.
#
# Instalar ClamAV y sus firmas es trabajo del rol Ansible `clamav`
# (install.sh). El backend lo necesita para aceptar documentos, así que el
# componente backend comprueba que el daemon y el escáner respondan; el
# frontend no lo toca.

platform_clamav_require_active() {
  systemctl is-active --quiet clamav-daemon || fail "${1:-ClamAV no está disponible.}"
}

platform_clamav_require_scanner_health() {
  curl --silent --show-error --fail \
    "http://127.0.0.1:$PORT/api/health/scanner" >/dev/null \
    || fail "${1:-El health check de ClamAV falló.}"
}
