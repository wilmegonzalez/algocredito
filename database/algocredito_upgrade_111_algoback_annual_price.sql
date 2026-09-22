-- AlgoCredito 111: conserva precio anual autoritativo del contrato AlgoBack #17.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE algoback_plan_catalog
  ADD COLUMN IF NOT EXISTS price_yearly numeric(12,2);

UPDATE algoback_plan_catalog
   SET price_yearly=round(price_yearly_per_month*12,2)
 WHERE price_yearly IS NULL;

ALTER TABLE algoback_plan_catalog
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_price_yearly_111;
ALTER TABLE algoback_plan_catalog
  ALTER COLUMN price_yearly SET NOT NULL,
  ADD CONSTRAINT algoback_plan_catalog_price_yearly_111 CHECK (
    price_yearly>0 AND price_yearly=round(price_yearly_per_month*12,2)
  );

ALTER TABLE subscription_entitlement_snapshots
  ADD COLUMN IF NOT EXISTS price_yearly numeric(12,2);

DO $$
DECLARE organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id',organization_record.id::text,true);
    UPDATE subscription_entitlement_snapshots
       SET price_yearly=round(price_yearly_per_month*12,2)
     WHERE price_yearly IS NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id','',true);
END $$;

ALTER TABLE subscription_entitlement_snapshots
  DROP CONSTRAINT IF EXISTS subscription_entitlement_price_yearly_111;
ALTER TABLE subscription_entitlement_snapshots
  ALTER COLUMN price_yearly SET NOT NULL,
  ADD CONSTRAINT subscription_entitlement_price_yearly_111 CHECK (
    price_yearly>0 AND price_yearly=round(price_yearly_per_month*12,2)
  );

-- La columna nueva forma parte del snapshot financiero inmutable.
CREATE OR REPLACE FUNCTION protect_entitlement_snapshot_107() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id,NEW.tenant_id,NEW.subscription_id,NEW.subscription_link_id,
         NEW.billing_authority,NEW.local_plan_id,NEW.external_plan_code,NEW.plan_name,
         NEW.currency,NEW.price_monthly,NEW.price_yearly,NEW.price_yearly_per_month,
         NEW.billing_cycle,NEW.external_status,NEW.next_billing_on,NEW.max_users,
         NEW.max_clients,NEW.max_active_loans,NEW.max_branches,NEW.max_loan_products,
         NEW.included_features,NEW.enabled_modules,NEW.catalog_fingerprint,
         NEW.confirmed_at,NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id,OLD.tenant_id,OLD.subscription_id,OLD.subscription_link_id,
         OLD.billing_authority,OLD.local_plan_id,OLD.external_plan_code,OLD.plan_name,
         OLD.currency,OLD.price_monthly,OLD.price_yearly,OLD.price_yearly_per_month,
         OLD.billing_cycle,OLD.external_status,OLD.next_billing_on,OLD.max_users,
         OLD.max_clients,OLD.max_active_loans,OLD.max_branches,OLD.max_loan_products,
         OLD.included_features,OLD.enabled_modules,OLD.catalog_fingerprint,
         OLD.confirmed_at,OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ENTITLEMENT_SNAPSHOT_IMMUTABLE';
  END IF;
  IF OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ENTITLEMENT_SNAPSHOT_FINAL';
  END IF;
  RETURN NEW;
END $$;

INSERT INTO schema_migrations(version,name)
VALUES(111,'algoback_annual_price_contract') ON CONFLICT(version) DO NOTHING;
COMMIT;
