-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  guard regprocedure;
  definition text;
BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 238 THEN
    RAISE EXCEPTION 'MIGRATION_238_NOT_INSTALLED';
  END IF;
  FOREACH guard IN ARRAY ARRAY[
    'public.external_interest_preparations_guard_224()'::regprocedure,
    'public.external_interest_reservation_guard_225()'::regprocedure,
    'public.external_interest_rule_guard_226()'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(guard);
    IF position('product_type.code = p.product_type' IN definition) = 0
      OR position('product_type.regulatory_class = ''DEPOSIT_TAKING''' IN definition) = 0
      OR position('p.regulatory_class' IN definition) > 0
    THEN RAISE EXCEPTION 'MIGRATION_238_PRODUCT_TYPE_MISMATCH: %', guard;
    END IF;
  END LOOP;
  IF position('rule.tax_mode' IN pg_get_functiondef('public.interest_bank_beneficiary_guard_227()'::regprocedure)) > 0
    OR position('rule.tax_account_id' IN pg_get_functiondef('public.interest_bank_order_guard_227()'::regprocedure)) = 0
    OR position('active_reservation.released_at' IN pg_get_functiondef('public.interest_bank_order_guard_227()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'MIGRATION_238_WITHHOLDING_GUARD_MISMATCH'; END IF;
  IF position('ON CONFLICT (singleton) DO NOTHING' IN pg_get_functiondef(
    'public.interest_bank_simulate_227(uuid,uuid,uuid,uuid,text)'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'MIGRATION_238_SIMULATOR_INSTALLATION_KEY_MISMATCH'; END IF;
END $$;
