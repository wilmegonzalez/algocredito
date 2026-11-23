-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.loan_credit_assessments'::regclass
       AND relrowsecurity AND relforcerowsecurity)
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.loan_credit_assessments'::regclass
       AND tgname = 'loan_credit_assessment_immutable_196' AND tgenabled = 'O')
    OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.loan_credit_assessments'::regclass) <> 2
    OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.loan_credit_assessments'::regclass
       AND attname = 'snapshot_sha256' AND attgenerated = 's') THEN
    RAISE EXCEPTION 'LOAN_CREDIT_ASSESSMENT196_INVALID';
  END IF;
END $$;
