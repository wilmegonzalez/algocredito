-- verify-mode: fixtures
--
-- Esta verificación **escribe filas de prueba** para ejercitar el esquema, así
-- que NO se ejecuta automáticamente sobre la base de producción: dejaría
-- clientes, sucursales o cuadres inventados entre los de verdad.
--
-- Se ejecuta a mano sobre una base desechable, o desde las pruebas del
-- backend, que levantan la suya.

\pset pager off
\echo 'AlgoCredito 052 - verificación de cajero y oficial de caja'

SELECT version, name
FROM schema_migrations
WHERE version = 52;

SELECT count(*) AS cash_register_assignments_table
FROM pg_tables
WHERE schemaname = 'public' AND tablename = 'cash_register_assignments';

SELECT relrowsecurity, relforcerowsecurity
FROM pg_class
WHERE relname = 'cash_register_assignments';

SELECT count(*) AS cash_register_assignments_policies
FROM pg_policies
WHERE tablename = 'cash_register_assignments';

SELECT count(*) AS one_active_register_index
FROM pg_indexes
WHERE tablename = 'cash_register_assignments'
  AND indexname = 'cash_register_assignments_one_active_register_052';

SELECT count(*) AS one_active_cashier_index
FROM pg_indexes
WHERE tablename = 'cash_register_assignments'
  AND indexname = 'cash_register_assignments_one_active_cashier_052';

SELECT column_name, is_nullable, data_type
FROM information_schema.columns
WHERE table_name = 'cash_sessions' AND column_name = 'session_code';

SELECT conname
FROM pg_constraint
WHERE conrelid = 'cash_sessions'::regclass
  AND conname IN (
    'cash_sessions_session_code_format_052',
    'cash_sessions_session_code_unique_052'
  )
ORDER BY conname;

\echo 'Empresas sin perfil de cajero u oficial de caja (debe quedar vacío):'
CREATE TEMP TABLE verify_cash_roles_052 (
  tenant_id uuid PRIMARY KEY,
  has_cashier boolean NOT NULL,
  has_cash_officer boolean NOT NULL
);

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    INSERT INTO verify_cash_roles_052
    SELECT
      organization_record.id,
      EXISTS (
        SELECT 1 FROM roles
        WHERE tenant_id = organization_record.id AND code = 'CASHIER'
      ),
      EXISTS (
        SELECT 1 FROM roles
        WHERE tenant_id = organization_record.id AND code = 'CASH_OFFICER'
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

SELECT *
FROM verify_cash_roles_052
WHERE NOT has_cashier OR NOT has_cash_officer;

DROP TABLE verify_cash_roles_052;
