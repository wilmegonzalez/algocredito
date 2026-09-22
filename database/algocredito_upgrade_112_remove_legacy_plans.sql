-- AlgoCredito 112: elimina planes comerciales legacy sin borrar referencias.
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  references_found bigint;
  unexpected_fk text;
BEGIN
  SELECT count(*) INTO references_found FROM subscriptions subscription
    JOIN plans plan ON plan.id=subscription.plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS');
  IF references_found<>0 THEN RAISE EXCEPTION '112: suscripciones legacy: %',references_found; END IF;

  SELECT count(*) INTO references_found FROM subscription_entitlement_snapshots snapshot
    JOIN plans plan ON plan.id=snapshot.local_plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS') OR snapshot.external_plan_code='emprendedor';
  IF references_found<>0 THEN RAISE EXCEPTION '112: snapshots legacy: %',references_found; END IF;

  SELECT count(*) INTO references_found FROM plan_store_products product
    JOIN plans plan ON plan.id=product.plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS');
  IF references_found<>0 THEN RAISE EXCEPTION '112: productos de tienda legacy: %',references_found; END IF;

  SELECT count(*) INTO references_found FROM subscription_purchase_intents intent
    JOIN plan_store_products product ON product.id=intent.store_product_id
    JOIN plans plan ON plan.id=product.plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS');
  IF references_found<>0 THEN RAISE EXCEPTION '112: intenciones de compra legacy: %',references_found; END IF;

  IF EXISTS (SELECT 1 FROM algoback_subscription_links
              WHERE requested_plan='emprendedor' OR pending_plan='emprendedor') THEN
    RAISE EXCEPTION '112: vínculos AlgoBack usan emprendedor';
  END IF;
  IF EXISTS (SELECT 1 FROM algoback_plan_catalog
              WHERE external_plan_code='emprendedor' AND is_active) THEN
    RAISE EXCEPTION '112: catálogo emprendedor activo';
  END IF;
  IF EXISTS (
    SELECT 1 FROM algoback_plan_mappings mapping
    LEFT JOIN plans plan ON plan.id=mapping.local_plan_id
    WHERE (plan.code IN ('STARTER','PRO','BUSINESS')
           OR mapping.external_plan_code='emprendedor')
      AND mapping.status<>'REVOKED'
  ) THEN
    RAISE EXCEPTION '112: mapping legacy activo';
  END IF;

  SELECT string_agg(conrelid::regclass::text,', ' ORDER BY conrelid::regclass::text)
    INTO unexpected_fk
    FROM pg_constraint
   WHERE contype='f' AND confrelid='plans'::regclass
     AND conrelid NOT IN (
       'subscriptions'::regclass,
       'subscription_entitlement_snapshots'::regclass,
       'algoback_plan_mappings'::regclass,
       'plan_store_products'::regclass
     );
  IF unexpected_fk IS NOT NULL THEN
    RAISE EXCEPTION '112: FKs a plans no auditadas: %',unexpected_fk;
  END IF;
END $$;

DELETE FROM algoback_plan_mappings mapping
 USING plans plan
 WHERE mapping.local_plan_id=plan.id
   AND plan.code IN ('STARTER','PRO','BUSINESS')
   AND mapping.status='REVOKED';
DELETE FROM algoback_plan_mappings
 WHERE external_plan_code='emprendedor' AND status='REVOKED';
DELETE FROM algoback_plan_catalog
 WHERE external_plan_code='emprendedor' AND is_active=false;
DELETE FROM plans WHERE code IN ('STARTER','PRO','BUSINESS');

ALTER TABLE algoback_plan_catalog
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_code_107,
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_code_110,
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_code_112;
ALTER TABLE algoback_plan_catalog ADD CONSTRAINT algoback_plan_catalog_code_112 CHECK (
  external_plan_code IN ('esencial','profesional','avanzado','empresarial')
);

ALTER TABLE algoback_plan_mappings
  DROP CONSTRAINT IF EXISTS algoback_plan_mappings_code_107,
  DROP CONSTRAINT IF EXISTS algoback_plan_mappings_code_110,
  DROP CONSTRAINT IF EXISTS algoback_plan_mappings_code_112;
ALTER TABLE algoback_plan_mappings ADD CONSTRAINT algoback_plan_mappings_code_112 CHECK (
  external_plan_code IN ('esencial','profesional','avanzado','empresarial')
);

ALTER TABLE subscription_entitlement_snapshots
  DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_plan_code_107,
  DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_plan_code_110,
  DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_plan_code_112;
ALTER TABLE subscription_entitlement_snapshots
  ADD CONSTRAINT subscription_entitlement_snapshots_plan_code_112 CHECK (
    external_plan_code IN ('esencial','profesional','avanzado','empresarial')
  );

ALTER TABLE algoback_subscription_links
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_pending_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_110,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_pending_110,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_112,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_pending_112;
ALTER TABLE algoback_subscription_links
  ADD CONSTRAINT algoback_subscription_links_plan_112 CHECK (
    requested_plan IS NULL OR requested_plan IN (
      'esencial','profesional','avanzado','empresarial'
    )
  ),
  ADD CONSTRAINT algoback_subscription_links_pending_112 CHECK (
    (pending_plan IS NULL AND pending_cycle IS NULL AND pending_apply IS NULL)
    OR (pending_plan IN ('esencial','profesional','avanzado','empresarial')
        AND pending_cycle IN ('mensual','anual')
        AND pending_apply IN ('inmediato','proximo_ciclo'))
  );

INSERT INTO schema_migrations(version,name)
VALUES(112,'remove_legacy_plans') ON CONFLICT(version) DO NOTHING;
COMMIT;
