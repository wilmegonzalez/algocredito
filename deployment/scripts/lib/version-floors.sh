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

# El mayor de la primera versión que aparezca en el texto, venga como «17.11»,
# «17.11-0+deb13u1», «psql (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)»,
# «v24.18.0» o «^22.1.7».
#
# No supone que la versión esté al final: Debian añade detrás su propia
# versión de paquete entre paréntesis, y recortar desde el final devolvía
# vacío. Se busca primero un número con punto (la versión) y, si no hay, un
# número suelto («17»).
app_major_version() {
  local raw="${1:-}"
  if [[ "$raw" =~ (^|[^0-9])([0-9]+)\.[0-9]+ ]]; then
    echo "$((10#${BASH_REMATCH[2]}))"
  elif [[ "$raw" =~ (^|[^0-9A-Za-z])v?([0-9]+)($|[^0-9]) ]]; then
    echo "$((10#${BASH_REMATCH[2]}))"
  else
    echo ""
    return 1
  fi
}

# El mayor de un binario de PostgreSQL. `psql --version` imprime
# «psql (PostgreSQL) 17.4» en Debian 12 y
# «psql (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)» en Debian 13.
# La versión es la que sigue a «(PostgreSQL)»; si un empaquetado no la marca
# así, se toma la primera versión de la línea.
app_pg_tool_major() {
  local tool="${1:-psql}" output
  command -v "$tool" >/dev/null 2>&1 || { echo ""; return 1; }
  output="$("$tool" --version 2>/dev/null | head -n1)" || { echo ""; return 1; }
  if [[ "$output" =~ \(PostgreSQL\)[[:space:]]+([0-9][^[:space:]]*) ]]; then
    app_major_version "${BASH_REMATCH[1]}"
  else
    app_major_version "$output"
  fi
}

# true cuando la versión llega al piso exigido.
app_version_meets() {
  local actual="${1:-}" floor="${2:-0}"
  [[ "$actual" =~ ^[0-9]+$ ]] || return 1
  (( actual >= floor ))
}
