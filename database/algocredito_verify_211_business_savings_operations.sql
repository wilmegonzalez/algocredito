-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE offenders text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version IN (211) OR name = 'baseline_v211')
     OR to_regclass('public.business_savings_authorizations') IS NULL
     OR to_regclass('public.business_savings_account_links') IS NULL
     OR EXISTS (SELECT 1 FROM pg_class WHERE relname IN ('business_savings_authorizations','business_savings_account_links')
          AND relnamespace = 'public'::regnamespace AND NOT (relrowsecurity AND relforcerowsecurity))
     OR to_regprocedure('public.business_savings_enabled_211(uuid)') IS NULL
     OR to_regprocedure('public.business_savings_signers_ok_211(uuid,uuid,text,numeric,text,uuid[])') IS NULL
     -- Bloqueos de 201 siguen; afiliaciones de empresa siguen rechazadas.
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
          'account_parties_company_guard_201','party_affiliations_company_guard_201')) <> 3
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('business_savings_movement_211','business_savings_account_status_211',
          'business_savings_mandate_guard_211')) <> 3
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.customer_account_autodebit_mandates'::regclass
          AND attname = 'business_instrument_id')
     -- Lectura de las guardas sobre instrumentos y firmas de 210, sin quitar el alcance ordinario.
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public'
          AND tablename IN ('business_savings_product_eligibility','business_savings_instruments','business_savings_signatures')
          AND policyname IN ('business_savings_read_scope','business_savings_client_scope')
          AND qual LIKE '%business_savings_guard_read_211%' AND qual LIKE '%business_savings_actor_210%') <> 5 THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS211_VERIFY_FAILED';
  END IF;
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND ((length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9);
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS211_POLICY_OFFENDERS: %', offenders;
  END IF;
END $$;
