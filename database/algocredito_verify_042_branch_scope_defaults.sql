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

\echo 'Verificación 042: triggers de compatibilidad de sucursal'
SELECT event_object_table, trigger_name
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND trigger_name LIKE '%branch_scope_042'
ORDER BY event_object_table, trigger_name;

\echo 'Verificación 042: migración registrada'
SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 42;
