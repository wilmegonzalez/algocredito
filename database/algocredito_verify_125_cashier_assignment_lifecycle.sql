-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
DECLARE
  empresa record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version = 125 OR (version > 125 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 125: migración no registrada';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE tablename = 'cash_register_assignments'
      AND indexname = 'cash_register_assignments_one_active_cashier_125'
      AND indexdef LIKE '%(tenant_id, cashier_user_id)%'
      AND indexdef LIKE '%ACTIVE%'
  ) THEN
    RAISE EXCEPTION 'FALLO 125: falta unicidad global del cajero activo';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'cash_register_assignments_one_active_cashier_052'
  ) THEN
    RAISE EXCEPTION 'FALLO 125: sigue vigente la unicidad antigua por moneda';
  END IF;
  FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    IF EXISTS (
      SELECT 1 FROM cash_register_assignments
      WHERE tenant_id = empresa.id AND status = 'ACTIVE'
      GROUP BY cashier_user_id HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'FALLO 125: cajero con más de una caja activa';
    END IF;
  END LOOP;
END
$$;

SELECT 'VERIFY 125 OK' AS resultado;
