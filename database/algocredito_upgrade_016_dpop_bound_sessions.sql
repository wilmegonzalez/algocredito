BEGIN;

ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS key_thumbprint varchar(64),
  ADD COLUMN IF NOT EXISTS public_jwk jsonb,
  ADD COLUMN IF NOT EXISTS refresh_family_id uuid,
  ADD COLUMN IF NOT EXISTS current_refresh_token_hash char(64),
  ADD COLUMN IF NOT EXISTS refresh_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS dpop_nonce varchar(128),
  ADD COLUMN IF NOT EXISTS device_name varchar(160),
  ADD COLUMN IF NOT EXISTS last_ip_address inet;

CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_sessions_tenant_id
  ON auth_sessions(tenant_id, id);

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE auth_sessions
    SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP),
        revoked_reason = COALESCE(
          revoked_reason,
          'DPOP_MIGRATION_REAUTH_REQUIRED'
        )
    WHERE tenant_id = organization_id
      AND revoked_at IS NULL
      AND key_thumbprint IS NULL;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'auth_sessions_active_requires_dpop'
  ) THEN
    ALTER TABLE auth_sessions
      ADD CONSTRAINT auth_sessions_active_requires_dpop
      CHECK (
        revoked_at IS NOT NULL
        OR (
          key_thumbprint IS NOT NULL
          AND public_jwk IS NOT NULL
          AND refresh_family_id IS NOT NULL
          AND current_refresh_token_hash IS NOT NULL
          AND refresh_expires_at IS NOT NULL
          AND dpop_nonce IS NOT NULL
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'auth_sessions_public_jwk_object'
  ) THEN
    ALTER TABLE auth_sessions
      ADD CONSTRAINT auth_sessions_public_jwk_object
      CHECK (public_jwk IS NULL OR jsonb_typeof(public_jwk) = 'object');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  family_id uuid NOT NULL,
  token_hash char(64) NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  replaced_by_id uuid,
  created_ip_address inet,
  used_ip_address inet,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES auth_sessions(tenant_id, id)
    ON DELETE CASCADE,
  CHECK (expires_at > issued_at)
);

ALTER TABLE auth_refresh_tokens
  DROP CONSTRAINT IF EXISTS auth_refresh_tokens_replaced_by_fk;
ALTER TABLE auth_refresh_tokens
  ADD CONSTRAINT auth_refresh_tokens_replaced_by_fk
  FOREIGN KEY (tenant_id, replaced_by_id)
  REFERENCES auth_refresh_tokens(tenant_id, id);

CREATE TABLE IF NOT EXISTS dpop_proofs (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  jti uuid NOT NULL,
  proof_iat timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, session_id, jti),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES auth_sessions(tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_session
  ON auth_refresh_tokens(tenant_id, session_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_family
  ON auth_refresh_tokens(tenant_id, family_id);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_expiration
  ON auth_refresh_tokens(tenant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_dpop_proofs_expiration
  ON dpop_proofs(tenant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_key_thumbprint
  ON auth_sessions(tenant_id, key_thumbprint)
  WHERE revoked_at IS NULL;

DO $$
DECLARE
  secured_table text;
BEGIN
  FOREACH secured_table IN ARRAY ARRAY[
    'auth_refresh_tokens',
    'dpop_proofs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', secured_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', secured_table);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', secured_table);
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
VALUES (16, 'dpop_bound_access_and_rotating_refresh_sessions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
