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

\echo 'Verificando antigüedad de cartera 033...'

DO $$
DECLARE
  missing_migration integer;
  invalid_tenants integer;
  rls_tables integer;
  forced_rls_tables integer;
  tenant_record record;
  bucket_count integer;
  open_ended_count integer;
  discontinuities integer;
BEGIN
  SELECT COUNT(*) INTO missing_migration
  FROM schema_migrations WHERE version = 33;
  IF missing_migration <> 1 THEN
    RAISE EXCEPTION 'No está registrada la migración 033.';
  END IF;

  SELECT COUNT(*) INTO rls_tables
  FROM pg_class
  WHERE relname IN (
    'portfolio_aging_buckets',
    'portfolio_aging_snapshot_runs',
    'portfolio_aging_snapshot_loans'
  )
    AND relrowsecurity = true;
  SELECT COUNT(*) INTO forced_rls_tables
  FROM pg_class
  WHERE relname IN (
    'portfolio_aging_buckets',
    'portfolio_aging_snapshot_runs',
    'portfolio_aging_snapshot_loans'
  )
    AND relforcerowsecurity = true;
  IF rls_tables <> 3 OR forced_rls_tables <> 3 THEN
    RAISE EXCEPTION 'RLS no está habilitado y forzado en las tres tablas.';
  END IF;

  invalid_tenants := 0;
  FOR tenant_record IN SELECT id, name FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);
    WITH ordered AS (
      SELECT min_days, max_days,
             row_number() OVER (ORDER BY min_days, sort_order) AS position,
             lag(max_days) OVER (ORDER BY min_days, sort_order)
               AS previous_max
      FROM portfolio_aging_buckets
      WHERE tenant_id = tenant_record.id AND is_active = true
    )
    SELECT COUNT(*)::int,
           COUNT(*) FILTER (WHERE max_days IS NULL)::int,
           COUNT(*) FILTER (
             WHERE (position = 1 AND min_days <> 0)
                OR (position > 1
                    AND (previous_max IS NULL
                         OR min_days <> previous_max + 1))
           )::int
    INTO bucket_count, open_ended_count, discontinuities
    FROM ordered;

    RAISE NOTICE '%: % rangos activos.',
      tenant_record.name, bucket_count;
    IF bucket_count < 2
       OR open_ended_count <> 1
       OR discontinuities > 0 THEN
      invalid_tenants := invalid_tenants + 1;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  IF invalid_tenants > 0 THEN
    RAISE EXCEPTION
      'Hay % empresas con rangos incompletos o discontinuos.',
      invalid_tenants;
  END IF;
END $$;

\echo 'Verificación 033 completada.'
