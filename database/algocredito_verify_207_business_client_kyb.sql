-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE offenders text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 207)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.compliance_screening_checks'::regclass
          AND attname = 'related_person_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.compliance_screening_pep'::regclass
          AND attname = 'related_person_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.client_beneficial_owner_determinations'::regclass
          AND attname = 'no_share_capital_declared' AND NOT attisdropped)
     OR to_regprocedure('public.compliance_kyb_risk_result_207(jsonb,jsonb)') IS NULL
     OR to_regprocedure('public.client_company_has_pep_207(uuid,uuid)') IS NULL
     OR to_regclass('public.compliance_screening_checks_request_subject_207') IS NULL
     -- El bloqueo financiero de 201 sigue en su sitio.
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
          'account_parties_company_guard_201','party_affiliations_company_guard_201')) <> 3 THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_KYB207_VERIFY_FAILED';
  END IF;
  -- La regla de 135 vale para toda la base.
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND ((length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9);
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_KYB207_POLICY_OFFENDERS: %', offenders;
  END IF;
END $$;
