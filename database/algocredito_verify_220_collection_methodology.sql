-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=220)
    OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.report_collection_methods'::regclass,
      'public.report_collection_boundaries'::regclass,'public.report_collection_obligations'::regclass,
      'public.report_collection_results'::regclass,'public.report_collection_open_receipts'::regclass) AND relrowsecurity AND relforcerowsecurity)<>5
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND policyname='collection_branch_220'
      AND permissive='RESTRICTIVE' AND tablename IN ('report_collection_obligations','report_collection_results'))<>2
    OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('collection_rows_220','collection_truncate_220') AND tgenabled='O'
      AND tgrelid IN ('public.report_collection_methods'::regclass,'public.report_collection_boundaries'::regclass,
      'public.report_collection_obligations'::regclass,'public.report_collection_results'::regclass,'public.report_collection_open_receipts'::regclass))<>10 THEN
    RAISE EXCEPTION 'COLLECTION_METHODOLOGY_220_INCOMPLETE';
  END IF;
END $$;
