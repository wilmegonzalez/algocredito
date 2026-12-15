-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) NOT IN (237, 238)
    OR to_regprocedure('public.external_interest_preparations_guard_224()') IS NULL
    OR to_regprocedure('public.external_interest_reservation_guard_225()') IS NULL
    OR to_regprocedure('public.external_interest_rule_guard_226()') IS NULL
    OR to_regprocedure('public.interest_bank_beneficiary_guard_227()') IS NULL
    OR to_regprocedure('public.interest_bank_order_guard_227()') IS NULL
    OR to_regprocedure('public.interest_bank_simulate_227(uuid,uuid,uuid,uuid,text)') IS NULL
    OR to_regclass('public.interest_bank_sim_key_227') IS NULL
    OR NOT EXISTS (
      SELECT FROM public.account_product_types
      WHERE code = 'SAVINGS_DEMAND' AND regulatory_class = 'DEPOSIT_TAKING'
    )
  THEN RAISE EXCEPTION 'MIGRATION_238_REQUIRES_237_EXTERNAL_INTEREST'; END IF;
END $$;
