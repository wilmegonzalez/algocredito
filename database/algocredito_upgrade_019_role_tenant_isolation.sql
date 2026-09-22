BEGIN;

-- El rol base Cobrador conserva consulta de su cartera y registro de cobros,
-- pero no puede modificar los datos maestros de clientes por defecto.
DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE roles
    SET permissions = array_remove(permissions, 'clients.edit'),
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_id
      AND code = 'COLLECTOR'
      AND is_system = true
      AND permissions @> ARRAY['clients.edit']::text[];

    -- Versiones antiguas permitían nombres repetidos dentro de una empresa.
    -- Se conserva el primer rol y se desambiguan únicamente los duplicados
    -- visibles bajo el contexto RLS de esta empresa.
    WITH ranked_roles AS (
      SELECT id, name,
             row_number() OVER (
               PARTITION BY tenant_id, name
               ORDER BY is_owner DESC, is_system DESC, created_at, id
             ) AS duplicate_number
      FROM roles
      WHERE tenant_id = organization_id
    ),
    duplicates AS (
      SELECT id,
             ' [' || substr(replace(id::text, '-', ''), 1, 8) || ']' AS suffix
      FROM ranked_roles
      WHERE duplicate_number > 1
    )
    UPDATE roles r
    SET name = left(r.name, 69) || duplicates.suffix,
        updated_at = CURRENT_TIMESTAMP
    FROM duplicates
    WHERE r.tenant_id = organization_id
      AND r.id = duplicates.id;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'roles'::regclass
      AND conname = 'roles_tenant_id_name_key'
  ) THEN
    ALTER TABLE roles
      ADD CONSTRAINT roles_tenant_id_name_key UNIQUE (tenant_id, name);
  END IF;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (19, 'collector_permissions_and_tenant_role_name_isolation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
