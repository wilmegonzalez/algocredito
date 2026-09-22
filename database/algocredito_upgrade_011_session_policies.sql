BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS max_session_duration_minutes integer NOT NULL DEFAULT 240,
  ADD COLUMN IF NOT EXISTS access_schedule_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS access_start_time time without time zone NOT NULL DEFAULT '08:00',
  ADD COLUMN IF NOT EXISTS access_end_time time without time zone NOT NULL DEFAULT '18:00',
  ADD COLUMN IF NOT EXISTS access_days smallint[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5]::smallint[];

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS preferred_session_duration_minutes integer NOT NULL DEFAULT 240;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_session_duration_check
    CHECK (max_session_duration_minutes BETWEEN 60 AND 480);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_access_schedule_time_check
    CHECK (access_start_time <> access_end_time);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_access_days_check
    CHECK (
      cardinality(access_days) BETWEEN 1 AND 7
      AND access_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE memberships
    ADD CONSTRAINT memberships_session_duration_check
    CHECK (preferred_session_duration_minutes BETWEEN 60 AND 480);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION enforce_membership_session_duration()
RETURNS trigger AS $$
DECLARE
  organization_maximum integer;
BEGIN
  SELECT max_session_duration_minutes
  INTO organization_maximum
  FROM organizations
  WHERE id = NEW.tenant_id;

  IF organization_maximum IS NULL THEN
    RAISE EXCEPTION 'No existe la empresa asociada a la membresía.';
  END IF;

  IF NEW.preferred_session_duration_minutes > organization_maximum THEN
    RAISE EXCEPTION
      'La duración de sesión elegida (%) supera el máximo de la empresa (%).',
      NEW.preferred_session_duration_minutes,
      organization_maximum
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS memberships_session_duration_policy ON memberships;
CREATE TRIGGER memberships_session_duration_policy
BEFORE INSERT OR UPDATE OF tenant_id, preferred_session_duration_minutes
ON memberships
FOR EACH ROW EXECUTE FUNCTION enforce_membership_session_duration();

CREATE OR REPLACE FUNCTION clamp_membership_session_duration()
RETURNS trigger AS $$
BEGIN
  IF NEW.max_session_duration_minutes < OLD.max_session_duration_minutes THEN
    UPDATE memberships
    SET preferred_session_duration_minutes = LEAST(
      preferred_session_duration_minutes,
      NEW.max_session_duration_minutes
    )
    WHERE tenant_id = NEW.id
      AND preferred_session_duration_minutes > NEW.max_session_duration_minutes;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS organizations_session_duration_policy ON organizations;
CREATE TRIGGER organizations_session_duration_policy
BEFORE UPDATE OF max_session_duration_minutes
ON organizations
FOR EACH ROW EXECUTE FUNCTION clamp_membership_session_duration();

UPDATE memberships m
SET preferred_session_duration_minutes = LEAST(
  preferred_session_duration_minutes,
  o.max_session_duration_minutes
)
FROM organizations o
WHERE o.id = m.tenant_id
  AND m.preferred_session_duration_minutes > o.max_session_duration_minutes;

INSERT INTO schema_migrations (version, name)
VALUES (11, 'configurable_session_duration_and_access_schedule')
ON CONFLICT (version) DO NOTHING;

COMMIT;
