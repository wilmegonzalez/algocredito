# shellcheck shell=bash
# Backend (API Node.js) del release activo: que esté completo, que su
# configuración cargue, que el esquema sea compatible y que responda sano.
# Lo usan update.sh y rollback.sh.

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
# y pide el paquete que las trae.
backend_require_schema_compatible() {
  local minimum="$1" maximum="$2" applied verdict
  applied="$(platform_postgresql_schema_version)"
  verdict="$(app_schema_verdict "$minimum" "$maximum" "$applied")"
  case "$verdict" in
    COMPATIBLE)
      echo "Esquema $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied")." ;;
    NEEDS_DATABASE)
      fail "Backend incompatible: $(app_schema_explain "$verdict" "$minimum" "$maximum" "$applied").
  Actualiza con el paquete que trae esas migraciones: sudo ./update.sh" ;;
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
