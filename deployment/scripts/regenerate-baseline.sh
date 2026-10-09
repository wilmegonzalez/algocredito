#!/usr/bin/env bash
# Regenera un baseline desde la historia canónica y lo acepta solo si es
# equivalente al publicado (DEPLOY-02).
#
# El `.backup` no se versiona (`.gitignore`), y su SHA-256 completo no se
# puede reproducir: cada generación ejecuta las migraciones en otro momento y
# `pg_dump` sella su propia hora. Lo reproducible es la huella semántica:
# - `schemaSha256`: esquema, RLS, políticas, funciones y restricciones
#   (`app_baseline_schema_checksum`);
# - `dataSha256`: datos iniciales sin marcas de tiempo ni UUID aleatorios
#   (`lib/baseline-data-fingerprint.sql`).
# Los privilegios y el dueño no viajan en el baseline (se restaura con
# --no-owner --no-privileges) y los pone `runtime-privileges.sql` sobre el
# mismo esquema, así que un esquema idéntico implica los mismos privilegios.
#
# La huella esperada sale del manifiesto para la versión vigente y del
# registro versionado `algocredito_baseline_fingerprints.json` para las
# históricas. Si no coincide, falla y no entrega nada.
#
# Uso:
#   ./deployment/scripts/regenerate-baseline.sh [--version NNN] --output-dir DIR
#   ./deployment/scripts/regenerate-baseline.sh [--version NNN] --install
#
# --output-dir deja en DIR el artefacto, su `.sha256` y un manifiesto con el
#   SHA-256 del artefacto regenerado (lo usa el empaquetado).
# --install lo deja en database/ junto a un sello `<artefacto>.regenerated.sha256`
#   (ignorado por Git), solo si ese baseline no existe ya: nunca sobrescribe.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE_DIR="$ROOT/database"
log() { printf '[baseline-regenerate] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

VERSION=""
OUTPUT_DIR=""
INSTALL=false
while (($#)); do
  case "$1" in
    --version) VERSION="${2:-}"; shift 2 ;;
    --output-dir) OUTPUT_DIR="${2:-}"; shift 2 ;;
    --install) INSTALL=true; shift ;;
    *) fail "Opción desconocida: $1" ;;
  esac
done
[[ -n "$OUTPUT_DIR" || "$INSTALL" == true ]] || fail "Indica --output-dir DIR o --install."
[[ -z "$OUTPUT_DIR" || "$INSTALL" == false ]] || fail "--output-dir y --install son excluyentes."

MANIFEST="$DATABASE_DIR/algocredito_baseline.json"
REGISTRY="$DATABASE_DIR/algocredito_baseline_fingerprints.json"
[[ -f "$MANIFEST" ]] || fail "Falta $MANIFEST."
CURRENT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["baselineVersion"])' "$MANIFEST")"
VERSION="${VERSION:-$CURRENT}"
[[ "$VERSION" =~ ^[0-9]+$ ]] || fail "Versión inválida: $VERSION."
VERSION=$((10#$VERSION))
printf -v PADDED '%03d' "$VERSION"
ARTIFACT="algocredito_baseline_v${PADDED}.backup"

# Huella esperada: manifiesto (vigente) o registro (histórica).
EXPECTED="$(python3 - "$MANIFEST" "$REGISTRY" "$VERSION" "$CURRENT" <<'PY'
import json, re, sys
manifest_path, registry_path, version, current = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
if version == current:
    entry = json.load(open(manifest_path, encoding="utf-8"))
else:
    try:
        entry = json.load(open(registry_path, encoding="utf-8"))["baselines"][str(version)]
    except (OSError, KeyError):
        raise SystemExit(f"Sin huella registrada para el baseline v{version}.")
schema, data = entry.get("schemaSha256"), entry.get("dataSha256")
for value in (schema, data):
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value):
        raise SystemExit(f"Huella incompleta para el baseline v{version}: hacen falta schemaSha256 y dataSha256.")
print(f"{schema}|{data}")
PY
)" || fail "No hay huella esperada verificable para v$VERSION."
IFS='|' read -r EXPECTED_SCHEMA EXPECTED_DATA <<< "$EXPECTED"

if [[ "$INSTALL" == true && -e "$DATABASE_DIR/$ARTIFACT" ]]; then
  fail "$ARTIFACT ya existe; no se sobrescribe un baseline."
fi

WORK="$(mktemp -d /tmp/acr.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
log "Reconstruyendo v$VERSION desde la historia de migraciones."
CLEAN_INSTALL_BACKUP_PATH="$WORK/$ARTIFACT" CLEAN_INSTALL_ARCHIVE_DIR="$WORK/archive" \
BASELINE_TARGET_VERSION="$VERSION" \
  "$ROOT/deployment/scripts/build-baseline-from-history.sh" >"$WORK/build.log" 2>&1 \
  || { tail -8 "$WORK/build.log" >&2; fail "La reconstrucción de v$VERSION falló."; }
ACTUAL="$(python3 -c 'import json,sys;m=json.load(open(sys.argv[1]));print(m["baselineVersion"],m["schemaSha256"],m["dataSha256"],m["sha256"],sep="|")' \
  "$WORK/algocredito_baseline.json")"
IFS='|' read -r ACTUAL_VERSION ACTUAL_SCHEMA ACTUAL_DATA ACTUAL_SHA <<< "$ACTUAL"
[[ "$ACTUAL_VERSION" == "$VERSION" ]] || fail "La reconstrucción produjo v$ACTUAL_VERSION, no v$VERSION."
[[ "$ACTUAL_SCHEMA" == "$EXPECTED_SCHEMA" ]] \
  || fail "v$VERSION no es equivalente: schemaSha256 $ACTUAL_SCHEMA, esperado $EXPECTED_SCHEMA."
[[ "$ACTUAL_DATA" == "$EXPECTED_DATA" ]] \
  || fail "v$VERSION no es equivalente: dataSha256 $ACTUAL_DATA, esperado $EXPECTED_DATA."
[[ "$(sha256sum "$WORK/$ARTIFACT" | cut -d' ' -f1)" == "$ACTUAL_SHA" ]] \
  || fail "El artefacto regenerado no coincide con su propio SHA-256."
log "v$VERSION equivalente: esquema $ACTUAL_SCHEMA, datos $ACTUAL_DATA; SHA-256 del artefacto $ACTUAL_SHA."

if [[ "$INSTALL" == true ]]; then
  install -m 0644 "$WORK/$ARTIFACT" "$DATABASE_DIR/$ARTIFACT"
  (cd "$DATABASE_DIR" && sha256sum "$ARTIFACT" > "$ARTIFACT.regenerated.sha256")
  chmod 0644 "$DATABASE_DIR/$ARTIFACT.regenerated.sha256"
  printf '%s\n' "$DATABASE_DIR/$ARTIFACT"
else
  mkdir -p "$OUTPUT_DIR"
  install -m 0644 "$WORK/$ARTIFACT" "$OUTPUT_DIR/$ARTIFACT"
  (cd "$OUTPUT_DIR" && sha256sum "$ARTIFACT" > "$ARTIFACT.sha256")
  install -m 0644 "$WORK/algocredito_baseline.json" "$OUTPUT_DIR/algocredito_baseline.json"
  printf '%s\n' "$OUTPUT_DIR/$ARTIFACT"
fi
