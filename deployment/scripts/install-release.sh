#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Copia un paquete de AlgoCrédito ya compilado a /opt/<slug>/releases/<id>.
#
#   install-release.sh RUTA_DEL_PAQUETE [--origin install|update]
#
# RUTA_DEL_PAQUETE es la carpeta extraída del .tar.gz (la que tiene
# RELEASE.json). No compila, no ejecuta npm y no toca lo que está en servicio:
#   1. comprueba RELEASE.json y cada archivo contra SHA256SUMS;
#   2. copia backend/, frontend/ y database/ a releases/<id>.partial;
#   3. escribe .release.json, ajusta propietarios y permisos;
#   4. marca .ready y lo renombra a releases/<id> (atómico).
# Imprime la ruta del release en la última línea. Si ya existe completo, no
# hace nada. Lo usan install.sh (por Ansible) y update.sh: un solo camino.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/package.sh
source "$SCRIPT_DIR/lib/package.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"

PACKAGE_DIR=""
ORIGIN="install"
while (($#)); do
  case "$1" in
    --origin) [[ $# -ge 2 ]] || { echo "Falta valor para --origin." >&2; exit 64; }; ORIGIN="$2"; shift 2 ;;
    -h|--help) sed -n '4,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) [[ -z "$PACKAGE_DIR" ]] || { echo "Solo se admite una ruta de paquete." >&2; exit 64; }; PACKAGE_DIR="$1"; shift ;;
  esac
done
[[ "$ORIGIN" =~ ^(install|update)$ ]] || { echo "--origin debe ser install o update." >&2; exit 64; }
[[ -n "$PACKAGE_DIR" && -d "$PACKAGE_DIR" ]] || { echo "Uso: install-release.sh RUTA_DEL_PAQUETE" >&2; exit 64; }
[[ $EUID -eq 0 || "${APP_DEPLOY_SELFTEST:-}" == "1" ]] || { echo "install-release.sh debe ejecutarse como root." >&2; exit 77; }
PACKAGE_DIR="$(cd -- "$PACKAGE_DIR" && pwd)"

app_package_verify "$PACKAGE_DIR" || exit 65
RELEASE_ID="$(app_package_field "$PACKAGE_DIR" releaseId)"
RELEASES="$(app_layout_releases_dir)"
TARGET="$RELEASES/$RELEASE_ID"

if app_layout_release_complete "$TARGET"; then
  app_package_verify_installed_release "$TARGET"
  echo "Release $RELEASE_ID ya instalado."
  echo "$TARGET"
  exit 0
fi

app_layout_ensure_dirs
PARTIAL="$TARGET.partial"
rm -rf -- "$PARTIAL"
install -d -o root -g "$APP_GROUP" -m 0755 "$PARTIAL"
for part in backend frontend database; do
  cp -a "$PACKAGE_DIR/$part" "$PARTIAL/$part"
done
for manifest in RELEASE.json SHA256SUMS; do
  install -m 0644 "$PACKAGE_DIR/$manifest" "$PARTIAL/$manifest"
done
if [[ -f "$PACKAGE_DIR/RELEASE.sig" ]]; then
  install -m 0644 "$PACKAGE_DIR/RELEASE.sig" "$PARTIAL/RELEASE.sig"
fi
[[ ! -f "$PACKAGE_DIR/backend/.permissions.json" ]] \
  || cp -p "$PACKAGE_DIR/backend/.permissions.json" "$PARTIAL/.permissions.json"

# Lo que el paquete promete, comprobado otra vez sobre la copia: el API no
# arrancaría sin estas piezas, y es mejor descubrirlo antes de activar nada.
[[ -f "$PARTIAL/backend/dist/server.js" ]] || { echo "El paquete no trae backend/dist/server.js." >&2; exit 66; }
missing="$(app_release_missing_backend_dependencies "$PARTIAL/backend")"
[[ -z "$missing" ]] || { echo "Al backend del paquete le faltan dependencias: $missing" >&2; exit 66; }
[[ -f "$PARTIAL/frontend/index.html" ]] || { echo "El paquete no trae frontend/index.html." >&2; exit 66; }

DEPLOYED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
python3 - "$PACKAGE_DIR/RELEASE.json" "$PARTIAL/.release.json" "$ORIGIN" "$DEPLOYED_AT" <<'PY'
import json, sys
source, output, origin, deployed_at = sys.argv[1:5]
with open(source, encoding="utf-8") as stream:
    release = json.load(stream)
keys = ("version", "releaseId", "schemaVersion", "baselineVersion", "minimumSchemaVersion",
        "maximumSchemaVersion", "nodeMajor", "gitCommit", "gitDirty", "builtAt", "contentSha256")
payload = {key: release.get(key) for key in keys}
payload["packageVersion"] = release.get("version")
payload["deployedAt"] = deployed_at
payload["origin"] = origin
with open(output, "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY

if [[ "${APP_DEPLOY_SELFTEST:-}" != "1" ]]; then
  "$SCRIPT_DIR/finalize-release.sh" "$PARTIAL"
  chown "root:$APP_GROUP" "$PARTIAL/.release.json"
fi
chmod 0640 "$PARTIAL/.release.json"
app_package_verify_installed_release "$PARTIAL"
touch "$PARTIAL/.ready"
rm -rf -- "$TARGET"
mv -- "$PARTIAL" "$TARGET"
echo "Release $RELEASE_ID instalado en $TARGET."
echo "$TARGET"
