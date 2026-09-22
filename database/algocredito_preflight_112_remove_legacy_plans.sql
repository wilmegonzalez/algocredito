-- Read-only. Bloquea eliminación si un dato operativo todavía usa planes legacy.
\set ON_ERROR_STOP on

DO $$
DECLARE
  references_found bigint;
  unexpected_fk text;
BEGIN
  IF coalesce((SELECT max(version) FROM schema_migrations),0)<>111 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: schema esperado 111';
  END IF;

  SELECT count(*) INTO references_found
    FROM subscriptions subscription
    JOIN plans plan ON plan.id=subscription.plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS');
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: % suscripciones usan planes legacy',references_found;
  END IF;

  SELECT count(*) INTO references_found
    FROM subscription_entitlement_snapshots snapshot
    JOIN plans plan ON plan.id=snapshot.local_plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS')
      OR snapshot.external_plan_code='emprendedor';
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: % snapshots usan contrato legacy',references_found;
  END IF;

  SELECT count(*) INTO references_found
    FROM plan_store_products product
    JOIN plans plan ON plan.id=product.plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS');
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: % productos Apple/Google usan planes legacy',references_found;
  END IF;

  SELECT count(*) INTO references_found
    FROM subscription_purchase_intents intent
    JOIN plan_store_products product ON product.id=intent.store_product_id
    JOIN plans plan ON plan.id=product.plan_id
   WHERE plan.code IN ('STARTER','PRO','BUSINESS');
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: % intenciones de compra usan planes legacy',references_found;
  END IF;

  SELECT count(*) INTO references_found
    FROM algoback_subscription_links link
   WHERE link.requested_plan='emprendedor' OR link.pending_plan='emprendedor';
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: % vínculos AlgoBack usan emprendedor',references_found;
  END IF;

  -- Filas REVOKED/inactivas creadas por 107-110 son objetivos de limpieza,
  -- no referencias operativas. Cualquier fila activa sí bloquea el upgrade.
  SELECT count(*) INTO references_found
    FROM algoback_plan_mappings mapping
    LEFT JOIN plans plan ON plan.id=mapping.local_plan_id
   WHERE (plan.code IN ('STARTER','PRO','BUSINESS')
          OR mapping.external_plan_code='emprendedor')
     AND mapping.status<>'REVOKED';
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: % mappings legacy siguen activos',references_found;
  END IF;

  SELECT count(*) INTO references_found
    FROM algoback_plan_catalog
   WHERE external_plan_code='emprendedor' AND is_active;
  IF references_found<>0 THEN
    RAISE EXCEPTION 'PREFLIGHT 112: catálogo emprendedor sigue activo';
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
    RAISE EXCEPTION 'PREFLIGHT 112: FKs a plans no auditadas: %',unexpected_fk;
  END IF;
END $$;

