# shellcheck shell=bash
# Plataforma: PostgreSQL. Solo comprobaciones de lectura.
#
# Instalar PostgreSQL 17, crear roles y ajustar el servidor es trabajo del rol
# Ansible `postgresql` (install.sh). Cambiar el esquema es trabajo de
# migrate.sh, invocado únicamente por el componente database.

platform_postgresql_require_runtime() {
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null \
    || fail "${1:-PostgreSQL runtime no responde.}"
}

platform_postgresql_require_migrator() {
  psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null \
    || fail "PostgreSQL de migraciones no responde."
}

# Versión de esquema aplicada (0 en una base sin ledger). Solo lectura.
platform_postgresql_schema_version() {
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL
                 THEN 0 ELSE (SELECT coalesce(max(version),0) FROM schema_migrations) END"
}

# Hay sitio para el volcado más medio GB de margen.
platform_postgresql_require_backup_space() {
  local database_size_bytes backup_free_bytes minimum_backup_bytes
  database_size_bytes="$(
    psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
      "SELECT pg_database_size(current_database())"
  )"
  [[ "$database_size_bytes" =~ ^[0-9]+$ ]] || fail "No se pudo calcular tamaño PostgreSQL."
  backup_free_bytes="$(
    df -Pk "$BACKUP_ROOT" | awk 'NR == 2 { printf "%.0f\n", $4 * 1024 }'
  )"
  minimum_backup_bytes=$((database_size_bytes + 536870912))
  ((backup_free_bytes >= minimum_backup_bytes)) \
    || fail "Espacio insuficiente para backup PostgreSQL y margen de seguridad."
}
