#!/usr/bin/env bash
#
# build-source-package.sh: el paquete fuente que se copia al servidor.
#
# Sobre un repositorio Git simulado comprueba que el paquete lleva el commit
# (solo archivos versionados) más el baseline que nombra el manifiesto, que
# no lleva nada ignorado (.env, node_modules, volcados), que su .sha256 se
# comprueba desde su directorio, que es determinista, que se niega con cambios
# sin commit, sin el tag v<versión> o con un baseline que no cuadra, que
# empaqueta un tag concreto aunque el árbol esté en otro sitio, que no
# reemplaza un paquete distinto con el mismo nombre, que el commit empaquetado
# se lee sin Git, y que set-version.sh cambia la versión en todos sus sitios.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$REPO_ROOT/deployment/scripts"
PACKAGE="$SCRIPTS/build-source-package.sh"

fail() { printf 'FALLO paquete fuente: %s\n' "$*" >&2; exit 1; }
info() { printf '[build-source-package] %s\n' "$*"; }

for tool in git python3 gzip sha256sum tar node; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool."; exit 0; }
done

WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/algocredito-source-package.XXXXXX")" && pwd -P)"
trap '[[ -n "${KEEP:-}" ]] || rm -rf "$WORK"' EXIT

SRC="$WORK/repo"
mkdir -p "$SRC"/{backend,frontend/scripts,frontend/src/app/core,database,deployment/scripts,docs}
cp "$REPO_ROOT/frontend/scripts/write-build-info.mjs" "$SRC/frontend/scripts/"
printf "export const FRONTEND_VERSION = '9.8.7';\n" > "$SRC/frontend/src/app/core/build-info.ts"
printf '# Estado\n\n**Última actualización: 2020-01-01**\n\n- Producto / objetivo estable: **9.8.7**.\n' \
  > "$SRC/docs/PROJECT_STATE.md"
for component in backend frontend; do
  printf '{"name":"%s","version":"9.8.7"}\n' "$component" > "$SRC/$component/package.json"
  printf '{"name":"%s","version":"9.8.7","packages":{"":{"version":"9.8.7"}}}\n' "$component" \
    > "$SRC/$component/package-lock.json"
done
echo 'console.log(1)' > "$SRC/backend/server.ts"
echo '<app-root></app-root>' > "$SRC/frontend/index.html"
echo 'SELECT 1;' > "$SRC/database/algocredito_upgrade_001_inicio.sql"
echo 'echo hola' > "$SRC/deployment/scripts/tool.sh"
chmod +x "$SRC/deployment/scripts/tool.sh"
printf 'baseline v001\n' > "$SRC/database/algocredito_baseline_v001.backup"
baseline_sha="$(sha256sum "$SRC/database/algocredito_baseline_v001.backup" | awk '{ print $1 }')"
printf '{"artifact":"algocredito_baseline_v001.backup","sha256":"%s","baselineVersion":1}\n' \
  "$baseline_sha" > "$SRC/database/algocredito_baseline.json"
printf '*.backup\n.env\nnode_modules/\n*.dump\n/deployment/SOURCE_PACKAGE.json\n' > "$SRC/.gitignore"
# Lo que nunca debe viajar: ignorado por Git.
echo 'JWT_SECRET=secreto' > "$SRC/backend/.env"
mkdir -p "$SRC/backend/node_modules/dep" && echo x > "$SRC/backend/node_modules/dep/index.js"
echo volcado > "$SRC/database/produccion.dump"

git -C "$SRC" init -q
git -C "$SRC" -c user.name=t -c user.email=t@t add -A
GIT_COMMITTER_DATE='2026-01-02T03:04:05Z' GIT_AUTHOR_DATE='2026-01-02T03:04:05Z' \
  git -C "$SRC" -c user.name=t -c user.email=t@t commit -q -m inicio
COMMIT="$(git -C "$SRC" rev-parse HEAD)"
git -C "$SRC" tag -a v9.8.7 -m "AlgoCredito 9.8.7"

# --- Paquete correcto ----------------------------------------------------------
OUT="$WORK/out"
"$PACKAGE" --source "$SRC" --output "$OUT" > "$WORK/salida.log" 2>&1 || { cat "$WORK/salida.log" >&2; fail "no generó el paquete"; }
NAME="algocredito-9.8.7.tar.gz"
[[ -f "$OUT/$NAME" && -f "$OUT/$NAME.sha256" ]] || fail "faltan $NAME o su .sha256"
[[ "$(tail -1 "$WORK/salida.log")" == "$OUT/$NAME" ]] || fail "la última línea no es la ruta del paquete"
( cd "$OUT" && sha256sum --check --quiet "$NAME.sha256" ) || fail ".sha256 no se comprueba desde su directorio"
grep -q "  $NAME\$" "$OUT/$NAME.sha256" || fail ".sha256 debe usar nombre relativo"

tar -tzf "$OUT/$NAME" | sort > "$WORK/lista"
for expected in backend/server.ts backend/package-lock.json frontend/index.html \
    database/algocredito_upgrade_001_inicio.sql database/algocredito_baseline.json \
    database/algocredito_baseline_v001.backup deployment/scripts/tool.sh \
    deployment/SOURCE_PACKAGE.json; do
  grep -qx "$expected" "$WORK/lista" || fail "falta $expected en el paquete"
done
if grep -Eq '(^|/)\.env$|node_modules|\.dump$|^\.gitignore$' "$WORK/lista"; then
  fail "el paquete lleva archivos ignorados: $(grep -E '(^|/)\.env$|node_modules|\.dump$|^\.gitignore$' "$WORK/lista" | head -3 | tr '\n' ' ')"
fi

EXTRACT="$WORK/extraido"
mkdir -p "$EXTRACT"
tar -xzf "$OUT/$NAME" -C "$EXTRACT"
cmp -s "$EXTRACT/database/algocredito_baseline_v001.backup" "$SRC/database/algocredito_baseline_v001.backup" \
  || fail "el baseline empaquetado no es el del manifiesto"
[[ -x "$EXTRACT/deployment/scripts/tool.sh" ]] || fail "se perdió el bit de ejecución de los scripts"
python3 - "$EXTRACT/deployment/SOURCE_PACKAGE.json" "$COMMIT" <<'PY' || fail "SOURCE_PACKAGE.json incorrecto"
import json, sys
data = json.load(open(sys.argv[1]))
assert data["gitCommit"] == sys.argv[2], data
assert data["gitTag"] == "v9.8.7", data
assert data["version"] == "9.8.7", data
assert data["baseline"] == "algocredito_baseline_v001.backup", data
assert data["schemaVersion"] == 1, data
PY

# El árbol extraído no es un repositorio: el commit se lee del paquete.
read_commit() {
  bash -c 'source "$1/lib/identity.sh"; source "$1/lib/release.sh"; app_source_package_commit "$2"' _ "$SCRIPTS" "$1"
}
[[ "$(read_commit "$EXTRACT")" == "$COMMIT" ]] || fail "app_source_package_commit no lee el commit empaquetado"
[[ -z "$(read_commit "$WORK")" ]] || fail "sin paquete, el commit debe quedar vacío"
mkdir -p "$WORK/malo/deployment"
echo '{"gitCommit":"abc"}' > "$WORK/malo/deployment/SOURCE_PACKAGE.json"
[[ -z "$(read_commit "$WORK/malo")" ]] || fail "un commit incompleto no debe aceptarse"
info "OK contenido, .sha256, baseline y procedencia"

# --- Determinista, y no reemplaza un paquete distinto ---------------------------
"$PACKAGE" --source "$SRC" --output "$WORK/out2" >/dev/null 2>&1 || fail "segunda generación falló"
cmp -s "$OUT/$NAME" "$WORK/out2/$NAME" || fail "mismo commit y baseline deben dar el mismo paquete"
"$PACKAGE" --source "$SRC" --output "$OUT" >/dev/null 2>&1 || fail "regenerar un paquete idéntico debe aceptarse"
echo distinto > "$WORK/out2/$NAME"
if "$PACKAGE" --source "$SRC" --output "$WORK/out2" >/dev/null 2>"$WORK/err"; then
  fail "reemplazó un paquete distinto con el mismo nombre"
fi
grep -q 'ya existe con otro contenido' "$WORK/err" || fail "mensaje de paquete existente poco claro"
info "OK determinista y sin reemplazar paquetes publicados"

# --- Tag obligatorio, y --tag empaqueta ese commit aunque HEAD haya avanzado ---
echo 'otro' > "$SRC/backend/nuevo.ts"
git -C "$SRC" -c user.name=t -c user.email=t@t add -A
git -C "$SRC" -c user.name=t -c user.email=t@t commit -q -m siguiente
if "$PACKAGE" --source "$SRC" --output "$WORK/out4" >/dev/null 2>"$WORK/err"; then
  fail "empaquetó un commit sin su tag v<versión>"
fi
grep -q 'apunta a otro commit' "$WORK/err" || fail "debe explicar que v9.8.7 ya apunta a otro commit"
"$PACKAGE" --source "$SRC" --output "$WORK/out4" --tag v9.8.7 >/dev/null 2>&1 || fail "--tag v9.8.7 falló"
cmp -s "$OUT/$NAME" "$WORK/out4/$NAME" || fail "--tag debe reproducir exactamente el paquete de ese tag"
if "$PACKAGE" --source "$SRC" --output "$WORK/out4" --tag v0.0.1 >/dev/null 2>"$WORK/err"; then
  fail "aceptó un tag inexistente"
fi
"$SCRIPTS/set-version.sh" --source "$SRC" 9.9.0 >/dev/null || fail "set-version.sh falló"
git -C "$SRC" -c user.name=t -c user.email=t@t commit -qam "release 9.9.0"
if "$PACKAGE" --source "$SRC" --output "$WORK/out5" >/dev/null 2>"$WORK/err"; then
  fail "empaquetó 9.9.0 sin el tag v9.9.0"
fi
grep -q 'no tiene el tag v9.9.0' "$WORK/err" || fail "mensaje de tag ausente poco claro"
"$PACKAGE" --source "$SRC" --output "$WORK/out5" --allow-untagged >/dev/null 2>&1 || fail "--allow-untagged falló"
tar -xOzf "$WORK/out5/algocredito-9.9.0.tar.gz" deployment/SOURCE_PACKAGE.json \
  | python3 -c 'import json,sys; assert json.load(sys.stdin)["gitTag"] is None' || fail "un paquete sin tag debe registrar gitTag null"
git -C "$SRC" tag -a v9.9.0 -m "AlgoCredito 9.9.0"
"$PACKAGE" --source "$SRC" --output "$WORK/out6" >/dev/null 2>&1 || fail "con el tag v9.9.0 debe empaquetar"
git -C "$SRC" tag v1.0.0 v9.8.7
if "$PACKAGE" --source "$SRC" --output "$WORK/out6" --tag v1.0.0 >/dev/null 2>"$WORK/err"; then
  fail "aceptó un tag que no coincide con la versión del commit"
fi
grep -q 'el tag debería ser v9.8.7' "$WORK/err" || fail "mensaje de tag incoherente poco claro"
info "OK tag obligatorio, --tag reproducible y tags incoherentes rechazados"

# --- set-version.sh: todos los sitios, coherentes --------------------------------
for file in backend/package.json backend/package-lock.json frontend/package.json frontend/package-lock.json; do
  python3 - "$SRC/$file" <<'PY' || fail "$file no quedó en 9.9.0"
import json, sys
data = json.load(open(sys.argv[1]))
assert data["version"] == "9.9.0", data
if sys.argv[1].endswith("lock.json"):
    assert data["packages"][""]["version"] == "9.9.0", data
PY
done
grep -q "FRONTEND_VERSION = '9.9.0'" "$SRC/frontend/src/app/core/build-info.ts" || fail "build-info.ts no se regeneró"
grep -q 'Producto / objetivo estable: \*\*9.9.0\*\*' "$SRC/docs/PROJECT_STATE.md" || fail "PROJECT_STATE.md no se actualizó"
if grep -q '2020-01-01' "$SRC/docs/PROJECT_STATE.md"; then fail "PROJECT_STATE.md no actualizó la fecha"; fi
for bad in 1.4 v1.4.0 01.2.3; do
  if "$SCRIPTS/set-version.sh" --source "$SRC" "$bad" >/dev/null 2>&1; then fail "set-version.sh aceptó $bad"; fi
done
info "OK set-version.sh"

# --- Migración nueva sin baseline regenerado: no se empaqueta -------------------
git -C "$SRC" checkout -q v9.9.0 2>/dev/null
git -C "$SRC" switch -q -c migracion
echo 'SELECT 2;' > "$SRC/database/algocredito_upgrade_002_otra.sql"
"$SCRIPTS/set-version.sh" --source "$SRC" 9.10.0 >/dev/null
git -C "$SRC" -c user.name=t -c user.email=t@t add -A
git -C "$SRC" -c user.name=t -c user.email=t@t commit -qm "migración 002"
git -C "$SRC" tag -a v9.10.0 -m "AlgoCredito 9.10.0"
if "$PACKAGE" --source "$SRC" --output "$WORK/out7" >/dev/null 2>"$WORK/err"; then
  fail "empaquetó una migración nueva con el baseline anterior"
fi
grep -q 'la última migración es la 2' "$WORK/err" || fail "mensaje de baseline desactualizado poco claro"
git -C "$SRC" checkout -q v9.9.0 2>/dev/null
info "OK exige baseline de la última migración"

# --- Rechazos ------------------------------------------------------------------
echo 'cambio' >> "$SRC/backend/server.ts"
if "$PACKAGE" --source "$SRC" --output "$WORK/out3" >/dev/null 2>"$WORK/err"; then
  fail "empaquetó con cambios sin commit"
fi
grep -q 'cambios sin commit' "$WORK/err" || fail "mensaje de árbol sucio poco claro"
git -C "$SRC" checkout -q -- backend/server.ts

printf 'otro baseline\n' > "$SRC/database/algocredito_baseline_v001.backup"
if "$PACKAGE" --source "$SRC" --output "$WORK/out3" >/dev/null 2>"$WORK/err"; then
  fail "empaquetó un baseline que no coincide con el manifiesto"
fi
grep -q 'no coincide con el SHA-256' "$WORK/err" || fail "mensaje de baseline alterado poco claro"
rm -f "$SRC/database/algocredito_baseline_v001.backup"
if "$PACKAGE" --source "$SRC" --output "$WORK/out3" >/dev/null 2>"$WORK/err"; then
  fail "empaquetó sin baseline"
fi
grep -q 'Falta database/algocredito_baseline_v001.backup' "$WORK/err" || fail "mensaje de baseline ausente poco claro"
[[ ! -e "$WORK/out3/$NAME" ]] || fail "un rechazo dejó un paquete a medias"
info "OK rechaza árbol sucio y baseline ausente o alterado"

info "PASS"
