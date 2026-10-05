-- Global authentication identities; no financial tables or tenant policies change.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS user_passkeys (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id),
 rp_id text NOT NULL CHECK(length(rp_id) BETWEEN 1 AND 253),
 credential_id text NOT NULL UNIQUE CHECK(length(credential_id) BETWEEN 1 AND 2048 AND credential_id ~ '^[A-Za-z0-9_-]+$'),
 public_key bytea NOT NULL CHECK(octet_length(public_key)>0),
 sign_count bigint NOT NULL DEFAULT 0 CHECK(sign_count BETWEEN 0 AND 4294967295),
 transports text[] NOT NULL DEFAULT '{}',
 backup_eligible boolean NOT NULL,
 backup_state boolean NOT NULL CHECK(NOT backup_state OR backup_eligible),
 aaguid uuid,
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 last_used_at timestamptz,
 revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS user_passkeys_active_146 ON user_passkeys(user_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS webauthn_challenges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 purpose text NOT NULL CHECK(purpose IN ('REGISTER','LOGIN','STEP_UP','SELECT')),
 challenge text NOT NULL UNIQUE,
 rp_id text NOT NULL,
 key_thumbprint text NOT NULL,
 user_id uuid REFERENCES users(id),
 session_id uuid,
 auth_version integer,
 passkey_id uuid REFERENCES user_passkeys(id),
 verified_at timestamptz,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT webauthn_challenge_binding_146 CHECK(
  (purpose='LOGIN' AND user_id IS NULL AND session_id IS NULL AND passkey_id IS NULL)
  OR (purpose IN ('REGISTER','STEP_UP') AND user_id IS NOT NULL AND session_id IS NOT NULL AND auth_version IS NOT NULL)
  OR (purpose='SELECT' AND user_id IS NOT NULL AND passkey_id IS NOT NULL AND verified_at IS NOT NULL AND auth_version IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS webauthn_challenges_expiry_146 ON webauthn_challenges(expires_at);
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS auth_method text NOT NULL DEFAULT 'LEGACY';
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS phishing_resistant boolean NOT NULL DEFAULT false;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS strong_authenticated_at timestamptz;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS strong_auth_method text;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS passkey_id uuid REFERENCES user_passkeys(id);
ALTER TABLE auth_sessions DROP CONSTRAINT IF EXISTS auth_session_assurance_146;
  ALTER TABLE auth_sessions ADD CONSTRAINT auth_session_assurance_146 CHECK(
   auth_method IN ('LEGACY','PASSWORD','PASSWORD_TOTP','PASSWORD_RECOVERY_CODE','PASSKEY')
   AND (NOT phishing_resistant OR (auth_method='PASSKEY' AND passkey_id IS NOT NULL AND mfa_verified_at IS NOT NULL))
   AND (strong_auth_method IS NULL OR strong_auth_method IN ('PASSWORD_TOTP','PASSKEY'))
   AND ((strong_authenticated_at IS NULL) = (strong_auth_method IS NULL)));

REVOKE ALL ON user_passkeys,webauthn_challenges FROM PUBLIC;
INSERT INTO schema_migrations(version,name) VALUES(146,'passkeys') ON CONFLICT(version) DO NOTHING;
COMMIT;
