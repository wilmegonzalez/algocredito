-- AlgoCrédito 123: política de contraseña y duración de sesión por tenant.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS password_min_length integer NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS password_require_lowercase boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS password_require_uppercase boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS password_require_number boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS password_require_special boolean NOT NULL DEFAULT true;

ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_session_duration_check;
ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_max_session_duration_minutes_check;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_session_duration_check
  CHECK (max_session_duration_minutes BETWEEN 15 AND 1440);

ALTER TABLE memberships
  DROP CONSTRAINT IF EXISTS memberships_session_duration_check;
ALTER TABLE memberships
  DROP CONSTRAINT IF EXISTS memberships_preferred_session_duration_minutes_check;
ALTER TABLE memberships
  ADD CONSTRAINT memberships_session_duration_check
  CHECK (preferred_session_duration_minutes BETWEEN 15 AND 1440);

ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_password_min_length_123;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_password_min_length_123
  CHECK (password_min_length BETWEEN 8 AND 72);

INSERT INTO schema_migrations(version, name)
VALUES (123, 'tenant_password_session_policy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
