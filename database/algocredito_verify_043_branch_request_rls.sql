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

\echo 'Verificación 043: políticas restrictivas por sucursal'
SELECT schemaname, tablename, policyname, permissive
FROM pg_policies
WHERE policyname = 'branch_scope_restriction_043'
ORDER BY tablename;

\echo 'Verificación 043: trigger de sucursal de cobro'
SELECT event_object_table, trigger_name
FROM information_schema.triggers
WHERE trigger_name = 'set_payment_collection_branch_043';

\echo 'Verificación 043: migración registrada'
SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 43;
