# Política compartida por despliegue y pruebas. Este archivo se incluye con
# `source`; no ejecuta migraciones.

APP_DESTRUCTIVE_MIGRATION_PATTERNS=(
  'DROP[[:space:]]+TABLE'
  'DROP[[:space:]]+COLUMN'
  'RENAME[[:space:]]+COLUMN'
  'ALTER[[:space:]]+TABLE[[:space:]]+[a-z_."]+[[:space:]]+RENAME[[:space:]]+TO'
  '(^|[^[:alnum:]_$])TRUNCATE([^[:alnum:]_$]|$)'
  'DROP[[:space:]]+TYPE'
  'DROP[[:space:]]+SCHEMA'
)

app_migration_window() {
  sed -nE 's/^--[[:space:]]*migration-window:[[:space:]]*([a-z-]+).*/\1/p' "$1" \
    | head -1
}

app_migration_destructive_findings() {
  local file="$1" statements pattern match findings=""
  statements="$(python3 - "$file" <<'PY'
import re, sys

with open(sys.argv[1], encoding="utf-8") as source:
    sql = "".join(line for line in source if not re.match(r"^\s*--", line))
# A trigger event declares protection; it does not execute TRUNCATE. Mask only
# that token in the complete header, including CREATE TRIGGER inside format().
# Keep every other token/line: real TRUNCATE or DROP beside it still fails.
identifier = r'(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z_0-9$]*)'
header = re.compile(r'\bCREATE\s+TRIGGER\s+' + identifier
                    + r'\s+BEFORE\s+(TRUNCATE)\s+ON\b', re.IGNORECASE)
def mask_event(match):
    start, end = match.span(1)
    text = match.group(0)
    return text[:start - match.start()] + ' ' * (end - start) + text[end - match.start():]
sys.stdout.write(header.sub(mask_event, sql))
PY
)"
  for pattern in "${APP_DESTRUCTIVE_MIGRATION_PATTERNS[@]}"; do
    match="$(grep -inE "$pattern" <<< "$statements" | head -n 1 || true)"
    [[ -z "$match" ]] || findings+="    ${match:0:100}"$'\n'
  done
  printf '%s' "$findings"
}

app_migration_file_checksum() {
  sha256sum "$1" | cut -d' ' -f1
}

app_migration_checksum_matches() {
  local expected="$1" file="$2"
  [[ "$expected" == "$(app_migration_file_checksum "$file")" ]]
}

# PostgreSQL 17 añade tokens aleatorios \restrict/\unrestrict al SQL que
# produce pg_restore. Esas dos líneas no son esquema y cambian en cada lectura.
# Sin normalizarlas, schemaSha256 no se puede reproducir ni verificar.
app_baseline_schema_checksum() {
  pg_restore --schema-only --no-owner --no-privileges -f - "$1" \
    | sed '/^\\restrict /d; /^\\unrestrict /d' \
    | sha256sum | cut -d' ' -f1
}

# Comprueba el artefacto de un baseline antes de usarlo (DEPLOY-02). Vale el
# publicado, cuyo SHA-256 versionado (`<artefacto>.sha256`) coincide, o uno
# reconstruido por `regenerate-baseline.sh --install`: ese script solo deja
# el artefacto y su sello `<artefacto>.regenerated.sha256` después de
# comprobar que su huella de esquema y de datos es la registrada, y el sello
# tiene que coincidir con el archivo.
app_baseline_artifact_verified() {
  local directory="$1" artifact="$2"
  [[ -s "$directory/$artifact" ]] || return 1
  if [[ -f "$directory/$artifact.sha256" ]] \
    && (cd "$directory" && sha256sum --check --status "$artifact.sha256" 2>/dev/null); then
    return 0
  fi
  [[ -f "$directory/$artifact.regenerated.sha256" ]] \
    && (cd "$directory" && sha256sum --check --status "$artifact.regenerated.sha256" 2>/dev/null)
}
