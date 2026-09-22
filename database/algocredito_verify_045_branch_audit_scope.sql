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

\echo 'Verificación 045: columna, relación e índice'
SELECT column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'audit_logs'
  AND column_name = 'branch_id';

SELECT conname, convalidated
FROM pg_constraint
WHERE conname = 'audit_logs_branch_fk_045';

SELECT indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname = 'audit_logs_tenant_branch_created_045';

\echo 'Verificación 045: no deben existir referencias cruzadas'
SELECT audit.tenant_id, audit.id, audit.branch_id
FROM audit_logs AS audit
LEFT JOIN branches AS branch
  ON branch.tenant_id = audit.tenant_id
 AND branch.id = audit.branch_id
WHERE audit.branch_id IS NOT NULL
  AND branch.id IS NULL;

SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 45;
