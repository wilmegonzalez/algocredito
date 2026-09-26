# shellcheck shell=bash
# Compatibilidad backend ↔ esquema PostgreSQL.
#
# Cada backend declara en su manifest el rango de esquema con que funciona
# (minimumSchemaVersion..maximumSchemaVersion). Lo usan deploy.sh antes de
# instalar, rollback.sh antes de volver atrás, verify.sh backend, status.sh y
# `deploy.sh --plan`: una sola regla. Releases anteriores a este manifest (o
# adoptadas del layout anterior) solo declaran schemaVersion, que vale como
# mínimo y máximo a la vez.

# Rango de un manifest (.release.json o ARTIFACT.json): "mínimo|máximo".
app_schema_range_of() {
  python3 - "$1" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as stream:
        data = json.load(stream)
except (OSError, json.JSONDecodeError):
    data = {}
minimum = data.get("minimumSchemaVersion", data.get("schemaVersion"))
maximum = data.get("maximumSchemaVersion", data.get("schemaVersion"))
print(f"{minimum if isinstance(minimum, int) else ''}|{maximum if isinstance(maximum, int) else ''}")
PY
}

# Veredicto para un esquema aplicado: COMPATIBLE, NEEDS_DATABASE (el backend
# necesita migraciones que la base no tiene), BACKEND_TOO_OLD (la base está por
# delante de lo que el backend soporta) o UNKNOWN.
app_schema_verdict() {
  local minimum="$1" maximum="$2" applied="$3"
  if ! [[ "$minimum" =~ ^[0-9]+$ && "$maximum" =~ ^[0-9]+$ && "$applied" =~ ^[0-9]+$ ]]; then
    printf 'UNKNOWN'
  elif ((applied < minimum)); then
    printf 'NEEDS_DATABASE'
  elif ((applied > maximum)); then
    printf 'BACKEND_TOO_OLD'
  else
    printf 'COMPATIBLE'
  fi
}

app_schema_explain() {
  local verdict="$1" minimum="$2" maximum="$3" applied="$4" range
  range="$minimum"
  [[ "$minimum" == "$maximum" ]] || range="${minimum}–${maximum}"
  case "$verdict" in
    COMPATIBLE) printf 'compatible: PostgreSQL en %s, backend admite %s' "$applied" "$range" ;;
    NEEDS_DATABASE) printf 'el backend necesita el esquema %s y PostgreSQL está en %s: faltan migraciones' "$range" "$applied" ;;
    BACKEND_TOO_OLD) printf 'PostgreSQL está en %s y el backend solo admite hasta %s: el backend es demasiado antiguo' "$applied" "$maximum" ;;
    *) printf 'no se pudo determinar (backend %s, PostgreSQL %s)' "${range:-?}" "${applied:-?}" ;;
  esac
}
