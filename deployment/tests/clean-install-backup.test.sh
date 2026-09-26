#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE="$ROOT/database"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
MANIFEST="$DATABASE/algocredito_baseline.json"
[[ -s "$MANIFEST" ]] || fail "falta algocredito_baseline.json."
IFS='|' read -r MANIFEST_VERSION ARTIFACT MANIFEST_SHA SCHEMA_SHA < <(
  python3 - "$MANIFEST" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as stream:
    value=json.load(stream)
print(f"{value['baselineVersion']}|{value['artifact']}|{value['sha256']}|{value['schemaSha256']}")
PY
)
BACKUP="$DATABASE/$ARTIFACT"
VERSION_FILE="$BACKUP.version"

fail() { printf 'FALLO snapshot clean-install: %s\n' "$*" >&2; exit 1; }

[[ -s "$BACKUP" ]] || fail "algocredito_full.backup falta o está vacío."
[[ -s "$BACKUP.sha256" ]] || fail "falta checksum."
[[ -s "$VERSION_FILE" ]] || fail "falta versión."
(cd "$DATABASE" && sha256sum --check --status "$(basename "$BACKUP").sha256") \
  || fail "checksum inválido."
pg_restore --list "$BACKUP" >/dev/null || fail "archivo PostgreSQL inválido."

LATEST_UPGRADE="$(
  find "$DATABASE" -maxdepth 1 -type f -name 'algocredito_upgrade_[0-9][0-9][0-9]*.sql' \
    -exec basename {} \; | sed -E 's/^algocredito_upgrade_([0-9]{3}).*/\1/' \
    | sort -n | tail -1 | sed 's/^0*//'
)"
SNAPSHOT_VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
[[ "$SNAPSHOT_VERSION" =~ ^[0-9]+$ ]] || fail "versión inválida."
[[ "$SNAPSHOT_VERSION" == "$LATEST_UPGRADE" ]] \
  || fail "snapshot v$SNAPSHOT_VERSION; último upgrade v$LATEST_UPGRADE."
[[ "$MANIFEST_VERSION" == "$SNAPSHOT_VERSION" ]] \
  || fail "manifiesto y artefacto declaran versiones distintas."
[[ "$(sha256sum "$BACKUP" | cut -d' ' -f1)" == "$MANIFEST_SHA" ]] \
  || fail "manifiesto no sella el artefacto."
[[ "$SCHEMA_SHA" =~ ^[a-f0-9]{64}$ ]] || fail "schemaSha256 inválido."
[[ "$(app_baseline_schema_checksum "$BACKUP")" == "$SCHEMA_SHA" ]] \
  || fail "schemaSha256 no corresponde al artefacto distribuido."

CONTENTS="$(pg_restore --list "$BACKUP")"
grep -Eq 'TABLE DATA public plans ' <<< "$CONTENTS" || fail "faltan planes."
grep -Eq 'TABLE DATA public schema_migrations ' <<< "$CONTENTS" \
  || fail "falta entrada explícita del baseline."
# pg_dump incluye entradas TABLE DATA aun para tablas vacías. El contenido se
# valida restaurándolo y contando filas en fresh-install.test.sh; inferir datos
# desde el TOC produciría falsos positivos.

printf 'OK: snapshot clean-install latest v%s, íntegro y sin datos operativos.\n' \
  "$SNAPSHOT_VERSION"
