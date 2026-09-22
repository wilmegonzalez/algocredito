-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on
\pset pager off

DO $$
DECLARE
  missing_tables text[];
  unsafe_tables text[];
BEGIN
  SELECT array_agg(required.name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'portfolio_rate_snapshot_runs',
    'portfolio_rate_snapshot_loans'
  ]) required(name)
  WHERE to_regclass('public.' || required.name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION 'Faltan tablas de tasa ponderada: %', missing_tables;
  END IF;

  SELECT array_agg(class.relname)
  INTO unsafe_tables
  FROM pg_class class
  JOIN pg_namespace namespace ON namespace.oid = class.relnamespace
  WHERE namespace.nspname = 'public'
    AND class.relname = ANY(ARRAY[
      'portfolio_rate_snapshot_runs',
      'portfolio_rate_snapshot_loans'
    ])
    AND NOT (class.relrowsecurity AND class.relforcerowsecurity);

  IF unsafe_tables IS NOT NULL THEN
    RAISE EXCEPTION 'RLS no está forzado en: %', unsafe_tables;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version = 36
  ) THEN
    RAISE EXCEPTION 'Falta schema_migrations versión 36.';
  END IF;
END $$;

SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 36;
