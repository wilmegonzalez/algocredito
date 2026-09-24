-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing integer;
BEGIN
  -- Una instalación nueva restaura un baseline y registra una única fila
  -- `baseline_vNNN`: no finge haber ejecutado la historia, así que preguntar
  -- por la fila 111 exacta la daba por no migrada. Lo que hay que exigir es
  -- que el esquema la incluya, directamente o dentro de un baseline posterior.
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=111 OR (version>111 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 111: migración no registrada';
  END IF;

  SELECT count(*) INTO missing
    FROM (VALUES
      ('algoback_plan_catalog','price_yearly'),
      ('subscription_entitlement_snapshots','price_yearly')
    ) required(table_name,column_name)
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema='public'
        AND c.table_name=required.table_name
        AND c.column_name=required.column_name
        AND c.data_type='numeric'
        AND c.is_nullable='NO'
   );
  IF missing>0 THEN
    RAISE EXCEPTION 'FALLO 111: faltan % columnas price_yearly NOT NULL',missing;
  END IF;

  -- La 137 sustituye estas restricciones por otras que admiten el redondeo
  -- del equivalente mensual; desde entonces las comprueba su propio verify.
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version>=137) THEN
    SELECT count(*) INTO missing
      FROM unnest(ARRAY[
        'algoback_plan_catalog_price_yearly_111',
        'subscription_entitlement_price_yearly_111'
      ]) required(name)
     WHERE NOT EXISTS (
       SELECT 1 FROM pg_constraint WHERE conname=required.name AND convalidated
     );
    IF missing>0 THEN
      RAISE EXCEPTION 'FALLO 111: faltan % constraints de precio anual',missing;
    END IF;

    IF EXISTS (
      SELECT 1 FROM algoback_plan_catalog
       WHERE price_yearly<=0 OR price_yearly<>round(price_yearly_per_month*12,2)
    ) OR EXISTS (
      SELECT 1 FROM subscription_entitlement_snapshots
       WHERE price_yearly<=0 OR price_yearly<>round(price_yearly_per_month*12,2)
    ) THEN
      RAISE EXCEPTION 'FALLO 111: precio anual inconsistente';
    END IF;
  END IF;

  IF position('NEW.price_yearly' IN pg_get_functiondef(
    'protect_entitlement_snapshot_107()'::regprocedure
  ))=0 THEN
    RAISE EXCEPTION 'FALLO 111: snapshot no protege price_yearly como inmutable';
  END IF;

  RAISE NOTICE 'OK 111: precio anual AlgoBack conservado sin reconstrucción en lectura';
END $$;
