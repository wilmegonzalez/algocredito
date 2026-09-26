#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Cambia la versión del producto en todos los sitios donde vive, de una vez.
#
#   ./deployment/scripts/set-version.sh <versión>      (por ejemplo 1.4.0)
#
# La versión está en seis lugares y tienen que decir lo mismo:
#   backend/package.json y backend/package-lock.json (version y packages[""])
#   frontend/package.json y frontend/package-lock.json (ídem)
#   frontend/src/app/core/build-info.ts (lo genera write-build-info.mjs)
#   docs/PROJECT_STATE.md («Producto / objetivo estable» y fecha)
#
# No hace commit ni tag: deja los cambios en el árbol para revisarlos y dice
# los comandos siguientes. No instala nada ni usa la red.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/version.sh
source "$SCRIPT_DIR/lib/version.sh"

SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
VERSION=""

usage() { sed -n '7p' "$0" | sed 's/^# \{0,1\}//'; }
fail() { echo "ERROR: $*" >&2; exit 1; }

while (($#)); do
  case "$1" in
    --source) [[ $# -ge 2 ]] || fail "Falta valor para --source."; SOURCE_ROOT="$(cd -- "$2" && pwd)"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; fail "Opción desconocida: $1" ;;
    *) [[ -z "$VERSION" ]] || fail "Indica una sola versión."; VERSION="$1"; shift ;;
  esac
done
[[ -n "$VERSION" ]] || { usage >&2; exit 64; }
[[ "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$ ]] \
  || fail "Versión inválida: $VERSION. Usa MAYOR.MENOR.PARCHE, por ejemplo 1.4.0."
command -v python3 >/dev/null 2>&1 || fail "Falta python3."
command -v node >/dev/null 2>&1 || fail "Falta node."

for file in backend/package.json backend/package-lock.json frontend/package.json \
    frontend/package-lock.json frontend/scripts/write-build-info.mjs docs/PROJECT_STATE.md; do
  [[ -f "$SOURCE_ROOT/$file" ]] || fail "Falta $SOURCE_ROOT/$file."
done

PREVIOUS="$(app_version_field "$SOURCE_ROOT/backend/package.json" 'dato.version' || true)"

# JSON con el mismo formato que npm (2 espacios, salto final) y el orden de
# claves intacto: solo cambian los campos de versión.
python3 - "$VERSION" "$SOURCE_ROOT" <<'PY'
import json, os, sys
version, root = sys.argv[1], sys.argv[2]
for component in ("backend", "frontend"):
    for name in ("package.json", "package-lock.json"):
        path = os.path.join(root, component, name)
        with open(path, encoding="utf-8") as stream:
            data = json.load(stream)
        data["version"] = version
        if name == "package-lock.json" and "" in data.get("packages", {}):
            data["packages"][""]["version"] = version
        with open(path + ".next", "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
        os.replace(path + ".next", path)
PY

node "$SOURCE_ROOT/frontend/scripts/write-build-info.mjs" >/dev/null

python3 - "$VERSION" "$SOURCE_ROOT/docs/PROJECT_STATE.md" <<'PY'
import datetime, re, sys
version, path = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
text, count = re.subn(r"(- Producto / objetivo estable: \*\*)[^*]+(\*\*)", rf"\g<1>{version}\g<2>", text, count=1)
if count != 1:
    raise SystemExit("docs/PROJECT_STATE.md no tiene la línea «Producto / objetivo estable».")
today = datetime.date.today().isoformat()
text = re.sub(r"(\*\*Última actualización: )[0-9-]+(\*\*)", rf"\g<1>{today}\g<2>", text, count=1)
with open(path + ".next", "w", encoding="utf-8") as stream:
    stream.write(text)
import os
os.replace(path + ".next", path)
PY

resolved="$(app_require_consistent_version "$SOURCE_ROOT")" || fail "Las versiones no quedaron coherentes."
[[ "$resolved" == "$VERSION" ]] || fail "backend/package.json dice $resolved, no $VERSION."
grep -q "FRONTEND_VERSION = '$VERSION'" "$SOURCE_ROOT/frontend/src/app/core/build-info.ts" \
  || fail "build-info.ts no quedó en $VERSION."

echo "Versión: ${PREVIOUS:-?} -> $VERSION"
echo "Revisa los cambios, prueba, y publica:"
echo "  git diff --stat"
echo "  git add -A && git commit -m \"release AlgoCredito $VERSION\""
echo "  git tag -a v$VERSION -m \"AlgoCredito $VERSION\""
echo "  git push origin HEAD && git push origin v$VERSION"
echo "  ./deployment/scripts/build-source-package.sh"
