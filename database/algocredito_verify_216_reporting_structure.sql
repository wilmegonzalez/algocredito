\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=216 AND name IN ('Reporting structural observations','baseline_v216'))
    OR (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname IN ('report_portfolio_captures','report_portfolio_capture_loans','report_portfolio_capture_ledger')
          AND c.relrowsecurity AND c.relforcerowsecurity)<>3
    OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
        AND tgrelid IN ('public.report_portfolio_captures'::regclass,'public.report_portfolio_capture_loans'::regclass,'public.report_portfolio_capture_ledger'::regclass)
        AND tgname IN ('report_capture_rows_216','report_capture_truncate_216'))<>6 THEN
    RAISE EXCEPTION 'REPORTING_STRUCTURE_216_INCOMPLETE';
  END IF;
END $$;
