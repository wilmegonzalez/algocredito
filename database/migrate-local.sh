#!/usr/bin/env bash
#
# Aplica las migraciones pendientes en una base LOCAL de desarrollo.
#
# `deployment/scripts/migrate.sh` es para el servidor: exige root y los
# archivos de /etc/algocredito que crea Ansible. En un portátil eso no existe,
# y aplicar los .sql a mano uno por uno es donde se cuela el error —saltarse
# uno, o aplicarlos en el orden equivocado—.
#
# Uso:
#   ./migrate-local.sh                 aplica lo pendiente y verifica
#   ./migrate-local.sh --check         solo dice qué falta, no toca nada
#   DATABASE_URL=... ./migrate-local.sh
#
# No sirve para producción: no hace respaldo ni tiene rollback.
set -Eeuo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://algocredito:algocredito_dev@localhost:5432/algocredito}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=../deployment/scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
CHECK_ONLY=false
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=true

PSQL=(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -P pager=off)

command -v psql >/dev/null || {
  echo "No encuentro psql. Verifica que el binario de PostgreSQL esté incluido en PATH." >&2
  echo "Añádelo al PATH:  export PATH=\"/Library/PostgreSQL/15/bin:\$PATH\"" >&2
  exit 127
}

"${PSQL[@]}" -Atqc 'SELECT 1' >/dev/null 2>&1 || {
  echo "No puedo conectar con la base. Revisa DATABASE_URL." >&2
  exit 66
}

if [[ "$("${PSQL[@]}" -Atqc "SELECT to_regclass('public.schema_migrations') IS NULL")" == "t" ]]; then
  echo "Esta base no tiene esquema. Instálalo primero:" >&2
  echo "  psql \"\$DATABASE_URL\" -v ON_ERROR_STOP=1 -f algocredito_install.sql" >&2
  exit 65
fi

applied_before="$("${PSQL[@]}" -Atqc 'SELECT coalesce(max(version),0) FROM schema_migrations')"
baseline_cutoff="$("${PSQL[@]}" -Atqc \
  "SELECT coalesce(max(version),0) FROM schema_migrations
    WHERE name ~ '^baseline_v[0-9]{3,}$'")"
echo "Versión actual: $applied_before"

shopt -s nullglob
pending=()
# El orden lo da el nombre: los números van con ceros a la izquierda, así que
# el orden alfabético es el numérico. Aplicarlas desordenadas deja la base en
# un estado que ninguna migración esperaba.
for migration in "$SCRIPT_DIR"/algocredito_upgrade_*.sql; do
  filename="$(basename "$migration")"
  [[ "$filename" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  version=$((10#${BASH_REMATCH[1]}))
  # Un baseline canónico representa el resultado de todas las migraciones
  # anteriores aunque su ledger conserve correctamente una sola fila.
  ((version <= baseline_cutoff)) && continue
  applied="$("${PSQL[@]}" -Atqc \
    "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $version)")"
  [[ "$applied" == "t" ]] || pending+=("$version:$migration")
done

if [[ ${#pending[@]} -eq 0 ]]; then
  echo "No hay migraciones pendientes."
else
  echo "Pendientes: ${#pending[@]}"
  for entry in "${pending[@]}"; do
    echo "  - $(basename "${entry#*:}")"
  done
fi

if [[ "$CHECK_ONLY" == "true" ]]; then
  exit 0
fi

# Bash 3.2 con nounset trata un array vacío como no definido.
for entry in ${pending[@]+"${pending[@]}"}; do
  version="${entry%%:*}"
  migration="${entry#*:}"
  filename="$(basename "$migration")"

  # Algunas migraciones traen un preflight que hay que correr antes.
  #
  # Se resuelve con un array, no con `ls`: bajo `nullglob` un patrón sin
  # coincidencias desaparece de la línea, así que `ls DIR/patron_*.sql` se
  # convierte en `ls DIR/` y devuelve el primer archivo del directorio. Eso
  # intentaba ejecutar un README como si fuera SQL.
  preflight_files=("$SCRIPT_DIR"/algocredito_preflight_"$(printf '%03d' "$version")"_*.sql)
  if [[ ${#preflight_files[@]} -gt 0 ]]; then
    echo "Preflight $(basename "${preflight_files[0]}")..."
    "${PSQL[@]}" -f "${preflight_files[0]}"
  fi

  echo "Aplicando $filename..."
  "${PSQL[@]}" -f "$migration"

  # El verify es lo único que comprueba el RESULTADO, no que el script
  # terminara. Si falta, no es un fallo: no todas las migraciones traen uno.
  verify_files=("$SCRIPT_DIR"/algocredito_verify_"$(printf '%03d' "$version")"_*.sql)
  if [[ ${#verify_files[@]} -gt 0 ]]; then
    echo "Verificando..."
    "${PSQL[@]}" -f "${verify_files[0]}" >/dev/null
    echo "  verify OK"
  fi
  # La huella se registra solo después de aplicar y verificar este mismo
  # archivo. Nunca se inventa para migraciones históricas desconocidas.
  checksum="$(app_migration_file_checksum "$migration")"
  "${PSQL[@]}" -c "UPDATE schema_migrations
    SET checksum = '$checksum', checksum_recorded_at = CURRENT_TIMESTAMP
    WHERE version = $version AND name !~ '^baseline_v[0-9]{3,}$'" >/dev/null
done

applied_after="$("${PSQL[@]}" -Atqc 'SELECT coalesce(max(version),0) FROM schema_migrations')"
gaps="$("${PSQL[@]}" -Atqc \
  "SELECT count(*) FROM generate_series(
     (SELECT min(version) FROM schema_migrations),
     (SELECT max(version) FROM schema_migrations)
   ) g WHERE NOT EXISTS (SELECT 1 FROM schema_migrations m WHERE m.version = g)")"

echo
echo "Versión final: $applied_after   Huecos: $gaps"
if [[ "$gaps" != "0" ]]; then
  # Un hueco significa que falta una migración intermedia. El máximo no lo
  # delata, y la API arranca creyendo que está al día.
  echo "AVISO: faltan migraciones intermedias. Revisa schema_migrations." >&2
  exit 65
fi
echo "Base al día."
