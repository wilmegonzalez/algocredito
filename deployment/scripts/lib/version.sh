# Versión del producto: de dónde sale y qué tiene que cumplir.
#
# Había tres respuestas distintas a la misma pregunta. `deploy.sh` leía
# `package.json` del backend; `install.sh` escribía `1.0.0-<hash>` fijo, así
# que toda instalación limpia nacía diciendo 1.0.0 fuera cual fuera el código;
# y los `package-lock.json` decían 1.0.7 mientras los `package.json` decían
# 1.0.10. Tres números para un mismo producto: ninguno servía para saber qué
# hay instalado en un servidor.
#
# La regla, ahora explícita: **la versión del producto es la del
# `package.json` del backend**, y el frontend tiene que decir lo mismo. No es
# arbitrario —el backend es quien expone el esquema y la API— pero sí es una
# decisión, y por eso está escrita aquí y no repartida en dos scripts.
#
# Los cinco sitios que tienen que coincidir:
#   backend  package.json .version
#   backend  package-lock.json .version
#   backend  package-lock.json .packages[""].version
#   frontend package.json .version
#   frontend package-lock.json .version  (y su packages[""])
#
# Los de `package-lock` no son decorativos: `npm ci` los usa y una
# discrepancia deja el árbol instalado declarando una versión que no es la que
# se compiló.

# Lee los dos campos de versión usados por el despliegue sin depender de
# Node.js. Esta función corre antes del bootstrap y también durante --dry-run
# sobre una VM limpia.
app_version_field() {
  local archivo="$1" expresion="$2"
  [[ -f "$archivo" ]] || return 1

  if command -v python3 >/dev/null 2>&1; then
    python3 - "$archivo" "$expresion" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    data = json.load(source)

expression = sys.argv[2]
if expression == "dato.version":
    value = data.get("version")
elif expression == "dato.packages['']?.version":
    value = data.get("packages", {}).get("", {}).get("version")
else:
    raise SystemExit(f"Campo JSON no permitido: {expression}")

print("" if value is None else str(value))
PY
    return
  fi

  # Debian base trae awk aunque Python todavía no esté instalado. El fallback
  # se limita deliberadamente a los campos conocidos; no evalúa expresiones.
  case "$expresion" in
    dato.version)
      awk '
        /^[[:space:]]*"version"[[:space:]]*:/ {
          line=$0
          sub(/^[^:]*:[[:space:]]*"/, "", line)
          sub(/"[[:space:]]*,?[[:space:]]*$/, "", line)
          print line
          exit
        }
      ' "$archivo"
      ;;
    "dato.packages['']?.version")
      awk '
        /^[[:space:]]*"packages"[[:space:]]*:/ { in_packages=1; next }
        in_packages && /^[[:space:]]*""[[:space:]]*:/ { in_root=1; next }
        in_root && /^[[:space:]]*"version"[[:space:]]*:/ {
          line=$0
          sub(/^[^:]*:[[:space:]]*"/, "", line)
          sub(/"[[:space:]]*,?[[:space:]]*$/, "", line)
          print line
          exit
        }
      ' "$archivo"
      ;;
    *)
      echo "Campo JSON no permitido: $expresion" >&2
      return 64
      ;;
  esac
}

# Comprueba que **cada componente** sea coherente consigo mismo.
#
# Backend y frontend se versionan por separado a propósito: llevan ritmos
# distintos y habrá momentos en que uno vaya por delante del otro. Aquí no se
# exige que coincidan entre sí, y forzarlo obligaría a subir versiones falsas
# solo para poder desplegar.
#
# Lo que sí tiene que cuadrar es cada componente por dentro. `npm ci` lee el
# `package-lock.json`, así que un lock que declara otra versión deja el árbol
# instalado diciendo algo que no es. Eso no es una preferencia: es el mismo
# paquete afirmando dos cosas.
#
# Devuelve por stdout la versión del producto, que es la del backend.
app_require_consistent_version() {
  local raiz="$1"
  local backend="$raiz/outputs/algocredito-backend"
  local frontend="$raiz/outputs/algocredito-frontend"
  local version problemas=0

  version="$(app_version_field "$backend/package.json" 'dato.version' || true)"
  if [[ -z "$version" ]]; then
    echo "No se pudo leer la versión de $backend/package.json." >&2
    return 65
  fi

  # Cada componente contra su propio package.json, no contra el del otro.
  local componente
  for componente in "$backend|backend" "$frontend|frontend"; do
    local ruta="${componente%%|*}" nombre="${componente#*|}"
    [[ -f "$ruta/package.json" ]] || continue

    local suya
    suya="$(app_version_field "$ruta/package.json" 'dato.version' || true)"
    if [[ -z "$suya" ]]; then
      echo "El $nombre no declara versión en su package.json." >&2
      problemas=$((problemas + 1))
      continue
    fi

    [[ -f "$ruta/package-lock.json" ]] || continue

    local comprobacion
    for comprobacion in \
      "dato.version|package-lock del $nombre" \
      "dato.packages['']?.version|package-lock del $nombre (packages[\"\"])"
    do
      local expresion="${comprobacion%%|*}"
      local etiqueta="${comprobacion#*|}"
      local encontrada
      encontrada="$(app_version_field "$ruta/package-lock.json" "$expresion" || true)"
      if [[ "$encontrada" != "$suya" ]]; then
        echo "Versión inconsistente en $etiqueta: dice '${encontrada:-vacío}' y su package.json dice '$suya'." >&2
        problemas=$((problemas + 1))
      fi
    done
  done

  if ((problemas > 0)); then
    echo "" >&2
    echo "Se detuvo antes de construir nada. npm ci lee el package-lock, así" >&2
    echo "  que un lock desincronizado instala un árbol que declara una versión" >&2
    echo "  distinta de la que se compiló. Sincronízalos y repite." >&2
    return 65
  fi

  printf '%s' "$version"
}

# La versión de un componente concreto, para informar sin exigir nada.
app_component_version() {
  app_version_field "$1/package.json" 'dato.version' || printf 'desconocida'
}

# Avisa si la etiqueta pedida con `--version` no coincide con el código.
#
# No bloquea. La etiqueta existe justamente para poder nombrar un release de
# otra forma —una reconstrucción, un `rc`, un despliegue de emergencia— y
# exigir que coincida le quitaba el sentido.
#
# Lo que sí queda cerrado es la posibilidad de que el número mienta sin dejar
# rastro: `.release.json` guarda `packageVersion` aparte de `releaseId`, así
# que un release etiquetado 1.0.11 sigue diciendo, en su propia metadata, que
# lleva el código de 1.0.10. El aviso es para que quien despliega lo sepa en
# ese momento; la metadata es para quien lo mire dentro de seis meses.
app_warn_release_label() {
  local etiqueta="$1" version="$2"
  [[ "$etiqueta" == "$version" || "$etiqueta" == "$version-"* ]] && return 0
  echo "AVISO: el release se llamará '$etiqueta' y el backend dice '$version'." >&2
  echo "  Se continúa. La versión real queda registrada como packageVersion" >&2
  echo "  en .release.json, así que el número de la etiqueta no la sustituye." >&2
  return 0
}
