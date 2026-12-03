\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (229,230)
    OR to_regclass('public.report_risk_evidence_229') IS NULL THEN
    RAISE EXCEPTION 'REPORT_GOVERNANCE_PREDECESSOR_229';
  END IF;
END $$;
