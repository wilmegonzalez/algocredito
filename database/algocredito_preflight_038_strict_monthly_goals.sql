\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 038 - preflight de períodos mensuales estrictos'
\echo 'Este archivo no modifica datos.'

BEGIN;

CREATE TEMP TABLE app_038_invalid_goals (
  tenant_id uuid,
  goal_id uuid,
  name text,
  period_month date,
  starts_on date,
  ends_on date
) ON COMMIT DROP;

DO $$
DECLARE
  organization_record record;
BEGIN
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

    INSERT INTO app_038_invalid_goals (
      tenant_id,
      goal_id,
      name,
      period_month,
      starts_on,
      ends_on
    )
    SELECT
      goal.tenant_id,
      goal.id,
      goal.name,
      goal.period_month,
      goal.starts_on,
      goal.ends_on
    FROM collection_goals AS goal
    WHERE goal.starts_on <> goal.period_month
       OR goal.ends_on
          <> (goal.period_month + INTERVAL '1 month - 1 day')::date;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);
END
$$;

SELECT *
FROM app_038_invalid_goals
ORDER BY tenant_id, period_month, name;

\echo ''
\echo 'La migración 038 solo puede aplicarse cuando esta lista esté vacía.'

ROLLBACK;
