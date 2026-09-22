BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS require_mfa_for_all_users boolean NOT NULL DEFAULT false;

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mfa_enrollment_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mfa_secret_ciphertext bytea,
  ADD COLUMN IF NOT EXISTS mfa_secret_iv bytea,
  ADD COLUMN IF NOT EXISTS mfa_secret_auth_tag bytea,
  ADD COLUMN IF NOT EXISTS mfa_key_version integer,
  ADD COLUMN IF NOT EXISTS mfa_pending_secret_ciphertext bytea,
  ADD COLUMN IF NOT EXISTS mfa_pending_secret_iv bytea,
  ADD COLUMN IF NOT EXISTS mfa_pending_secret_auth_tag bytea,
  ADD COLUMN IF NOT EXISTS mfa_pending_key_version integer,
  ADD COLUMN IF NOT EXISTS mfa_enabled_at timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_last_used_at timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_last_totp_counter bigint,
  ADD COLUMN IF NOT EXISTS mfa_failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS mfa_locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_last_reset_at timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_last_reset_by uuid;

ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS mfa_verified_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'memberships'::regclass
      AND conname = 'memberships_mfa_secret_complete'
  ) THEN
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_mfa_secret_complete CHECK (
        (
          mfa_secret_ciphertext IS NULL
          AND mfa_secret_iv IS NULL
          AND mfa_secret_auth_tag IS NULL
          AND mfa_key_version IS NULL
        )
        OR (
          mfa_secret_ciphertext IS NOT NULL
          AND mfa_secret_iv IS NOT NULL
          AND mfa_secret_auth_tag IS NOT NULL
          AND mfa_key_version IS NOT NULL
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'memberships'::regclass
      AND conname = 'memberships_mfa_enabled_has_secret'
  ) THEN
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_mfa_enabled_has_secret CHECK (
        NOT mfa_enabled OR mfa_secret_ciphertext IS NOT NULL
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'memberships'::regclass
      AND conname = 'memberships_mfa_pending_secret_complete'
  ) THEN
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_mfa_pending_secret_complete CHECK (
        (
          mfa_pending_secret_ciphertext IS NULL
          AND mfa_pending_secret_iv IS NULL
          AND mfa_pending_secret_auth_tag IS NULL
          AND mfa_pending_key_version IS NULL
        )
        OR (
          mfa_pending_secret_ciphertext IS NOT NULL
          AND mfa_pending_secret_iv IS NOT NULL
          AND mfa_pending_secret_auth_tag IS NOT NULL
          AND mfa_pending_key_version IS NOT NULL
        )
      );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  code_hash varchar(100) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES memberships(tenant_id, id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mfa_preauth_challenges (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  user_id uuid NOT NULL,
  purpose varchar(24) NOT NULL,
  key_thumbprint varchar(64) NOT NULL,
  public_jwk jsonb NOT NULL,
  device_name varchar(160),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  ip_address inet,
  user_agent varchar(500),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES memberships(tenant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT mfa_preauth_challenges_tenant_user_fk
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships(tenant_id, user_id)
    ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CHECK (purpose IN ('VERIFY', 'ENROLLMENT')),
  CHECK (expires_at > created_at),
  CHECK (jsonb_typeof(public_jwk) = 'object')
);

CREATE TABLE IF NOT EXISTS security_notifications (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  type varchar(80) NOT NULL,
  message varchar(500) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT security_notifications_tenant_user_fk
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships(tenant_id, user_id)
    ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'mfa_preauth_challenges'::regclass
      AND conname = 'mfa_preauth_challenges_tenant_user_fk'
  ) THEN
    ALTER TABLE mfa_preauth_challenges
      ADD CONSTRAINT mfa_preauth_challenges_tenant_user_fk
      FOREIGN KEY (tenant_id, user_id)
      REFERENCES memberships(tenant_id, user_id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'security_notifications'::regclass
      AND conname = 'security_notifications_tenant_user_fk'
  ) THEN
    ALTER TABLE security_notifications
      ADD CONSTRAINT security_notifications_tenant_user_fk
      FOREIGN KEY (tenant_id, user_id)
      REFERENCES memberships(tenant_id, user_id)
      ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_mfa_recovery_codes_membership
  ON mfa_recovery_codes(tenant_id, membership_id)
  WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mfa_challenges_expiration
  ON mfa_preauth_challenges(tenant_id, expires_at)
  WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_security_notifications_user
  ON security_notifications(tenant_id, user_id, created_at DESC);

DO $$
DECLARE
  secured_table text;
BEGIN
  FOREACH secured_table IN ARRAY ARRAY[
    'mfa_recovery_codes',
    'mfa_preauth_challenges',
    'security_notifications'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', secured_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', secured_table);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', secured_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )',
      secured_table
    );
  END LOOP;
END $$;

-- Los permisos sensibles no se incorporan al rol ADMIN. El OWNER mantiene "*"
-- y puede concederlos expresamente a un rol de su propia empresa desde la UI.
INSERT INTO schema_migrations (version, name)
VALUES (21, 'tenant_totp_mfa_preauth_and_recovery')
ON CONFLICT (version) DO NOTHING;

COMMIT;
