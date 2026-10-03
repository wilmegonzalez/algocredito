-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE expected text; target text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=145
    OR (version>145 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
    RAISE EXCEPTION 'FALLO 145: migración no registrada';
  END IF;
  IF (SELECT count(*) FROM plans)<>6 OR NOT EXISTS (SELECT 1 FROM plans
    WHERE code='INTERNAL_FULL' AND is_active AND NOT is_listed
      AND price_monthly=0 AND price_yearly IS NULL AND currency='USD'
      AND max_users IS NULL AND max_clients IS NULL AND max_active_loans IS NULL
      AND max_branches IS NULL AND max_loan_products IS NULL
      AND included_modules @> ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[]) THEN
    RAISE EXCEPTION 'FALLO 145: proyección interna no es FULL, gratuita y oculta';
  END IF;
  IF (SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE')<>5
    OR NOT EXISTS (SELECT 1 FROM algoback_plan_mappings m JOIN plans p ON p.id=m.local_plan_id
      WHERE p.code='INTERNAL_FULL' AND m.external_plan_code='internal_full' AND m.status='ACTIVE') THEN
    RAISE EXCEPTION 'FALLO 145: mapping interno ausente o duplicado';
  END IF;
  FOREACH expected IN ARRAY ARRAY['plans_internal_full_145',
    'algoback_plan_catalog_internal_full_145','subscription_entitlement_snapshots_internal_full_145'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname=expected AND convalidated) THEN
      RAISE EXCEPTION 'FALLO 145: constraint % ausente',expected;
    END IF;
  END LOOP;
  FOREACH target IN ARRAY ARRAY['algoback_plan_catalog','subscription_entitlement_snapshots'] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE external_plan_code=''internal_full'' AND
      (price_monthly<>0 OR price_yearly<>0 OR price_yearly_per_month<>0))',target) INTO expected;
    IF expected='true' THEN RAISE EXCEPTION 'FALLO 145: precio interno inválido en %',target; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='subscriptions_internal_full_145' AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='plan_store_products_internal_full_145' AND tgenabled='O') THEN
    RAISE EXCEPTION 'FALLO 145: faltan guardas de asignación remota/tiendas';
  END IF;
  IF EXISTS (SELECT 1 FROM subscriptions s JOIN plans p ON p.id=s.plan_id
    WHERE p.code='INTERNAL_FULL' AND s.billing_authority<>'ALGOBACK')
    OR EXISTS (SELECT 1 FROM plan_store_products s JOIN plans p ON p.id=s.plan_id WHERE p.code='INTERNAL_FULL') THEN
    RAISE EXCEPTION 'FALLO 145: asignación local o producto de tienda interno';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='algoback_subscription_links_pending_112'
    AND position('internal_full' IN pg_get_constraintdef(oid))>0) THEN
    RAISE EXCEPTION 'FALLO 145: cambios comerciales admiten plan interno';
  END IF;
  RAISE NOTICE 'OK 145: plan interno remoto FULL, gratuito y no público';
END $$;
