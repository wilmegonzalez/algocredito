# shellcheck shell=bash
# Componente backend (API Node.js). Lo usan deploy.sh y rollback.sh.
#
# Un release de backend es un artifact (dist, package.json, package-lock.json
# y catálogo de permisos) más sus dependencias de producción, instaladas en el
# servidor con `npm ci --omit=dev` por la identidad de compilación. Vive en
# backend/releases/<id>/ con su .release.json dentro (lo lee runtime-info).
# Se valida entero —dependencias, configuración y esquema— antes de mover
# backend/current; si el health check falla después, se vuelve solo al
# anterior. No compila Angular ni ejecuta migraciones.

backend_source_hash() {
  app_release_component_hash "$PROJECT_ROOT/backend"
}

backend_require_source() {
  [[ -f "$PROJECT_ROOT/backend/package-lock.json" ]] \
    || fail "Fuente incompleta: $PROJECT_ROOT/backend/package-lock.json"
}

# El backend, y lo que sus pruebas leen para comprobar que código, esquema e
# interfaz no se contradigan: las migraciones (sin el baseline binario, que
# ninguna prueba necesita), el código Angular y los scripts de despliegue.
backend_stage() {
  install -d -o "$BUILD_USER" -g "$BUILD_GROUP" -m 0750 \
    "$STAGING_ROOT/backend" "$STAGING_ROOT/frontend/src" \
    "$STAGING_ROOT/database" "$STAGING_ROOT/deployment"
  rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" \
    "$PROJECT_ROOT/backend/" \
    "$STAGING_ROOT/backend/"
  # Si el frontend también se compila ya está entero en el staging.
  [[ -f "$STAGING_ROOT/frontend/package-lock.json" ]] || {
    rsync -a --delete "$PROJECT_ROOT/frontend/src/" "$STAGING_ROOT/frontend/src/"
    cp -p "$PROJECT_ROOT/frontend/package.json" "$STAGING_ROOT/frontend/package.json"
  }
  rsync -a \
    --exclude '*.backup' --exclude 'archive/' --exclude '*.dump' \
    --exclude .DS_Store --exclude .git \
    "$PROJECT_ROOT/database/" \
    "$STAGING_ROOT/database/"
  rsync -a --delete \
    "$PROJECT_ROOT/deployment/" \
    "$STAGING_ROOT/deployment/"
}

# Instala un artifact verificado como backend/releases/<id>, sin activarlo.
backend_install_release() {
  local artifact="$1" release_id="$2" releases release
  releases="$(app_layout_releases backend)"
  release="$releases/$release_id"
  if app_layout_release_ready backend "$release"; then
    echo "Backend $release_id ya existe; se reutiliza tras validarlo."
    COMPONENT_RELEASE="$release"
    return 0
  fi
  rm -rf -- "$release"
  INCOMING_DIR="$releases/.incoming-$release_id-$$"
  app_artifact_extract "$artifact" backend "$INCOMING_DIR"
  [[ -f "$INCOMING_DIR/dist/server.js" && -f "$INCOMING_DIR/package-lock.json" ]] \
    || fail "El artifact de backend no trae dist/server.js y package-lock.json."
  [[ ! -e "$INCOMING_DIR/node_modules" ]] \
    || fail "El artifact de backend trae node_modules; se instalan en el servidor."

  # `npm ci` descarga y escribe código de terceros: lo hace la identidad de
  # compilación, que no lee el entorno ni los documentos de la aplicación.
  chown -R "$BUILD_USER:$BUILD_GROUP" "$INCOMING_DIR"
  sudo -u "$BUILD_USER" env \
    HOME="$BUILD_ROOT" \
    npm_config_cache="$BUILD_ROOT/npm-cache" \
    CI=true \
    /bin/bash -c 'source "$1"; app_release_install_backend_dependencies "$2"' \
    _ "$SCRIPT_DIR/lib/release.sh" "$INCOMING_DIR"

  app_component_write_metadata backend "$artifact" "$INCOMING_DIR/.release.json"
  chown -R "root:$APP_GROUP" "$INCOMING_DIR"
  app_release_harden_backend "$INCOMING_DIR"
  touch "$INCOMING_DIR/.ready"
  chmod 0640 "$INCOMING_DIR/.ready"
  mv -- "$INCOMING_DIR" "$release"
  INCOMING_DIR=""
  COMPONENT_RELEASE="$release"
}

# Lo mínimo para que el proceso pueda arrancar, antes de mover current: sin
# esto systemd reintentaba en bucle —se contaron 806 veces— con el servicio
# caído y el release ya activado.
backend_require_complete() {
  local release="$1" faltantes
  [[ -f "$release/dist/server.js" ]] || fail "El backend no tiene dist/server.js."
  [[ -d "$release/node_modules" ]] || fail "El backend no tiene node_modules."
  faltantes="$(app_release_missing_backend_dependencies "$release")"
  [[ -z "$faltantes" ]] || fail "Al backend le faltan dependencias: $faltantes"
}

# La configuración de producción carga con este backend, como lo hará systemd
# en su ExecStartPre.
backend_validate_env() {
  local release="$1"
  sudo -u "$APP_USER" /bin/bash -c '
    set -Eeuo pipefail
    set -a
    # shellcheck disable=SC1090
    source "$1"
    set +a
    cd "$2"
    # Comillas dobles escapadas, nunca simples: este bloque entero viaja dentro
    # de un bash -c entrecomillado con comillas simples, y cualquier comilla
    # simple de aquí dentro lo cerraría. La ruta llegaba desnuda a Node, que
    # moría con Unexpected token. El comentario tampoco puede llevarlas.
    node --input-type=module -e "await import(\"./dist/core/config/environment.js\")"
  ' _ "$APP_ENV" "$release"
}

# Un backend no se activa sobre una base fuera de su rango de esquema.
#
# El manifest del backend declara minimumSchemaVersion..maximumSchemaVersion;
# aquí se lee la versión aplicada en schema_migrations (solo lectura) y se
# decide antes de instalar o mover nada. Nunca migra: si falta esquema, lo dice
# y pide `deploy.sh database` o `deploy.sh all`.
backend_require_schema_compatible() {
  local minimum="$1" maximum="$2" applied verdict
  applied="$(platform_postgresql_schema_version)"
  verdict="$(app_schema_verdict "$minimum" "$maximum" "$applied")"
  case "$verdict" in
    COMPATIBLE)
      echo "Esquema $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
    NEEDS_DATABASE)
      fail "Backend incompatible: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied").
  No se aplican migraciones desde un despliegue de backend. Primero:
    sudo $SCRIPT_DIR/deploy.sh database <artifact-de-base>
  o todo junto desde el árbol de fuentes:
    sudo $SCRIPT_DIR/deploy.sh all" ;;
    BACKEND_TOO_OLD)
      fail "Backend incompatible: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied").
  No se activa un backend que no conoce el esquema actual." ;;
    *)
      fail "Backend sin rango de esquema verificable: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
  esac
}

backend_require_healthy() {
  curl --silent --show-error --fail \
    "http://127.0.0.1:$PORT/api/health" >/dev/null \
    || fail "${1:-La versión estable no supera el health check.}"
}

# Reinicia y espera. Devuelve 1 si no queda sano (no aborta: quien llama decide).
backend_restart_and_wait() {
  systemctl daemon-reload
  systemctl restart ${APP_SLUG}-api || true
  API_STOPPED_FOR_MAINTENANCE=false
  for _attempt in $(seq 1 "${APP_API_HEALTH_ATTEMPTS:-18}"); do
    if systemctl is-active --quiet ${APP_SLUG}-api \
      && curl --silent --show-error --fail \
        "http://127.0.0.1:$PORT/api/health" >/dev/null; then
      return 0
    fi
    sleep "${APP_API_HEALTH_INTERVAL:-5}"
  done
  return 1
}

# Activa un backend: mueve current, reinicia y exige health check. Si el nuevo
# no queda sano, vuelve al anterior, reinicia y comprueba que se recuperó.
backend_activate() {
  local release="$1" before
  backend_require_complete "$release"
  before="$(app_layout_current backend)"
  app_layout_activate backend "$release"
  BACKEND_ACTIVATED=true
  if backend_restart_and_wait; then
    echo "Backend ${release##*/} activo y sano."
    return 0
  fi
  echo "El backend nuevo no superó el health check. Volviendo al anterior..." >&2
  if [[ -z "$before" ]]; then
    ROLLBACK_RESULT="failed_manual_intervention"
    fail "El backend ${release##*/} no arrancó y no hay uno anterior al que volver."
  fi
  app_layout_restore backend "$before"
  if backend_restart_and_wait; then
    ROLLBACK_RESULT="backend_restored"
    fail "El backend ${release##*/} no superó el health check; se recuperó ${before##*/}, que responde sano."
  fi
  ROLLBACK_RESULT="failed_manual_intervention"
  fail "El backend ${release##*/} falló y ${before##*/} tampoco arrancó. INDETERMINADO: revisa journalctl -u ${APP_SLUG}-api."
}

# ---------------------------------------------------------------------------
# Permisos nuevos: se avisa, no se asignan.
#
# Se comparan los catálogos que build-artifact.sh extrae al compilar y viajan
# en `.permissions.json` con el backend. No se asigna nada a ningún rol: un
# despliegue que reparte permisos por su cuenta decide quién puede hacer qué
# en una empresa de préstamos, y esa no es decisión de un script. Tampoco se
# consulta la base: `roles` tiene RLS forzada y por empresa.
# ---------------------------------------------------------------------------
permisos_del_release() {
  local manifiesto="$1/.permissions.json"
  [[ -r "$manifiesto" ]] || return 1
  node -p "
    const dato = require(process.argv[1]);
    Array.isArray(dato.permissions) ? dato.permissions.join(String.fromCharCode(10)) : '';
  " "$manifiesto" 2>/dev/null | sed '/^$/d' | sort
}

anunciar_permisos() {
  local nuevo_dir="$1" anterior_dir="$2"
  local nuevos anteriores agregados retirados

  nuevos="$(permisos_del_release "$nuevo_dir")" || {
    echo "AVISO: el release nuevo no trae catálogo de permisos; no se comparó." >&2
    return 0
  }

  # Primera instalación, o un release anterior compilado antes de que existiera
  # el catálogo. No es un error: no hay con qué comparar.
  if [[ -z "$anterior_dir" ]] || ! anteriores="$(permisos_del_release "$anterior_dir")"; then
    echo
    echo "Catálogo de permisos: $(grep -c . <<< "$nuevos") permisos en este release."
    echo "  No hay release anterior con catálogo, así que no se puede decir"
    echo "  cuáles son nuevos. Revisa las asignaciones en Equipo > Roles."
    return 0
  fi

  agregados="$(comm -23 <(printf '%s\n' "$nuevos") <(printf '%s\n' "$anteriores"))"
  retirados="$(comm -13 <(printf '%s\n' "$nuevos") <(printf '%s\n' "$anteriores"))"

  if [[ -z "$agregados" && -z "$retirados" ]]; then
    echo "Permisos: sin cambios respecto al release anterior."
    return 0
  fi
  if [[ -n "$agregados" ]]; then
    echo
    echo "Permisos nuevos en este release; ningún rol los tiene todavía:"
    printf '%s\n' "$agregados" | sed 's/^/  - /'
    echo "  Asígnalos desde Equipo > Roles a quien corresponda. Hasta entonces"
    echo "  esas funciones no aparecerán en la interfaz de nadie."
  fi
  if [[ -n "$retirados" ]]; then
    echo
    echo "Permisos que este release ya no declara:"
    printf '%s\n' "$retirados" | sed 's/^/  - /'
    echo "  Si algún rol los tenía asignados, esa asignación quedó sin efecto."
    echo "  No se retira ninguna automáticamente: podría dejar a alguien sin"
    echo "  acceso a algo que sigue existiendo con otro nombre."
  fi
}
