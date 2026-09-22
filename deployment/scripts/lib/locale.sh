#!/usr/bin/env bash
# Locale estable para instalación y operación en Debian.

APP_SYSTEM_LOCALE="${APP_SYSTEM_LOCALE:-C.UTF-8}"
APP_LOCALE_VARIABLES=(
  LANG LC_ALL LC_CTYPE LC_COLLATE LC_MESSAGES LC_MONETARY LC_NUMERIC LC_TIME
  LC_ADDRESS LC_IDENTIFICATION LC_MEASUREMENT LC_NAME LC_PAPER LC_TELEPHONE
)

app_locale_normalize_name() {
  printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C tr -cd '[:alnum:]'
}

app_locale_available() {
  local wanted available
  wanted="$(app_locale_normalize_name "$1")"
  [[ -n "$wanted" ]] || return 1
  if [[ -n "${APP_LOCALE_AVAILABLE_FILE:-}" ]]; then
    while IFS= read -r available; do
      [[ "$(app_locale_normalize_name "$available")" == "$wanted" ]] && return 0
    done < "$APP_LOCALE_AVAILABLE_FILE"
  else
    while IFS= read -r available; do
      [[ "$(app_locale_normalize_name "$available")" == "$wanted" ]] && return 0
    done < <(LC_ALL=C LANG=C locale -a 2>/dev/null)
  fi
  return 1
}

app_locale_capture_original() {
  [[ "${APP_ORIGINAL_LOCALE_CAPTURED:-}" == "1" ]] && return 0
  local name destination
  for name in "${APP_LOCALE_VARIABLES[@]}"; do
    destination="APP_ORIGINAL_${name}"
    printf -v "$destination" '%s' "${!name-}"
    export "$destination"
  done
  APP_ORIGINAL_LOCALE_CAPTURED=1
  export APP_ORIGINAL_LOCALE_CAPTURED
}

app_locale_activate() {
  local selected="$APP_SYSTEM_LOCALE" name
  if ! app_locale_available "$selected"; then
    # POSIX C existe siempre. Preflight bloqueará una instalación terminada
    # que no tenga C.UTF-8, pero bootstrap aún puede diagnosticar/reparar.
    selected=C
  fi
  # LC_ALL válido primero: evita que Bash intente activar temporalmente cada
  # valor heredado e imprima warnings mientras se eliminan categorías malas.
  export LANG="$selected"
  export LC_ALL="$selected"
  for name in "${APP_LOCALE_VARIABLES[@]:2}"; do
    unset "$name"
  done
}

app_locale_environment_issues() {
  local source="${1:-current}" name value source_name
  for name in "${APP_LOCALE_VARIABLES[@]}"; do
    if [[ "$source" == "original" ]]; then
      source_name="APP_ORIGINAL_${name}"
      value="${!source_name-}"
    else
      value="${!name-}"
    fi
    [[ -z "$value" ]] && continue
    app_locale_available "$value" || printf '%s=%s\n' "$name" "$value"
  done
}

app_locale_file_issues() {
  local file="$1" name value
  [[ -r "$file" ]] || { printf 'archivo_ausente=%s\n' "$file"; return 0; }
  while IFS='=' read -r name value; do
    name="${name//[[:space:]]/}"
    case "$name" in LANG|LC_*) ;; *) continue ;; esac
    value="${value#\"}"; value="${value%\"}"
    value="${value#\'}"; value="${value%\'}"
    value="${value//[[:space:]]/}"
    [[ -z "$value" ]] && continue
    app_locale_available "$value" || printf '%s=%s\n' "$name" "$value"
  done < "$file"
}

app_locale_capture_original
app_locale_activate
