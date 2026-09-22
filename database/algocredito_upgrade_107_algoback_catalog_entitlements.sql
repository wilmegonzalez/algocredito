-- AlgoCredito 107: catálogo AlgoBack, mapping explícito y entitlements confirmados.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS algoback_plan_catalog_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  sync_status varchar(16) NOT NULL DEFAULT 'NEVER',
  catalog_fingerprint char(64),
  fetched_at timestamptz,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error_code varchar(80),
  lease_owner uuid,
  lease_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT algoback_plan_catalog_state_status_107
    CHECK (sync_status IN ('NEVER','SUCCEEDED','FAILED')),
  CONSTRAINT algoback_plan_catalog_state_fingerprint_107
    CHECK (catalog_fingerprint IS NULL OR catalog_fingerprint ~ '^[a-f0-9]{64}$'),
  CONSTRAINT algoback_plan_catalog_state_error_107
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
  CONSTRAINT algoback_plan_catalog_state_lease_107 CHECK (
    (lease_owner IS NULL) = (lease_expires_at IS NULL)
  ),
  CONSTRAINT algoback_plan_catalog_state_success_107 CHECK (
    last_success_at IS NULL OR (catalog_fingerprint IS NOT NULL AND fetched_at IS NOT NULL)
  )
);
INSERT INTO algoback_plan_catalog_state(singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS algoback_plan_catalog (
  external_plan_code varchar(32) PRIMARY KEY,
  name varchar(120) NOT NULL,
  currency char(3) NOT NULL,
  price_monthly numeric(12,2) NOT NULL,
  price_yearly_per_month numeric(12,2) NOT NULL,
  max_users integer,
  max_clients integer,
  max_active_loans integer,
  max_branches integer,
  max_loan_products integer,
  included_features text[] NOT NULL,
  enabled_modules text[] NOT NULL DEFAULT '{}'::text[],
  catalog_fingerprint char(64) NOT NULL,
  fetched_at timestamptz NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT algoback_plan_catalog_code_107 CHECK (
    external_plan_code IN ('emprendedor','profesional','empresarial')
  ),
  CONSTRAINT algoback_plan_catalog_currency_107 CHECK (currency = 'USD'),
  CONSTRAINT algoback_plan_catalog_prices_107 CHECK (
    price_monthly > 0 AND price_yearly_per_month > 0
    AND price_yearly_per_month <= price_monthly
  ),
  CONSTRAINT algoback_plan_catalog_limits_107 CHECK (
    (max_users IS NULL OR max_users > 0)
    AND (max_clients IS NULL OR max_clients > 0)
    AND (max_active_loans IS NULL OR max_active_loans > 0)
    AND (max_branches IS NULL OR max_branches > 0)
    AND (max_loan_products IS NULL OR max_loan_products > 0)
  ),
  CONSTRAINT algoback_plan_catalog_features_107 CHECK (
    array_position(included_features, NULL) IS NULL
  ),
  CONSTRAINT algoback_plan_catalog_modules_107 CHECK (
    enabled_modules <@ ARRAY[
      'accounting','payroll','employees','collections','portfolio','cash'
    ]::text[] AND array_position(enabled_modules, NULL) IS NULL
  ),
  CONSTRAINT algoback_plan_catalog_fingerprint_107 CHECK (
    catalog_fingerprint ~ '^[a-f0-9]{64}$'
  )
);
CREATE INDEX IF NOT EXISTS algoback_plan_catalog_active_price_107
  ON algoback_plan_catalog(is_active, price_monthly, external_plan_code);

CREATE TABLE IF NOT EXISTS algoback_plan_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  local_plan_id uuid NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  external_plan_code varchar(32) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'ACTIVE',
  mapping_reason varchar(240) NOT NULL,
  assigned_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT algoback_plan_mappings_code_107 CHECK (
    external_plan_code IN ('emprendedor','profesional','empresarial')
  ),
  CONSTRAINT algoback_plan_mappings_status_107 CHECK (
    status IN ('ACTIVE','REVOKED')
  ),
  CONSTRAINT algoback_plan_mappings_lifecycle_107 CHECK (
    (status = 'ACTIVE' AND revoked_at IS NULL)
    OR (status = 'REVOKED' AND revoked_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS algoback_plan_mappings_local_active_107
  ON algoback_plan_mappings(local_plan_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS algoback_plan_mappings_external_active_107
  ON algoback_plan_mappings(external_plan_code) WHERE status = 'ACTIVE';

INSERT INTO algoback_plan_mappings(local_plan_id, external_plan_code, mapping_reason)
SELECT id, mapping.external_code,
       'Mapping explícito del contrato AlgoBack aprobado para la transición 107.'
  FROM plans
  JOIN (VALUES
    ('STARTER','emprendedor'),
    ('PRO','profesional'),
    ('BUSINESS','empresarial')
  ) AS mapping(local_code, external_code) ON mapping.local_code = plans.code
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS subscription_entitlement_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  subscription_link_id uuid NOT NULL,
  billing_authority varchar(20) NOT NULL DEFAULT 'ALGOBACK',
  local_plan_id uuid NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  external_plan_code varchar(32) NOT NULL,
  plan_name varchar(120) NOT NULL,
  currency char(3) NOT NULL,
  price_monthly numeric(12,2) NOT NULL,
  price_yearly_per_month numeric(12,2) NOT NULL,
  billing_cycle varchar(16) NOT NULL,
  external_status varchar(32) NOT NULL,
  next_billing_on date,
  max_users integer,
  max_clients integer,
  max_active_loans integer,
  max_branches integer,
  max_loan_products integer,
  included_features text[] NOT NULL,
  enabled_modules text[] NOT NULL DEFAULT '{}'::text[],
  catalog_fingerprint char(64) NOT NULL,
  confirmed_at timestamptz NOT NULL,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT subscription_entitlement_snapshots_identity_107 UNIQUE (tenant_id,id),
  CONSTRAINT subscription_entitlement_snapshots_subscription_fk_107
    FOREIGN KEY (tenant_id,subscription_id,billing_authority)
    REFERENCES subscriptions(tenant_id,id,billing_authority) ON DELETE RESTRICT,
  CONSTRAINT subscription_entitlement_snapshots_link_fk_107
    FOREIGN KEY (tenant_id,subscription_link_id)
    REFERENCES algoback_subscription_links(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT subscription_entitlement_snapshots_plan_code_107 CHECK (
    external_plan_code IN ('emprendedor','profesional','empresarial')
  ),
  CONSTRAINT subscription_entitlement_snapshots_prices_107 CHECK (
    currency = 'USD' AND price_monthly > 0 AND price_yearly_per_month > 0
    AND price_yearly_per_month <= price_monthly
  ),
  CONSTRAINT subscription_entitlement_snapshots_authority_107 CHECK (
    billing_authority = 'ALGOBACK'
  ),
  CONSTRAINT subscription_entitlement_snapshots_cycle_107 CHECK (
    billing_cycle IN ('mensual','anual')
  ),
  CONSTRAINT subscription_entitlement_snapshots_status_107 CHECK (
    external_status IN (
      'activa','suspendida','cancelada','cancelada_pendiente','expirada','vencida'
    )
  ),
  CONSTRAINT subscription_entitlement_snapshots_limits_107 CHECK (
    (max_users IS NULL OR max_users > 0)
    AND (max_clients IS NULL OR max_clients > 0)
    AND (max_active_loans IS NULL OR max_active_loans > 0)
    AND (max_branches IS NULL OR max_branches > 0)
    AND (max_loan_products IS NULL OR max_loan_products > 0)
  ),
  CONSTRAINT subscription_entitlement_snapshots_modules_107 CHECK (
    enabled_modules <@ ARRAY[
      'accounting','payroll','employees','collections','portfolio','cash'
    ]::text[] AND array_position(enabled_modules, NULL) IS NULL
  ),
  CONSTRAINT subscription_entitlement_snapshots_fingerprint_107 CHECK (
    catalog_fingerprint ~ '^[a-f0-9]{64}$'
  ),
  CONSTRAINT subscription_entitlement_snapshots_times_107 CHECK (
    superseded_at IS NULL OR superseded_at >= confirmed_at
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_entitlement_current_107
  ON subscription_entitlement_snapshots(tenant_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS subscription_entitlement_history_107
  ON subscription_entitlement_snapshots(tenant_id,confirmed_at DESC);
CREATE INDEX IF NOT EXISTS subscription_entitlement_staleness_107
  ON subscription_entitlement_snapshots(confirmed_at)
  WHERE superseded_at IS NULL;

ALTER TABLE subscription_entitlement_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_entitlement_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON subscription_entitlement_snapshots;
CREATE POLICY tenant_isolation ON subscription_entitlement_snapshots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS algoback_plan_catalog_state_updated_107 ON algoback_plan_catalog_state;
CREATE TRIGGER algoback_plan_catalog_state_updated_107
  BEFORE UPDATE ON algoback_plan_catalog_state
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS algoback_plan_catalog_updated_107 ON algoback_plan_catalog;
CREATE TRIGGER algoback_plan_catalog_updated_107
  BEFORE UPDATE ON algoback_plan_catalog
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS algoback_plan_mappings_updated_107 ON algoback_plan_mappings;
CREATE TRIGGER algoback_plan_mappings_updated_107
  BEFORE UPDATE ON algoback_plan_mappings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_entitlement_snapshot_107() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id,NEW.tenant_id,NEW.subscription_id,NEW.subscription_link_id,
         NEW.billing_authority,NEW.local_plan_id,NEW.external_plan_code,NEW.plan_name,
         NEW.currency,NEW.price_monthly,NEW.price_yearly_per_month,NEW.billing_cycle,
         NEW.external_status,NEW.next_billing_on,NEW.max_users,NEW.max_clients,
         NEW.max_active_loans,NEW.max_branches,NEW.max_loan_products,
         NEW.included_features,NEW.enabled_modules,NEW.catalog_fingerprint,
         NEW.confirmed_at,NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id,OLD.tenant_id,OLD.subscription_id,OLD.subscription_link_id,
         OLD.billing_authority,OLD.local_plan_id,OLD.external_plan_code,OLD.plan_name,
         OLD.currency,OLD.price_monthly,OLD.price_yearly_per_month,OLD.billing_cycle,
         OLD.external_status,OLD.next_billing_on,OLD.max_users,OLD.max_clients,
         OLD.max_active_loans,OLD.max_branches,OLD.max_loan_products,
         OLD.included_features,OLD.enabled_modules,OLD.catalog_fingerprint,
         OLD.confirmed_at,OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ENTITLEMENT_SNAPSHOT_IMMUTABLE';
  END IF;
  IF OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ENTITLEMENT_SNAPSHOT_FINAL';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS subscription_entitlement_snapshot_identity_107
  ON subscription_entitlement_snapshots;
CREATE TRIGGER subscription_entitlement_snapshot_identity_107
  BEFORE UPDATE ON subscription_entitlement_snapshots
  FOR EACH ROW EXECUTE FUNCTION protect_entitlement_snapshot_107();

INSERT INTO schema_migrations(version,name)
VALUES (107,'algoback_catalog_entitlements') ON CONFLICT(version) DO NOTHING;
COMMIT;
