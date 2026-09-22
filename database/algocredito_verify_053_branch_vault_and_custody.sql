-- verify-mode: fixtures
--
-- Esta verificación **escribe filas de prueba** para ejercitar el esquema, así
-- que NO se ejecuta automáticamente sobre la base de producción: dejaría
-- clientes, sucursales o cuadres inventados entre los de verdad.
--
-- Se ejecuta a mano sobre una base desechable, o desde las pruebas del
-- backend, que levantan la suya.

\pset pager off
\echo 'AlgoCredito 053 - verificación de bóveda, custodia y denominaciones'

SELECT version, name
FROM schema_migrations
WHERE version = 53;

SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name = ANY(ARRAY[
    'currency_denominations',
    'cash_custody_policy_versions',
    'cash_branch_vaults',
    'cash_vault_movements',
    'cash_officer_custodies',
    'cash_cashier_sequences'
  ])
ORDER BY table_name;

SELECT currency, count(*) AS denominations
FROM currency_denominations
GROUP BY currency
ORDER BY currency;

SELECT tablename, policyname, permissive, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = ANY(ARRAY[
    'cash_custody_policy_versions',
    'cash_branch_vaults',
    'cash_vault_movements',
    'cash_officer_custodies',
    'cash_cashier_sequences'
  ])
ORDER BY tablename, policyname;

\echo 'Empresas sin política de custodia vigente (debe quedar vacío):'
CREATE TEMP TABLE verify_custody_policy_053 (
  tenant_id uuid PRIMARY KEY,
  has_current_policy boolean NOT NULL
);
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    INSERT INTO verify_custody_policy_053
    SELECT
      organization_record.id,
      EXISTS (
        SELECT 1 FROM cash_custody_policy_versions
        WHERE tenant_id = organization_record.id AND is_current = true
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
SELECT * FROM verify_custody_policy_053 WHERE NOT has_current_policy;
DROP TABLE verify_custody_policy_053;
