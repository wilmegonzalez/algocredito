-- READ ONLY: una persona no puede conservar dos cajas activas, ni siquiera
-- en monedas distintas. RLS permanece activa y se revisa tenant por tenant.
\set ON_ERROR_STOP on

DO $$
DECLARE
  empresa record;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    IF EXISTS (
      SELECT 1
      FROM cash_register_assignments
      WHERE tenant_id = empresa.id AND status = 'ACTIVE'
      GROUP BY cashier_user_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION
        'PREFLIGHT 125: empresa % tiene cajeros con más de una caja activa',
        empresa.id;
    END IF;
  END LOOP;
END
$$;

SELECT 'PREFLIGHT 125 OK' AS resultado;
