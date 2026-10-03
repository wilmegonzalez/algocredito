-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=112 OR (version>112 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 112: migración no registrada'; END IF;

  IF EXISTS (SELECT 1 FROM plans WHERE code IN ('STARTER','PRO','BUSINESS')) THEN
    RAISE EXCEPTION 'FALLO 112: quedan planes legacy';
  END IF;
  IF (SELECT count(*) FROM plans WHERE code<>'INTERNAL_FULL')<>5 OR EXISTS (
    SELECT 1 FROM (VALUES ('TRIAL'),('ESSENTIAL'),('PROFESSIONAL'),('ADVANCED'),('ENTERPRISE')) expected(code)
    WHERE NOT EXISTS (SELECT 1 FROM plans WHERE plans.code=expected.code)
  ) THEN RAISE EXCEPTION 'FALLO 112: catálogo local final no contiene exactamente cinco planes'; END IF;

  IF EXISTS (SELECT 1 FROM algoback_plan_catalog WHERE external_plan_code='emprendedor')
     OR EXISTS (SELECT 1 FROM algoback_plan_mappings WHERE external_plan_code='emprendedor')
     OR EXISTS (SELECT 1 FROM subscription_entitlement_snapshots WHERE external_plan_code='emprendedor')
     OR EXISTS (SELECT 1 FROM algoback_subscription_links
                 WHERE requested_plan='emprendedor' OR pending_plan='emprendedor') THEN
    RAISE EXCEPTION 'FALLO 112: queda emprendedor en runtime';
  END IF;

  IF (SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE' AND external_plan_code<>'internal_full')<>4
     OR EXISTS (
       SELECT 1 FROM (VALUES
         ('ESSENTIAL','esencial'),('PROFESSIONAL','profesional'),
         ('ADVANCED','avanzado'),('ENTERPRISE','empresarial')
       ) expected(local_code,external_code)
       WHERE NOT EXISTS (
         SELECT 1 FROM algoback_plan_mappings mapping
         JOIN plans plan ON plan.id=mapping.local_plan_id
         WHERE mapping.status='ACTIVE' AND plan.code=expected.local_code
           AND mapping.external_plan_code=expected.external_code
       )
     ) THEN RAISE EXCEPTION 'FALLO 112: mappings finales incompletos'; END IF;

  SELECT count(*) INTO missing FROM unnest(ARRAY[
    'algoback_plan_catalog_code_112','algoback_plan_mappings_code_112',
    'subscription_entitlement_snapshots_plan_code_112',
    'algoback_subscription_links_plan_112','algoback_subscription_links_pending_112'
  ]) required(name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname=required.name AND convalidated
  );
  IF missing<>0 THEN RAISE EXCEPTION 'FALLO 112: faltan % constraints',missing; END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname=ANY(ARRAY[
       'algoback_plan_catalog_code_112','algoback_plan_mappings_code_112',
       'subscription_entitlement_snapshots_plan_code_112',
       'algoback_subscription_links_plan_112','algoback_subscription_links_pending_112'
     ]) AND position('emprendedor' IN pg_get_constraintdef(oid))>0
  ) THEN RAISE EXCEPTION 'FALLO 112: constraint nueva permite emprendedor'; END IF;

  RAISE NOTICE 'OK 112: cinco planes locales y cuatro códigos AlgoBack definitivos';
END $$;

