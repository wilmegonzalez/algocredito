-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\pset pager off
\echo 'AlgoCredito 054 - verificación de entregas, denominaciones y cierre de custodia'

SELECT version, name
FROM schema_migrations
WHERE version = 54;

SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name = ANY(ARRAY[
    'cash_fund_deliveries',
    'cash_fund_delivery_lines',
    'cash_fund_delivery_confirmation_lines',
    'cash_denomination_movements',
    'payment_denomination_lines',
    'cash_movement_denomination_lines',
    'cash_session_closure_denomination_lines',
    'cash_officer_custody_closures',
    'cash_officer_custody_closure_denomination_lines'
  ])
ORDER BY table_name;

SELECT pg_get_constraintdef(constraint_row.oid) AS definition
FROM pg_constraint AS constraint_row
JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
WHERE table_row.relname = 'cash_sessions'
  AND constraint_row.conname = 'cash_sessions_status_valid_054';

SELECT tablename, policyname, permissive, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = ANY(ARRAY[
    'cash_fund_deliveries',
    'cash_fund_delivery_lines',
    'cash_fund_delivery_confirmation_lines',
    'cash_denomination_movements',
    'payment_denomination_lines',
    'cash_movement_denomination_lines',
    'cash_session_closure_denomination_lines',
    'cash_officer_custody_closures',
    'cash_officer_custody_closure_denomination_lines'
  ])
ORDER BY tablename, policyname;

SELECT conname
FROM pg_constraint
WHERE conrelid = 'cash_movements'::regclass
  AND conname = 'cash_movements_tenant_id_branch_unique_054';
