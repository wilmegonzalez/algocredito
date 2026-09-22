BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS password_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS auth_version integer NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_auth_version_positive'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_auth_version_positive CHECK (auth_version > 0);
  END IF;
END $$;

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE roles
    SET permissions = array_append(permissions, 'team.password.reset')
    WHERE tenant_id = organization_id
      AND code = 'ADMIN'
      AND NOT ('team.password.reset' = ANY(permissions));
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (5, 'password_reset_forced_change_and_session_versioning')
ON CONFLICT (version) DO NOTHING;

COMMIT;
