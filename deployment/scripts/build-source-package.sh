#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Genera el paquete fuente que se copia a un servidor para install.sh o para
# `deploy.sh` desde el árbol de fuentes.
#
#   ./deployment/scripts/build-source-package.sh [--tag vX.Y.Z] [--allow-untagged] [--output DIR]
#
# Deja en DIR (por defecto <raíz>/artifacts) `<slug>-<versión>.tar.gz` y su
# `.sha256` (nombre relativo: se comprueba con `sha256sum --check` desde el
# directorio donde estén los dos).
#
# Qué se empaqueta: el commit actual (HEAD) o, con --tag, el commit de ese tag
# aunque el árbol de trabajo esté en otro sitio. Ese commit tiene que llevar el
# tag `v<versión>` de su backend/package.json: una versión publicada es un tag,
# y el tag es lo que permite reconstruir el paquete idéntico más adelante.
# --allow-untagged lo omite, solo para paquetes de prueba.
#
# Qué lleva:
#   - backend/, frontend/, database/ y deployment/ tal como están en ese
#     commit (git archive): solo archivos versionados, nunca .env, claves,
#     node_modules, dist ni volcados;
#   - el baseline que nombra database/algocredito_baseline.json, con su
#     SHA-256 comprobado. No está en Git (.gitignore excluye *.backup) y sin
#     él una instalación nueva no puede crear la base;
#   - deployment/SOURCE_PACKAGE.json: versión, tag, commit y baseline. Los
#     artifacts que se compilan en el servidor desde este árbol, que no es un
#     repositorio, toman de ahí su gitCommit en vez de dejarlo en null.
#
# Sin --tag se niega a empaquetar con cambios sin commit en esas cuatro
# carpetas: el paquete sale del commit, y un árbol sucio produciría un paquete
# que no es lo que se probó. El empaquetado es determinista: mismo commit y mismo baseline,
# mismo SHA-256.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/version.sh
source "$SCRIPT_DIR/lib/version.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"

SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
OUTPUT_DIR=""
WORK_DIR=""
REQUESTED_TAG=""
ALLOW_UNTAGGED=false
COMPONENTS=(backend database deployment frontend)

usage() {
  sed -n '8p' "$0" | sed 's/^# \{0,1\}//'
}
fail() { echo "ERROR: $*" >&2; exit 1; }
cleanup() {
  local status=$?
  [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]] && rm -rf -- "$WORK_DIR"
  exit "$status"
}
trap cleanup EXIT INT TERM

while (($#)); do
  case "$1" in
    --source) [[ $# -ge 2 ]] || fail "Falta valor para --source."; SOURCE_ROOT="$(cd -- "$2" && pwd)"; shift 2 ;;
    --output) [[ $# -ge 2 ]] || fail "Falta valor para --output."; OUTPUT_DIR="$2"; shift 2 ;;
    --tag) [[ $# -ge 2 ]] || fail "Falta valor para --tag."; REQUESTED_TAG="$2"; shift 2 ;;
    --allow-untagged) ALLOW_UNTAGGED=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "Opción desconocida: $1" ;;
  esac
done
OUTPUT_DIR="${OUTPUT_DIR:-$SOURCE_ROOT/artifacts}"
[[ -z "$REQUESTED_TAG" || "$ALLOW_UNTAGGED" == false ]] || fail "--tag y --allow-untagged no van juntos."

for tool in git python3 gzip sha256sum tar; do
  command -v "$tool" >/dev/null 2>&1 || fail "Falta $tool."
done
git -C "$SOURCE_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
  || fail "$SOURCE_ROOT no es un repositorio Git: el paquete sale de un commit."
for component in "${COMPONENTS[@]}"; do
  [[ -d "$SOURCE_ROOT/$component" ]] || fail "No existe $SOURCE_ROOT/$component."
done

if [[ -n "$REQUESTED_TAG" ]]; then
  [[ "$REQUESTED_TAG" =~ ^v[0-9A-Za-z.+-]+$ ]] || fail "Tag inválido: $REQUESTED_TAG (formato vX.Y.Z)."
  git -C "$SOURCE_ROOT" rev-parse -q --verify "refs/tags/$REQUESTED_TAG" >/dev/null \
    || fail "No existe el tag $REQUESTED_TAG. Trae los tags con: git fetch --tags"
  REF="refs/tags/$REQUESTED_TAG"
else
  REF="HEAD"
  dirty="$(git -C "$SOURCE_ROOT" status --porcelain -- "${COMPONENTS[@]}")"
  if [[ -n "$dirty" ]]; then
    echo "$dirty" | head -20 >&2
    fail "Hay cambios sin commit en ${COMPONENTS[*]}. Haz commit (o descártalos) y repite: el paquete sale del commit."
  fi
fi
COMMIT="$(git -C "$SOURCE_ROOT" rev-parse "$REF^{commit}")"
COMMIT_TIME="$(git -C "$SOURCE_ROOT" log -1 --format=%ct "$COMMIT")"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/$APP_SLUG-source-package.XXXXXX")"
git -C "$SOURCE_ROOT" archive --format=tar -o "$WORK_DIR/tree.tar" "$COMMIT" -- "${COMPONENTS[@]}"
mkdir -p "$WORK_DIR/tree"
tar -xf "$WORK_DIR/tree.tar" -C "$WORK_DIR/tree"

# Versión, tag y baseline se leen del commit que se empaqueta, no del árbol de
# trabajo: con --tag pueden ser distintos.
VERSION="$(app_require_consistent_version "$WORK_DIR/tree")" \
  || fail "Un package-lock declara una versión distinta de su package.json."
[[ "$VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || fail "Versión inválida en backend/package.json: $VERSION"
TAG="v$VERSION"
[[ -z "$REQUESTED_TAG" || "$REQUESTED_TAG" == "$TAG" ]] \
  || fail "El tag $REQUESTED_TAG apunta a un commit cuya versión es $VERSION: el tag debería ser $TAG."
tag_commit="$(git -C "$SOURCE_ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" 2>/dev/null || true)"
if [[ -z "$tag_commit" ]]; then
  [[ "$ALLOW_UNTAGGED" == true ]] \
    || fail "El commit ${COMMIT:0:12} no tiene el tag $TAG. Crea el tag (git tag -a $TAG -m \"AlgoCredito $VERSION\"), súbelo y repite; --allow-untagged solo para pruebas."
  TAG=""
  echo "AVISO: paquete sin tag (--allow-untagged): no es una versión publicada." >&2
elif [[ "$tag_commit" != "$COMMIT" ]]; then
  fail "El tag $TAG ya existe y apunta a otro commit (${tag_commit:0:12}). Sube la versión con set-version.sh; un tag publicado no se mueve."
fi
if [[ -z "$(git -C "$SOURCE_ROOT" branch -r --contains "$COMMIT" 2>/dev/null)" ]]; then
  echo "AVISO: el commit ${COMMIT:0:12} no está en ninguna rama remota conocida. Súbelo: git push origin HEAD${TAG:+ && git push origin $TAG}" >&2
fi

MANIFEST="$WORK_DIR/tree/database/algocredito_baseline.json"
[[ -f "$MANIFEST" ]] || fail "database/algocredito_baseline.json no está en el commit."
BASELINE="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$MANIFEST")"
BASELINE_SHA="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["sha256"])' "$MANIFEST")"
[[ "$BASELINE" =~ ^algocredito_baseline_v[0-9]{3,}\.backup$ ]] \
  || fail "El manifiesto nombra un baseline inválido: $BASELINE"
[[ -f "$SOURCE_ROOT/database/$BASELINE" ]] \
  || fail "Falta database/$BASELINE. No está en Git: cópialo o genéralo (build-baseline-from-history.sh) antes de empaquetar."
actual_sha="$(sha256sum "$SOURCE_ROOT/database/$BASELINE" | awk '{ print $1 }')"
[[ "$actual_sha" == "$BASELINE_SHA" ]] \
  || fail "database/$BASELINE no coincide con el SHA-256 del manifiesto."
# Una instalación nueva restaura el baseline y aplica lo que falte; upgrades
# aplican migraciones. Si el esquema cambió y el baseline no se regeneró, las
# dos rutas dejarían de llegar al mismo sitio: la versión no se empaqueta.
BASELINE_VERSION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("baselineVersion",""))' "$MANIFEST")"
SCHEMA_VERSION="$(app_release_schema_version "$WORK_DIR/tree/database" || true)"
[[ -n "$SCHEMA_VERSION" ]] || fail "El commit no trae migraciones en database/ (algocredito_upgrade_NNN_*.sql)."
[[ "$BASELINE_VERSION" =~ ^[0-9]+$ && "$BASELINE" == "algocredito_baseline_v$(printf '%03d' "$BASELINE_VERSION").backup" ]] \
  || fail "El manifiesto del baseline es incoherente: baselineVersion ${BASELINE_VERSION:-vacío} y archivo $BASELINE."
((10#$BASELINE_VERSION == SCHEMA_VERSION)) \
  || fail "El baseline es v$BASELINE_VERSION pero la última migración es la $SCHEMA_VERSION. Regenera el baseline (./deployment/scripts/build-baseline-from-history.sh), haz commit del manifiesto y vuelve a etiquetar."

mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd -- "$OUTPUT_DIR" && pwd)"
NAME="$APP_SLUG-$VERSION.tar.gz"

SOURCE_PACKAGE_JSON="$(
  VERSION_VALUE="$VERSION" COMMIT_VALUE="$COMMIT" COMMIT_TIME_VALUE="$COMMIT_TIME" TAG_VALUE="$TAG" SCHEMA_VALUE="$SCHEMA_VERSION" \
  BASELINE_VALUE="$BASELINE" BASELINE_SHA_VALUE="$BASELINE_SHA" SLUG_VALUE="$APP_SLUG" \
    python3 -c '
import datetime, json, os
env = os.environ
built = datetime.datetime.fromtimestamp(int(env["COMMIT_TIME_VALUE"]), datetime.timezone.utc)
print(json.dumps({
    "format": 1,
    "product": env["SLUG_VALUE"],
    "version": env["VERSION_VALUE"],
    "gitTag": env["TAG_VALUE"] or None,
    "gitCommit": env["COMMIT_VALUE"],
    "committedAt": built.isoformat(),
    "schemaVersion": int(env["SCHEMA_VALUE"]),
    "baseline": env["BASELINE_VALUE"],
    "baselineSha256": env["BASELINE_SHA_VALUE"],
}, indent=2))
'
)"
printf '%s\n' "$SOURCE_PACKAGE_JSON" > "$WORK_DIR/SOURCE_PACKAGE.json"

# Árbol del commit + baseline + procedencia, en orden estable, con dueño,
# permisos y fechas fijos (la del commit), y gzip sin nombre ni fecha.
python3 - "$WORK_DIR/tree.tar" "$SOURCE_ROOT/database/$BASELINE" "database/$BASELINE" \
  "$WORK_DIR/SOURCE_PACKAGE.json" "$COMMIT_TIME" "$WORK_DIR/$NAME" <<'PY'
import gzip, io, sys, tarfile

tree, baseline_path, baseline_name, provenance, mtime, output = sys.argv[1:]
mtime = int(mtime)
extra = {baseline_name: baseline_path, "deployment/SOURCE_PACKAGE.json": provenance}

def normalized(info):
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    info.mtime = mtime
    info.pax_headers = {}
    if info.isdir():
        info.mode = 0o755
    elif info.isfile():
        info.mode = 0o755 if info.mode & 0o111 else 0o644
    return info

with open(output, "wb") as raw, \
        gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=9) as compressed, \
        tarfile.open(fileobj=compressed, mode="w", format=tarfile.GNU_FORMAT) as package, \
        tarfile.open(tree) as source:
    members = [m for m in source.getmembers() if m.name not in extra]
    for member in members:
        name = member.name
        if name.startswith("/") or ".." in name.split("/"):
            raise SystemExit(f"Ruta insegura en git archive: {name}")
        if not (member.isdir() or member.isfile() or member.issym()):
            continue
        data = source.extractfile(member) if member.isfile() else None
        package.addfile(normalized(member), data)
    for name in sorted(extra):
        with open(extra[name], "rb") as stream:
            content = stream.read()
        info = tarfile.TarInfo(name)
        info.size = len(content)
        info.type = tarfile.REGTYPE
        info.mode = 0o644
        package.addfile(normalized(info), io.BytesIO(content))
PY

new_sha="$(sha256sum "$WORK_DIR/$NAME" | awk '{ print $1 }')"
if [[ -e "$OUTPUT_DIR/$NAME" ]]; then
  old_sha="$(sha256sum "$OUTPUT_DIR/$NAME" | awk '{ print $1 }')"
  [[ "$old_sha" == "$new_sha" ]] \
    || fail "$OUTPUT_DIR/$NAME ya existe con otro contenido. Una versión publicada no se reemplaza: sube la versión, o bórralo si nunca salió de tu máquina."
fi
mv -f -- "$WORK_DIR/$NAME" "$OUTPUT_DIR/$NAME"
( cd "$OUTPUT_DIR" && printf '%s  %s\n' "$new_sha" "$NAME" > "$NAME.sha256" )

echo "Paquete fuente: $OUTPUT_DIR/$NAME"
echo "  versión $VERSION · tag ${TAG:-ninguno} · commit $COMMIT"
echo "  esquema $SCHEMA_VERSION · baseline $BASELINE"
echo "  SHA-256 $new_sha"
echo "Cópialo al servidor junto a su .sha256, por ejemplo:"
echo "  scp $OUTPUT_DIR/$NAME $OUTPUT_DIR/$NAME.sha256 usuario@servidor:/tmp/"
echo "$OUTPUT_DIR/$NAME"
