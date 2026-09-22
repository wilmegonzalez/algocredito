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
  organization_record record;
  invalid_goal_count integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint AS constraint_definition
    WHERE constraint_definition.conrelid = 'public.collection_goals'::regclass
      AND constraint_definition.conname = 'collection_goals_full_month_038'
  ) THEN
    RAISE EXCEPTION 'Falta el constraint mensual estricto 038.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS trigger_definition
    WHERE trigger_definition.tgrelid = 'public.payments'::regclass
      AND trigger_definition.tgname = 'normalize_payment_attribution_038'
      AND NOT trigger_definition.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Falta el trigger de compatibilidad de atribución 038.';
  END IF;

  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );

    SELECT invalid_goal_count + COUNT(*)
    INTO invalid_goal_count
    FROM collection_goals AS goal
    WHERE goal.starts_on <> goal.period_month
       OR goal.ends_on
          <> (goal.period_month + INTERVAL '1 month - 1 day')::date;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);

  IF invalid_goal_count <> 0 THEN
    RAISE EXCEPTION 'Existen % metas fuera del mes completo.', invalid_goal_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM schema_migrations
    WHERE version = 38
  ) THEN
    RAISE EXCEPTION 'La migración 038 no está registrada.';
  END IF;
END
$$;

\echo 'Verificación 038 completada: período mensual estricto y compatibilidad de atribución.'

