-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE offenders text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 208)
     OR to_regclass('public.loan_product_party_eligibility') IS NULL
     OR to_regclass('public.client_business_financial_analyses') IS NULL
     OR to_regclass('public.client_representation_power_limits') IS NULL
     OR to_regclass('public.loan_contract_signatures') IS NULL
     OR to_regprocedure('public.business_lending_guard_208()') IS NULL
     OR EXISTS (SELECT 1 FROM pg_class WHERE relname IN ('loan_product_party_eligibility','client_business_financial_analyses',
          'client_representation_power_limits','loan_contract_signatures') AND relnamespace = 'public'::regnamespace
          AND NOT (relrowsecurity AND relforcerowsecurity))
     -- K4-A no levanta nada: los bloqueos financieros de 201 siguen y loans no cambió.
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
          'account_parties_company_guard_201','party_affiliations_company_guard_201')) <> 3
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.loan_products'::regclass
          AND attname = 'eligible_party_types') THEN
    RAISE EXCEPTION 'BUSINESS_LENDING208_VERIFY_FAILED';
  END IF;
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND ((length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9);
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'BUSINESS_LENDING208_POLICY_OFFENDERS: %', offenders;
  END IF;
END $$;
