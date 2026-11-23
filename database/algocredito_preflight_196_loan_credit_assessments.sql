-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) <> 195
    OR to_regclass('public.loan_credit_assessments') IS NOT NULL THEN
    RAISE EXCEPTION 'LOAN_CREDIT_ASSESSMENT196_REQUIRES195';
  END IF;
END $$;
