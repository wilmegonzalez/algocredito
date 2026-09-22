BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_tenant_id_user
  ON memberships(tenant_id, id, user_id);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  user_id uuid NOT NULL,
  auth_version integer NOT NULL CHECK (auth_version > 0),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at timestamptz,
  revoked_reason varchar(80),
  ip_address inet,
  user_agent varchar(500),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, membership_id, user_id)
    REFERENCES memberships(tenant_id, id, user_id)
    ON DELETE CASCADE,
  CHECK (expires_at > issued_at),
  CHECK (
    (revoked_at IS NULL AND revoked_reason IS NULL)
    OR
    (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_active_user
  ON auth_sessions(tenant_id, user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiration
  ON auth_sessions(tenant_id, expires_at);

ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON auth_sessions;
CREATE POLICY tenant_isolation ON auth_sessions
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

INSERT INTO schema_migrations (version, name)
VALUES (12, 'revocable_jwt_session_registry')
ON CONFLICT (version) DO NOTHING;

COMMIT;
