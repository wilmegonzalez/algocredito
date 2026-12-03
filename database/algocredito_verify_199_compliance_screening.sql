\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 199
    OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.compliance_screening_checks'::regclass,
      'public.compliance_screening_reviews'::regclass,'public.compliance_screening_pep'::regclass,'public.compliance_screening_pep_reviews'::regclass)
      AND relrowsecurity AND relforcerowsecurity) <> 4 THEN
    RAISE EXCEPTION 'COMPLIANCE199_VERIFY_FAILED';
  END IF;
END $$;
