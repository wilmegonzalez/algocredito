-- verify-mode: read-only
-- Verify 171: débitos automáticos de cuotas desde cuentas. Acepta historia real o baseline_v171.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 171 THEN RAISE EXCEPTION 'Missing171'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'customer_account_autodebit_mandate_guard_171','customer_account_autodebit_mandates_no_truncate_171',
        'customer_account_autodebit_mandate_event_171','customer_account_autodebit_mandate_events_immutable_171',
        'customer_account_autodebit_mandate_events_no_truncate_171','customer_account_autodebit_execution_guard_171',
        'customer_account_autodebit_executions_no_truncate_171','customer_account_autodebit_attempts_immutable_171',
        'customer_account_autodebit_attempts_no_truncate_171')) <> 9 THEN
    RAISE EXCEPTION 'Verify 171: automatic debit guards incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname LIKE '%\_171' AND prosecdef) THEN
    RAISE EXCEPTION 'Verify 171: automatic debit guards must run as invoker';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_payment_channel_valid_048'
                   AND pg_get_constraintdef(oid) LIKE '%IN_PERSON%' AND pg_get_constraintdef(oid) LIKE '%CARD_NETWORK%'
                   AND pg_get_constraintdef(oid) LIKE '%DIGITAL%' AND pg_get_constraintdef(oid) LIKE '%AUTO_DEBIT%') THEN
    RAISE EXCEPTION 'Verify 171: payment channels must keep previous values and add AUTO_DEBIT';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_account_loan_payments_authorization_method_check'
                   AND pg_get_constraintdef(oid) LIKE '%SIGNED_FORM%' AND pg_get_constraintdef(oid) LIKE '%IN_PERSON_CONFIRMATION%'
                   AND pg_get_constraintdef(oid) LIKE '%STANDING_MANDATE%') THEN
    RAISE EXCEPTION 'Verify 171: authorization methods must keep previous values and add the standing mandate';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_product_versions'
        AND column_name = 'loan_autodebit_enabled') <> 1
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customer_account_loan_payments'
        AND column_name IN ('origin','mandate_id','execution_id')) <> 3 THEN
    RAISE EXCEPTION 'Verify 171: automatic debit columns missing';
  END IF;
  IF public.account_autodebit_executor_171() <> 'a1710000-0000-4000-8000-000000000171'::uuid THEN
    RAISE EXCEPTION 'Verify 171: technical executor identity changed';
  END IF;
END $$;
SELECT public.customer_accounts_schema_contract_171();
