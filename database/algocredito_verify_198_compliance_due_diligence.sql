\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 198
    OR to_regclass('public.compliance_risk_assessments') IS NULL
    OR to_regclass('public.compliance_risk_assessment_reviews') IS NULL
    OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.compliance_risk_assessments'::regclass,
      'public.compliance_risk_assessment_reviews'::regclass) AND relrowsecurity AND relforcerowsecurity)<>2
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.compliance_policy_versions'::regclass AND tgname='compliance_matrix_approval_198')
    OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.client_compliance_profiles'::regclass
      AND attname='relationship_purpose' AND NOT attisdropped) THEN RAISE EXCEPTION 'COMPLIANCE198_VERIFY_FAILED';
 END IF;
END $$;
