#!/usr/bin/env bash
# Ejecución capturada. Éxito depende del exit code; stderr queda diagnóstico.

APP_COMMAND_EXIT_CODE=0

app_command_capture() {
  local stdout_file="$1" stderr_file="$2"
  shift 2
  : >"$stdout_file"
  : >"$stderr_file"
  if "$@" >"$stdout_file" 2>"$stderr_file"; then
    APP_COMMAND_EXIT_CODE=0
  else
    APP_COMMAND_EXIT_CODE=$?
  fi
  return 0
}

app_sanitize_diagnostic() {
  local file="$1" max_lines="${2:-12}"
  LC_ALL=C sed -nE \
    -e 's#(postgres(ql)?://)[^/@[:space:]]+(:[^/@[:space:]]*)?@#\1<credenciales>@#g' \
    -e 's/([Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd][=:])[^[:space:]]+/\1<oculta>/g' \
    -e "1,${max_lines}p" "$file"
}
