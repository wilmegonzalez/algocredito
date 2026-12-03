-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE offenders text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 209)
     OR to_regclass('public.loan_business_gates') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.loan_business_gates'::regclass AND relrowsecurity AND relforcerowsecurity)
     OR to_regprocedure('public.business_lending_enabled_209(uuid)') IS NULL
     OR to_regprocedure('public.business_contract_signatures_satisfied_209(uuid,uuid)') IS NULL
     -- Los tres disparadores de 201 siguen; cuentas y afiliaciones de empresa siguen bloqueadas.
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
          'account_parties_company_guard_201','party_affiliations_company_guard_201')) <> 3
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_business_origination_209','loans_business_disbursement_209',
          'loan_contracts_business_signed_209','guarantors_business_guard_209','loan_guarantors_business_guard_209',
          'collateral_assets_business_guard_209','loan_business_gates_guard_209')) <> 7
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.guarantors'::regclass AND attname = 'company_client_id')
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.collateral_assets'::regclass AND attname = 'owner_client_id')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.loan_products'::regclass AND attname = 'eligible_party_types') THEN
    RAISE EXCEPTION 'BUSINESS_LENDING209_VERIFY_FAILED';
  END IF;
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND ((length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9);
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'BUSINESS_LENDING209_POLICY_OFFENDERS: %', offenders;
  END IF;
END $$;
