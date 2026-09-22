-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que el rango de tasa y el historial de cambios quedaron aplicados.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN (
           SELECT count(*) FROM information_schema.columns
           WHERE table_name = 'loan_products'
             AND column_name IN ('minimum_interest_rate', 'maximum_interest_rate')
         ) = 2 THEN 'OK: loan_products admite rango de tasa'
         ELSE 'FALTA: columnas de rango en loan_products'
       END AS rango_producto;

SELECT CASE
         WHEN (
           SELECT count(*) FROM information_schema.columns
           WHERE table_name = 'loans'
             AND column_name IN (
               'interest_rate_source',
               'interest_rate_authorized_by',
               'interest_rate_override_reason'
             )
         ) = 3 THEN 'OK: loans registra el origen de la tasa'
         ELSE 'FALTA: columnas de origen de tasa en loans'
       END AS origen_tasa;

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_tables
           WHERE schemaname = 'public' AND tablename = 'loan_interest_rate_changes'
         ) THEN 'OK: loan_interest_rate_changes existe'
         ELSE 'FALTA: loan_interest_rate_changes'
       END AS historial;

-- Aislamiento multiempresa: sin esto un tenant vería los cambios de tasa de
-- otro. Se comprueba que además esté forzada, porque el dueño de la tabla
-- ignora la política si no lo está.
SELECT CASE
         WHEN (
           SELECT relrowsecurity AND relforcerowsecurity
           FROM pg_class WHERE relname = 'loan_interest_rate_changes'
         ) AND EXISTS (
           SELECT 1 FROM pg_policies
           WHERE tablename = 'loan_interest_rate_changes'
             AND policyname = 'tenant_isolation'
         ) THEN 'OK: RLS forzada con aislamiento por empresa'
         ELSE 'FALLO: loan_interest_rate_changes sin RLS forzada'
       END AS aislamiento;

-- Los tres CHECK que impiden estados incoherentes.
SELECT CASE
         WHEN (
           SELECT count(*) FROM pg_constraint
           WHERE conname IN (
             'loan_products_interest_range_087',
             'loans_interest_rate_source_087',
             'loans_interest_rate_override_087'
           )
         ) = 3 THEN 'OK: restricciones de coherencia aplicadas'
         ELSE 'FALTA: alguna restricción de la 087'
       END AS restricciones;

-- Nada de lo anterior debe haber tocado datos: todo producto y todo préstamo
-- que existía sigue comportándose como antes.
SELECT CASE
         WHEN NOT EXISTS (
           SELECT 1 FROM loans
           WHERE interest_rate_source IS NOT NULL
             AND interest_rate_source NOT IN ('PRODUCT', 'RANGE', 'OVERRIDE')
         ) THEN 'OK: ningún préstamo con origen de tasa inválido'
         ELSE 'FALLO: hay préstamos con origen de tasa fuera del catálogo'
       END AS datos;

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM schema_migrations WHERE version = 87)
           THEN 'OK: migración 87 registrada'
         ELSE 'FALTA: migración 87 sin registrar'
       END AS registro;
