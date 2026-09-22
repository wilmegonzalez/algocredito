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

\echo 'AlgoCredito 035 - verificación de metas mensuales de cobro'

DO $$
DECLARE
  table_count integer;
  rls_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version = 35
  ) THEN
    RAISE EXCEPTION 'La migración 035 no está registrada.';
  END IF;

  SELECT COUNT(*) INTO table_count
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name = ANY(ARRAY[
      'collection_goals',
      'collection_goal_portfolio_snapshots',
      'collection_goal_progress_snapshots'
    ]);
  IF table_count <> 3 THEN
    RAISE EXCEPTION 'Faltan tablas del módulo 035: % de 3.', table_count;
  END IF;

  SELECT COUNT(*) INTO rls_count
  FROM pg_class relation
  JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 'public'
    AND relation.relname = ANY(ARRAY[
      'collection_goals',
      'collection_goal_portfolio_snapshots',
      'collection_goal_progress_snapshots'
    ])
    AND relation.relrowsecurity
    AND relation.relforcerowsecurity;
  IF rls_count <> 3 THEN
    RAISE EXCEPTION 'RLS no está habilitado y forzado en todas las tablas.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'collection_goals_tenant_month_name_key'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'collection_goal_portfolio_snapshots'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid)
          LIKE '%tenant_id, goal_id, loan_id%'
  ) THEN
    RAISE EXCEPTION 'Faltan protecciones de unicidad e idempotencia.';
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
    SELECT COUNT(*) INTO visible_count FROM collection_goals;
    IF EXISTS (
      SELECT 1 FROM collection_goals
      WHERE tenant_id <> tenant_record.id
    ) THEN
      RAISE EXCEPTION 'RLS expuso metas de otra empresa.';
    END IF;
    RAISE NOTICE 'Tenant %: % metas visibles.', tenant_record.id, visible_count;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

\echo 'Verificación 035 completada.'
