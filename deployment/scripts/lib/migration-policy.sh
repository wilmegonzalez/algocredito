# Política compartida por despliegue y pruebas. Este archivo se incluye con
# `source`; no ejecuta migraciones.

APP_DESTRUCTIVE_MIGRATION_PATTERNS=(
  'DROP[[:space:]]+TABLE'
  'DROP[[:space:]]+COLUMN'
  'RENAME[[:space:]]+COLUMN'
  'ALTER[[:space:]]+TABLE[[:space:]]+[a-z_."]+[[:space:]]+RENAME[[:space:]]+TO'
  'TRUNCATE'
  'DROP[[:space:]]+TYPE'
  'DROP[[:space:]]+SCHEMA'
)

app_migration_window() {
  sed -nE 's/^--[[:space:]]*migration-window:[[:space:]]*([a-z-]+).*/\1/p' "$1" \
    | head -1
}

app_migration_destructive_findings() {
  local file="$1" statements pattern match findings=""
  statements="$(grep -vE '^[[:space:]]*--' "$file" || true)"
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
