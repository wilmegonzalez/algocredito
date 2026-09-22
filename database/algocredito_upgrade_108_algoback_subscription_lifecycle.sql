-- AlgoCredito 108: saga de onboarding, ciclo de suscripción y espejo de pagos SaaS.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE algoback_tenant_links
  DROP CONSTRAINT IF EXISTS algoback_tenant_links_status_106,
  DROP CONSTRAINT IF EXISTS algoback_tenant_links_linked_106,
  DROP CONSTRAINT IF EXISTS algoback_tenant_links_status_108,
  DROP CONSTRAINT IF EXISTS algoback_tenant_links_remote_identity_108,
  DROP CONSTRAINT IF EXISTS algoback_tenant_links_stage_108;
ALTER TABLE algoback_tenant_links
  ADD COLUMN IF NOT EXISTS last_stage varchar(40),
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD CONSTRAINT algoback_tenant_links_status_108 CHECK (provisioning_status IN (
    'PENDING','IN_PROGRESS','LINKED','WAITING_FISCAL_ID','TENANT_CREATING',
    'TENANT_CREATED','SUBSCRIPTION_CREATING','PAYMENT_SETUP_PENDING','READY',
    'FAILED_RETRYABLE','FAILED_TERMINAL','RECONCILIATION_REQUIRED'
  )),
  ADD CONSTRAINT algoback_tenant_links_remote_identity_108 CHECK (
    provisioning_status NOT IN (
      'LINKED','TENANT_CREATED','SUBSCRIPTION_CREATING','PAYMENT_SETUP_PENDING','READY'
    ) OR algoback_tenant_id IS NOT NULL
  ),
  ADD CONSTRAINT algoback_tenant_links_stage_108 CHECK (
    last_stage IS NULL OR last_stage ~ '^[A-Z][A-Z0-9_]{0,39}$'
  );

ALTER TABLE algoback_subscription_links
  ALTER COLUMN algoback_subscription_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_positive_id_106,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_positive_id_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_status_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_remote_identity_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_cycle_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_pending_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_external_status_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_external_money_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_masked_card_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_attempts_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_error_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_stage_108;
ALTER TABLE algoback_subscription_links
  ADD COLUMN IF NOT EXISTS provisioning_status varchar(32) NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS requested_plan varchar(32),
  ADD COLUMN IF NOT EXISTS requested_cycle varchar(16),
  ADD COLUMN IF NOT EXISTS first_charge_on date,
  ADD COLUMN IF NOT EXISTS pending_plan varchar(32),
  ADD COLUMN IF NOT EXISTS pending_cycle varchar(16),
  ADD COLUMN IF NOT EXISTS pending_apply varchar(24),
  ADD COLUMN IF NOT EXISTS external_status varchar(32),
  ADD COLUMN IF NOT EXISTS external_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS external_currency char(3),
  ADD COLUMN IF NOT EXISTS next_billing_on date,
  ADD COLUMN IF NOT EXISTS masked_recurring_card varchar(40),
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS payments_last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error_code varchar(80),
  ADD COLUMN IF NOT EXISTS last_stage varchar(40),
  ADD CONSTRAINT algoback_subscription_links_positive_id_108 CHECK (
    algoback_subscription_id IS NULL OR algoback_subscription_id > 0
  ),
  ADD CONSTRAINT algoback_subscription_links_status_108 CHECK (
    provisioning_status IN (
      'PENDING','SUBSCRIPTION_CREATING','PAYMENT_SETUP_PENDING','READY',
      'FAILED_RETRYABLE','FAILED_TERMINAL','RECONCILIATION_REQUIRED'
    )
  ),
  ADD CONSTRAINT algoback_subscription_links_remote_identity_108 CHECK (
    provisioning_status NOT IN ('PAYMENT_SETUP_PENDING','READY')
    OR algoback_subscription_id IS NOT NULL
  ),
  ADD CONSTRAINT algoback_subscription_links_plan_108 CHECK (
    requested_plan IS NULL OR requested_plan IN ('emprendedor','profesional','empresarial')
  ),
  ADD CONSTRAINT algoback_subscription_links_cycle_108 CHECK (
    requested_cycle IS NULL OR requested_cycle IN ('mensual','anual')
  ),
  ADD CONSTRAINT algoback_subscription_links_pending_108 CHECK (
    (pending_plan IS NULL AND pending_cycle IS NULL AND pending_apply IS NULL)
    OR (pending_plan IN ('emprendedor','profesional','empresarial')
        AND pending_cycle IN ('mensual','anual')
        AND pending_apply IN ('inmediato','proximo_ciclo'))
  ),
  ADD CONSTRAINT algoback_subscription_links_external_status_108 CHECK (
    external_status IS NULL OR external_status IN (
      'activa','suspendida','cancelada','cancelada_pendiente','expirada','vencida'
    )
  ),
  ADD CONSTRAINT algoback_subscription_links_external_money_108 CHECK (
    (external_amount IS NULL AND external_currency IS NULL)
    OR (external_amount >= 0 AND external_currency = 'USD')
  ),
  ADD CONSTRAINT algoback_subscription_links_masked_card_108 CHECK (
    masked_recurring_card IS NULL
    OR masked_recurring_card ~ '^[A-Za-z][A-Za-z0-9 ]*\*{4}[0-9]{4}$'
  ),
  ADD CONSTRAINT algoback_subscription_links_attempts_108 CHECK (attempt_count >= 0),
  ADD CONSTRAINT algoback_subscription_links_error_108 CHECK (
    last_error_code IS NULL OR last_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'
  ),
  ADD CONSTRAINT algoback_subscription_links_stage_108 CHECK (
    last_stage IS NULL OR last_stage ~ '^[A-Z][A-Z0-9_]{0,39}$'
  );

ALTER TABLE algoback_operations DROP CONSTRAINT IF EXISTS algoback_operations_command_106;
ALTER TABLE algoback_operations DROP CONSTRAINT IF EXISTS algoback_operations_money_key_106;
ALTER TABLE algoback_operations DROP CONSTRAINT IF EXISTS algoback_operations_command_108;
ALTER TABLE algoback_operations DROP CONSTRAINT IF EXISTS algoback_operations_money_key_108;
ALTER TABLE algoback_operations ADD CONSTRAINT algoback_operations_command_108 CHECK (command IN (
  'CREATE_CUSTOMER','CREATE_SUBSCRIPTION','CHANGE_SUBSCRIPTION_STATE',
  'CHANGE_SUBSCRIPTION_PLAN','CHARGE_SUBSCRIPTION','MARK_PAID',
  'VOID_MANUAL_PAYMENT','CARD_REFUND'
));
ALTER TABLE algoback_operations ADD CONSTRAINT algoback_operations_money_key_108 CHECK (
  (command IN ('CHARGE_SUBSCRIPTION','MARK_PAID','VOID_MANUAL_PAYMENT'))
  = (idempotency_key IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS saas_billing_payment_mirrors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  subscription_link_id uuid NOT NULL,
  external_payment_id bigint NOT NULL,
  paid_at timestamptz NOT NULL,
  amount numeric(12,2) NOT NULL,
  currency char(3) NOT NULL,
  source_amount numeric(12,2),
  source_currency char(3),
  exchange_rate numeric(18,8),
  payment_method varchar(40),
  external_status varchar(20) NOT NULL,
  encf varchar(40),
  first_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT saas_billing_payment_mirrors_link_fk_108
    FOREIGN KEY (tenant_id,subscription_link_id)
    REFERENCES algoback_subscription_links(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT saas_billing_payment_mirrors_tenant_id_108 UNIQUE (tenant_id,id),
  CONSTRAINT saas_billing_payment_mirrors_external_108 UNIQUE (external_payment_id),
  CONSTRAINT saas_billing_payment_mirrors_positive_id_108 CHECK (external_payment_id > 0),
  CONSTRAINT saas_billing_payment_mirrors_amounts_108 CHECK (
    amount >= 0 AND (source_amount IS NULL OR source_amount >= 0)
    AND (exchange_rate IS NULL OR exchange_rate > 0)
  ),
  CONSTRAINT saas_billing_payment_mirrors_currencies_108 CHECK (
    currency IN ('DOP','USD')
    AND (source_currency IS NULL OR source_currency IN ('DOP','USD'))
  ),
  CONSTRAINT saas_billing_payment_mirrors_status_108 CHECK (
    external_status IN ('completado','anulado','fallido','pendiente')
  ),
  CONSTRAINT saas_billing_payment_mirrors_seen_108 CHECK (last_seen_at >= first_seen_at)
);
CREATE INDEX IF NOT EXISTS saas_billing_payment_mirrors_recent_108
  ON saas_billing_payment_mirrors(tenant_id,paid_at DESC,external_payment_id DESC);
ALTER TABLE saas_billing_payment_mirrors ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas_billing_payment_mirrors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON saas_billing_payment_mirrors;
CREATE POLICY tenant_isolation ON saas_billing_payment_mirrors
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP TRIGGER IF EXISTS saas_billing_payment_mirrors_updated_108 ON saas_billing_payment_mirrors;
CREATE TRIGGER saas_billing_payment_mirrors_updated_108
  BEFORE UPDATE ON saas_billing_payment_mirrors
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO schema_migrations(version,name)
VALUES (108,'algoback_subscription_lifecycle') ON CONFLICT(version) DO NOTHING;
COMMIT;
