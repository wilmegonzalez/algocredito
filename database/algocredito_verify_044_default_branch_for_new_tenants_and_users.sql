-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on
\pset pager off

SELECT event_object_table, trigger_name
FROM information_schema.triggers
WHERE trigger_name IN (
  'create_main_branch_for_tenant_044',
  'assign_main_branch_to_member_044'
)
ORDER BY event_object_table;

SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 44;
