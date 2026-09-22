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

\echo 'Verificación AlgoCredito 049 - caja y conciliación'

SELECT version, name
FROM schema_migrations
WHERE version IN (48, 49)
ORDER BY version;

SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name = ANY(ARRAY[
    'cash_settings',
    'tenant_payment_methods',
    'cash_registers',
    'cash_sessions',
    'cash_movements',
    'cash_session_closures',
    'cash_session_closure_lines',
    'cash_reconciliation_differences',
    'cash_post_closure_adjustments'
  ])
ORDER BY table_name;

SELECT column_name, data_type, udt_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'payments'
  AND column_name = ANY(ARRAY[
    'cash_session_id',
    'cash_register_id',
    'payment_channel',
    'cash_link_status',
    'synchronized_at'
  ])
ORDER BY column_name;

CREATE TEMP TABLE verify_cash_tenants_049 (
  tenant_id uuid PRIMARY KEY,
  active_branches integer NOT NULL,
  active_registers integer NOT NULL,
  payment_methods integer NOT NULL
);

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    PERFORM set_config('app.branch_scope_enabled', 'true', true);
    PERFORM set_config('app.branch_all', 'true', true);
    INSERT INTO verify_cash_tenants_049
    SELECT
      organization_record.id,
      (
        SELECT count(*)::integer
        FROM branches AS branch
        WHERE branch.tenant_id = organization_record.id
          AND branch.status = 'ACTIVE'
      ),
      (
        SELECT count(*)::integer
        FROM cash_registers AS register
        WHERE register.tenant_id = organization_record.id
          AND register.status = 'ACTIVE'
      ),
      (
        SELECT count(*)::integer
        FROM tenant_payment_methods AS method
        WHERE method.tenant_id = organization_record.id
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.branch_all', 'false', true);
END
$$;

SELECT *
FROM verify_cash_tenants_049
ORDER BY tenant_id;

DROP TABLE verify_cash_tenants_049;

SELECT tablename, policyname, permissive, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = ANY(ARRAY[
    'cash_registers',
    'cash_sessions',
    'cash_movements',
    'cash_session_closures',
    'cash_session_closure_lines',
    'cash_reconciliation_differences',
    'cash_post_closure_adjustments'
  ])
ORDER BY tablename, policyname;
