# shellcheck shell=bash
# Componente frontend (Angular). Lo usan deploy.sh y rollback.sh.
#
# Un release de frontend son los estáticos de un artifact, en
# frontend/releases/<id>/, con su metadata al lado (<id>.json) para que Nginx
# no la sirva. Activarlo es mover frontend/current. No toca PostgreSQL, no
# reinicia el API, no toca ClamAV ni certificados; de Nginx solo valida la
# configuración y recarga: la configuración la escribe el rol Ansible.

frontend_source_hash() {
  app_release_component_hash "$PROJECT_ROOT/frontend"
}

frontend_require_source() {
  [[ -f "$PROJECT_ROOT/frontend/package-lock.json" ]] \
    || fail "Fuente incompleta: $PROJECT_ROOT/frontend/package-lock.json"
}

# Lo que Angular necesita para compilar y probar, en el área de compilación.
frontend_stage() {
  install -d -o "$BUILD_USER" -g "$BUILD_GROUP" -m 0750 "$STAGING_ROOT/frontend"
  rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" \
    "$PROJECT_ROOT/frontend/" \
    "$STAGING_ROOT/frontend/"
}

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

# Instala un artifact ya verificado como frontend/releases/<id>, sin activarlo.
# Si ese release ya existe completo se reutiliza tal cual.
frontend_install_release() {
  local artifact="$1" release_id="$2" releases release
  releases="$(app_layout_releases frontend)"
  release="$releases/$release_id"
  if app_layout_release_ready frontend "$release"; then
    echo "Frontend $release_id ya existe; se reutiliza."
    COMPONENT_RELEASE="$release"
    return 0
  fi
  rm -rf -- "$release" "$release.json"
  INCOMING_DIR="$releases/.incoming-$release_id-$$"
  app_artifact_extract "$artifact" frontend "$INCOMING_DIR"
  frontend_validate_tree "$INCOMING_DIR"
  chown -R root:www-data "$INCOMING_DIR"
  find "$INCOMING_DIR" -type d -exec chmod 0755 {} +
  find "$INCOMING_DIR" -type f -exec chmod 0644 {} +
  mv -- "$INCOMING_DIR" "$release"
  INCOMING_DIR=""
  # La metadata se escribe lo último: su existencia marca el release completo.
  app_component_write_metadata frontend "$artifact" "$release.json"
  chmod 0644 "$release.json"
  COMPONENT_RELEASE="$release"
}

# Nginx sirve exactamente el index.html de frontend/current.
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

# Activa un release de frontend y comprueba que Nginx lo sirve. Si no, vuelve
# al que estaba y lo dice. La configuración de Nginx se valida antes de mover
# nada: con ella rota, current no cambia.
frontend_activate() {
  local release="$1" before
  platform_nginx_require_valid "Nginx inválido; el frontend no se activa."
  before="$(app_layout_current frontend)"
  app_layout_activate frontend "$release"
  FRONTEND_ACTIVATED=true
  if platform_nginx_reload && frontend_verify_served; then
    return 0
  fi
  echo "El frontend nuevo no quedó servido. Volviendo al anterior..." >&2
  if [[ -n "$before" ]]; then
    app_layout_restore frontend "$before"
    systemctl reload nginx || true
    frontend_verify_served && ROLLBACK_RESULT="frontend_restored" \
      || ROLLBACK_RESULT="frontend_failed_manual_intervention"
  fi
  fail "El frontend ${release##*/} no se pudo servir; ${ROLLBACK_RESULT//_/ }."
}
