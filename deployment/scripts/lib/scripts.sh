# shellcheck shell=bash
# Scripts operativos instalados en /usr/local/lib/<slug>.
#
# Los mismos modos que el rol Ansible: librerías 0644 root:root (se sourcean,
# no contienen secretos), operativos 0750 y módulos 0640 del grupo de la
# aplicación. La lista vive en scripts/installed-scripts.list y la comparten
# el rol y update.sh: no pueden divergir.
#
# Requiere lib/identity.sh.

app_scripts_sync() {
  local scripts="$1" destination="${2:-$APP_LIB_DIR}" script directory staging
  [[ -f "$scripts/installed-scripts.list" && -d "$scripts/lib" ]] || {
    echo "$scripts no contiene los scripts operativos." >&2
    return 66
  }
  # Se prepara al lado y se sustituye archivo a archivo con rename(2): un
  # script en ejecución nunca ve un archivo a medio copiar.
  install -d -o root -g root -m 0755 "$destination" "$destination/lib"
  staging="$(mktemp -d "$destination/.sync.XXXXXX")"
  install -d -m 0755 "$staging/lib"
  for script in "$scripts"/lib/*; do
    # Python checks may leave cache directories in a source checkout. Only
    # library files are installed; directories are not executable artifacts.
    [[ -f "$script" ]] || continue
    install -o root -g root -m 0644 "$script" "$staging/lib/"
  done
  while IFS= read -r script; do
    [[ -n "$script" && "$script" != \#* ]] || continue
    install -o root -g "$APP_GROUP" -m 0750 "$scripts/$script" "$staging/$script"
  done < "$scripts/installed-scripts.list"
  for directory in components platform; do
    install -d -o root -g "$APP_GROUP" -m 0750 "$staging/$directory"
    install -o root -g "$APP_GROUP" -m 0640 "$scripts/$directory"/*.sh "$staging/$directory/"
  done
  for directory in lib components platform; do
    install -d -o root -g "$([[ "$directory" == lib ]] && echo root || echo "$APP_GROUP")" \
      -m "$([[ "$directory" == lib ]] && echo 0755 || echo 0750)" "$destination/$directory"
    for script in "$staging/$directory"/*; do
      mv -f -- "$script" "$destination/$directory/${script##*/}"
    done
  done
  for script in "$staging"/*; do
    [[ -f "$script" ]] || continue
    mv -f -- "$script" "$destination/${script##*/}"
  done
  rm -rf -- "$staging"
  # Scripts de versiones anteriores que ya no existen.
  for script in deploy.sh build-release.sh build-artifact.sh; do
    rm -f -- "$destination/$script"
  done
  rm -f -- "$destination/components/deployment.sh" "$destination/lib/plan.sh"
}
