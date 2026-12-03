\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=214 AND name='report_methodology')
    OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.report_profitability_methodologies'::regclass
      AND relrowsecurity AND relforcerowsecurity)
    OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.report_profitability_methodologies'::regclass
      AND polname='tenant_isolation')
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.report_profitability_methodologies'::regclass
      AND NOT tgisinternal AND tgenabled='O' AND tgname LIKE 'report_profitability%214')<>2
    OR NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='public.report_profitability_approved_date_214'::regclass AND indisvalid)
  THEN RAISE EXCEPTION 'REPORT_METHODOLOGY214_VERIFY_FAILED'; END IF;
END $$;
