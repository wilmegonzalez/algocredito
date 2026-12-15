#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Genera el paquete de instalación de AlgoCrédito, en TU equipo.
#
#   ./deployment/scripts/package-release.sh [--output DIR] [--force]
#   ./deployment/scripts/package-release.sh --check-compatibility
#
# Una sola vez, aquí y no en el servidor:
#   - pruebas y build del backend y del frontend (build-artifact.sh);
#   - dependencias de producción del backend (npm ci --omit=dev --ignore-scripts);
#   - migraciones y baseline con su SHA-256 comprobado.
# Deja en DIR (por defecto <raíz>/artifacts):
#   algocredito-<versión>.tar.gz   y   algocredito-<versión>.tar.gz.sha256
#
# El servidor recibe ese archivo y no compila ni ejecuta npm: copia, migra y
# activa. La versión sale de package.json (set-version.sh) y el árbol debe
# estar limpio. La firma de RELEASE.json es opcional: si se configuran ambas
# claves, se genera y verifica; si no, bastan los SHA-256 incluidos.
#
#   --force   reemplaza un paquete de la misma versión con otro contenido.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/version.sh
source "$SCRIPT_DIR/lib/version.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/artifact.sh
source "$SCRIPT_DIR/lib/artifact.sh"
# shellcheck source=lib/package.sh
source "$SCRIPT_DIR/lib/package.sh"

OUTPUT_DIR="$SOURCE_ROOT/artifacts"
FORCE=false
CHECK_COMPATIBILITY=false
WORK_DIR=""
while (($#)); do
  case "$1" in
    --output) [[ $# -ge 2 ]] || { echo "Falta valor para --output." >&2; exit 64; }; OUTPUT_DIR="$2"; shift 2 ;;
    --force) FORCE=true; shift ;;
    --check-compatibility) CHECK_COMPATIBILITY=true; shift ;;
    -h|--help) sed -n '4,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; exit 64 ;;
  esac
done

fail() { echo "ERROR: $*" >&2; exit 1; }
cleanup() {
  local status=$?
  [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]] && rm -rf -- "$WORK_DIR"
  exit "$status"
}
trap cleanup EXIT INT TERM

python3 "$SCRIPT_DIR/lib/baseline-compatibility.py" release "$SOURCE_ROOT/database" \
  --reports "$SOURCE_ROOT/deployment/reports" \
  || fail "Rutas de actualización sin evidencia vigente. No se genera el paquete."
[[ "$CHECK_COMPATIBILITY" == "false" ]] || exit 0

[[ $EUID -ne 0 ]] || fail "No empaquetes como root."
for tool in node npm python3 rsync tar gzip sha256sum; do
  command -v "$tool" >/dev/null || fail "Falta $tool."
done
SIGNING_ENABLED=false
if [[ -n "${APP_RELEASE_SIGNING_KEY:-}" || -n "${APP_RELEASE_PUBLIC_KEY:-}" ]]; then
  [[ -n "${APP_RELEASE_SIGNING_KEY:-}" && -r "$APP_RELEASE_SIGNING_KEY" ]] \
    || fail "Para firmar, define APP_RELEASE_SIGNING_KEY con la clave privada legible."
  [[ -n "${APP_RELEASE_PUBLIC_KEY:-}" && -r "$APP_RELEASE_PUBLIC_KEY" ]] \
    || fail "Para firmar, define APP_RELEASE_PUBLIC_KEY con la clave pública correspondiente."
  command -v openssl >/dev/null || fail "Falta openssl para firmar el paquete."
  SIGNING_ENABLED=true
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
REQUIRED_NODE="$(python3 -c 'import json,re,sys;e=json.load(open(sys.argv[1])).get("engines",{}).get("node","");m=re.search(r">=\s*(\d+)",e);print(m.group(1) if m else "")' "$SOURCE_ROOT/backend/package.json")"
[[ -z "$REQUIRED_NODE" || "$NODE_MAJOR" -ge "$REQUIRED_NODE" ]] \
  || fail "Node.js $NODE_MAJOR; el backend exige >= $REQUIRED_NODE."
for component in backend frontend database deployment; do
  [[ -d "$SOURCE_ROOT/$component" ]] || fail "Falta $SOURCE_ROOT/$component."
done
VERSION="$(app_require_consistent_version "$SOURCE_ROOT")" || fail "Versiones incoherentes; usa set-version.sh."

GIT_COMMIT=""; GIT_DIRTY=""
if command -v git >/dev/null 2>&1 && git -C "$SOURCE_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  GIT_COMMIT="$(git -C "$SOURCE_ROOT" rev-parse HEAD 2>/dev/null || true)"
  if [[ -n "$(git -C "$SOURCE_ROOT" status --porcelain -- backend frontend database deployment 2>/dev/null)" ]]; then
    GIT_DIRTY=true
    fail "El árbol tiene cambios sin commit; limpia/revisa el árbol y vuelve a empaquetar."
  else
    GIT_DIRTY=false
  fi
else
  fail "Empaqueta desde un checkout Git para demostrar que el árbol está limpio."
fi
SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$SOURCE_ROOT" log -1 --format=%ct HEAD)}"
[[ "$SOURCE_DATE_EPOCH" =~ ^[0-9]+$ ]] || fail "SOURCE_DATE_EPOCH debe ser un timestamp Unix entero."
export SOURCE_DATE_EPOCH
NAME="$APP_SLUG-$VERSION"
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd -- "$OUTPUT_DIR" && pwd)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/$APP_SLUG-package.XXXXXX")"
PACKAGE="$WORK_DIR/$NAME"
mkdir -p "$PACKAGE" "$WORK_DIR/artifacts"

echo "== $NAME: pruebas y build (una sola vez, en este equipo)"
for component in database deployment backend frontend; do
  echo "-- $component"
  log="$WORK_DIR/build-$component.log"
  if ! "$SCRIPT_DIR/build-artifact.sh" "$component" --output "$WORK_DIR/artifacts" >"$log" 2>&1; then
    failure_log="$(mktemp "$OUTPUT_DIR/build-$component.XXXXXX")"
    cp "$log" "$failure_log"
    if [[ "$component" == frontend ]]; then
      LC_ALL=C tr '\r' '\n' < "$log" | LC_ALL=C sed $'s/\033\\[[0-9;]*[[:alpha:]]//g' \
        | grep -E -A 8 '^[^[:space:]].* FAILED[[:space:]]*$' >&2 || true
    fi
    tail -60 "$log" >&2
    fail "Falló $component (pruebas o build). Log completo: $failure_log"
  fi
  artifact="$(tail -1 "$log")"
  app_artifact_verify "$artifact" "$component" >/dev/null || fail "Artifact de $component inválido."
  app_artifact_metadata "$artifact" > "$WORK_DIR/$component.json"
  app_artifact_extract "$artifact" "$component" "$PACKAGE/$component"
  if [[ "$component" == database ]]; then
    python3 "$SCRIPT_DIR/lib/baseline-compatibility.py" release "$PACKAGE/database" \
      || fail "El artefacto de base no contiene la evidencia de las rutas."
  fi
done

echo "== Dependencias de producción del backend"
app_release_install_backend_dependencies "$PACKAGE/backend" >/dev/null || fail "npm ci --omit=dev falló."
# Ningún paquete de producción puede necesitar compilar ni ejecutar scripts:
# el servidor recibe node_modules tal cual, sin npm. Si eso cambia, se detiene
# aquí y no en producción.
python3 - "$PACKAGE/backend/package-lock.json" <<'PY' || fail "Dependencias de producción no portables."
import json, sys
lock = json.load(open(sys.argv[1], encoding="utf-8"))
problems = [name for name, data in lock.get("packages", {}).items()
            if name and not data.get("dev") and (data.get("hasInstallScript") or data.get("os") or data.get("cpu"))]
if problems:
    print("Paquetes de producción con scripts de instalación o binarios por plataforma:", file=sys.stderr)
    for name in problems:
        print(f"  {name}", file=sys.stderr)
    sys.exit(1)
PY
# Los ejecutables de npm (.bin) son enlaces y el servidor no los usa.
rm -rf -- "$PACKAGE/backend/node_modules/.bin"
[[ -z "$(find "$PACKAGE" -type l -print -quit)" ]] || fail "El paquete no puede llevar enlaces simbólicos."

echo "== Guía y lanzadores"
app_package_write_launchers "$PACKAGE" "$APP_SLUG"
SCHEMA_VERSION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["schemaVersion"])' "$WORK_DIR/database.json")"
cat > "$PACKAGE/INSTALAR.md" <<EOF
# $APP_DISPLAY_NAME $VERSION (esquema $SCHEMA_VERSION)

Todo viene compilado y probado. El servidor (Debian 12 o 13) no compila nada.

## Primera instalación

    sha256sum --check $NAME.tar.gz.sha256
    tar -xzf $NAME.tar.gz
    cd $NAME
    sudo ./install.sh

El instalador valida automáticamente los archivos del paquete. Conserva el
\`.sha256\` junto al archivo comprimido y compruébalo antes de extraerlo.

Pregunta lo que necesita (dominio, correo, base de datos local o remota…),
instala PostgreSQL, Nginx, Node.js y ClamAV, crea la base y deja el sistema
en servicio con HTTPS.

## Actualizar a esta versión

    sudo ./update.sh

Respaldo de la base, migraciones pendientes, cambio de versión y reinicio,
con comprobación de salud. Si la versión nueva no arranca y no hubo
migraciones, vuelve sola a la anterior.

## Volver a la versión anterior

    sudo ./rollback.sh

No ejecutes manualmente la copia, migración ni activación por separado: esa
secuencia evita el cerrojo y las comprobaciones de update.sh.
EOF

# Permisos normalizados: el contenido no depende de la máquina que empaqueta.
find "$PACKAGE" -type d -exec chmod 0755 {} +
find "$PACKAGE" -type f -exec chmod 0644 {} +
find "$PACKAGE/deployment" -type f -name '*.sh' -exec chmod 0755 {} +
chmod 0755 "$PACKAGE"/install.sh "$PACKAGE"/update.sh "$PACKAGE"/rollback.sh

echo "== Huella del contenido"
read_field() { python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$WORK_DIR/$1.json" "$2"; }
RELEASE_ID="$(app_package_seal "$PACKAGE" "$VERSION" "$SCHEMA_VERSION" "$(read_field database baselineVersion)" \
  "$(read_field backend minimumSchemaVersion)" "$(read_field backend maximumSchemaVersion)" "$NODE_MAJOR" \
  "$GIT_COMMIT" "$GIT_DIRTY" "$SIGNING_ENABLED")"
CONTENT_SHA="$(app_package_field "$PACKAGE" contentSha256)"
chmod 0644 "$PACKAGE/RELEASE.json" "$PACKAGE/SHA256SUMS"
if [[ "$SIGNING_ENABLED" == "true" ]]; then
  openssl dgst -sha256 -sign "$APP_RELEASE_SIGNING_KEY" \
    -out "$PACKAGE/RELEASE.sig" "$PACKAGE/RELEASE.json" \
    || fail "No se pudo firmar RELEASE.json."
  chmod 0644 "$PACKAGE/RELEASE.sig"
  app_package_verify "$PACKAGE" "$APP_RELEASE_PUBLIC_KEY" >/dev/null \
    || fail "El paquete generado no supera su verificación de contenido y firma."
else
  app_package_verify "$PACKAGE" >/dev/null \
    || fail "El paquete generado no supera su verificación de contenido."
fi

ARCHIVE="$OUTPUT_DIR/$NAME.tar.gz"
if [[ -f "$ARCHIVE" && "$FORCE" != "true" ]]; then
  existing="$(tar -xzOf "$ARCHIVE" "$NAME/RELEASE.json" 2>/dev/null \
    | python3 -c 'import json,sys;print(json.load(sys.stdin).get("contentSha256",""))' 2>/dev/null || true)"
  [[ "$existing" == "$CONTENT_SHA" ]] \
    || fail "Ya existe $ARCHIVE con otro contenido. Sube la versión (set-version.sh) o usa --force."
fi
# tar reproducible: orden fijo, propietario root, fecha fija (la del commit o 2000-01-01).
EPOCH="$SOURCE_DATE_EPOCH"
python3 - "$WORK_DIR" "$NAME" "$ARCHIVE.partial" "$EPOCH" <<'PY'
import gzip, os, sys, tarfile
root, name, output, epoch = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
entries = []
for directory, subdirectories, files in os.walk(os.path.join(root, name)):
    subdirectories.sort()
    entries.append(directory)
    entries.extend(os.path.join(directory, file) for file in sorted(files))
def normalize(info):
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    info.mtime = epoch
    return info
with open(output, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0, compresslevel=9) as compressed:
    with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for path in entries:
            archive.add(path, arcname=os.path.relpath(path, root), recursive=False, filter=normalize)
PY
mv -f -- "$ARCHIVE.partial" "$ARCHIVE"
(cd "$OUTPUT_DIR" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")

echo
echo "Paquete listo: $ARCHIVE"
echo "  versión $VERSION · release $RELEASE_ID · esquema $SCHEMA_VERSION · commit ${GIT_COMMIT:-ninguno}${GIT_DIRTY:+ (gitDirty: $GIT_DIRTY)}"
echo "  Copia al servidor el .tar.gz y su .sha256, y sigue INSTALAR.md."
echo "$ARCHIVE"
