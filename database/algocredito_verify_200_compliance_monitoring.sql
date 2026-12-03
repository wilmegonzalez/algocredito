\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<>200 OR to_regclass('public.compliance_aml_operations') IS NULL
   OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.compliance_aml_rules'::regclass,'public.compliance_aml_runs'::regclass,
     'public.compliance_aml_findings'::regclass,'public.compliance_aml_reviews'::regclass) AND relrowsecurity AND relforcerowsecurity)<>4
   OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename LIKE 'compliance_aml_%'
      AND policyname='compliance_confidential_197' AND permissive='RESTRICTIVE')<>4 THEN
   RAISE EXCEPTION 'COMPLIANCE200_VERIFY_FAILED';
 END IF;
END $$;
