ALTER TYPE member_role ADD VALUE IF NOT EXISTS 'CUSTOM';

BEGIN;

CREATE TABLE IF NOT EXISTS roles (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code varchar(60) NOT NULL,
  name varchar(80) NOT NULL,
  description varchar(240),
  permissions text[] NOT NULL DEFAULT '{}'::text[],
  is_system boolean NOT NULL DEFAULT false,
  is_owner boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (code ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  CHECK (NOT is_owner OR code = 'OWNER')
);

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS role_id uuid;

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);

    INSERT INTO roles
      (tenant_id, code, name, description, permissions, is_system, is_owner)
    VALUES
      (
        organization_id, 'OWNER', 'Propietario',
        'Control total de la empresa, la suscripción y el equipo.',
        ARRAY['*']::text[], true, true
      ),
      (
        organization_id, 'ADMIN', 'Administrador',
        'Administra clientes, préstamos, cobros y usuarios.',
        ARRAY[
          'dashboard.view', 'clients.view', 'clients.create', 'clients.edit',
          'loans.view', 'loans.create', 'payments.view', 'payments.create',
          'team.view', 'team.manage', 'roles.view', 'subscription.view'
        ]::text[], true, false
      ),
      (
        organization_id, 'COLLECTOR', 'Cobrador',
        'Consulta clientes y préstamos, y registra cobros.',
        ARRAY[
          'dashboard.view', 'clients.view', 'clients.create',
          'loans.view', 'payments.view', 'payments.create'
        ]::text[], true, false
      ),
      (
        organization_id, 'VIEWER', 'Consulta',
        'Acceso de solo lectura a la operación.',
        ARRAY[
          'dashboard.view', 'clients.view', 'loans.view', 'payments.view'
        ]::text[], true, false
      )
    ON CONFLICT (tenant_id, code) DO NOTHING;

    UPDATE memberships m
    SET role_id = r.id
    FROM roles r
    WHERE m.tenant_id = organization_id
      AND r.tenant_id = m.tenant_id
      AND r.code = m.role::text
      AND m.role_id IS NULL;
  END LOOP;
END $$;

ALTER TABLE memberships ALTER COLUMN role_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'memberships_tenant_role_fk'
  ) THEN
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_tenant_role_fk
      FOREIGN KEY (tenant_id, role_id)
      REFERENCES roles(tenant_id, id);
  END IF;
END $$;

DROP INDEX IF EXISTS idx_memberships_one_active_owner;
CREATE UNIQUE INDEX idx_memberships_one_active_owner
  ON memberships(tenant_id)
  WHERE role = 'OWNER';
CREATE INDEX IF NOT EXISTS idx_roles_tenant_name ON roles(tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_memberships_role_id ON memberships(role_id);

DROP TRIGGER IF EXISTS roles_updated_at ON roles;
CREATE TRIGGER roles_updated_at BEFORE UPDATE ON roles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON roles;
CREATE POLICY tenant_isolation ON roles
USING (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
)
WITH CHECK (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
);

INSERT INTO schema_migrations (version, name)
VALUES (4, 'tenant_roles_custom_permissions_and_owner_transfer')
ON CONFLICT (version) DO NOTHING;

COMMIT;
