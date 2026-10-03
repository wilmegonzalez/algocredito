-- AlgoCrédito 145: proyección de plan interno remoto, no contratación local.
-- No crea suscripciones ni entitlements: deben confirmarse con AlgoBack.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO plans(code,name,currency,price_monthly,price_yearly,
  max_users,max_active_loans,max_clients,max_branches,max_loan_products,
  included_modules,is_active,is_listed,features)
VALUES('INTERNAL_FULL','Acceso interno','USD',0,NULL,NULL,NULL,NULL,NULL,NULL,
  ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[],
  true,false,'["Todos los módulos actuales", "Capacidad operativa ilimitada"]'::jsonb)
ON CONFLICT(code) DO NOTHING;

ALTER TABLE algoback_plan_catalog DROP CONSTRAINT IF EXISTS algoback_plan_catalog_code_112;
ALTER TABLE algoback_plan_catalog ADD CONSTRAINT algoback_plan_catalog_code_112 CHECK (
  external_plan_code IN ('esencial','profesional','avanzado','empresarial','internal_full')
);

ALTER TABLE algoback_plan_mappings DROP CONSTRAINT IF EXISTS algoback_plan_mappings_code_112;
ALTER TABLE algoback_plan_mappings ADD CONSTRAINT algoback_plan_mappings_code_112 CHECK (
  external_plan_code IN ('esencial','profesional','avanzado','empresarial','internal_full')
);

ALTER TABLE subscription_entitlement_snapshots DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_plan_code_112;
ALTER TABLE subscription_entitlement_snapshots ADD CONSTRAINT subscription_entitlement_snapshots_plan_code_112 CHECK (
  external_plan_code IN ('esencial','profesional','avanzado','empresarial','internal_full')
);

ALTER TABLE algoback_subscription_links DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_112;
ALTER TABLE algoback_subscription_links ADD CONSTRAINT algoback_subscription_links_plan_112 CHECK (
  requested_plan IS NULL OR requested_plan IN ('esencial','profesional','avanzado','empresarial','internal_full')
);

ALTER TABLE algoback_plan_catalog DROP CONSTRAINT IF EXISTS algoback_plan_catalog_prices_107;
ALTER TABLE algoback_plan_catalog ADD CONSTRAINT algoback_plan_catalog_prices_107 CHECK (
  ((external_plan_code='internal_full' AND price_monthly=0 AND price_yearly_per_month=0)
  OR (external_plan_code<>'internal_full' AND price_monthly>0 AND price_yearly_per_month>0
      AND price_yearly_per_month<=price_monthly))
);
ALTER TABLE algoback_plan_catalog DROP CONSTRAINT IF EXISTS algoback_plan_catalog_price_yearly_137;
ALTER TABLE algoback_plan_catalog ADD CONSTRAINT algoback_plan_catalog_price_yearly_137 CHECK (
  (external_plan_code='internal_full' AND price_yearly=0)
  OR (external_plan_code<>'internal_full' AND price_yearly>0 AND (
    price_yearly=round(price_yearly_per_month*12,2)
    OR price_yearly_per_month=round(price_yearly/12,2)))
);
ALTER TABLE algoback_plan_catalog DROP CONSTRAINT IF EXISTS algoback_plan_catalog_internal_full_145;
ALTER TABLE algoback_plan_catalog ADD CONSTRAINT algoback_plan_catalog_internal_full_145 CHECK (
  external_plan_code<>'internal_full' OR (
    max_users IS NULL AND max_clients IS NULL AND max_active_loans IS NULL
    AND max_branches IS NULL AND max_loan_products IS NULL
    AND enabled_modules @> ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[]
    
  )
);

ALTER TABLE subscription_entitlement_snapshots DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_prices_107;
ALTER TABLE subscription_entitlement_snapshots ADD CONSTRAINT subscription_entitlement_snapshots_prices_107 CHECK (
  currency='USD' AND ((external_plan_code='internal_full' AND price_monthly=0 AND price_yearly_per_month=0)
  OR (external_plan_code<>'internal_full' AND price_monthly>0 AND price_yearly_per_month>0
      AND price_yearly_per_month<=price_monthly))
);
ALTER TABLE subscription_entitlement_snapshots DROP CONSTRAINT IF EXISTS subscription_entitlement_price_yearly_137;
ALTER TABLE subscription_entitlement_snapshots ADD CONSTRAINT subscription_entitlement_price_yearly_137 CHECK (
  (external_plan_code='internal_full' AND price_yearly=0)
  OR (external_plan_code<>'internal_full' AND price_yearly>0 AND (
    price_yearly=round(price_yearly_per_month*12,2)
    OR price_yearly_per_month=round(price_yearly/12,2)))
);
ALTER TABLE subscription_entitlement_snapshots DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_internal_full_145;
ALTER TABLE subscription_entitlement_snapshots ADD CONSTRAINT subscription_entitlement_snapshots_internal_full_145 CHECK (
  external_plan_code<>'internal_full' OR (
    max_users IS NULL AND max_clients IS NULL AND max_active_loans IS NULL
    AND max_branches IS NULL AND max_loan_products IS NULL
    AND enabled_modules @> ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[]
    AND next_billing_on IS NULL
  )
);

-- Los cambios pendientes son comandos de cliente y siguen siendo comerciales.
INSERT INTO algoback_plan_mappings(local_plan_id,external_plan_code,mapping_reason)
SELECT id,'internal_full','Proyección de suscripción interna real AlgoBack; no seleccionable por clientes.'
FROM plans WHERE code='INTERNAL_FULL'
  AND NOT EXISTS (SELECT 1 FROM algoback_plan_mappings WHERE external_plan_code='internal_full' AND status='ACTIVE');

ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_internal_full_145;
ALTER TABLE plans ADD CONSTRAINT plans_internal_full_145 CHECK (
  code<>'INTERNAL_FULL' OR (
    NOT is_listed AND price_monthly=0 AND price_yearly IS NULL AND currency='USD'
    AND max_users IS NULL AND max_clients IS NULL AND max_active_loans IS NULL
    AND max_branches IS NULL AND max_loan_products IS NULL
    AND included_modules @> ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[]
  )
);

-- Evita asignación local y publicación accidental en tiendas móviles.
CREATE OR REPLACE FUNCTION internal_full_remote_only_145() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.plans WHERE id=NEW.plan_id AND code='INTERNAL_FULL') THEN
    IF TG_TABLE_NAME='plan_store_products' THEN
      RAISE EXCEPTION 'INTERNAL_FULL_STORE_FORBIDDEN' USING ERRCODE='23514';
    ELSIF NEW.billing_authority<>'ALGOBACK' THEN
      RAISE EXCEPTION 'INTERNAL_FULL_REMOTE_REQUIRED' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS subscriptions_internal_full_145 ON subscriptions;
CREATE TRIGGER subscriptions_internal_full_145 BEFORE INSERT OR UPDATE OF plan_id,billing_authority
ON subscriptions FOR EACH ROW EXECUTE FUNCTION internal_full_remote_only_145();
DROP TRIGGER IF EXISTS plan_store_products_internal_full_145 ON plan_store_products;
CREATE TRIGGER plan_store_products_internal_full_145 BEFORE INSERT OR UPDATE OF plan_id
ON plan_store_products FOR EACH ROW EXECUTE FUNCTION internal_full_remote_only_145();

INSERT INTO schema_migrations(version,name) VALUES(145,'internal_full_plan') ON CONFLICT(version) DO NOTHING;
COMMIT;
