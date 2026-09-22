-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='saas_billing_payment_mirrors'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'FALLO 108: espejo SaaS ausente o sin RLS forzada';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND tablename='saas_billing_payment_mirrors'
      AND policyname='tenant_isolation' AND qual LIKE '%app.tenant_id%'
      AND with_check LIKE '%app.tenant_id%'
  ) THEN
    RAISE EXCEPTION 'FALLO 108: política tenant incompleta';
  END IF;
  SELECT count(*) INTO missing FROM unnest(ARRAY[
    'algoback_tenant_links_status_108','algoback_tenant_links_remote_identity_108',
    'algoback_subscription_links_status_108','algoback_subscription_links_remote_identity_108',
    'algoback_subscription_links_masked_card_108',
    'algoback_operations_command_108','algoback_operations_money_key_108',
    'saas_billing_payment_mirrors_link_fk_108','saas_billing_payment_mirrors_external_108',
    'saas_billing_payment_mirrors_status_108'
  ]) required(name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname=required.name AND convalidated
  );
  IF missing > 0 THEN RAISE EXCEPTION 'FALLO 108: faltan % constraints',missing; END IF;
  -- La 110 amplía los códigos de plan y reemplaza la restricción de estado
  -- pendiente sin debilitar la máquina de estados original; la 112 la vuelve a
  -- reemplazar al retirar los planes legacy. Lo que esta comprobación exige es
  -- que exista y esté validada alguna de ellas, no una en concreto: fijar el
  -- nombre hacía fallar la verificación en toda instalación a partir del 112.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname IN ('algoback_subscription_links_pending_108',
                       'algoback_subscription_links_pending_110',
                       'algoback_subscription_links_pending_112')
       AND convalidated
  ) THEN
    RAISE EXCEPTION 'FALLO 108: falta constraint de estado pendiente';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='saas_billing_payment_mirrors'::regclass
      AND contype='f' AND confdeltype <> 'r'
  ) THEN
    RAISE EXCEPTION 'FALLO 108: FK reconciliable sin DELETE RESTRICT';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name IN (
      'algoback_tenant_links','algoback_subscription_links',
      'algoback_operations','saas_billing_payment_mirrors'
    ) AND column_name IN (
      'api_key','hmac_secret','x_firma','pan','cvc','expiration','token'
    )
  ) THEN
    RAISE EXCEPTION 'FALLO 108: columna sensible prohibida';
  END IF;
  RAISE NOTICE 'OK 108: onboarding, lifecycle, mirror SaaS y aislamiento';
END $$;
