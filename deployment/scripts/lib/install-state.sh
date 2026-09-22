# Estado persistente de instalación. Archivo de datos; nunca se ejecuta.

INSTALL_STATE_FORMAT_VERSION=1
INSTALL_STATE_ALLOWED="NEW BOOTSTRAPPING INSTALLING INSTALLED FAILED_PARTIAL UPGRADING"

install_state_now() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

install_state_valid_name() {
  case " $INSTALL_STATE_ALLOWED " in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

install_state_transition_allowed() {
  local current="${1:-}" next="$2"
  [[ -z "$current" || "$current" == "$next" ]] && return 0
  case "$current:$next" in
    NEW:BOOTSTRAPPING|NEW:FAILED_PARTIAL|NEW:INSTALLED|\
    BOOTSTRAPPING:INSTALLING|BOOTSTRAPPING:FAILED_PARTIAL|\
    INSTALLING:INSTALLED|INSTALLING:FAILED_PARTIAL|\
    INSTALLED:UPGRADING|\
    UPGRADING:INSTALLED|UPGRADING:FAILED_PARTIAL|\
    FAILED_PARTIAL:BOOTSTRAPPING|FAILED_PARTIAL:UPGRADING|\
    FAILED_PARTIAL:FAILED_PARTIAL|FAILED_PARTIAL:INSTALLED)
      return 0
      ;;
    *)
      echo "Transición de instalación no permitida: $current -> $next" >&2
      return 65
      ;;
  esac
}

install_state_json_string() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//$'\n'/\\n}"
  value="${value//$'\r'/\\r}"
  value="${value//$'\t'/\\t}"
  printf '"%s"' "$value"
}

install_state_json_nullable_string() {
  if [[ -n "$1" ]]; then install_state_json_string "$1"; else printf 'null'; fi
}

install_state_json_nullable_number() {
  if [[ "$1" =~ ^[0-9]+$ ]]; then printf '%s' "$1"; else printf 'null'; fi
}

install_state_mode() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

install_state_read_string() {
  local field="$1" file="${2:-$APP_INSTALL_STATE_FILE}"
  sed -nE 's/^[[:space:]]*"'"$field"'"[[:space:]]*:[[:space:]]*"([^"\\]*)"[,]?[[:space:]]*$/\1/p' \
    "$file" | head -1
}

install_state_read_number() {
  local field="$1" file="${2:-$APP_INSTALL_STATE_FILE}"
  sed -nE 's/^[[:space:]]*"'"$field"'"[[:space:]]*:[[:space:]]*([0-9]+)[,]?[[:space:]]*$/\1/p' \
    "$file" | head -1
}

install_state_prepare_storage() {
  local directory
  directory="$(dirname -- "$APP_INSTALL_STATE_FILE")"
  [[ ! -L "$directory" ]] || {
    echo "Directorio de estado no puede ser symlink: $directory" >&2
    return 73
  }
  if [[ -e "$directory" && ! -d "$directory" ]]; then
    echo "Ruta de estado existe y no es directorio: $directory" >&2
    return 73
  fi
  if [[ ! -d "$directory" ]]; then
    if [[ $EUID -eq 0 ]]; then
      install -d -m 0750 -o root -g root "$directory"
    elif [[ "${INSTALL_STATE_SELFTEST:-0}" == 1 && -n "${APP_ROOT_PREFIX:-}" ]]; then
      install -d -m 0750 "$directory"
    else
      echo "Solo root puede crear estado persistente de instalación." >&2
      return 77
    fi
  fi
  if [[ -e "$APP_INSTALL_STATE_FILE" ]]; then
    [[ -f "$APP_INSTALL_STATE_FILE" && ! -L "$APP_INSTALL_STATE_FILE" ]] || {
      echo "Estado de instalación no es archivo regular seguro." >&2
      return 73
    }
    if [[ $EUID -eq 0 ]]; then
      [[ "$(stat -c '%u' "$APP_INSTALL_STATE_FILE")" == 0 ]] || {
        echo "Estado de instalación no pertenece a root; no se sobrescribirá." >&2
        return 73
      }
    fi
    [[ "$(install_state_mode "$APP_INSTALL_STATE_FILE")" == 600 ]] || {
      echo "Estado de instalación no es root-only 0600." >&2
      return 73
    }
  fi
}

install_state_load() {
  INSTALL_STATE_PRESENT=false
  [[ -r "$APP_INSTALL_STATE_FILE" ]] || return 1
  [[ -f "$APP_INSTALL_STATE_FILE" && ! -L "$APP_INSTALL_STATE_FILE" ]] || {
    echo "Estado de instalación inseguro: $APP_INSTALL_STATE_FILE" >&2
    return 73
  }
  if [[ $EUID -eq 0 && "$(stat -c '%u' "$APP_INSTALL_STATE_FILE")" != 0 ]]; then
    echo "Estado de instalación no pertenece a root." >&2
    return 73
  fi
  [[ "$(install_state_mode "$APP_INSTALL_STATE_FILE")" == 600 ]] || {
    echo "Estado de instalación debe tener modo 0600." >&2
    return 73
  }
  local format_version
  format_version="$(install_state_read_number formatVersion)"
  [[ "$format_version" == "$INSTALL_STATE_FORMAT_VERSION" ]] || {
    echo "Formato de estado no soportado: ${format_version:-desconocido}." >&2
    return 65
  }
  INSTALL_STATE_VALUE="$(install_state_read_string state)"
  INSTALL_STATE_APP_SLUG="$(install_state_read_string appSlug)"
  INSTALL_STATE_RELEASE_INTENT="$(install_state_read_string releaseIntent)"
  INSTALL_STATE_STARTED_AT="$(install_state_read_string startedAt)"
  INSTALL_STATE_ATTEMPT_STARTED_AT="$(install_state_read_string attemptStartedAt)"
  INSTALL_STATE_UPDATED_AT="$(install_state_read_string updatedAt)"
  INSTALL_STATE_LAST_COMPLETED="$(install_state_read_string lastCompletedStage)"
  INSTALL_STATE_LAST_FAILED="$(install_state_read_string lastFailedStage)"
  INSTALL_STATE_SCHEMA_BEFORE="$(install_state_read_number schemaVersionBefore)"
  INSTALL_STATE_SCHEMA_AFTER="$(install_state_read_number schemaVersionAfter)"
  INSTALL_STATE_OPERATION="$(install_state_read_string operation)"
  install_state_valid_name "$INSTALL_STATE_VALUE" || {
    echo "Estado de instalación inválido: ${INSTALL_STATE_VALUE:-vacío}." >&2
    return 65
  }
  [[ "$INSTALL_STATE_APP_SLUG" == "$APP_SLUG" ]] || {
    echo "Estado pertenece a '$INSTALL_STATE_APP_SLUG', no a '$APP_SLUG'." >&2
    return 65
  }
  INSTALL_STATE_PRESENT=true
  export INSTALL_STATE_PRESENT INSTALL_STATE_VALUE INSTALL_STATE_APP_SLUG
  export INSTALL_STATE_RELEASE_INTENT INSTALL_STATE_STARTED_AT
  export INSTALL_STATE_ATTEMPT_STARTED_AT INSTALL_STATE_UPDATED_AT
  export INSTALL_STATE_LAST_COMPLETED INSTALL_STATE_LAST_FAILED
  export INSTALL_STATE_SCHEMA_BEFORE INSTALL_STATE_SCHEMA_AFTER INSTALL_STATE_OPERATION
}

install_state_write() {
  local next_state="$1" temporary now current_state="${INSTALL_STATE_VALUE:-}"
  install_state_valid_name "$next_state" || {
    echo "Transición a estado desconocido: $next_state" >&2
    return 65
  }
  install_state_transition_allowed "$current_state" "$next_state" || return $?
  install_state_prepare_storage
  now="$(install_state_now)"
  INSTALL_STATE_STARTED_AT="${INSTALL_STATE_STARTED_AT:-$now}"
  INSTALL_STATE_ATTEMPT_STARTED_AT="${INSTALL_STATE_ATTEMPT_STARTED_AT:-$now}"
  INSTALL_STATE_UPDATED_AT="$now"
  INSTALL_STATE_VALUE="$next_state"
  temporary="$(mktemp "${APP_INSTALL_STATE_FILE}.XXXXXX")"
  chmod 0600 "$temporary"
  if [[ $EUID -eq 0 ]]; then chown root:root "$temporary"; fi
  {
    printf '{\n'
    printf '  "formatVersion": %s,\n' "$INSTALL_STATE_FORMAT_VERSION"
    printf '  "state": '; install_state_json_string "$INSTALL_STATE_VALUE"; printf ',\n'
    printf '  "appSlug": '; install_state_json_string "$APP_SLUG"; printf ',\n'
    printf '  "releaseIntent": '; install_state_json_nullable_string "${INSTALL_STATE_RELEASE_INTENT:-}"; printf ',\n'
    printf '  "operation": '; install_state_json_nullable_string "${INSTALL_STATE_OPERATION:-}"; printf ',\n'
    printf '  "startedAt": '; install_state_json_string "$INSTALL_STATE_STARTED_AT"; printf ',\n'
    printf '  "attemptStartedAt": '; install_state_json_string "$INSTALL_STATE_ATTEMPT_STARTED_AT"; printf ',\n'
    printf '  "updatedAt": '; install_state_json_string "$INSTALL_STATE_UPDATED_AT"; printf ',\n'
    printf '  "lastCompletedStage": '; install_state_json_nullable_string "${INSTALL_STATE_LAST_COMPLETED:-}"; printf ',\n'
    printf '  "lastFailedStage": '; install_state_json_nullable_string "${INSTALL_STATE_LAST_FAILED:-}"; printf ',\n'
    printf '  "schemaVersionBefore": '; install_state_json_nullable_number "${INSTALL_STATE_SCHEMA_BEFORE:-}"; printf ',\n'
    printf '  "schemaVersionAfter": '; install_state_json_nullable_number "${INSTALL_STATE_SCHEMA_AFTER:-}"; printf '\n'
    printf '}\n'
  } >"$temporary"
  mv -f -- "$temporary" "$APP_INSTALL_STATE_FILE"
  INSTALL_STATE_PRESENT=true
}

install_state_mark_completed() {
  INSTALL_STATE_LAST_COMPLETED="$1"
  INSTALL_STATE_LAST_FAILED=""
  install_state_write "$INSTALL_STATE_VALUE"
}

install_state_mark_failed() {
  INSTALL_STATE_LAST_FAILED="$1"
  install_state_write FAILED_PARTIAL
}

install_state_secret_path() {
  [[ "$1" =~ ^[A-Z][A-Z0-9_]*$ ]] || return 64
  printf '%s/%s' "$APP_INSTALL_SECRET_DIR" "$1"
}

install_state_prepare_secret_storage() {
  [[ ! -L "$APP_INSTALL_SECRET_DIR" ]] || {
    echo "Almacén de reanudación no puede ser symlink." >&2
    return 73
  }
  if [[ -e "$APP_INSTALL_SECRET_DIR" && ! -d "$APP_INSTALL_SECRET_DIR" ]]; then
    echo "Almacén de reanudación no es directorio; no se tocará." >&2
    return 73
  fi
  if [[ ! -d "$APP_INSTALL_SECRET_DIR" ]]; then
    if [[ $EUID -eq 0 ]]; then
      install -d -m 0700 -o root -g root "$APP_INSTALL_SECRET_DIR"
    elif [[ "${INSTALL_STATE_SELFTEST:-0}" == 1 && -n "${APP_ROOT_PREFIX:-}" ]]; then
      install -d -m 0700 "$APP_INSTALL_SECRET_DIR"
    else
      echo "Solo root puede crear almacén de reanudación." >&2
      return 77
    fi
    printf '%s\n' "$APP_SLUG" >"$APP_INSTALL_SECRET_DIR/.managed-by-installer"
    chmod 0600 "$APP_INSTALL_SECRET_DIR/.managed-by-installer"
  fi
  if [[ $EUID -eq 0 ]]; then
    [[ "$(stat -c '%u' "$APP_INSTALL_SECRET_DIR")" == 0 ]] || {
      echo "Almacén de reanudación no pertenece a root." >&2
      return 73
    }
  fi
  [[ "$(install_state_mode "$APP_INSTALL_SECRET_DIR")" == 700 ]] || {
    echo "Almacén de reanudación debe tener modo 0700." >&2
    return 73
  }
  [[ -f "$APP_INSTALL_SECRET_DIR/.managed-by-installer" ]] || {
    echo "Almacén existente sin marca de propiedad; no se tocará." >&2
    return 73
  }
  [[ "$(cat "$APP_INSTALL_SECRET_DIR/.managed-by-installer")" == "$APP_SLUG" ]] || {
    echo "Almacén de reanudación pertenece a otra instancia." >&2
    return 73
  }
}

install_state_secret_save() {
  local name="$1" value="$2" path temporary
  [[ -n "$value" ]] || return 0
  install_state_prepare_secret_storage
  path="$(install_state_secret_path "$name")"
  if [[ -e "$path" ]]; then
    [[ -f "$path" && ! -L "$path" ]] || {
      echo "Secreto de reanudación inseguro: $name" >&2
      return 73
    }
    if [[ $EUID -eq 0 && "$(stat -c '%u' "$path")" != 0 ]]; then
      echo "Secreto de reanudación $name no pertenece a root." >&2
      return 73
    fi
    [[ "$(install_state_mode "$path")" == 600 ]] || {
      echo "Secreto de reanudación $name debe tener modo 0600." >&2
      return 73
    }
    return 0
  fi
  temporary="$(mktemp "$APP_INSTALL_SECRET_DIR/.${name}.XXXXXX")"
  chmod 0600 "$temporary"
  printf '%s' "$value" >"$temporary"
  mv -f -- "$temporary" "$path"
}

install_state_secret_load() {
  local name="$1" path
  path="$(install_state_secret_path "$name")"
  [[ -f "$path" && ! -L "$path" ]] || return 1
  if [[ $EUID -eq 0 && "$(stat -c '%u' "$path")" != 0 ]]; then
    echo "Secreto de reanudación $name no pertenece a root." >&2
    return 73
  fi
  [[ "$(install_state_mode "$path")" == 600 ]] || {
    echo "Secreto de reanudación $name debe tener modo 0600." >&2
    return 73
  }
  cat "$path"
}

install_state_secret_cleanup() {
  local name path
  [[ -d "$APP_INSTALL_SECRET_DIR" && ! -L "$APP_INSTALL_SECRET_DIR" ]] || return 0
  [[ -f "$APP_INSTALL_SECRET_DIR/.managed-by-installer" ]] || return 0
  [[ "$(cat "$APP_INSTALL_SECRET_DIR/.managed-by-installer")" == "$APP_SLUG" ]] || return 0
  for name in "$@"; do
    path="$(install_state_secret_path "$name")"
    [[ ! -e "$path" || -f "$path" ]] || continue
    rm -f -- "$path"
  done
  remaining="$(find "$APP_INSTALL_SECRET_DIR" -mindepth 1 -maxdepth 1 \
    ! -name .managed-by-installer -print -quit)"
  if [[ -z "$remaining" ]]; then
    rm -f -- "$APP_INSTALL_SECRET_DIR/.managed-by-installer"
    rmdir "$APP_INSTALL_SECRET_DIR" 2>/dev/null || true
  fi
}

install_state_test_interrupt() {
  local stage="$1" marker="${INSTALL_TEST_MARKER:-/etc/${APP_SLUG}-clean-vm-test}"
  [[ "${APP_INSTALL_TEST_HOOKS:-${APP_INSTALL_TEST_HOOKS:-0}}" == 1 ]] || return 0
  if [[ -z "${APP_ROOT_PREFIX:-}" && ! -e "$marker" ]]; then
    echo "Gancho de interrupción rechazado fuera de entorno de prueba." >&2
    return 77
  fi
  if [[ "${APP_INSTALL_INTERRUPT_AFTER:-${APP_INSTALL_INTERRUPT_AFTER:-}}" == "$stage" ]]; then
    echo "Interrupción simulada después de $stage." >&2
    return 99
  fi
}
