-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 060: transferencias formales de efectivo.
\set ON_ERROR_STOP on

SELECT 'migracion_060' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 60;

SELECT 'tablas_060' AS check, count(*) AS found, 2 AS expected
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('cash_transfers', 'cash_transfer_denomination_lines');

SELECT 'rls_forzada_060' AS check, count(*) AS found, 2 AS expected
FROM pg_class
WHERE relname IN ('cash_transfers', 'cash_transfer_denomination_lines')
  AND relrowsecurity = true AND relforcerowsecurity = true;

SELECT 'politicas_rls_060' AS check, count(*) AS found, 3 AS expected
FROM pg_policies
WHERE tablename IN ('cash_transfers', 'cash_transfer_denomination_lines')
  AND policyname IN ('tenant_isolation', 'branch_scope_restriction_060');

SELECT 'funciones_060' AS check, count(*) AS found, 2 AS expected
FROM pg_proc
WHERE proname IN (
  'cash_transfer_guard_060',
  'cash_transfer_no_cashier_to_cashier_060'
);

SELECT 'triggers_060' AS check, count(*) AS found, 3 AS expected
FROM pg_trigger
WHERE tgname IN (
  'cash_transfer_guard_060',
  'cash_transfer_no_cashier_to_cashier_060',
  'cash_transfers_updated_at'
) AND NOT tgisinternal;

-- Los seis flujos y los ocho estados quedan declarados en la propia tabla.
SELECT 'flujos_soportados_060' AS check, count(*) AS found, 6 AS expected
FROM (
  SELECT unnest(ARRAY[
    'VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER',
    'OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'
  ]) AS flow
) AS flows
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'cash_transfers_type_valid_060'
)) LIKE '%' || flow || '%';

SELECT 'estados_soportados_060' AS check, count(*) AS found, 8 AS expected
FROM (
  SELECT unnest(ARRAY[
    'REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'RECONCILED',
    'REJECTED', 'CANCELLED', 'REVERSED'
  ]) AS state
) AS states
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'cash_transfers_status_valid_060'
)) LIKE '%' || state || '%';

-- Idempotencia, reverso único y extremos coherentes.
SELECT 'idempotencia_060' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_transfers_idempotency_unique_060';

SELECT 'reverso_unico_060' AS check, count(*) AS found, 1 AS expected
FROM pg_indexes WHERE indexname = 'cash_transfers_one_reversal_060';

SELECT 'extremos_por_flujo_060' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_transfers_endpoints_valid_060';

-- Aprobar exige un usuario distinto de quien solicitó.
SELECT 'sin_autoaprobacion_060' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_transfers_approval_shape_060';
