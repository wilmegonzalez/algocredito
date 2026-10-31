#!/usr/bin/env bash
set -Eeuo pipefail
# ---------------------------------------------------------------------------
# Paquete independiente de AlgoCrédito Admin, en TU equipo (nunca en el servidor).
#
#   deployment/admin/scripts/package-admin.sh [--output DIR] [--skip-tests] [--allow-dirty]
#
# Compila en una copia limpia (sin node_modules, dist, .env ni claves):
#   backend/         dist/ (incluye dist/admin), package*.json y node_modules de
#                    producción (npm ci --omit=dev --ignore-scripts, sin .bin)
#   frontend-admin/  estáticos de frontend/admin (ng build --configuration production)
#   database-admin/  schema Admin3 (manifest.json + SQL con su SHA-256 comprobado)
#   deployment/      solo lo que usa admin-deploy.sh (scripts, plantillas, privilegios)
# y deja en DIR (por omisión <raíz>/artifacts):
#   <slug>-admin-<versión>.tar.gz   y su .sha256
#
# ADMIN-RELEASE.json declara versión de producto (sin cambiarla), releaseId por
# contenido, schema Admin, schema principal exigido por el puente, Node.js y
# procedencia Git. tar reproducible (orden, dueño y fecha fijos).
#
#   --skip-tests   no ejecuta las pruebas unitarias del backend (solo ensayos).
#   --allow-dirty  permite un árbol con cambios sin commit. El paquete queda
#                  marcado gitDirty=true y admin-deploy.sh lo RECHAZA salvo en
#                  ensayos desechables (ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=1).
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/../../.." && pwd)"
# shellcheck source=../../scripts/lib/identity.sh
source "$SOURCE_ROOT/deployment/scripts/lib/identity.sh"
# shellcheck source=../../scripts/lib/version.sh
source "$SOURCE_ROOT/deployment/scripts/lib/version.sh"
# shellcheck source=../../scripts/lib/release.sh
source "$SOURCE_ROOT/deployment/scripts/lib/release.sh"

OUTPUT_DIR="$SOURCE_ROOT/artifacts"
RUN_TESTS=true
ALLOW_DIRTY=false
WORK_DIR=""
while (($#)); do
  case "$1" in
    --output) [[ $# -ge 2 ]] || { echo "Falta valor para --output." >&2; exit 64; }; OUTPUT_DIR="$2"; shift 2 ;;
    --skip-tests) RUN_TESTS=false; shift ;;
    --allow-dirty) ALLOW_DIRTY=true; shift ;;
    -h|--help) sed -n '3,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; exit 64 ;;
  esac
done
fail() { echo "ERROR: $*" >&2; exit 1; }
cleanup() { local status=$?; [[ -n "$WORK_DIR" && -d "$WORK_DIR" && -z "${KEEP_WORK:-}" ]] && rm -rf -- "$WORK_DIR"; exit "$status"; }
trap cleanup EXIT INT TERM

[[ $EUID -ne 0 ]] || fail "No empaquetes como root."
for tool in node npm python3 rsync git; do command -v "$tool" >/dev/null || fail "Falta $tool."; done
command -v sha256sum >/dev/null || command -v shasum >/dev/null || fail "Falta sha256sum/shasum."
sha256_of() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

VERSION="$(app_require_consistent_version "$SOURCE_ROOT")" || fail "Versiones incoherentes; el paquete Admin no cambia la versión del producto."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
GIT_COMMIT="$(git -C "$SOURCE_ROOT" rev-parse HEAD)"
GIT_DIRTY=false
if [[ -n "$(git -C "$SOURCE_ROOT" status --porcelain -- backend frontend database deployment)" ]]; then
  GIT_DIRTY=true
  [[ "$ALLOW_DIRTY" == true ]] || fail "Árbol con cambios sin commit. Un paquete productivo sale de un commit limpio (o usa --allow-dirty solo para ensayos)."
  echo "AVISO: árbol con cambios sin commit; el paquete queda marcado gitDirty=true (solo ensayos)." >&2
fi
SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$SOURCE_ROOT" log -1 --format=%ct HEAD)}"
export SOURCE_DATE_EPOCH

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/$APP_SLUG-admin-package.XXXXXX")"
SRC="$WORK_DIR/src"
STAGE="$WORK_DIR/stage"
mkdir -p "$SRC" "$STAGE/backend" "$STAGE/frontend-admin" "$STAGE/database-admin" \
  "$STAGE/deployment/admin" "$STAGE/deployment/scripts/lib"

echo "== Copia limpia de fuentes (sin node_modules, dist, .env, claves ni volcados)"
rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" "$SOURCE_ROOT/backend/" "$SRC/backend/"
rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" --exclude 'e2e/' --exclude 'test-results/' --exclude 'playwright-report/' \
  "$SOURCE_ROOT/frontend/" "$SRC/frontend/"
# Las pruebas del backend leen ../database y ../deployment (contratos SQL y de despliegue).
rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" "$SOURCE_ROOT/database/" "$SRC/database/"
rsync -a --delete "${APP_SOURCE_RSYNC_EXCLUDES[@]}" --exclude '__pycache__/' "$SOURCE_ROOT/deployment/" "$SRC/deployment/"

echo "== Backend: dependencias de compilación, pruebas y build"
( cd "$SRC/backend" && npm ci --no-audit --no-fund --loglevel=error >/dev/null )
if [[ "$RUN_TESTS" == true ]]; then
  ( cd "$SRC/backend" && npm run test:build >"$WORK_DIR/backend-tests.log" 2>&1 ) \
    || { tail -60 "$WORK_DIR/backend-tests.log" >&2; fail "Pruebas del backend fallidas."; }
  grep -E '^ℹ (tests|pass|fail|skipped) ' "$WORK_DIR/backend-tests.log" || true
fi
( cd "$SRC/backend" && npm run build >/dev/null )
[[ -f "$SRC/backend/dist/admin/server.js" && -f "$SRC/backend/dist/admin/cli.js" ]] || fail "El build no produjo dist/admin."
cp -R "$SRC/backend/dist" "$STAGE/backend/dist"
cp "$SRC/backend/package.json" "$SRC/backend/package-lock.json" "$STAGE/backend/"
app_release_install_backend_dependencies "$STAGE/backend" >/dev/null || fail "npm ci --omit=dev falló."
python3 - "$STAGE/backend/package-lock.json" <<'PY' || fail "Dependencias de producción no portables."
import json, sys
lock = json.load(open(sys.argv[1], encoding="utf-8"))
bad = [n for n, d in lock.get("packages", {}).items()
       if n and not d.get("dev") and (d.get("hasInstallScript") or d.get("os") or d.get("cpu"))]
if bad:
    print("Paquetes de producción con scripts o binarios por plataforma:", *bad, sep="\n  ", file=sys.stderr)
    sys.exit(1)
PY
rm -rf -- "$STAGE/backend/node_modules/.bin"
# Ninguna dependencia marcada "dev" en el lock puede quedar en el runtime
# (@types/* transitivos de paquetes de producción sí son legítimos).
python3 - "$STAGE/backend" <<'PY2' || fail "Dependencias de desarrollo en el runtime."
import json, os, sys
root = sys.argv[1]
lock = json.load(open(os.path.join(root, "package-lock.json"), encoding="utf-8"))
dev = [name for name, data in lock.get("packages", {}).items()
       if name.startswith("node_modules/") and data.get("dev") and os.path.exists(os.path.join(root, name))]
for tool in ("typescript", "tsx"):
    if os.path.exists(os.path.join(root, "node_modules", tool)):
        dev.append(tool)
if dev:
    print("Dependencias de desarrollo instaladas:", *dev[:20], sep="\n  ", file=sys.stderr)
    sys.exit(1)
print(f"Runtime sin dependencias de desarrollo ({sum(1 for n, d in lock['packages'].items() if n and d.get('dev'))} excluidas).")
PY2

echo "== Frontend Admin: dependencias y build de producción"
( cd "$SRC/frontend" && npm ci --no-audit --no-fund --loglevel=error >/dev/null )
( cd "$SRC/frontend/admin" && ../node_modules/.bin/ng build --configuration production >"$WORK_DIR/admin-ng.log" 2>&1 ) \
  || { tail -40 "$WORK_DIR/admin-ng.log" >&2; fail "Build del frontend Admin fallido."; }
ADMIN_DIST="$SRC/frontend/admin/dist/algocredito-admin"
[[ -f "$ADMIN_DIST/index.html" ]] || fail "El build del frontend Admin no produjo index.html."
cp -R "$ADMIN_DIST/." "$STAGE/frontend-admin/"
# Los mapas de fuentes y 3rdpartylicenses se conservan solo si existen; no hay .env en un build de Angular.

echo "== Schema Admin3 (checksums del manifiesto)"
python3 - "$SOURCE_ROOT/database/admin" "$STAGE/database-admin" <<'PY' || fail "Schema Admin con checksums inválidos."
import hashlib, json, os, shutil, sys
source, target = sys.argv[1], sys.argv[2]
manifest = json.load(open(os.path.join(source, "manifest.json"), encoding="utf-8"))
if manifest.get("schemaVersion") != 3 or manifest.get("ledger") != "admin_schema_migrations":
    raise SystemExit("manifest.json Admin inválido")
for name, expected in manifest["files"].items():
    actual = hashlib.sha256(open(os.path.join(source, name), "rb").read()).hexdigest()
    if actual != expected:
        raise SystemExit(f"{name}: checksum {actual} != {expected}")
    shutil.copy2(os.path.join(source, name), os.path.join(target, name))
shutil.copy2(os.path.join(source, "manifest.json"), os.path.join(target, "manifest.json"))
PY

echo "== Herramientas de despliegue Admin"
rsync -a --exclude 'legacy/' --exclude '__pycache__/' --exclude '*.pyc' \
  "$SOURCE_ROOT/deployment/admin/" "$STAGE/deployment/admin/"
for lib in identity.sh locale.sh admin-privileges.sql admin-integration-privileges.sql; do
  cp "$SOURCE_ROOT/deployment/scripts/lib/$lib" "$STAGE/deployment/scripts/lib/$lib"
done
cp "$SOURCE_ROOT/deployment/scripts/configure-institution-evidence.sh" "$STAGE/deployment/scripts/"
mkdir -p "$STAGE/deployment/scripts/platform"
cp "$SOURCE_ROOT/deployment/scripts/platform/validate-nginx-site.sh" \
  "$STAGE/deployment/scripts/platform/validate-nginx-site.sh"
cat > "$STAGE/admin-deploy.sh" <<'EOF'
#!/usr/bin/env bash
exec "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/deployment/admin/scripts/admin-deploy.sh" "$@"
EOF

echo "== Sin secretos ni entornos dentro del paquete"
python3 - "$STAGE" <<'PY' || fail "El paquete contiene secretos o entornos."
import os, re, sys
root = sys.argv[1]
bad_names = re.compile(r"(^\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|\.backup$|\.dump$|^id_(rsa|ed25519))")
secret = re.compile(rb"(ADMIN_MFA_ENCRYPTION_KEY|JWT_SECRET|PLATFORM_SMTP_PASSWORD)=[A-Za-z0-9_+/-]{16,}"
                    rb"|postgres(?:ql)?://[^:@/\s'\"]+:(?!(?:CAMBIAR|disabled|build)@)[^@\s'\"]{6,}@"
                    rb"|-----BEGIN [A-Z ]*PRIVATE KEY-----")
problems = []
for directory, _, files in os.walk(root):
    rel_dir = os.path.relpath(directory, root)
    for name in files:
        path = os.path.join(directory, name)
        rel = os.path.normpath(os.path.join(rel_dir, name))
        if os.path.islink(path):
            problems.append(f"enlace simbólico: {rel}")
        if bad_names.search(name) and not name.endswith(".example"):
            problems.append(f"archivo prohibido: {rel}")
        if rel.startswith("backend/node_modules/"):
            continue  # dependencias públicas de npm; su contenido no es del producto
        with open(path, "rb") as stream:
            data = stream.read()
        if secret.search(data):
            problems.append(f"posible secreto: {rel}")
if problems:
    print("\n".join(problems), file=sys.stderr)
    sys.exit(1)
PY

# Permisos normalizados: el contenido no depende de la máquina que empaqueta.
find "$STAGE" -type d -exec chmod 0755 {} +
find "$STAGE" -type f -exec chmod 0644 {} +
find "$STAGE/deployment" -type f \( -name '*.sh' -o -name '*.py' -o -name '*.mjs' \) -exec chmod 0755 {} +
chmod 0755 "$STAGE/admin-deploy.sh"

echo "== Huella y manifiesto"
RELEASE_ID="$(python3 - "$STAGE" "$VERSION" "$NODE_MAJOR" "$GIT_COMMIT" "$GIT_DIRTY" "$SOURCE_DATE_EPOCH" <<'PY'
import datetime, hashlib, json, os, sys
stage, version, node_major, commit, dirty, epoch = sys.argv[1:7]
paths = []
for directory, _, files in os.walk(stage):
    for name in files:
        rel = os.path.relpath(os.path.join(directory, name), stage)
        if rel not in ("ADMIN-RELEASE.json", "SHA256SUMS"):
            paths.append(rel)
lines = []
for rel in sorted(paths, key=lambda value: value.encode("utf-8")):
    digest = hashlib.sha256()
    with open(os.path.join(stage, rel), "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    lines.append(f"{digest.hexdigest()}  {rel}\n")
content = "".join(lines).encode("utf-8")
open(os.path.join(stage, "SHA256SUMS"), "wb").write(content)
sha = hashlib.sha256(content).hexdigest()
manifest = json.load(open(os.path.join(stage, "database-admin", "manifest.json"), encoding="utf-8"))
backend = json.load(open(os.path.join(stage, "backend", "package.json"), encoding="utf-8"))
release = {
    "format": 1,
    "kind": "algocredito-admin",
    "productVersion": version,
    "releaseId": f"{version}-admin-{sha[:12]}",
    "contentSha256": sha,
    "packageFiles": len(paths),
    "adminSchemaVersion": manifest["schemaVersion"],
    "adminMigrationChecksums": manifest["files"],
    "requiredPrincipalSchema": {"minimum": 180, "maximum": 180},
    "nodeMajor": int(node_major),
    "nodeEngine": backend.get("engines", {}).get("node"),
    "postgresqlMajor": 17,
    "entrypoints": {"api": "backend/dist/admin/server.js", "cli": "backend/dist/admin/cli.js",
                    "static": "frontend-admin/index.html"},
    "containsSecrets": False,
    "gitCommit": commit,
    "gitDirty": dirty == "true",
    "builtAt": datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc).replace(microsecond=0).isoformat(),
}
json.dump(release, open(os.path.join(stage, "ADMIN-RELEASE.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)
open(os.path.join(stage, "ADMIN-RELEASE.json"), "a").write("\n")
print(release["releaseId"])
PY
)"
chmod 0644 "$STAGE/ADMIN-RELEASE.json" "$STAGE/SHA256SUMS"
NAME="$APP_SLUG-admin-$VERSION"
mv "$STAGE" "$WORK_DIR/$NAME"
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd -- "$OUTPUT_DIR" && pwd)"
ARCHIVE="$OUTPUT_DIR/$NAME.tar.gz"
python3 - "$WORK_DIR" "$NAME" "$ARCHIVE.partial" "$SOURCE_DATE_EPOCH" <<'PY'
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
printf '%s  %s\n' "$(sha256_of "$ARCHIVE")" "$NAME.tar.gz" > "$ARCHIVE.sha256"
echo
echo "Paquete Admin listo: $ARCHIVE"
echo "  producto $VERSION · release $RELEASE_ID · Admin schema3 · principal180 · gitDirty=$GIT_DIRTY"
echo "$ARCHIVE"
