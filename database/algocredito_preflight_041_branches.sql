\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 041 - preflight de sucursales'
\echo 'Este archivo no modifica datos persistentes.'

CREATE TEMP TABLE preflight_041_tenants (
  tenant_id uuid,
  tenant_name text,
  memberships bigint,
  clients bigint,
  loans bigint,
  payments bigint,
  legacy_branch_targets bigint,
  legacy_branch_goals bigint
);

DO $$
DECLARE
  tenant_record record;
BEGIN
  FOR tenant_record IN
    SELECT organization.id, organization.name
    FROM organizations AS organization
    ORDER BY organization.name
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);
    INSERT INTO preflight_041_tenants
    SELECT
      tenant_record.id,
      tenant_record.name,
      (SELECT COUNT(*) FROM memberships WHERE tenant_id = tenant_record.id),
      (SELECT COUNT(*) FROM clients WHERE tenant_id = tenant_record.id),
      (SELECT COUNT(*) FROM loans WHERE tenant_id = tenant_record.id),
      (SELECT COUNT(*) FROM payments WHERE tenant_id = tenant_record.id),
      (
        SELECT COUNT(*)
        FROM portfolio_targets
        WHERE tenant_id = tenant_record.id
          AND target_type = 'BRANCH'
      ),
      (
        SELECT COUNT(*)
        FROM collection_goals
        WHERE tenant_id = tenant_record.id
          AND scope_type = 'BRANCH'
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

\echo ''
\echo 'Tenants y registros que recibirán sucursal principal'
TABLE preflight_041_tenants;

\echo ''
\echo 'Tenants sin membresía: created_by quedará como creación del sistema'
SELECT tenant_id, tenant_name
FROM preflight_041_tenants
WHERE memberships = 0
ORDER BY tenant_name;

\echo ''
\echo 'El preflight es informativo. No borra ni renombra registros.'
