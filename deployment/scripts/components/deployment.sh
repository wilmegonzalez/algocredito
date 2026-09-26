# shellcheck shell=bash
# Componente deployment: los propios scripts, Ansible y plantillas.
#
# Un release de deployment vive en deployment/releases/<id>/ y activarlo es
# mover deployment/current y copiar los scripts operativos a
# /usr/local/lib/<slug>, exactamente la lista que instala el rol Ansible
# (scripts/installed-scripts.list). No toca aplicación, base ni plataforma:
# para aplicar cambios de Ansible o de plantillas se ejecuta install.sh desde
# deployment/current.

deployment_install_release() {
  local artifact="$1" release_id="$2" releases release
  releases="$(app_layout_releases deployment)"
  release="$releases/$release_id"
  if app_layout_release_ready deployment "$release"; then
    COMPONENT_RELEASE="$release"
    return 0
  fi
  rm -rf -- "$release" "$release.json"
  INCOMING_DIR="$releases/.incoming-$release_id-$$"
  app_artifact_extract "$artifact" deployment "$INCOMING_DIR"
  [[ -f "$INCOMING_DIR/scripts/deploy.sh" && -f "$INCOMING_DIR/scripts/installed-scripts.list" ]] \
    || fail "El artifact de deployment no trae scripts/deploy.sh e installed-scripts.list."
  chown -R root:root "$INCOMING_DIR"
  chmod 0755 "$INCOMING_DIR"
  mv -- "$INCOMING_DIR" "$release"
  INCOMING_DIR=""
  app_component_write_metadata deployment "$artifact" "$release.json"
  chmod 0644 "$release.json"
  COMPONENT_RELEASE="$release"
}

# Los mismos modos que el rol Ansible: librerías 0644 root:root, compilación
# 0755 root:root (la ejecuta el usuario de build), operativos 0750 del grupo.
deployment_sync_scripts() {
  local scripts="$1/scripts" destination="$APP_LIB_DIR" script
  install -d -o root -g root -m 0755 "$destination" "$destination/lib"
  install -o root -g root -m 0644 "$scripts"/lib/* "$destination/lib/"
  for script in build-release.sh build-artifact.sh; do
    install -o root -g root -m 0755 "$scripts/$script" "$destination/$script"
  done
  while IFS= read -r script; do
    [[ -n "$script" && "$script" != \#* ]] || continue
    install -o root -g "$APP_GROUP" -m 0750 "$scripts/$script" "$destination/$script"
  done < "$scripts/installed-scripts.list"
  for directory in components platform; do
    install -d -o root -g "$APP_GROUP" -m 0750 "$destination/$directory"
    install -o root -g "$APP_GROUP" -m 0640 "$scripts/$directory"/*.sh "$destination/$directory/"
  done
}

deployment_activate() {
  local release="$1"
  app_layout_activate deployment "$release"
  deployment_sync_scripts "$release"
  echo "Scripts operativos actualizados en $APP_LIB_DIR desde ${release##*/}."
}
