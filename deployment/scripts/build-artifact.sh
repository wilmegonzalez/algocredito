#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Genera el artifact de un componente desde un árbol de fuentes.
#
#   ./deployment/scripts/build-artifact.sh frontend   [--source RAIZ] [--output DIR]
#   ./deployment/scripts/build-artifact.sh backend    [--source RAIZ] [--output DIR]
#   ./deployment/scripts/build-artifact.sh database   [--source RAIZ] [--output DIR]
#   ./deployment/scripts/build-artifact.sh deployment [--source RAIZ] [--output DIR]
#
# Deja en DIR (por defecto <raíz>/artifacts) `<slug>-<componente>-<id>.tar.gz`
# y su `.sha256`. Es la única implementación de compilación (pruebas y build):
# la usa package-release.sh, que compone con los cuatro el paquete que se
# instala. Nunca corre en el servidor.
#
# Qué lleva cada uno, y nada más:
#   frontend    los estáticos de Angular (dist), compilados tras sus pruebas.
#   backend     dist/, package.json, package-lock.json y el catálogo de
#               permisos. package-release.sh añade node_modules de producción
#               (`npm ci --omit=dev --ignore-scripts`) desde el mismo lock.
#   database    migraciones, verificaciones, manifiesto y el baseline que
#               nombra el manifiesto (con su SHA-256 comprobado).
#   deployment  scripts, Ansible y plantillas (sin pruebas).
#
# Nunca lleva secretos ni entornos: .env, claves, volcados y archive/ se
# excluyen antes de compilar.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/version.sh
source "$SCRIPT_DIR/lib/version.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/artifact.sh
source "$SCRIPT_DIR/lib/artifact.sh"

COMPONENT="${1:-}"
shift || true
SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
OUTPUT_DIR=""
WORK_DIR=""

usage() {
  sed -n '4,10p' "$0" | sed 's/^# \{0,1\}//'
}
fail() { echo "ERROR: $*" >&2; exit 1; }
cleanup() {
  local status=$?
  [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]] && rm -rf -- "$WORK_DIR"
  exit "$status"
}
trap cleanup EXIT INT TERM

app_artifact_valid_component "$COMPONENT" || { usage >&2; exit 64; }
while (($#)); do
  case "$1" in
    --source) [[ $# -ge 2 ]] || fail "Falta valor para --source."; SOURCE_ROOT="$(cd -- "$2" && pwd)"; shift 2 ;;
    --output) [[ $# -ge 2 ]] || fail "Falta valor para --output."; OUTPUT_DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "Opción desconocida: $1" ;;
  esac
done
OUTPUT_DIR="${OUTPUT_DIR:-$SOURCE_ROOT/artifacts}"

# `npm ci` ejecuta scripts de terceros: nunca como root ni como el usuario de
# la aplicación, que lee el entorno con las credenciales.
[[ $EUID -ne 0 ]] || fail "No compiles como root: el paquete se genera en tu equipo, con tu usuario."
[[ "$(id -un)" != "$APP_USER" ]] || fail "No compiles como $APP_USER: puede leer los secretos de la aplicación."

[[ -d "$SOURCE_ROOT/$COMPONENT" ]] || fail "No existe $SOURCE_ROOT/$COMPONENT."
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd -- "$OUTPUT_DIR" && pwd)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/$APP_SLUG-artifact.XXXXXX")"
CONTENT="$WORK_DIR/content"
mkdir -p "$CONTENT"

SOURCE_HASH="$(app_release_component_hash "$SOURCE_ROOT/$COMPONENT")"
SHORT_HASH="${SOURCE_HASH:0:16}"
SCHEMA_VERSION="$(app_release_schema_version "$SOURCE_ROOT/database" 2>/dev/null || true)"

copy_source() {
  mkdir -p "$WORK_DIR/src/$1"
  rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" --exclude '*local-accounts*' \
    "$SOURCE_ROOT/$1/" "$WORK_DIR/src/$1/"
}

build_frontend() {
  copy_source frontend
  # El prebuild (check:entitlements) compara la copia del frontend con el
  # contrato que publica el backend; sin él, el build no puede comprobarlo.
  mkdir -p "$WORK_DIR/src/backend/src/shared"
  cp -p "$SOURCE_ROOT/backend/src/shared/entitlements.contract.ts" "$WORK_DIR/src/backend/src/shared/"
  local version
  version="$(app_component_version "$SOURCE_ROOT/frontend")"
  RELEASE_ID="$version-$SHORT_HASH"; VERSION="$version"
  (
    cd "$WORK_DIR/src/frontend"
    if [[ -z "${CHROME_BIN:-}" ]]; then
      for browser in chromium chromium-browser google-chrome \
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
        if command -v "$browser" >/dev/null 2>&1; then
          CHROME_BIN="$(command -v "$browser")"; export CHROME_BIN; break
        fi
      done
    fi
    [[ -x "${CHROME_BIN:-}" ]] || { echo "Chromium/Chrome es obligatorio para las pruebas Angular." >&2; exit 69; }
    export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}"
    npm ci --no-audit --no-fund
    npm test -- --watch=false --browsers=ChromeHeadless --no-progress
    npm run build
    INDEX_FILE="dist/algocredito-frontend/index.html"
    [[ -f "$INDEX_FILE" ]] || { echo "El build Angular no produjo index.html." >&2; exit 70; }
    grep -Eq '<link[^>]+rel="stylesheet"[^>]+href="styles-[^"]+\.css"' "$INDEX_FILE" || {
      echo "El build Angular no enlaza la hoja global de estilos." >&2; exit 70; }
    if grep -Eq 'media="print"|onload=' "$INDEX_FILE"; then
      echo "El build Angular contiene carga diferida de CSS incompatible con la CSP." >&2; exit 70
    fi
  )
  rsync -a "$WORK_DIR/src/frontend/dist/algocredito-frontend/" "$CONTENT/"
}

build_backend() {
  # Las pruebas del backend leen archivos vecinos para comprobar que código,
  # esquema e interfaz no se contradigan: migraciones (sin el baseline, que
  # ninguna necesita), el código Angular y los scripts de despliegue.
  copy_source backend
  mkdir -p "$WORK_DIR/src/database" "$WORK_DIR/src/frontend/src" "$WORK_DIR/src/deployment"
  rsync -a --exclude '*.backup' --exclude 'archive/' --exclude '*.dump' --exclude .DS_Store \
    "$SOURCE_ROOT/database/" "$WORK_DIR/src/database/"
  [[ ! -d "$SOURCE_ROOT/frontend/src" ]] \
    || rsync -a "$SOURCE_ROOT/frontend/src/" "$WORK_DIR/src/frontend/src/"
  [[ ! -f "$SOURCE_ROOT/frontend/package.json" ]] \
    || cp -p "$SOURCE_ROOT/frontend/package.json" "$WORK_DIR/src/frontend/package.json"
  [[ ! -d "$SOURCE_ROOT/deployment" ]] \
    || rsync -a --exclude .DS_Store "$SOURCE_ROOT/deployment/" "$WORK_DIR/src/deployment/"
  [[ -n "$SCHEMA_VERSION" ]] \
    || fail "Sin migraciones en $SOURCE_ROOT/database no se puede declarar el esquema que espera el backend."
  local version
  version="$(app_require_consistent_version "$SOURCE_ROOT")" \
    || fail "Un package-lock declara una versión distinta de su package.json."
  RELEASE_ID="$version-$SHORT_HASH"; VERSION="$version"
  (
    cd "$WORK_DIR/src/backend"
    npm ci --no-audit --no-fund
    # Las pruebas cargan la configuración al importar el código y aquí no hay
    # `.env` a propósito: una configuración de relleno, sin valor fuera de este
    # proceso. No abre conexiones: las pruebas de PostgreSQL real solo corren
    # con RUN_POSTGRES_TESTS=1.
    DATABASE_URL='postgresql://build:build@127.0.0.1:1/build' \
    JWT_SECRET='solo-para-compilar-no-es-un-secreto-real-0001' \
      npm test
    npm run build
  )
  local backend="$WORK_DIR/src/backend"
  [[ -f "$backend/dist/server.js" ]] || fail "El build del backend no produjo dist/server.js."
  mkdir -p "$CONTENT"
  rsync -a "$backend/dist/" "$CONTENT/dist/"
  install -m 0644 "$backend/package.json" "$CONTENT/package.json"
  install -m 0644 "$backend/package-lock.json" "$CONTENT/package-lock.json"
  # Catálogo de permisos, extraído ahora que el código fuente está a mano: el
  # release no lleva src/, y update.sh lo compara para avisar de permisos nuevos.
  node "$SCRIPT_DIR/lib/extract-permissions.js" \
    "$backend/src/core/security/permissions.ts" "$CONTENT/.permissions.json" \
    || fail "No se pudo extraer el catálogo de permisos."
}

build_database() {
  local manifest="$SOURCE_ROOT/database/algocredito_baseline.json" artifact expected actual
  python3 "$SCRIPT_DIR/lib/baseline-compatibility.py" release "$SOURCE_ROOT/database" \
    --reports "$SOURCE_ROOT/deployment/reports" \
    || fail "Baseline/compatibilidad sin evidencia verificable; no se genera artifact database."
  [[ -f "$manifest" ]] || fail "Falta $manifest."
  artifact="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$manifest")"
  expected="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["sha256"])' "$manifest")"
  [[ "$artifact" =~ ^algocredito_baseline_v[0-9]{3,}\.backup$ ]] \
    || fail "El manifiesto apunta a un baseline inválido: sin él no hay artifact de base."
  [[ -n "$SCHEMA_VERSION" ]] || fail "No hay migraciones en $SOURCE_ROOT/database."
  RELEASE_ID="v$SCHEMA_VERSION-$SHORT_HASH"; VERSION="$SCHEMA_VERSION"
  BASELINE_VERSION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["baselineVersion"])' "$manifest")"
  find "$SOURCE_ROOT/database" -maxdepth 1 -type f \
    \( -name '*.sql' -o -name 'README.md' -o -name 'algocredito_baseline.json' \
       -o -name 'algocredito_baseline_fingerprints.json' \
       -o -name 'algocredito_baseline_compatibility.json' \
       -o -name 'algocredito_verify_legacy_modes.json' \) \
    -exec cp -p {} "$CONTENT/" \;
  local evidence
  evidence="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["evidence"])' \
    "$CONTENT/algocredito_baseline_compatibility.json")"
  cp -p "$SOURCE_ROOT/$evidence" "$CONTENT/algocredito_baseline_release_evidence.json"
  python3 "$SCRIPT_DIR/lib/baseline-compatibility.py" release "$CONTENT"
  if [[ -f "$SOURCE_ROOT/database/$artifact" ]]; then
    # El baseline publicado: su SHA-256 tiene que ser el del manifiesto.
    actual="$(sha256sum "$SOURCE_ROOT/database/$artifact" | awk '{ print $1 }')"
    [[ "$actual" == "$expected" ]] || fail "El baseline $artifact no coincide con el SHA-256 del manifiesto."
    cp -p "$SOURCE_ROOT/database/$artifact" "$CONTENT/"
    return
  fi
  # DEPLOY-02: el `.backup` no se versiona. Desde un checkout limpio se
  # reconstruye desde la historia canónica y solo se acepta si su huella de
  # esquema y de datos es la del manifiesto. El paquete lleva entonces el
  # SHA-256 del artefacto regenerado en su propio manifiesto (el del
  # repositorio no se toca), y SHA256SUMS lo sella como a todo lo demás. Un
  # baseline presente con otro SHA-256 sigue fallando arriba: nunca se
  # sustituye.
  echo "Falta $artifact: se reconstruye desde la historia y se verifica su huella." >&2
  "$SOURCE_ROOT/deployment/scripts/regenerate-baseline.sh" \
    --version "$BASELINE_VERSION" --output-dir "$WORK_DIR/baseline" >/dev/null \
    || fail "No se pudo reconstruir un baseline equivalente al del manifiesto."
  python3 - "$manifest" "$WORK_DIR/baseline/algocredito_baseline.json" <<'PY' \
    || fail "El baseline reconstruido no es equivalente al del manifiesto."
import json, sys
published, rebuilt = (json.load(open(path, encoding="utf-8")) for path in sys.argv[1:3])
for key in ("formatVersion", "baselineVersion", "artifact", "schemaSha256", "dataSha256"):
    if published.get(key) != rebuilt.get(key):
        raise SystemExit(f"{key}: {published.get(key)!r} frente a {rebuilt.get(key)!r}")
PY
  (cd "$WORK_DIR/baseline" && sha256sum --check --status "$artifact.sha256") \
    || fail "El baseline reconstruido no coincide con su SHA-256."
  cp -p "$WORK_DIR/baseline/$artifact" "$CONTENT/"
  cp -p "$WORK_DIR/baseline/algocredito_baseline.json" "$CONTENT/algocredito_baseline.json"
}

build_deployment() {
  rsync -a --exclude tests/ --exclude 'admin/legacy/' --exclude .DS_Store --exclude __pycache__ \
    "$SOURCE_ROOT/deployment/" "$CONTENT/"
  VERSION="$(app_component_version "$SOURCE_ROOT/backend")"
  RELEASE_ID="$VERSION-$SHORT_HASH"
}

# ---------------------------------------------------------------------------
# Commit de Git del que sale el artifact. Se lee de Git, nunca se escribe a
# mano: si el árbol es un repositorio, su HEAD y si el componente tiene cambios
# sin commit. Quien compila desde una copia que no es repositorio puede pasar
# los mismos datos, leídos del árbol original, en APP_GIT_COMMIT/APP_GIT_DIRTY.
# Sin Git ni esos datos, el commit queda en null: desconocido, no inventado.
# ---------------------------------------------------------------------------
GIT_COMMIT=""; GIT_DIRTY=""
if command -v git >/dev/null 2>&1 \
   && git -C "$SOURCE_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  GIT_COMMIT="$(git -C "$SOURCE_ROOT" rev-parse HEAD 2>/dev/null || true)"
  if [[ -n "$(git -C "$SOURCE_ROOT" status --porcelain -- "$COMPONENT" 2>/dev/null)" ]]; then
    GIT_DIRTY=true
  else
    GIT_DIRTY=false
  fi
elif [[ -n "${APP_GIT_COMMIT:-}" ]]; then
  GIT_COMMIT="$APP_GIT_COMMIT"
  GIT_DIRTY="${APP_GIT_DIRTY:-}"
fi
[[ -z "$GIT_COMMIT" || "$GIT_COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail "Commit de Git inválido: $GIT_COMMIT"
[[ -z "$GIT_DIRTY" || "$GIT_DIRTY" == true || "$GIT_DIRTY" == false ]] || fail "APP_GIT_DIRTY inválido."
[[ -n "$GIT_COMMIT" ]] || echo "AVISO: $SOURCE_ROOT no es un repositorio Git; el manifest llevará gitCommit null." >&2
[[ "$GIT_DIRTY" != true ]] || echo "AVISO: $COMPONENT tiene cambios sin commit; el manifest lo registra (gitDirty)." >&2

RELEASE_ID=""; VERSION=""; BASELINE_VERSION=""
"build_$COMPONENT"

NAME="$APP_SLUG-$COMPONENT-$RELEASE_ID.tar.gz"
[[ ! -e "$OUTPUT_DIR/$NAME" ]] || rm -f -- "$OUTPUT_DIR/$NAME" "$OUTPUT_DIR/$NAME.sha256"
BUILT_AT="$(python3 -c 'import datetime,os
epoch=os.environ.get("SOURCE_DATE_EPOCH")
moment=datetime.datetime.fromtimestamp(int(epoch),datetime.timezone.utc) if epoch else datetime.datetime.now(datetime.timezone.utc)
print(moment.replace(microsecond=0).isoformat())')"
COMPONENT_VALUE="$COMPONENT" NAME_VALUE="$NAME" RELEASE_ID_VALUE="$RELEASE_ID" \
VERSION_VALUE="$VERSION" SOURCE_HASH_VALUE="$SOURCE_HASH" SCHEMA_VALUE="$SCHEMA_VERSION" \
BASELINE_VALUE="$BASELINE_VERSION" BUILT_AT_VALUE="$BUILT_AT" \
GIT_COMMIT_VALUE="$GIT_COMMIT" GIT_DIRTY_VALUE="$GIT_DIRTY" \
NODE_MAJOR_VALUE="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)" \
  python3 - "$WORK_DIR/ARTIFACT.json" <<'PY'
import json, os, sys
env = os.environ
component = env["COMPONENT_VALUE"]
payload = {
    "format": 1,
    "component": component,
    "name": env["NAME_VALUE"],
    "releaseId": env["RELEASE_ID_VALUE"],
    "version": env["VERSION_VALUE"],
    "sourceHash": env["SOURCE_HASH_VALUE"],
    "gitCommit": env.get("GIT_COMMIT_VALUE") or None,
    "gitDirty": {"true": True, "false": False}.get(env.get("GIT_DIRTY_VALUE", "")),
    "builtAt": env["BUILT_AT_VALUE"],
}
# El backend declara el rango de esquema con el que puede funcionar: el de las
# migraciones que traía su código. Por defecto exacto (mínimo = máximo): deploy
# no lo activa sobre una base fuera de ese rango.
# APP_BACKEND_MAXIMUM_SCHEMA permite declarar a mano que un backend tolera un
# esquema posterior, si alguien lo ha comprobado.
if component in ("backend", "database") and env.get("SCHEMA_VALUE", "").isdigit():
    payload["schemaVersion"] = int(env["SCHEMA_VALUE"])
if component == "backend" and env.get("SCHEMA_VALUE", "").isdigit():
    minimum = int(env["SCHEMA_VALUE"])
    maximum = int(os.environ.get("APP_BACKEND_MAXIMUM_SCHEMA") or minimum)
    if maximum < minimum:
        raise SystemExit("APP_BACKEND_MAXIMUM_SCHEMA no puede ser menor que el esquema del código.")
    payload["minimumSchemaVersion"] = minimum
    payload["maximumSchemaVersion"] = maximum
if component == "database" and env.get("BASELINE_VALUE", "").isdigit():
    payload["baselineVersion"] = int(env["BASELINE_VALUE"])
if component in ("backend", "frontend") and env.get("NODE_MAJOR_VALUE"):
    payload["nodeMajor"] = env["NODE_MAJOR_VALUE"]
with open(sys.argv[1], "w", encoding="utf-8") as stream:
    json.dump(payload, stream)
PY
app_artifact_pack "$COMPONENT" "$CONTENT" "$WORK_DIR/ARTIFACT.json" "$OUTPUT_DIR/$NAME"
echo "$OUTPUT_DIR/$NAME"
