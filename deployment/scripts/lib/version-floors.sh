#!/usr/bin/env bash
# Versiones base del producto, en un solo sitio.
#
# El proyecto se sostiene sobre tres piezas con ciclo de vida largo, elegidas
# para no tener que migrar en años:
#
#   PostgreSQL 17  — soporte hasta noviembre de 2029
#   Node.js 24     — línea LTS
#   Angular 22     — línea con soporte extendido
#
# Vivir aquí no es cosmético: el instalador, las migraciones y las pruebas de
# contrato leen estos mismos números. Declarados en cada sitio por separado, uno
# se queda atrás y el fallo aparece en la máquina del cliente, no aquí.
#
# PostgreSQL es el más estricto de los tres. El baseline se publica con
# `pg_dump` 17 y su cabecera de formato es la 1.16, que `pg_restore` 16 o
# anterior no sabe leer: una instalación con PostgreSQL 15 no falla al arrancar
# sino al restaurar, con «unsupported version (1.16) in file header», que no
# dice a nadie qué hacer.

APP_POSTGRES_MAJOR_FLOOR=17
APP_NODE_MAJOR_FLOOR=24
APP_ANGULAR_MAJOR_FLOOR=22

# El primer número de una versión, venga como «17.11», «psql (PostgreSQL) 17.4»
# o «v24.18.0».
app_major_version() {
  local raw="${1:-}"
  raw="${raw##*[!0-9.]}"
  raw="${raw%%.*}"
  [[ "$raw" =~ ^[0-9]+$ ]] || { echo ""; return 1; }
  echo "$raw"
}

# El mayor de un binario de PostgreSQL: `psql --version` imprime
# «psql (PostgreSQL) 17.4».
app_pg_tool_major() {
  local tool="${1:-psql}" output
  command -v "$tool" >/dev/null 2>&1 || { echo ""; return 1; }
  output="$("$tool" --version 2>/dev/null | head -n1)" || { echo ""; return 1; }
  output="${output##* }"
  app_major_version "$output"
}

# true cuando la versión llega al piso exigido.
app_version_meets() {
  local actual="${1:-}" floor="${2:-0}"
  [[ "$actual" =~ ^[0-9]+$ ]] || return 1
  (( actual >= floor ))
}
