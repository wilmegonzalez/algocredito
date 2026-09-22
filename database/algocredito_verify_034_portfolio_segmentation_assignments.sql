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

\echo 'AlgoCredito 034 - verificación de segmentación y asignación de cartera'

DO $$
DECLARE
  object_count integer;
  rls_count integer;
  column_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version = 34
  ) THEN
    RAISE EXCEPTION 'La migración 034 no está registrada.';
  END IF;

  SELECT COUNT(*) INTO object_count
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name = ANY(ARRAY[
      'portfolio_segments',
      'portfolio_targets',
      'portfolio_target_members',
      'portfolio_assignment_jobs',
      'portfolio_assignment_job_items',
      'loan_portfolio_assignments'
    ]);
  IF object_count <> 6 THEN
    RAISE EXCEPTION 'Faltan tablas del módulo 034: % de 6.', object_count;
  END IF;

  SELECT COUNT(*) INTO rls_count
  FROM pg_class relation
  JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 'public'
    AND relation.relname = ANY(ARRAY[
      'portfolio_segments',
      'portfolio_targets',
      'portfolio_target_members',
      'portfolio_assignment_jobs',
      'portfolio_assignment_job_items',
      'loan_portfolio_assignments'
    ])
    AND relation.relrowsecurity
    AND relation.relforcerowsecurity;
  IF rls_count <> 6 THEN
    RAISE EXCEPTION 'RLS no está habilitado y forzado en todas las tablas.';
  END IF;

  SELECT COUNT(*) INTO column_count
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'clients'
    AND column_name = ANY(ARRAY['province', 'municipality', 'sector']);
  IF column_count <> 3 THEN
    RAISE EXCEPTION 'Faltan campos geográficos estructurados del cliente.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'loan_portfolio_assignments_one_active_idx'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'loan_portfolio_assignments_one_scheduled_idx'
  ) THEN
    RAISE EXCEPTION 'Faltan restricciones de asignación activa/programada.';
  END IF;
END $$;

DO $$
DECLARE
  tenant_record record;
  visible_count integer;
BEGIN
  FOR tenant_record IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);
    SELECT COUNT(*) INTO visible_count FROM portfolio_segments;
    IF EXISTS (
      SELECT 1 FROM portfolio_segments
      WHERE tenant_id <> tenant_record.id
    ) THEN
      RAISE EXCEPTION 'RLS expuso segmentos de otra empresa.';
    END IF;
    RAISE NOTICE 'Tenant %: % segmentos visibles.', tenant_record.id, visible_count;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

\echo 'Verificación 034 completada.'
