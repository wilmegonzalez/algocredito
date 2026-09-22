\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
  organization_record record;
  invalid_goal_count integer := 0;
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

    SELECT invalid_goal_count + COUNT(*)
    INTO invalid_goal_count
    FROM collection_goals AS goal
    WHERE goal.starts_on <> goal.period_month
       OR goal.ends_on
          <> (goal.period_month + INTERVAL '1 month - 1 day')::date;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);

  IF invalid_goal_count <> 0 THEN
    RAISE EXCEPTION
      'Existen % metas con períodos parciales. Ejecuta el preflight 038.',
      invalid_goal_count;
  END IF;
END
$$;

ALTER TABLE collection_goals
  ADD CONSTRAINT collection_goals_full_month_038
  CHECK (
    starts_on = period_month
    AND ends_on = (period_month + INTERVAL '1 month - 1 day')::date
  );

-- Compatibilidad controlada con importaciones y pruebas anteriores a 037.
-- La aplicación nueva siempre envía recorded_by explícitamente.
CREATE OR REPLACE FUNCTION normalize_payment_attribution_038()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.recorded_by := COALESCE(NEW.recorded_by, NEW.received_by);

  IF NEW.attribution_source IS NULL THEN
    IF NEW.collected_by IS NOT NULL THEN
      NEW.attribution_source := 'EXPLICIT_COLLECTOR';
    ELSIF NEW.responsible_user_id IS NOT NULL THEN
      NEW.attribution_source := 'PORTFOLIO_HISTORY';
    ELSIF NEW.collector_is_recorder THEN
      NEW.attribution_source := 'RECORDER_CONFIRMED';
    ELSE
      NEW.attribution_source := 'UNASSIGNED';
    END IF;
  END IF;

  IF NEW.attribution_reason IS NULL THEN
    NEW.attribution_reason := CASE NEW.attribution_source
      WHEN 'EXPLICIT_COLLECTOR'
        THEN 'Cobrador indicado explícitamente al registrar el pago.'
      WHEN 'PORTFOLIO_HISTORY'
        THEN 'Responsable vigente de la cartera en la fecha operativa del pago.'
      WHEN 'RECORDER_CONFIRMED'
        THEN 'La operación confirma que quien registró también recibió el pago.'
      ELSE 'No existe información histórica suficiente para atribuir el cobro.'
    END;
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS normalize_payment_attribution_038 ON payments;
CREATE TRIGGER normalize_payment_attribution_038
BEFORE INSERT OR UPDATE OF
  received_by,
  recorded_by,
  collected_by,
  responsible_user_id,
  collector_is_recorder,
  attribution_source,
  attribution_reason
ON payments
FOR EACH ROW
EXECUTE FUNCTION normalize_payment_attribution_038();

INSERT INTO schema_migrations (version, name)
VALUES (38, 'strict_monthly_goals_and_payment_attribution_compatibility')
ON CONFLICT (version) DO NOTHING;

COMMIT;

