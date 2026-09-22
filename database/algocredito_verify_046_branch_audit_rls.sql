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

\echo 'Verificación 046: política restrictiva de auditoría'
SELECT policyname, permissive, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'audit_logs'
  AND policyname = 'branch_scope_select_046';

SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 46;
