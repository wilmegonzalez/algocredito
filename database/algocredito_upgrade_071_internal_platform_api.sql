\set ON_ERROR_STOP on

BEGIN;

-- Suspensión administrativa separada de cualquier baja operativa previa.
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS platform_suspended_at timestamptz,
  ADD COLUMN IF NOT EXISTS platform_suspended_by uuid,
  ADD COLUMN IF NOT EXISTS platform_suspension_reason varchar(500);

ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_platform_suspension_state_071;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_platform_suspension_state_071 CHECK (
    (
      platform_suspended_at IS NULL
      AND platform_suspended_by IS NULL
      AND platform_suspension_reason IS NULL
    )
    OR (
      platform_suspended_at IS NOT NULL
      AND platform_suspended_by IS NOT NULL
      AND length(btrim(platform_suspension_reason)) BETWEEN 5 AND 500
      AND is_active = false
    )
  );

-- Cada concesión conserva inicio y final propios. Extensiones modifican solo
-- el período abierto y quedan además registradas en auditoría interna.
ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_tenant_id_id_key_071;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_tenant_id_id_key_071 UNIQUE (tenant_id, id);

CREATE TABLE IF NOT EXISTS subscription_trial_periods (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  grant_type varchar(40) NOT NULL,
  granted_by_external_actor uuid,
  reason varchar(500),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT subscription_trial_periods_tenant_fk_071
    FOREIGN KEY (tenant_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT subscription_trial_periods_subscription_fk_071
    FOREIGN KEY (tenant_id, subscription_id)
    REFERENCES subscriptions(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT subscription_trial_periods_dates_071 CHECK (ends_at > starts_at),
  CONSTRAINT subscription_trial_periods_grant_type_071 CHECK (
    grant_type IN ('INITIAL_REGISTRATION', 'LEGACY_BACKFILL', 'CONTROL_PLANE_REGRANT')
  ),
  CONSTRAINT subscription_trial_periods_external_grant_071 CHECK (
    (grant_type = 'CONTROL_PLANE_REGRANT'
      AND granted_by_external_actor IS NOT NULL
      AND length(btrim(reason)) BETWEEN 5 AND 500)
    OR (grant_type <> 'CONTROL_PLANE_REGRANT')
  ),
  CONSTRAINT subscription_trial_periods_closed_071 CHECK (
    closed_at IS NULL OR closed_at >= starts_at
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS subscription_trial_periods_one_open_071
  ON subscription_trial_periods (tenant_id)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS subscription_trial_periods_history_071
  ON subscription_trial_periods (tenant_id, starts_at DESC, id DESC);

INSERT INTO subscription_trial_periods (
  tenant_id, subscription_id, starts_at, ends_at, grant_type, closed_at
)
SELECT
  subscription.tenant_id,
  subscription.id,
  subscription.created_at,
  GREATEST(
    subscription.trial_ends_at,
    subscription.created_at + interval '1 second'
  ),
  'LEGACY_BACKFILL',
  CASE
    WHEN subscription.status = 'TRIALING'
      AND subscription.trial_ends_at > CURRENT_TIMESTAMP
      THEN NULL
    ELSE GREATEST(
      subscription.trial_ends_at,
      subscription.created_at + interval '1 second'
    )
  END
FROM subscriptions subscription
WHERE subscription.trial_ends_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM subscription_trial_periods period
    WHERE period.tenant_id = subscription.tenant_id
  );

ALTER TABLE subscription_trial_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_trial_periods FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON subscription_trial_periods;
CREATE POLICY tenant_isolation ON subscription_trial_periods
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- Nonces son globales porque autenticación ocurre antes de conocer tenant.
CREATE TABLE IF NOT EXISTS internal_platform_nonces (
  client_id varchar(120) NOT NULL,
  key_id varchar(120) NOT NULL,
  nonce uuid NOT NULL,
  request_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (client_id, key_id, nonce),
  CONSTRAINT internal_platform_nonce_expiry_071 CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS internal_platform_nonces_expiry_071
  ON internal_platform_nonces (expires_at);

-- Respuesta idempotente queda ligada a cliente, tenant, operación y huella.
CREATE TABLE IF NOT EXISTS internal_platform_idempotency (
  client_id varchar(120) NOT NULL,
  idempotency_key varchar(160) NOT NULL,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  operation varchar(100) NOT NULL,
  request_hash char(64) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'IN_PROGRESS',
  response_status integer,
  response_body jsonb,
  external_actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '90 days'),
  PRIMARY KEY (client_id, tenant_id, idempotency_key),
  CONSTRAINT internal_platform_idempotency_status_071 CHECK (
    status IN ('IN_PROGRESS', 'COMPLETED')
  ),
  CONSTRAINT internal_platform_idempotency_response_071 CHECK (
    (status = 'IN_PROGRESS'
      AND response_status IS NULL
      AND response_body IS NULL
      AND completed_at IS NULL)
    OR (status = 'COMPLETED'
      AND response_status BETWEEN 200 AND 299
      AND response_body IS NOT NULL
      AND completed_at IS NOT NULL)
  ),
  CONSTRAINT internal_platform_idempotency_expiry_071 CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS internal_platform_idempotency_tenant_071
  ON internal_platform_idempotency (tenant_id, created_at DESC);

ALTER TABLE internal_platform_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal_platform_idempotency FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON internal_platform_idempotency;
CREATE POLICY tenant_isolation ON internal_platform_idempotency
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- Auditoría M2M separada: permite registrar rechazos previos a conocer tenant.
CREATE TABLE IF NOT EXISTS internal_platform_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  client_id varchar(120),
  key_id varchar(120),
  external_actor_id uuid,
  action varchar(100) NOT NULL,
  outcome varchar(20) NOT NULL,
  reason varchar(500),
  idempotency_key varchar(160),
  request_id uuid NOT NULL,
  correlation_id uuid,
  ip_address inet,
  user_agent varchar(500),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT internal_platform_audit_outcome_071 CHECK (
    outcome IN ('SUCCESS', 'DENIED', 'FAILURE')
  ),
  CONSTRAINT internal_platform_audit_metadata_071 CHECK (
    jsonb_typeof(metadata) = 'object'
  )
);
CREATE INDEX IF NOT EXISTS internal_platform_audit_created_071
  ON internal_platform_audit_log (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS internal_platform_audit_tenant_071
  ON internal_platform_audit_log (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS internal_platform_audit_correlation_071
  ON internal_platform_audit_log (correlation_id)
  WHERE correlation_id IS NOT NULL;

INSERT INTO schema_migrations (version, name)
VALUES (71, 'internal_platform_control_plane_api')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
