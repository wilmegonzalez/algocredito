-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE legacy text;
BEGIN
  FOREACH legacy IN ARRAY ARRAY[
    'billing_payment_methods','billing_invoices','billing_charge_attempts',
    'billing_card_registrations'
  ] LOOP
    IF to_regclass('public.' || legacy) IS NOT NULL THEN
      RAISE EXCEPTION 'FALLO 109: tabla de billing web local todavía existe: %', legacy;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='subscriptions'
      AND column_name IN (
        'renewal_anchor_day','current_period_starts_at','cancelled_by','cancelled_at'
      )
  ) THEN
    RAISE EXCEPTION 'FALLO 109: columnas exclusivas del motor web local todavía existen';
  END IF;

  IF to_regprocedure('public.billing_tenant_for_order_102(character varying)') IS NOT NULL
     OR to_regprocedure('public.enforce_local_billing_authority_106()') IS NOT NULL
     OR to_regprocedure('public.protect_billing_authority_change_106()') IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 109: función del motor web local todavía existe';
  END IF;

  -- Upgrade incremental: 109 está registrada. Baseline actual: solo registra
  -- la versión final sucesora, que incorpora íntegramente esta migración.
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version>=109) THEN
    RAISE EXCEPTION 'FALLO 109: migración no registrada';
  END IF;

  IF to_regclass('public.subscription_purchase_events') IS NULL
     OR to_regclass('public.subscription_purchase_intents') IS NULL
     OR to_regclass('public.subscription_webhook_routes') IS NULL THEN
    RAISE EXCEPTION 'FALLO 109: estructuras Apple/Google fueron retiradas';
  END IF;

  IF to_regclass('public.algoback_operations') IS NULL
     OR to_regclass('public.saas_billing_payment_mirrors') IS NULL THEN
    RAISE EXCEPTION 'FALLO 109: estructuras AlgoBack fueron retiradas';
  END IF;

  RAISE NOTICE 'OK 109: motor web local ausente; AlgoBack y stores preservados';
END $$;
