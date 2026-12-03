-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 197
    OR to_regclass('public.compliance_risk_assessments') IS NOT NULL THEN
    RAISE EXCEPTION 'COMPLIANCE198_REQUIRES197';
  END IF;
END $$;
