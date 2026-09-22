-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\pset pager off
\echo 'AlgoCredito 051 - verificación de cierre directo del propietario'

SELECT version, name
FROM schema_migrations
WHERE version = 51;

SELECT pg_get_constraintdef(constraint_row.oid) AS definition
FROM pg_constraint AS constraint_row
JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
WHERE table_row.relname = 'cash_session_closures'
  AND constraint_row.conname = 'cash_session_closures_status_valid_051';

SELECT count(*) AS legacy_owner_self_approval_enabled
FROM cash_settings
WHERE allow_owner_self_approval;
