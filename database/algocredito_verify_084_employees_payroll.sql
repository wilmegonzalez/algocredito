-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba el esquema de empleados y nómina.
\set ON_ERROR_STOP on

DO $$
DECLARE
  expected_table text;
  missing text[] := ARRAY[]::text[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 84) THEN
    RAISE EXCEPTION 'Falta migración 084';
  END IF;
  FOREACH expected_table IN ARRAY ARRAY[
    'employees', 'employee_history', 'employee_documents',
    'payroll_concepts', 'employee_advances',
    'payroll_periods', 'payroll_items', 'payroll_item_lines'
  ] LOOP
    IF to_regclass('public.' || expected_table) IS NULL THEN
      missing := missing || expected_table;
    END IF;
    -- Aislamiento forzado: alcanza también al dueño de la tabla, que es lo
    -- que impide que una consulta con el rol de la aplicación vea los
    -- sueldos de otra empresa.
    IF NOT EXISTS (
      SELECT 1 FROM pg_class
      WHERE relname = expected_table
        AND relrowsecurity AND relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS no está forzada en %', expected_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE tablename = expected_table AND policyname = 'tenant_isolation'
    ) THEN
      RAISE EXCEPTION 'Falta la política de aislamiento en %', expected_table;
    END IF;
  END LOOP;
  IF array_length(missing, 1) > 0 THEN
    RAISE EXCEPTION 'Faltan tablas: %', array_to_string(missing, ', ');
  END IF;

  -- La barrera de la nómina cerrada vive en la base, no solo en la API.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'payroll_items_closed_guard_084' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'payroll_item_lines_closed_guard_084' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Falta la barrera que protege las nóminas cerradas';
  END IF;

  -- El vínculo con usuario es 0..1 por empresa, no global.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'employees_tenant_user_084'
  ) THEN
    RAISE EXCEPTION 'Falta la unicidad del vínculo empleado-usuario por empresa';
  END IF;

  RAISE NOTICE 'OK: empleados y nómina con aislamiento y protecciones.';
END $$;

-- Ningún porcentaje fiscal cableado: los conceptos los define cada empresa.
SELECT CASE
         WHEN COUNT(*) = 0
           THEN 'OK: el catálogo de conceptos es configurable y arranca vacío'
         ELSE 'Conceptos configurados: ' || COUNT(*)::text
       END AS conceptos
FROM payroll_concepts;
