-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='subscription_entitlement_snapshots'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'FALLO 107: entitlement ausente o sin RLS forzada';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND tablename='subscription_entitlement_snapshots'
      AND policyname='tenant_isolation' AND qual LIKE '%app.tenant_id%'
      AND with_check LIKE '%app.tenant_id%'
  ) THEN
    RAISE EXCEPTION 'FALLO 107: política tenant incompleta';
  END IF;
  SELECT count(*) INTO missing FROM unnest(ARRAY[
    'algoback_plan_catalog_state','algoback_plan_catalog',
    'algoback_plan_mappings','subscription_entitlement_snapshots'
  ]) table_name WHERE to_regclass('public.' || table_name) IS NULL;
  IF missing > 0 THEN RAISE EXCEPTION 'FALLO 107: faltan % tablas',missing; END IF;

  IF (SELECT count(*) FROM algoback_plan_catalog_state WHERE singleton) <> 1 THEN
    RAISE EXCEPTION 'FALLO 107: falta singleton de sincronización del catálogo';
  END IF;

  SELECT count(*) INTO missing FROM unnest(ARRAY[
    'algoback_plan_catalog_state_status_107','algoback_plan_catalog_prices_107',
    'algoback_plan_catalog_limits_107','algoback_plan_catalog_modules_107',
    'algoback_plan_mappings_status_107','algoback_plan_mappings_lifecycle_107',
    'subscription_entitlement_snapshots_subscription_fk_107',
    'subscription_entitlement_snapshots_link_fk_107',
    'subscription_entitlement_snapshots_prices_107',
    'subscription_entitlement_snapshots_limits_107',
    'subscription_entitlement_snapshots_modules_107',
    'subscription_entitlement_snapshots_fingerprint_107'
  ]) required(name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname=required.name AND convalidated
  );
  IF missing > 0 THEN RAISE EXCEPTION 'FALLO 107: faltan % constraints',missing; END IF;

  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version>=110) THEN
    IF (SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE' AND external_plan_code<>'internal_full') <> 4
       OR (SELECT count(*)
             FROM algoback_plan_mappings m JOIN plans p ON p.id=m.local_plan_id
            WHERE m.status='ACTIVE'
              AND (p.code,m.external_plan_code) IN (
                ('ESSENTIAL','esencial'),
                ('PROFESSIONAL','profesional'),
                ('ADVANCED','avanzado'),
                ('ENTERPRISE','empresarial')
              )) <> 4 THEN
      RAISE EXCEPTION 'FALLO 107/110: mapping explícito definitivo incompleto';
    END IF;
  ELSIF (SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE' AND external_plan_code<>'internal_full') <> 3
     OR NOT EXISTS (
       SELECT 1 FROM algoback_plan_mappings m JOIN plans p ON p.id=m.local_plan_id
       WHERE p.code='STARTER' AND m.external_plan_code='emprendedor' AND m.status='ACTIVE'
     )
     OR NOT EXISTS (
       SELECT 1 FROM algoback_plan_mappings m JOIN plans p ON p.id=m.local_plan_id
       WHERE p.code='PRO' AND m.external_plan_code='profesional' AND m.status='ACTIVE'
     )
     OR NOT EXISTS (
       SELECT 1 FROM algoback_plan_mappings m JOIN plans p ON p.id=m.local_plan_id
       WHERE p.code='BUSINESS' AND m.external_plan_code='empresarial' AND m.status='ACTIVE'
     ) THEN
    RAISE EXCEPTION 'FALLO 107: mapping explícito incompleto';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid IN (
      'algoback_plan_mappings'::regclass,
      'subscription_entitlement_snapshots'::regclass
    ) AND contype='f' AND confdeltype <> 'r'
  ) THEN
    RAISE EXCEPTION 'FALLO 107: FK histórica sin DELETE RESTRICT';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname='public'
      AND indexname='subscription_entitlement_current_107'
      AND indexdef LIKE '%WHERE (superseded_at IS NULL)%'
  ) THEN
    RAISE EXCEPTION 'FALLO 107: falta unicidad de entitlement vigente';
  END IF;
  RAISE NOTICE 'OK 107: catálogo, mapping, entitlements e aislamiento';
END $$;
