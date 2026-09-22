BEGIN;

-- El upgrade 018 intentaba añadir payments.void con una actualización global.
-- Como roles tiene RLS forzado, esa consulta no veía ningún rol sin establecer
-- app.tenant_id. Esta reparación recorre cada empresa con su contexto RLS.
DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);

    UPDATE roles
    SET permissions = ARRAY(
          SELECT DISTINCT permission
          FROM unnest(
            permissions || ARRAY['payments.void']::text[]
          ) AS permission
          ORDER BY permission
        ),
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_id
      AND code = 'ADMIN'
      AND is_system = true
      AND NOT permissions @> ARRAY['payments.void']::text[];
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (20, 'repair_admin_payment_void_permission_under_tenant_rls')
ON CONFLICT (version) DO NOTHING;

COMMIT;
