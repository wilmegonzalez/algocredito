-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.report_governance_230'::regclass AND relrowsecurity AND relforcerowsecurity)
   OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('report_governance_rows_230','report_governance_truncate_230',
     'report_mapping_history_230','report_mapping_history_truncate_230','report_mapping_lines_history_230','report_mapping_lines_truncate_230') AND tgenabled='O')<>6
 THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_CONTRACT_230'; END IF;
END $$;
