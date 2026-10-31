-- Autenticación exclusiva de Admin; historial anterior inmutable.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE platform_admin_passkeys (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_user_id uuid NOT NULL REFERENCES platform_admin_users(id),
 name varchar(80) NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
 credential_id text NOT NULL UNIQUE, public_key bytea NOT NULL,
 sign_count bigint NOT NULL DEFAULT 0 CHECK(sign_count>=0),
 transports text[] NOT NULL DEFAULT '{}', rp_id text NOT NULL,
 backup_eligible boolean NOT NULL, backup_state boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),last_used_at timestamptz,revoked_at timestamptz
);
CREATE INDEX platform_admin_passkeys_user ON platform_admin_passkeys(admin_user_id) WHERE revoked_at IS NULL;
CREATE TABLE platform_admin_webauthn_challenges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), challenge text NOT NULL UNIQUE,
 purpose text NOT NULL CHECK(purpose IN ('REGISTER','LOGIN','REAUTH')),
 binding_hash char(64) NOT NULL, rp_id text NOT NULL,
 admin_user_id uuid REFERENCES platform_admin_users(id),session_id uuid REFERENCES platform_admin_sessions(id),
 auth_version integer, expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 consumed_at timestamptz,
 CHECK((purpose='LOGIN' AND admin_user_id IS NULL AND session_id IS NULL AND auth_version IS NULL)
 OR (purpose<>'LOGIN' AND admin_user_id IS NOT NULL AND session_id IS NOT NULL AND auth_version IS NOT NULL))
);
CREATE INDEX platform_admin_webauthn_expiry ON platform_admin_webauthn_challenges(expires_at);
ALTER TABLE platform_admin_sessions ADD COLUMN strong_auth_method text
 CHECK(strong_auth_method IN ('PASSWORD_TOTP','PASSKEY'));
-- Las sesiones existentes activas solo podían provenir de contraseña+TOTP.
UPDATE platform_admin_sessions SET strong_auth_method='PASSWORD_TOTP' WHERE stage='ACTIVE';
INSERT INTO admin_schema_migrations(version,name) VALUES(2,'Administrative passkeys');
COMMIT;
