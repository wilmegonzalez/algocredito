-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE target text; missing integer;
BEGIN
  FOREACH target IN ARRAY ARRAY['algoback_tenant_links','algoback_subscription_links','algoback_operations'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=target AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'FALLO 106: tabla ausente o RLS no forzada: %', target;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=target
      AND policyname='tenant_isolation' AND qual LIKE '%app.tenant_id%' AND with_check LIKE '%app.tenant_id%') THEN
      RAISE EXCEPTION 'FALLO 106: política tenant incompleta: %', target;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='subscriptions' AND column_name='billing_authority' AND is_nullable='NO') THEN
    RAISE EXCEPTION 'FALLO 106: autoridad de facturación ausente';
  END IF;
  SELECT count(*) INTO missing FROM unnest(ARRAY[
    'subscriptions_billing_authority_106','subscriptions_authority_identity_106',
    'algoback_tenant_links_tenant_106','algoback_tenant_links_external_id_106',
    'algoback_subscription_links_tenant_fk_106','algoback_subscription_links_authority_fk_106',
    'algoback_subscription_links_external_id_106','algoback_operations_tenant_fk_106',
    'algoback_operations_subscription_fk_106','algoback_operations_idempotency_106',
    'algoback_operations_status_106',
    'algoback_operations_fingerprint_106','algoback_operations_results_106',
    'algoback_operations_finished_106'
  ]) required(name) WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname=required.name AND convalidated);
  IF missing > 0 THEN RAISE EXCEPTION 'FALLO 106: faltan % constraints', missing; END IF;
  -- La 108 amplía los comandos del ledger y reemplaza esta restricción sin
  -- debilitarla. El verify 106 debe aceptar la invariantes original o su
  -- sucesora para poder auditar un baseline actual sin exigir nombres obsoletos.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conname IN ('algoback_operations_money_key_106','algoback_operations_money_key_108')
      AND convalidated) THEN
    RAISE EXCEPTION 'FALLO 106: falta protección de idempotencia monetaria';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid IN
    ('algoback_tenant_links'::regclass,'algoback_subscription_links'::regclass,'algoback_operations'::regclass)
    AND contype='f' AND confdeltype <> 'r') THEN
    RAISE EXCEPTION 'FALLO 106: identidad reconciliable sin DELETE RESTRICT';
  END IF;
  -- Un baseline canónico registra únicamente su versión final. Por eso una
  -- versión posterior también prueba que la retirada de la 109 ya aplica.
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version>=109) THEN
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN (
      'billing_attempt_authority_106','billing_invoice_authority_106',
      'billing_registration_authority_106','subscriptions_authority_change_106'
    )) THEN RAISE EXCEPTION 'FALLO 106/109: trigger del motor retirado todavía existe'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgname='algoback_operations_identity_106' AND tgenabled='O') THEN
      RAISE EXCEPTION 'FALLO 106/109: falta protección del ledger AlgoBack';
    END IF;
  ELSE
    SELECT count(*) INTO missing FROM unnest(ARRAY[
      'billing_attempt_authority_106','billing_invoice_authority_106',
      'billing_registration_authority_106','subscriptions_authority_change_106',
      'algoback_operations_identity_106'
    ]) required(name) WHERE NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgname=required.name AND tgenabled='O'
    );
    IF missing > 0 THEN RAISE EXCEPTION 'FALLO 106: protección de motores incompleta'; END IF;
  END IF;
  RAISE NOTICE 'OK 106: autoridad, vínculos, ledger e aislamiento de AlgoBack';
END $$;
