-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\pset pager off
\echo 'AlgoCredito 055 - verificación del perfil operativo de cajero'

SELECT version, name
FROM schema_migrations
WHERE version = 55;

SELECT column_name, is_nullable, data_type
FROM information_schema.columns
WHERE table_name = 'cash_register_assignments'
  AND column_name IN ('vault_id', 'effective_from', 'effective_until')
ORDER BY column_name;

SELECT conname
FROM pg_constraint
WHERE conrelid = 'cash_register_assignments'::regclass
  AND conname IN (
    'cash_register_assignments_vault_fk_055',
    'cash_register_assignments_vigencia_055'
  )
ORDER BY conname;

SELECT count(*) AS vault_index
FROM pg_indexes
WHERE tablename = 'cash_register_assignments'
  AND indexname = 'cash_register_assignments_vault_055';

\echo 'Asignaciones sin bóveda resuelta (debe quedar vacío):'
SELECT count(*) AS assignments_without_vault
FROM cash_register_assignments
WHERE vault_id IS NULL;

\echo 'Asignaciones cuya bóveda no coincide con su sucursal/moneda (debe quedar vacío):'
SELECT assignment.id
FROM cash_register_assignments AS assignment
JOIN cash_branch_vaults AS vault ON vault.id = assignment.vault_id
WHERE vault.tenant_id <> assignment.tenant_id
   OR vault.branch_id <> assignment.branch_id
   OR vault.currency <> assignment.currency;
