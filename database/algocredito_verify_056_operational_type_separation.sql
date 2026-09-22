-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\pset pager off
\echo 'AlgoCredito 056 - verificación separación tipo operativo'

SELECT version, name FROM schema_migrations WHERE version = 56;

SELECT column_name, is_nullable, data_type
FROM information_schema.columns
WHERE table_name = 'memberships' AND column_name = 'operational_type';

SELECT count(*) AS cash_officer_assignments_table
FROM pg_tables WHERE tablename = 'cash_officer_assignments';

SELECT relrowsecurity, relforcerowsecurity FROM pg_class
WHERE relname = 'cash_officer_assignments';

SELECT count(*) AS officer_policies FROM pg_policies
WHERE tablename = 'cash_officer_assignments';

SELECT conname FROM pg_constraint
WHERE conrelid = 'cash_officer_assignments'::regclass
ORDER BY conname;

SELECT trigger_name FROM information_schema.triggers
WHERE event_object_table IN ('cash_register_assignments','cash_officer_assignments')
  AND trigger_name LIKE '%dual_profile_056%'
ORDER BY trigger_name;

SELECT column_name FROM information_schema.columns
WHERE table_name = 'cash_cashier_sequences'
  AND column_name IN ('prefix_income','next_income_value','prefix_egress','next_egress_value','prefix','next_value')
ORDER BY column_name;

SELECT column_name FROM information_schema.columns
WHERE table_name IN ('cash_movements','cash_fund_deliveries','payments')
  AND column_name IN ('sequence_code','cash_sequence_code');

\echo 'Memberships sin tipo operativo válido (debe quedar vacío):'
SELECT count(*) FROM memberships WHERE operational_type NOT IN ('GENERAL','CASHIER','CASH_OFFICER');
