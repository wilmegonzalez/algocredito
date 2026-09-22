-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 069: índices hallados midiendo con volumen.
\set ON_ERROR_STOP on

SELECT 'migracion_069' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 69;

SELECT 'indices_069' AS check, count(*) AS found, 5 AS expected
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'idx_payment_allocations_tenant_payment_069',
    'idx_clients_tenant_created_069',
    'idx_installments_pending_due_069',
    'idx_payment_receipts_tenant_payment_069',
    'idx_loan_disbursements_confirmed_069'
  );

-- El más importante: sin él, el detector recorría `payment_allocations`
-- una vez por cada pago confirmado.
SELECT 'indice_distribucion_069' AS check, count(*) AS found, 1 AS expected
FROM pg_indexes
WHERE indexname = 'idx_payment_allocations_tenant_payment_069'
  AND indexdef LIKE '%(tenant_id, payment_id)%';

-- Los parciales solo indexan lo que se consulta: no crecen con lo ya cerrado.
SELECT 'indices_parciales_069' AS check, count(*) AS found, 2 AS expected
FROM pg_indexes
WHERE indexname IN (
    'idx_installments_pending_due_069', 'idx_loan_disbursements_confirmed_069'
  )
  AND indexdef LIKE '%WHERE%';
