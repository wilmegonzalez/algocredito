-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF COALESCE((SELECT max(version) FROM public.schema_migrations), 0) NOT IN (216,217)
     OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname='public' AND policyname='report_capture_branch_216'
            AND tablename IN ('report_portfolio_capture_loans','report_portfolio_capture_ledger')
            AND permissive='RESTRICTIVE' AND cmd='ALL') <> 2 THEN
    RAISE EXCEPTION 'REPORTING_RLS_217_REQUIRES_216';
  END IF;
END $$;
