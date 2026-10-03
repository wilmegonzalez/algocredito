-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=137 OR (version>137 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 137: migración no registrada';
  END IF;

  SELECT count(*) INTO missing
    FROM unnest(ARRAY[
      'algoback_plan_catalog_price_yearly_137',
      'subscription_entitlement_price_yearly_137'
    ]) required(name)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_constraint
      WHERE conname=required.name AND convalidated
        AND pg_get_constraintdef(oid) LIKE '%round((price_yearly / (12)::numeric), 2)%'
        AND pg_get_constraintdef(oid) LIKE '%round((price_yearly_per_month * (12)::numeric), 2)%'
   );
  IF missing>0 THEN
    RAISE EXCEPTION 'FALLO 137: faltan % constraints de precio anual con redondeo',missing;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname IN ('algoback_plan_catalog_price_yearly_111',
                       'subscription_entitlement_price_yearly_111')
  ) THEN
    RAISE EXCEPTION 'FALLO 137: sigue vigente la regla estricta de la 111';
  END IF;

  IF EXISTS (
    SELECT 1 FROM algoback_plan_catalog
     WHERE external_plan_code<>'internal_full' AND (price_yearly<=0 OR NOT (
       price_yearly=round(price_yearly_per_month*12,2)
       OR price_yearly_per_month=round(price_yearly/12,2)))
  ) OR EXISTS (
    SELECT 1 FROM subscription_entitlement_snapshots
     WHERE external_plan_code<>'internal_full' AND (price_yearly<=0 OR NOT (
       price_yearly=round(price_yearly_per_month*12,2)
       OR price_yearly_per_month=round(price_yearly/12,2)))
  ) THEN
    RAISE EXCEPTION 'FALLO 137: precio anual inconsistente';
  END IF;

  RAISE NOTICE 'OK 137: precio anual AlgoBack admite el redondeo del equivalente mensual';
END $$;
