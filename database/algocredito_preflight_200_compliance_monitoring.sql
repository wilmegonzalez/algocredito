\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<>199
   OR to_regprocedure('public.compliance_protect_confidential_table_197(regclass)') IS NULL
   OR to_regclass('public.customer_account_bank_deposits') IS NULL
   OR to_regclass('public.compliance_aml_rules') IS NOT NULL THEN
   RAISE EXCEPTION 'COMPLIANCE200_PREFLIGHT_FAILED';
 END IF;
END $$;
