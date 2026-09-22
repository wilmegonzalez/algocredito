-- PrestaFlow 058: un usuario puede tener varios roles a la vez (Cajero +
-- Servicio al cliente, Oficial de caja + Supervisor, Administrador + Auditor).
-- La relación pasa a ser muchos-a-muchos en membership_roles; los permisos
-- efectivos son la unión de todos sus roles, resuelta en PostgreSQL.
--
-- `memberships.role_id` se conserva como rol principal: es la referencia que
-- ya usan la sesión, la jerarquía de asignación y todo el código existente.
-- Nada de esto toca el tipo operativo: asignar un rol nunca cambia el perfil
-- operativo, y el perfil nunca concede permisos.
BEGIN;

CREATE TABLE IF NOT EXISTS membership_roles (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role_id uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  assigned_by uuid,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT membership_roles_unique_058
    UNIQUE (tenant_id, membership_id, role_id),
  CONSTRAINT membership_roles_membership_fk_058
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES memberships(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT membership_roles_role_fk_058
    FOREIGN KEY (tenant_id, role_id)
    REFERENCES roles(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT membership_roles_assigned_by_membership_fk_058
    FOREIGN KEY (tenant_id, assigned_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT
);

-- Exactamente un rol principal por membresía: el que conserva
-- memberships.role_id y el que ve la sesión.
CREATE UNIQUE INDEX IF NOT EXISTS membership_roles_one_primary_058
  ON membership_roles (tenant_id, membership_id)
  WHERE is_primary = true;

CREATE INDEX IF NOT EXISTS membership_roles_by_role_058
  ON membership_roles (tenant_id, role_id);
CREATE INDEX IF NOT EXISTS membership_roles_by_user_058
  ON membership_roles (tenant_id, user_id);

-- Respaldo: cada membresía existente conserva su rol actual como principal.
DO $backfill$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    INSERT INTO membership_roles (
      tenant_id, membership_id, user_id, role_id, is_primary
    )
    SELECT membership.tenant_id, membership.id, membership.user_id,
           membership.role_id, true
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND membership.role_id IS NOT NULL
    ON CONFLICT (tenant_id, membership_id, role_id) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$backfill$;

-- Mantiene sincronizado el rol principal cuando cambia memberships.role_id,
-- para que ninguna ruta antigua deje la tabla puente incoherente.
CREATE OR REPLACE FUNCTION sync_primary_membership_role_058() RETURNS trigger AS $$
BEGIN
  IF NEW.role_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id THEN
    RETURN NEW;
  END IF;
  UPDATE membership_roles
    SET is_primary = false
    WHERE tenant_id = NEW.tenant_id
      AND membership_id = NEW.id
      AND role_id <> NEW.role_id
      AND is_primary = true;
  INSERT INTO membership_roles (
    tenant_id, membership_id, user_id, role_id, is_primary
  ) VALUES (
    NEW.tenant_id, NEW.id, NEW.user_id, NEW.role_id, true
  )
  ON CONFLICT (tenant_id, membership_id, role_id)
    DO UPDATE SET is_primary = true;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sync_primary_membership_role_058 ON memberships;
CREATE TRIGGER sync_primary_membership_role_058
AFTER INSERT OR UPDATE OF role_id ON memberships
FOR EACH ROW EXECUTE FUNCTION sync_primary_membership_role_058();

/**
 * Permisos efectivos: la unión de todos los roles del usuario. El comodín '*'
 * del propietario se conserva tal cual. Nunca deduce nada del tipo operativo:
 * ser Cajero u Oficial de caja no otorga ni un permiso.
 */
CREATE OR REPLACE FUNCTION membership_effective_permissions_058(
  p_tenant_id uuid,
  p_membership_id uuid
) RETURNS text[] AS $$
  SELECT coalesce(array_agg(DISTINCT permission), '{}'::text[])
  FROM (
    SELECT unnest(role.permissions) AS permission
    FROM membership_roles AS link
    JOIN roles AS role
      ON role.tenant_id = link.tenant_id AND role.id = link.role_id
    WHERE link.tenant_id = p_tenant_id AND link.membership_id = p_membership_id

    UNION

    SELECT unnest(role.permissions)
    FROM memberships AS membership
    JOIN roles AS role
      ON role.tenant_id = membership.tenant_id AND role.id = membership.role_id
    WHERE membership.tenant_id = p_tenant_id AND membership.id = p_membership_id
  ) AS permissions;
$$ LANGUAGE sql STABLE;

ALTER TABLE membership_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON membership_roles;
CREATE POLICY tenant_isolation ON membership_roles
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

INSERT INTO schema_migrations (version, name)
VALUES (58, 'membership_multiple_roles')
ON CONFLICT (version) DO NOTHING;

COMMIT;
