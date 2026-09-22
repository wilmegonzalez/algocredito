-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que las escalas progresivas de nómina quedaron aplicadas.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN (
           SELECT count(*) FROM information_schema.columns
           WHERE table_name = 'payroll_concepts'
             AND column_name IN (
               'base_cap_amount', 'base_exclude_codes', 'brackets', 'bracket_period'
             )
         ) = 4 THEN 'OK: payroll_concepts admite escalas y topes de base'
         ELSE 'FALTA: columnas de escala en payroll_concepts'
       END AS columnas;

SELECT CASE
         WHEN pg_get_constraintdef(oid) LIKE '%PROGRESSIVE_SCALE%'
           THEN 'OK: PROGRESSIVE_SCALE admitido'
         ELSE 'FALTA: el tipo de cálculo PROGRESSIVE_SCALE'
       END AS calculo
  FROM pg_constraint WHERE conname = 'payroll_concepts_calculation_084';

-- Una escala sin tramos no calcula nada; unos tramos sin escala son cifras
-- que alguien leerá como vigentes.
SELECT CASE
         WHEN (
           SELECT count(*) FROM pg_constraint
           WHERE conname IN (
             'payroll_concepts_brackets_088',
             'payroll_concepts_brackets_shape_088',
             'payroll_concepts_bracket_period_088',
             'payroll_concepts_base_cap_088'
           )
         ) = 4 THEN 'OK: restricciones de coherencia aplicadas'
         ELSE 'FALTA: alguna restricción de la 088'
       END AS restricciones;

-- Los cinco tipos de cálculo anteriores siguen siendo válidos: ningún
-- concepto existente puede haber quedado fuera de la restricción ampliada.
SELECT CASE
         WHEN NOT EXISTS (
           SELECT 1 FROM payroll_concepts
           WHERE calculation NOT IN (
             'FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS',
             'PER_HOUR', 'MANUAL', 'PROGRESSIVE_SCALE'
           )
         ) THEN 'OK: ningún concepto quedó fuera del catálogo'
         ELSE 'FALLO: hay conceptos con un cálculo no admitido'
       END AS datos;

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM schema_migrations WHERE version = 88)
           THEN 'OK: migración 88 registrada'
         ELSE 'FALTA: migración 88 sin registrar'
       END AS registro;
