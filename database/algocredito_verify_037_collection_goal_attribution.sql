-- verify-mode: fixtures
--
-- Esta verificación **escribe filas de prueba** para ejercitar el esquema, así
-- que NO se ejecuta automáticamente sobre la base de producción: dejaría
-- clientes, sucursales o cuadres inventados entre los de verdad.
--
-- Se ejecuta a mano sobre una base desechable, o desde las pruebas del
-- backend, que levantan la suya.

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TEMP TABLE app_037_verification_report (
  tenant_id uuid,
  attribution_source text,
  payment_count integer
) ON COMMIT DROP;

DO $$
DECLARE
  missing_columns integer;
  invalid_rows integer := 0;
  organization_record record;
BEGIN
  SELECT COUNT(*) INTO missing_columns
  FROM (
    VALUES
      ('recorded_by'),
      ('collected_by'),
      ('responsible_user_id'),
      ('collector_is_recorder'),
      ('attribution_source'),
      ('attribution_reason'),
      ('attribution_regularized_by'),
      ('attribution_regularized_at'),
      ('attribution_regularization_reason')
  ) AS expected(column_name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS column_definition
    WHERE column_definition.table_schema = 'public'
      AND column_definition.table_name = 'payments'
      AND column_definition.column_name = expected.column_name
  );

  IF missing_columns <> 0 THEN
    RAISE EXCEPTION 'Faltan % columnas de atribución en payments.', missing_columns;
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

    SELECT invalid_rows + COUNT(*)
    INTO invalid_rows
    FROM payments AS payment
    WHERE payment.recorded_by IS NULL;

    INSERT INTO app_037_verification_report (
      tenant_id,
      attribution_source,
      payment_count
    )
    SELECT
      payment.tenant_id,
      COALESCE(payment.attribution_source, 'SIN_CLASIFICAR'),
      COUNT(*)::integer
    FROM payments AS payment
    GROUP BY payment.tenant_id, payment.attribution_source;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);

  IF invalid_rows <> 0 THEN
    RAISE EXCEPTION 'Existen % pagos sin usuario registrador.', invalid_rows;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM schema_migrations
    WHERE version = 37
  ) THEN
    RAISE EXCEPTION 'La migración 037 no está registrada.';
  END IF;
END
$$;

SELECT
  report.tenant_id,
  organization.name AS tenant_name,
  report.attribution_source,
  report.payment_count
FROM app_037_verification_report AS report
JOIN organizations AS organization ON organization.id = report.tenant_id
ORDER BY organization.name, report.attribution_source;

ROLLBACK;
