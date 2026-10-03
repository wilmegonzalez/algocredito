-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=110
        OR (version>110 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 110: migración no registrada';
  END IF;

  IF EXISTS (SELECT 1 FROM plans WHERE code IN ('STARTER','PRO','BUSINESS') AND (is_active OR is_listed)) THEN
    RAISE EXCEPTION 'FALLO 110: plan comercial anterior sigue disponible';
  END IF;

  SELECT count(*) INTO missing FROM (VALUES
    ('ESSENTIAL','Esencial',12::numeric,120::numeric,2,500,500,1,3,'{}'::text[]),
    ('PROFESSIONAL','Profesional',24,240,8,5000,5000,5,15,ARRAY['collections','portfolio','cash']::text[]),
    ('ADVANCED','Avanzado',39,390,20,15000,15000,12,40,ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[]),
    ('ENTERPRISE','Empresarial',69,690,NULL,NULL,NULL,NULL,NULL,ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[])
  ) expected(code,name,monthly,yearly,users,loans,clients,branches,products,modules)
  WHERE NOT EXISTS (
    SELECT 1 FROM plans p WHERE p.code=expected.code AND p.name=expected.name
      AND p.price_monthly=expected.monthly AND p.price_yearly=expected.yearly
      AND p.max_users IS NOT DISTINCT FROM expected.users
      AND p.max_active_loans IS NOT DISTINCT FROM expected.loans
      AND p.max_clients IS NOT DISTINCT FROM expected.clients
      AND p.max_branches IS NOT DISTINCT FROM expected.branches
      AND p.max_loan_products IS NOT DISTINCT FROM expected.products
      AND p.included_modules=expected.modules AND p.is_active AND p.is_listed
  );
  IF missing>0 THEN RAISE EXCEPTION 'FALLO 110: % planes no coinciden',missing; END IF;

  IF NOT EXISTS (SELECT 1 FROM plans WHERE code='TRIAL' AND is_active AND NOT is_listed
    AND price_monthly=0 AND price_yearly IS NULL AND max_users=1 AND max_active_loans=5
    AND max_clients=5 AND max_branches=1 AND max_loan_products=3
    AND included_modules='{}'::text[]) THEN
    RAISE EXCEPTION 'FALLO 110: trial no está separado o cambió sus límites';
  END IF;

  IF (SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE' AND external_plan_code<>'internal_full')<>4
     OR EXISTS (
       SELECT 1 FROM (VALUES
         ('ESSENTIAL','esencial'),('PROFESSIONAL','profesional'),
         ('ADVANCED','avanzado'),('ENTERPRISE','empresarial')
       ) expected(local_code,external_code)
       WHERE NOT EXISTS (
         SELECT 1 FROM algoback_plan_mappings m JOIN plans p ON p.id=m.local_plan_id
          WHERE p.code=expected.local_code AND m.external_plan_code=expected.external_code
            AND m.status='ACTIVE'
       )
     ) THEN RAISE EXCEPTION 'FALLO 110: mapping definitivo incompleto'; END IF;

  IF EXISTS (SELECT 1 FROM algoback_plan_mappings
    WHERE status='ACTIVE' AND external_plan_code='emprendedor') THEN
    RAISE EXCEPTION 'FALLO 110: emprendedor sigue activo';
  END IF;

  /*
   * Las cinco restricciones, con el nombre que tengan.
   *
   * La 112 las reemplazó al retirar los planes legacy y les cambió el sufijo,
   * así que fijar aquí el de la 110 hacía fallar esta verificación en toda
   * instalación a partir de esa migración —incluida cualquier instalación
   * nueva, que restaura un baseline ya posterior—. Lo que hay que exigir es
   * que la regla exista y esté validada, no cómo se llama su última versión.
   */
  SELECT count(*) INTO missing FROM unnest(ARRAY[
    'algoback_plan_catalog_code','algoback_plan_mappings_code',
    'subscription_entitlement_snapshots_plan_code',
    'algoback_subscription_links_plan','algoback_subscription_links_pending'
  ]) required(name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname ~ ('^' || required.name || '_[0-9]{3}$') AND convalidated
  );
  IF missing>0 THEN RAISE EXCEPTION 'FALLO 110: faltan % constraints',missing; END IF;

  RAISE NOTICE 'OK 110: cuatro planes, trial separado y mappings definitivos';
END $$;
