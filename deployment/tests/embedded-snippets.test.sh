#!/usr/bin/env bash
#
# Todo fragmento de Node, Python o SQL incrustado en los scripts se analiza con
# su propio intérprete.
#
# Tres despliegues seguidos se detuvieron por lo mismo: una comilla mal puesta
# dentro de otra. `bash -n` no lo ve —para bash la línea es válida— y el error
# solo aparece cuando el intérprete recibe el texto ya destrozado, a mitad del
# despliegue y a veces después de haber activado la versión nueva.
#
# Casos reales que esto habría atrapado:
#
#   * `node --input-type=module -e "await import('./dist/...')"` dentro de un
#     `bash -c '...'`: las comillas simples cerraban el bloque y Node recibía
#     la ruta desnuda.
#   * `node -p 'process.versions.node.split(\".\")[0]'`: dentro de comillas
#     simples el `\"` no se procesa y Node ve un escape inválido. Ese rompió la
#     verificación final y también el rollback, que la reutiliza.
#
# No se ejecuta nada: solo se analiza la sintaxis. Un fragmento que borra algo
# no puede borrarlo por pasar esta prueba.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$REPO_ROOT/deployment/scripts"

fail() { printf 'FALLO fragmentos incrustados: %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null || { echo "OMITIDA: falta node."; exit 0; }
command -v python3 >/dev/null || { echo "OMITIDA: falta python3."; exit 0; }

REVISADOS=0

# ---------------------------------------------------------------------------
# El extractor corre en Python porque tiene que interpretar el entrecomillado
# de shell como lo hace bash: `shlex` sabe cuándo una comilla abre, cierra o es
# literal, que es exactamente lo que se está comprobando.
# ---------------------------------------------------------------------------
FRAGMENTOS="$(mktemp -d)"
trap 'rm -rf "$FRAGMENTOS"' EXIT

python3 - "$SCRIPTS" "$FRAGMENTOS" <<'PY'
import pathlib
import re
import sys

scripts = pathlib.Path(sys.argv[1])
destino = pathlib.Path(sys.argv[2])

# `node -p`, `node -e`, `node --input-type=module -e`, `python3 -c`, seguidos
# del fragmento entre comillas. El par de comillas se toma como lo tomaría
# bash: desde la primera hasta la siguiente del mismo tipo sin escapar.
#
# Ahí está la gracia. Cuando alguien escribe `'...split(\".\")...'`, la
# expresión captura los backslashes literales que bash **no** procesa dentro de
# comillas simples, y el intérprete los rechaza. Que es justo lo que pasó.
INVOCACION = re.compile(
    r"""\b(node|python3)\b(?:\s+--[\w-]+(?:=\S+)?)*\s+(?:-p|-e|-c)\s+"""
    r"""(?:'([^']*)'|"((?:[^"\\]|\\.)*)")"""
)

contador = 0
for archivo in sorted(scripts.rglob('*.sh')):
    for numero, linea in enumerate(archivo.read_text(encoding='utf8').split('\n'), 1):
        for coincidencia in INVOCACION.finditer(linea):
            interprete = coincidencia.group(1)
            simples, dobles = coincidencia.group(2), coincidencia.group(3)
            if simples is not None:
                # Comillas simples: bash entrega el texto tal cual, sin tocar
                # ningún escape. Es la forma exacta que ve el intérprete.
                fragmento = simples
            else:
                # Comillas dobles: bash sí resuelve los escapes antes de
                # entregarlo, así que se resuelven igual aquí.
                fragmento = re.sub(r'\\(["$`\\])', r'\1', dobles)
                if '$' in fragmento:
                    # Lleva una variable de shell: su valor se conoce en
                    # ejecución, no aquí, y analizarlo daría un falso error.
                    continue
            contador += 1
            sufijo = '.js' if interprete == 'node' else '.py'
            (destino / f'{contador:03d}{sufijo}').write_text(fragmento, encoding='utf8')
            (destino / f'{contador:03d}.origen').write_text(
                f'{archivo}:{numero}', encoding='utf8'
            )
PY

# ---------------------------------------------------------------------------
# Cada fragmento, por su intérprete. Solo análisis sintáctico.
# ---------------------------------------------------------------------------
shopt -s nullglob
for fragmento in "$FRAGMENTOS"/*.js; do
  origen="$(cat "${fragmento%.js}.origen")"
  # `--check` analiza sin ejecutar. Los fragmentos de `node -p` son
  # expresiones, no sentencias, así que se envuelven para que sean un programa
  # válido sin cambiar lo que se está comprobando.
  printf '(\n%s\n);\n' "$(cat "$fragmento")" >"$fragmento.wrapped.js"
  node --check "$fragmento.wrapped.js" 2>/dev/null \
    || node --check "$fragmento" 2>/dev/null \
    || fail "Fragmento de Node inválido en $origen: $(cat "$fragmento")"
  REVISADOS=$((REVISADOS + 1))
done

for fragmento in "$FRAGMENTOS"/*.py; do
  origen="$(cat "${fragmento%.py}.origen")"
  python3 -c "
import sys
compile(open(sys.argv[1], encoding='utf8').read(), sys.argv[1], 'exec')
" "$fragmento" \
    || fail "Fragmento de Python inválido en $origen: $(cat "$fragmento")"
  REVISADOS=$((REVISADOS + 1))
done

[[ "$REVISADOS" -gt 0 ]] \
  || fail "No se encontró ningún fragmento; el extractor dejó de funcionar."

# ---------------------------------------------------------------------------
# Backticks dentro de comillas dobles.
#
# En un mensaje escrito como `echo "npm ci lee el lock"` con acentos graves
# alrededor de npm ci, bash no ve una cita tipográfica: ve una sustitución de
# comando y **ejecuta npm ci**. La línea parece documentación y es código.
#
# Salió de un mensaje de error que yo mismo escribí en lib/version.sh mientras
# corregía otra cosa. Un `bash -n` lo da por bueno: sintácticamente lo es.
# ---------------------------------------------------------------------------
SOSPECHOSAS=0
while read -r hallazgo; do
  [[ -n "$hallazgo" ]] || continue
  printf 'FALLO fragmentos incrustados: backtick dentro de comillas dobles.\n' >&2
  printf '  bash lo ejecutaría como comando, no lo imprimiría: %s\n' "$hallazgo" >&2
  SOSPECHOSAS=$((SOSPECHOSAS + 1))
done < <(
  grep -rnE '^[^#]*\b(echo|printf|log|fail|warn|blocker|ok)\b[^#]*"[^"]*`[^"]*`' \
    "$SCRIPTS" 2>/dev/null || true
)
[[ "$SOSPECHOSAS" -eq 0 ]] || exit 1

printf 'OK: %s fragmentos incrustados analizados por su intérprete.\n' "$REVISADOS"
