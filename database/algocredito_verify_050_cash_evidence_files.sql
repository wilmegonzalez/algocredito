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

\echo 'Verificación AlgoCredito 050 - evidencias privadas de caja'

SELECT version, name
FROM schema_migrations
WHERE version = 50;

SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'cash_evidence_documents'
ORDER BY ordinal_position;

SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'cash_evidence_documents'::regclass
ORDER BY conname;

SELECT policyname, permissive, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'cash_evidence_documents'
ORDER BY policyname;
