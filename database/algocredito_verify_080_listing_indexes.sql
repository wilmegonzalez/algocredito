-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que el índice del listado de préstamos quedó aplicado.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public'
             AND indexname = 'idx_loans_tenant_created_080'
         ) THEN 'OK: idx_loans_tenant_created_080 aplicado'
         ELSE 'FALTA: idx_loans_tenant_created_080'
       END AS listado_prestamos;

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM schema_migrations WHERE version = 80)
           THEN 'OK: migración 80 registrada'
         ELSE 'FALTA: migración 80 sin registrar'
       END AS registro;
