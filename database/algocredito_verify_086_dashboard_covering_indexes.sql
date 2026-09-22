-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que los índices de cobertura del Dashboard quedaron aplicados.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public'
             AND indexname = 'idx_payments_confirmed_loan_amount_086'
             AND indexdef LIKE '%INCLUDE (amount)%'
         ) THEN 'OK: idx_payments_confirmed_loan_amount_086 aplicado con amount'
         ELSE 'FALTA: idx_payments_confirmed_loan_amount_086'
       END AS pagos_por_prestamo;

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public'
             AND indexname = 'idx_installments_pending_amounts_086'
             AND indexdef LIKE '%INCLUDE (total_amount, paid_amount)%'
         ) THEN 'OK: idx_installments_pending_amounts_086 aplicado con importes'
         ELSE 'FALTA: idx_installments_pending_amounts_086'
       END AS cuotas_pendientes;

-- Los índices sustituidos deben haber desaparecido: si siguen ahí, la tabla
-- de pagos paga el coste de escritura dos veces.
SELECT CASE
         WHEN NOT EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public'
             AND indexname IN (
               'idx_payments_confirmed_loan_created',
               'idx_installments_pending_due_069'
             )
         ) THEN 'OK: índices sustituidos retirados'
         ELSE 'PENDIENTE: quedan índices sustituidos sin retirar'
       END AS duplicados;

-- Un índice creado con CONCURRENTLY puede quedar inválido si la creación se
-- interrumpió. Existe, pero el planificador no lo usa.
SELECT CASE
         WHEN NOT EXISTS (
           SELECT 1
             FROM pg_index
             JOIN pg_class ON pg_class.oid = pg_index.indexrelid
            WHERE pg_class.relname IN (
                    'idx_payments_confirmed_loan_amount_086',
                    'idx_installments_pending_amounts_086'
                  )
              AND NOT pg_index.indisvalid
         ) THEN 'OK: los índices nuevos son válidos'
         ELSE 'FALLO: algún índice quedó inválido, vuelve a ejecutar la 086'
       END AS validez;

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM schema_migrations WHERE version = 86)
           THEN 'OK: migración 86 registrada'
         ELSE 'FALTA: migración 86 sin registrar'
       END AS registro;
