-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=223)
    OR (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname='public' AND c.relname IN ('report_schedules','report_schedule_deliveries')
           AND c.relrowsecurity AND c.relforcerowsecurity) <> 2
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public'
         AND policyname='report_schedule_tenant_223'
         AND tablename IN ('report_schedules','report_schedule_deliveries')) <> 2
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public'
         AND policyname='report_schedule_branch_223' AND permissive='RESTRICTIVE'
         AND tablename IN ('report_schedules','report_schedule_deliveries')) <> 2
    OR to_regprocedure('public.next_report_schedule_223(date,time,text,text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'REPORT_SCHEDULES_223_INVALID';
  END IF;
END $$;
