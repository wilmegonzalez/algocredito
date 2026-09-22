BEGIN;

CREATE TABLE IF NOT EXISTS access_schedules (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  description varchar(300),
  restrictions_enabled boolean NOT NULL DEFAULT true,
  access_start_time time without time zone NOT NULL DEFAULT '08:00',
  access_end_time time without time zone NOT NULL DEFAULT '18:00',
  access_days smallint[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5]::smallint[],
  allow_holidays boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (access_start_time <> access_end_time),
  CHECK (
    cardinality(access_days) BETWEEN 1 AND 7
    AND access_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
  )
);

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS default_access_schedule_id uuid;

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS access_schedule_id uuid,
  ADD COLUMN IF NOT EXISTS bypass_schedule_restrictions boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_tenant_membership
  ON memberships(tenant_id, id);

CREATE TABLE IF NOT EXISTS access_schedule_exceptions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  name varchar(120) NOT NULL,
  reason varchar(500),
  valid_from date NOT NULL,
  valid_until date NOT NULL,
  access_start_time time without time zone NOT NULL,
  access_end_time time without time zone NOT NULL,
  access_days smallint[] NOT NULL,
  allow_holidays boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES memberships(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (valid_until >= valid_from),
  CHECK (access_start_time <> access_end_time),
  CHECK (
    cardinality(access_days) BETWEEN 1 AND 7
    AND access_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
  )
);

DO $$
DECLARE
  organization_id uuid;
  default_schedule_id uuid;
  owner_user_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);

    SELECT m.user_id
    INTO owner_user_id
    FROM memberships m
    JOIN roles r
      ON r.id = m.role_id
     AND r.tenant_id = m.tenant_id
    WHERE m.tenant_id = organization_id
      AND m.is_active = true
      AND r.is_owner = true
    LIMIT 1;

    SELECT default_access_schedule_id
    INTO default_schedule_id
    FROM organizations
    WHERE id = organization_id;

    IF default_schedule_id IS NULL THEN
      INSERT INTO access_schedules (
        tenant_id, name, description, restrictions_enabled,
        access_start_time, access_end_time, access_days,
        allow_holidays, is_active, created_by
      )
      SELECT
        o.id,
        'Horario predeterminado',
        'Horario general migrado desde las políticas de la empresa.',
        o.access_schedule_enabled,
        o.access_start_time,
        o.access_end_time,
        o.access_days,
        true,
        true,
        owner_user_id
      FROM organizations o
      WHERE o.id = organization_id
      RETURNING id INTO default_schedule_id;

      UPDATE organizations
      SET default_access_schedule_id = default_schedule_id
      WHERE id = organization_id;
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'organizations_default_access_schedule_fk'
  ) THEN
    ALTER TABLE organizations
      ADD CONSTRAINT organizations_default_access_schedule_fk
      FOREIGN KEY (id, default_access_schedule_id)
      REFERENCES access_schedules(tenant_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'memberships_access_schedule_fk'
  ) THEN
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_access_schedule_fk
      FOREIGN KEY (tenant_id, access_schedule_id)
      REFERENCES access_schedules(tenant_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'memberships_bypass_admin_only'
  ) THEN
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_bypass_admin_only
      CHECK (
        bypass_schedule_restrictions = false
        OR role = 'ADMIN'::member_role
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_access_schedules_tenant_active
  ON access_schedules(tenant_id, is_active, name);
CREATE INDEX IF NOT EXISTS idx_memberships_access_schedule
  ON memberships(tenant_id, access_schedule_id);
CREATE INDEX IF NOT EXISTS idx_schedule_exceptions_member_dates
  ON access_schedule_exceptions(
    tenant_id, membership_id, valid_from, valid_until
  )
  WHERE is_active = true;

DROP TRIGGER IF EXISTS access_schedules_updated_at ON access_schedules;
CREATE TRIGGER access_schedules_updated_at
BEFORE UPDATE ON access_schedules
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS access_schedule_exceptions_updated_at
ON access_schedule_exceptions;
CREATE TRIGGER access_schedule_exceptions_updated_at
BEFORE UPDATE ON access_schedule_exceptions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
DECLARE
  secured_table text;
BEGIN
  FOREACH secured_table IN ARRAY ARRAY[
    'access_schedules',
    'access_schedule_exceptions'
  ]
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ENABLE ROW LEVEL SECURITY',
      secured_table
    );
    EXECUTE format(
      'ALTER TABLE %I FORCE ROW LEVEL SECURITY',
      secured_table
    );
    EXECUTE format(
      'DROP POLICY IF EXISTS tenant_isolation ON %I',
      secured_table
    );
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(
           current_setting(''app.tenant_id'', true),
           ''''
         )::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(
           current_setting(''app.tenant_id'', true),
           ''''
         )::uuid
       )',
      secured_table
    );
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (14, 'reusable_access_schedules_exceptions_and_owner_bypass')
ON CONFLICT (version) DO NOTHING;

COMMIT;
