-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=217
       AND name IN ('Reporting RLS session InitPlan','baseline_v217'))
     OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname='public' AND policyname='report_capture_branch_216'
            AND tablename IN ('report_portfolio_capture_loans','report_portfolio_capture_ledger')
            AND permissive='RESTRICTIVE' AND cmd='ALL' AND roles=ARRAY['public'::name]
            AND with_check IS NULL
            AND (length(qual)-length(replace(qual,'( SELECT ','')))/9=3
            AND qual ~ '\( SELECT .*current_setting\(''app\.branch_ids'''
         ) <> 2
     OR (SELECT count(*) FROM pg_catalog.pg_class
          WHERE relnamespace='public'::regnamespace AND relrowsecurity AND relforcerowsecurity
            AND relname IN ('report_portfolio_captures','report_portfolio_capture_loans','report_portfolio_capture_ledger')) <> 3
     OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname='public' AND policyname='report_capture_tenant_216'
            AND tablename IN ('report_portfolio_captures','report_portfolio_capture_loans','report_portfolio_capture_ledger')
            AND permissive='PERMISSIVE' AND cmd='ALL') <> 3 THEN
    RAISE EXCEPTION 'REPORTING_RLS_217_INCOMPLETE';
  END IF;
END $$;
