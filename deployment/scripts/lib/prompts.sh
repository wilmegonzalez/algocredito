# Preguntas del instalador: validación, valores por defecto y no interactivo.
#
# Este archivo se incluye con `source`; no se ejecuta.
#
# El instalador pedía sus datos leyendo `install.conf`, que había que editar a
# mano antes de empezar y donde un error tipográfico no aparecía hasta que
# Ansible fallaba veinte minutos después. Estas funciones preguntan, validan en
# el momento y explican qué se espera.
#
# Todas respetan el mismo contrato:
#
#   * Si la variable ya trae valor —del entorno o del fichero de respuestas—
#     no se pregunta nada. Así una instalación se puede repetir idéntica.
#   * Sin terminal interactiva, una variable sin valor es un error, no una
#     pregunta que nadie va a contestar.
#   * Un valor inválido se vuelve a pedir, diciendo por qué. Nunca se corrige
#     en silencio: adivinar lo que alguien quiso escribir en la configuración
#     de un sistema es cómo se instalan cosas que nadie pidió.

PROMPTS_INTERACTIVE=true
[[ -t 0 ]] || PROMPTS_INTERACTIVE=false

prompt_fail() { printf '%s\n' "$*" >&2; exit 64; }

# Muestra una explicación antes de un bloque de preguntas.
prompt_section() {
  printf '\n\033[1m%s\033[0m\n' "$1"
  [[ -n "${2:-}" ]] && printf '%s\n' "$2"
  printf '\n'
}

prompt_note() { printf '  %s\n' "$*"; }

# prompt_value VARIABLE "Pregunta" "por_defecto" "validador" "ayuda"
#
# El validador es el nombre de una función que recibe el valor y devuelve 0 si
# es aceptable. Vacío significa que cualquier texto no vacío vale.
prompt_value() {
  local variable_name="$1" question="$2" default_value="${3:-}"
  local validator="${4:-}" help_text="${5:-}"
  local current="${!variable_name:-}" answer

  if [[ -n "$current" ]]; then
    if [[ -n "$validator" ]] && ! "$validator" "$current"; then
      prompt_fail "El valor de $variable_name no es válido: $current"
    fi
    return 0
  fi

  if [[ "$PROMPTS_INTERACTIVE" != "true" ]]; then
    [[ -n "$default_value" ]] || prompt_fail \
      "$variable_name no tiene valor y no hay terminal para preguntarlo."
    printf -v "$variable_name" '%s' "$default_value"
    return 0
  fi

  while true; do
    [[ -n "$help_text" ]] && printf '  %s\n' "$help_text"
    if [[ -n "$default_value" ]]; then
      read -r -p "  $question [$default_value]: " answer
      answer="${answer:-$default_value}"
    else
      read -r -p "  $question: " answer
    fi
    if [[ -z "$answer" ]]; then
      printf '  Hace falta un valor.\n\n'
      continue
    fi
    if [[ -n "$validator" ]] && ! "$validator" "$answer"; then
      printf '\n'
      continue
    fi
    printf -v "$variable_name" '%s' "$answer"
    printf '\n'
    return 0
  done
}

# prompt_choice VARIABLE "Pregunta" "opcion1 opcion2" "por_defecto"
prompt_choice() {
  local variable_name="$1" question="$2" options="$3" default_value="${4:-}"
  local current="${!variable_name:-}" answer option valid

  if [[ -n "$current" ]]; then
    for option in $options; do
      [[ "$current" == "$option" ]] && return 0
    done
    prompt_fail "El valor de $variable_name debe ser uno de: $options (recibido: $current)"
  fi

  if [[ "$PROMPTS_INTERACTIVE" != "true" ]]; then
    [[ -n "$default_value" ]] || prompt_fail \
      "$variable_name no tiene valor y no hay terminal para preguntarlo."
    printf -v "$variable_name" '%s' "$default_value"
    return 0
  fi

  while true; do
    read -r -p "  $question ($(printf '%s' "$options" | tr ' ' '/')) [$default_value]: " answer
    answer="${answer:-$default_value}"
    valid=false
    for option in $options; do
      [[ "$answer" == "$option" ]] && valid=true && break
    done
    if [[ "$valid" == "true" ]]; then
      printf -v "$variable_name" '%s' "$answer"
      printf '\n'
      return 0
    fi
    printf '  Responde una de: %s\n\n' "$options"
  done
}

# prompt_yes_no VARIABLE "Pregunta" "true|false"
# Guarda 'true' o 'false', que es lo que consumen Ansible y los scripts.
prompt_yes_no() {
  local variable_name="$1" question="$2" default_value="${3:-true}"
  local current="${!variable_name:-}" answer default_letter

  if [[ -n "$current" ]]; then
    case "$current" in
      true|false) return 0 ;;
      *) prompt_fail "$variable_name debe ser true o false (recibido: $current)" ;;
    esac
  fi

  if [[ "$PROMPTS_INTERACTIVE" != "true" ]]; then
    printf -v "$variable_name" '%s' "$default_value"
    return 0
  fi

  [[ "$default_value" == "true" ]] && default_letter="s" || default_letter="n"
  while true; do
    read -r -p "  $question (s/n) [$default_letter]: " answer
    answer="${answer:-$default_letter}"
    case "${answer}" in
      s|S|si|Si|SI|y|Y|yes) printf -v "$variable_name" 'true';  printf '\n'; return 0 ;;
      n|N|no|No|NO)         printf -v "$variable_name" 'false'; printf '\n'; return 0 ;;
      *) printf '  Responde s o n.\n' ;;
    esac
  done
}

# prompt_secret VARIABLE "Pregunta" [generador]
#
# No hace eco de lo tecleado y no admite valor por defecto visible. Con
# generador, ofrece crear uno aleatorio: un secreto que alguien inventa a mano
# suele ser peor que uno generado, y pedirlo sin ofrecer alternativa empuja a
# escribir cualquier cosa.
prompt_secret() {
  local variable_name="$1" question="$2" generator="${3:-}"
  local current="${!variable_name:-}" answer confirmation

  [[ -n "$current" ]] && return 0

  if [[ "$PROMPTS_INTERACTIVE" != "true" ]]; then
    [[ -n "$generator" ]] || prompt_fail \
      "$variable_name debe enviarse como variable en modo no interactivo."
    printf -v "$variable_name" '%s' "$("$generator")"
    return 0
  fi

  if [[ -n "$generator" ]]; then
    local generate=true
    prompt_yes_no generate "  ¿Generar $question automáticamente?" true
    if [[ "$generate" == "true" ]]; then
      printf -v "$variable_name" '%s' "$("$generator")"
      prompt_note "Generado. No se muestra ni se registra en ningún log."
      return 0
    fi
  fi

  while true; do
    read -r -s -p "  $question: " answer; printf '\n'
    [[ -n "$answer" ]] || { printf '  No puede quedar vacío.\n'; continue; }
    read -r -s -p "  Repítelo: " confirmation; printf '\n'
    if [[ "$answer" != "$confirmation" ]]; then
      printf '  No coinciden.\n'
      continue
    fi
    printf -v "$variable_name" '%s' "$answer"
    printf '\n'
    return 0
  done
}

# --- Validadores ------------------------------------------------------------

valid_domain() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] && return 0
  printf '  Un dominio se ve así: mi-empresa.com. Sin https:// ni barras.\n' >&2
  return 1
}

valid_https_origin() {
  [[ "$1" =~ ^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+/?$ ]] \
    && return 0
  printf '  Usa un origen HTTPS sin ruta, parámetros ni credenciales: https://api.ejemplo.com\n' >&2
  return 1
}

valid_email() {
  [[ ${#1} -le 254 && "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] && return 0
  printf '  Escribe un correo válido: nombre@dominio.com\n' >&2
  return 1
}

# URL pública completa (enlaces de ayuda o documentos legales): http(s), un
# host, y ruta o parámetros opcionales. Sin espacios, sin credenciales y como
# mucho 300 caracteres, que es lo que acepta el backend.
valid_public_url() {
  [[ ${#1} -le 300 \
     && "$1" =~ ^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?([/?#][^[:space:]]*)?$ ]] \
    && return 0
  printf '  Escribe una URL completa: https://ejemplo.com/ruta (sin espacios ni usuario:clave@).\n' >&2
  return 1
}

valid_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= 1 && $1 <= 65535 )) && return 0
  printf '  Un puerto va entre 1 y 65535.\n' >&2
  return 1
}

valid_absolute_path() {
  [[ "$1" == /* ]] && return 0
  printf '  Hace falta una ruta absoluta, empezando por /.\n' >&2
  return 1
}

valid_app_slug() {
  app_identity_valid_slug "$1" && return 0
  printf '  Solo letras minúsculas y números, empezando por letra, de 2 a 31.\n' >&2
  printf '  Va a ser el usuario de Linux, el nombre de la base y el de los servicios.\n' >&2
  return 1
}

valid_display_name() {
  [[ ${#1} -ge 2 && ${#1} -le 60 && "$1" != *$'\n'* ]] && return 0
  printf '  Entre 2 y 60 caracteres, en una sola línea.\n' >&2
  return 1
}

valid_postgres_url() {
  [[ "$1" =~ ^postgresql://[^[:space:]]+$ ]] && return 0
  printf '  Se espera postgresql://usuario:clave@host:puerto/base\n' >&2
  return 1
}
