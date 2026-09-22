-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que la mora cobrable quedó aplicada.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'loan_products' AND column_name = 'late_fee_mode'
         ) THEN 'OK: loan_products declara el modo de mora'
         ELSE 'FALTA: late_fee_mode en loan_products'
       END AS modo;

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_tables
           WHERE schemaname = 'public' AND tablename = 'loan_late_fee_waivers'
         ) THEN 'OK: loan_late_fee_waivers existe'
         ELSE 'FALTA: loan_late_fee_waivers'
       END AS condonaciones;

-- Aislamiento multiempresa forzado: sin esto un tenant vería las
-- condonaciones de otro.
SELECT CASE
         WHEN (
           SELECT relrowsecurity AND relforcerowsecurity
           FROM pg_class WHERE relname = 'loan_late_fee_waivers'
         ) AND EXISTS (
           SELECT 1 FROM pg_policies
           WHERE tablename = 'loan_late_fee_waivers' AND policyname = 'tenant_isolation'
         ) THEN 'OK: RLS forzada con aislamiento por empresa'
         ELSE 'FALLO: loan_late_fee_waivers sin RLS forzada'
       END AS aislamiento;

SELECT CASE
         WHEN (
           SELECT count(*) FROM pg_constraint
           WHERE conname IN (
             'loan_products_late_fee_mode_089',
             'payment_allocations_late_fee_089'
           )
         ) = 2 THEN 'OK: restricciones de coherencia aplicadas'
         ELSE 'FALTA: alguna restricción de la 089'
       END AS restricciones;

-- Ningún producto puede haber quedado fuera de la restricción del modo, y
-- ninguna asignación de pago puede tener mora negativa.
SELECT CASE
         WHEN NOT EXISTS (
           SELECT 1 FROM loan_products
           WHERE late_fee_mode IS NOT NULL AND late_fee_mode NOT IN ('FLAT', 'DAILY')
         ) AND NOT EXISTS (
           SELECT 1 FROM payment_allocations WHERE late_fee_amount < 0
         ) THEN 'OK: ningún dato quedó fuera de las reglas'
         ELSE 'FALLO: hay datos incoherentes con la 089'
       END AS datos;

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM schema_migrations WHERE version = 89)
           THEN 'OK: migración 89 registrada'
         ELSE 'FALTA: migración 89 sin registrar'
       END AS registro;
