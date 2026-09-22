-- migration-window: maintenance
-- AlgoCredito 109: elimina el motor web local; AlgoBack queda como autoridad CLOUD.
\set ON_ERROR_STOP on
BEGIN;

DROP TRIGGER IF EXISTS subscriptions_authority_change_106 ON subscriptions;
DROP FUNCTION IF EXISTS protect_billing_authority_change_106();

-- Estas tablas pertenecían exclusivamente a tokenización/cobro web directo.
-- Apple/Google usan subscription_purchase_* y subscription_webhook_routes.
DROP TABLE IF EXISTS billing_charge_attempts;
DROP TABLE IF EXISTS billing_card_registrations;
DROP TABLE IF EXISTS billing_invoices;
DROP TABLE IF EXISTS billing_payment_methods;

DROP FUNCTION IF EXISTS enforce_local_billing_authority_106();
DROP FUNCTION IF EXISTS billing_tenant_for_order_102(varchar);

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_anchor_day_101,
  DROP CONSTRAINT IF EXISTS subscriptions_cancelled_103,
  DROP COLUMN IF EXISTS renewal_anchor_day,
  DROP COLUMN IF EXISTS current_period_starts_at,
  DROP COLUMN IF EXISTS cancelled_by,
  DROP COLUMN IF EXISTS cancelled_at;

INSERT INTO schema_migrations(version,name)
VALUES (109,'remove_legacy_web_billing') ON CONFLICT(version) DO NOTHING;
COMMIT;
