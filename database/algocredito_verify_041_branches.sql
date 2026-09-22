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

CREATE TEMP TABLE verify_041_issues (
  tenant_id uuid,
  check_name text,
  affected bigint
);

DO $$
DECLARE
  tenant_record record;
  affected_count bigint;
BEGIN
  FOR tenant_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);

    SELECT COUNT(*) INTO affected_count
    FROM branches AS branch
    WHERE branch.tenant_id = tenant_record.id
      AND branch.is_main = true
      AND branch.status = 'ACTIVE'
      AND branch.archived_at IS NULL;
    IF affected_count <> 1 THEN
      INSERT INTO verify_041_issues
      VALUES (tenant_record.id, 'active_main_branch_count', affected_count);
    END IF;

    SELECT COUNT(*) INTO affected_count
    FROM clients AS client
    WHERE client.tenant_id = tenant_record.id
      AND (
        client.origin_branch_id IS NULL
        OR client.servicing_branch_id IS NULL
      );
    IF affected_count > 0 THEN
      INSERT INTO verify_041_issues
      VALUES (tenant_record.id, 'clients_without_branch', affected_count);
    END IF;

    SELECT COUNT(*) INTO affected_count
    FROM loans AS loan
    WHERE loan.tenant_id = tenant_record.id
      AND (
        loan.origin_branch_id IS NULL
        OR loan.servicing_branch_id IS NULL
      );
    IF affected_count > 0 THEN
      INSERT INTO verify_041_issues
      VALUES (tenant_record.id, 'loans_without_branch', affected_count);
    END IF;

    SELECT COUNT(*) INTO affected_count
    FROM memberships AS membership
    WHERE membership.tenant_id = tenant_record.id
      AND membership.is_active = true
      AND NOT EXISTS (
        SELECT 1
        FROM user_branch_assignments AS assignment
        WHERE assignment.tenant_id = membership.tenant_id
          AND assignment.user_id = membership.user_id
          AND assignment.revoked_at IS NULL
      );
    IF affected_count > 0 THEN
      INSERT INTO verify_041_issues
      VALUES (
        tenant_record.id,
        'active_memberships_without_branch',
        affected_count
      );
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

\echo 'Verificación 041: debe devolver cero filas'
TABLE verify_041_issues;

\echo 'Verificación 041: restricciones tenant-sucursal'
SELECT conrelid::regclass AS table_name, conname, convalidated
FROM pg_constraint
WHERE conname IN (
  'clients_origin_branch_tenant_fk_041',
  'clients_servicing_branch_tenant_fk_041',
  'loans_origin_branch_tenant_fk_041',
  'loans_servicing_branch_tenant_fk_041',
  'payments_collection_branch_tenant_fk_041'
)
ORDER BY conrelid::regclass::text, conname;

\echo 'Verificación 041 completada.'
