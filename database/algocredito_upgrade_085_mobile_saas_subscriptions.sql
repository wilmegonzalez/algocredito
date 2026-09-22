-- PrestaFlow 085: suscripciones SaaS móviles verificadas por Apple/Google.
--
-- Ninguna credencial ni comprobante crudo vive aquí. La API conserva solo
-- identificadores públicos y huellas SHA-256 de los tokens/JWS recibidos.
\set ON_ERROR_STOP on

-- PostgreSQL exige confirmar los nuevos valores del enum antes de usarlos.
ALTER TYPE subscription_status ADD VALUE IF NOT EXISTS 'GRACE_PERIOD';
ALTER TYPE subscription_status ADD VALUE IF NOT EXISTS 'SUSPENDED';
ALTER TYPE subscription_status ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TYPE subscription_status ADD VALUE IF NOT EXISTS 'EXPIRED';

BEGIN;

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS billing_cycle varchar(10) NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN IF NOT EXISTS auto_renew boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS grace_period_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_payment_failed_at timestamptz,
  ADD COLUMN IF NOT EXISTS suspended_at timestamptz,
  ADD COLUMN IF NOT EXISTS expired_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_environment varchar(20),
  ADD COLUMN IF NOT EXISTS provider_product_id varchar(180),
  ADD COLUMN IF NOT EXISTS last_verified_at timestamptz;

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_billing_cycle_085;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_billing_cycle_085
  CHECK (billing_cycle IN ('MONTHLY', 'ANNUAL'));

-- CANCELED se conserva en el enum por compatibilidad histórica, pero la API
-- y todo dato nuevo usan la grafía única CANCELLED.
UPDATE subscriptions SET status = 'CANCELLED' WHERE status = 'CANCELED';

-- Catálogo autoritativo producto de tienda -> plan. No es multitenant: los
-- planes y productos son catálogo de plataforma, igual que `plans`.
CREATE TABLE IF NOT EXISTS plan_store_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  platform varchar(20) NOT NULL,
  product_id varchar(180) NOT NULL,
  billing_cycle varchar(10) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT plan_store_products_platform_085
    CHECK (platform IN ('APP_STORE', 'GOOGLE_PLAY')),
  CONSTRAINT plan_store_products_cycle_085
    CHECK (billing_cycle IN ('MONTHLY', 'ANNUAL')),
  UNIQUE (platform, product_id),
  UNIQUE (plan_id, platform, billing_cycle)
);

-- Una intención enlaza empresa, actor y producto antes de abrir la hoja de
-- compra. El UUID se pasa a la tienda como appAccountToken/identificador
-- ofuscado y evita acreditar una compra de otra cuenta o empresa.
CREATE TABLE IF NOT EXISTS subscription_purchase_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  store_product_id uuid NOT NULL REFERENCES plan_store_products(id),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  expires_at timestamptz NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '30 minutes'),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT subscription_purchase_intents_status_085
    CHECK (status IN ('PENDING', 'COMPLETED', 'EXPIRED', 'REJECTED')),
  CONSTRAINT subscription_purchase_intents_fingerprint_085
    CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

-- Ledger inmutable de verificaciones. `verification_hash` permite reconocer
-- retries/restores sin guardar purchase token, receipt ni JWS.
CREATE TABLE IF NOT EXISTS subscription_purchase_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  purchase_intent_id uuid,
  provider varchar(20) NOT NULL,
  product_id varchar(180) NOT NULL,
  external_transaction_id varchar(220) NOT NULL,
  original_transaction_id varchar(220),
  verification_hash char(64) NOT NULL,
  event_type varchar(30) NOT NULL,
  result_status varchar(20) NOT NULL,
  period_starts_at timestamptz,
  period_ends_at timestamptz,
  auto_renew boolean,
  safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT subscription_purchase_events_provider_085
    CHECK (provider IN ('APP_STORE', 'GOOGLE_PLAY')),
  CONSTRAINT subscription_purchase_events_result_085
    CHECK (result_status IN ('ACCEPTED', 'REJECTED', 'IGNORED')),
  CONSTRAINT subscription_purchase_events_hash_085
    CHECK (verification_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (tenant_id, id),
  CONSTRAINT subscription_event_external_tx_085
    UNIQUE (provider, external_transaction_id),
  CONSTRAINT subscription_event_verification_hash_085
    UNIQUE (provider, verification_hash),
  FOREIGN KEY (tenant_id, purchase_intent_id)
    REFERENCES subscription_purchase_intents(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS subscription_purchase_intents_pending_085
  ON subscription_purchase_intents(tenant_id, expires_at)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS subscription_purchase_events_subscription_085
  ON subscription_purchase_events(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS subscription_purchase_events_original_085
  ON subscription_purchase_events(provider, original_transaction_id)
  WHERE original_transaction_id IS NOT NULL;

-- Índice de enrutamiento sistema para webhooks sin sesión. Solo conserva
-- SHA-256 del identificador de tienda/intención y tenant: no contiene JWS,
-- purchase token, PII ni datos financieros. Evita funciones privilegiadas.
CREATE TABLE IF NOT EXISTS subscription_webhook_routes (
  provider varchar(20) NOT NULL,
  route_hash char(64) NOT NULL,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT subscription_webhook_routes_provider_085
    CHECK (provider IN ('INTENT', 'APP_STORE', 'GOOGLE_PLAY')),
  CONSTRAINT subscription_webhook_routes_hash_085
    CHECK (route_hash ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (provider, route_hash)
);

DROP FUNCTION IF EXISTS subscription_tenant_for_provider_085(varchar, varchar);
DROP FUNCTION IF EXISTS subscription_tenant_for_intent_085(uuid);

DO $$
DECLARE protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY[
    'subscription_purchase_intents', 'subscription_purchase_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', protected_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', protected_table);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', protected_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      protected_table
    );
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS plan_store_products_updated_at ON plan_store_products;
CREATE TRIGGER plan_store_products_updated_at
BEFORE UPDATE ON plan_store_products
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO schema_migrations (version, name)
VALUES (85, 'mobile_saas_subscriptions')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
