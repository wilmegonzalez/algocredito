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

backend_health_payload_is_ready() {
  python3 -c '
import json, sys
try:
    payload = json.load(sys.stdin)
except (json.JSONDecodeError, UnicodeDecodeError):
    raise SystemExit(1)
raise SystemExit(0 if isinstance(payload, dict) and payload.get("status") == "ok" else 1)
' <<<"$1"
}

# One-shot health checks (status, verification and the operational gate) use
# the same HTTP 2xx + JSON contract as update readiness, with a bounded request.
backend_health_request_is_ready() {
  local url="$1" response body http_status
  shift
  response="$(curl --silent --max-time 10 --write-out $'\n%{http_code}' \
    "$@" "$url" 2>/dev/null)" || return 1
  http_status="${response##*$'\n'}"
  body="${response%$'\n'*}"
  [[ "$http_status" =~ ^2[0-9]{2}$ ]] && backend_health_payload_is_ready "$body"
}

backend_health_diagnostics() {
  local unit="$1"
  echo "Diagnóstico de $unit:" >&2
  systemctl status "$unit" --no-pager --full >&2 || true
  journalctl -u "$unit" -n 40 --no-pager >&2 || true
}

# Espera un máximo acotado por APP_API_HEALTH_TIMEOUT_SECONDS (90 s por
# defecto), consultando cada APP_API_HEALTH_INTERVAL_SECONDS (2 s). La API
# solo se considera lista con systemd activo, HTTP 2xx y el JSON contractual
# {"status":"ok"}. Las fallas transitorias de curl se mantienen silenciosas.
backend_wait_until_healthy() {
  local unit="${APP_API_UNIT:-${APP_SLUG}-api}"
  local timeout="${APP_API_HEALTH_TIMEOUT_SECONDS:-90}"
  local interval="${APP_API_HEALTH_INTERVAL_SECONDS:-2}"
  local url="http://127.0.0.1:${PORT}/api/health"
  local started="$SECONDS" elapsed remaining state response body http_status wait_seconds

  if [[ ! "$timeout" =~ ^[1-9][0-9]*$ ]] || (( timeout > 600 )); then
    echo "ERROR APP_API_HEALTH_TIMEOUT_SECONDS debe ser un entero entre 1 y 600." >&2
    return 1
  fi
  if [[ ! "$interval" =~ ^[1-9][0-9]*$ ]] || (( interval > 30 )); then
    echo "ERROR APP_API_HEALTH_INTERVAL_SECONDS debe ser un entero entre 1 y 30." >&2
    return 1
  fi

  echo "Esperando API..."
  while :; do
    state="$(systemctl show --property=ActiveState --value "$unit" 2>/dev/null)" || state="unknown"
    if [[ "$state" == "failed" ]]; then
      echo "ERROR $unit entró en estado failed antes de que la API estuviera saludable." >&2
      backend_health_diagnostics "$unit"
      return 1
    fi

    elapsed=$((SECONDS - started))
    remaining=$((timeout - elapsed))
    (( remaining > 0 )) || break

    if [[ "$state" == "active" ]] && systemctl is-active --quiet "$unit"; then
      response="$(curl --silent --max-time "$remaining" --connect-timeout "$remaining" \
        --write-out $'\n%{http_code}' "$url" 2>/dev/null)" || true
      http_status="${response##*$'\n'}"
      body="${response%$'\n'*}"
      if [[ "$http_status" =~ ^2[0-9]{2}$ ]] && backend_health_payload_is_ready "$body"; then
        elapsed=$((SECONDS - started))
        echo "OK API saludable después de ${elapsed} segundos."
        return 0
      fi
    fi

    elapsed=$((SECONDS - started))
    (( elapsed < timeout )) || break
    remaining=$((timeout - elapsed))
    wait_seconds="$interval"
    (( wait_seconds <= remaining )) || wait_seconds="$remaining"
    (( wait_seconds == 0 )) || sleep "$wait_seconds"
  done

  echo "ERROR API no alcanzó estado saludable en ${timeout} segundos." >&2
  backend_health_diagnostics "$unit"
  return 1
}

backend_require_healthy() {
  backend_wait_until_healthy \
    || fail "${1:-La versión estable no supera el health check.}"
}

# Reinicia y espera. Devuelve 1 si no queda sano (no aborta: quien llama decide).
backend_restart_and_wait() {
  local unit="${APP_API_UNIT:-${APP_SLUG}-api}"
  if ! systemctl daemon-reload; then
    echo "ERROR no se pudo recargar la configuración de systemd." >&2
    backend_health_diagnostics "$unit"
    return 1
  fi
  # El readiness posterior decide el resultado: incluso si restart reporta
  # error, se comprueba si el servicio quedó realmente activo y saludable.
  systemctl restart "$unit" >/dev/null 2>&1 || true
  API_STOPPED_FOR_MAINTENANCE=false
  backend_wait_until_healthy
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
