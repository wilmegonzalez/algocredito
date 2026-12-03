-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (221,222)
     OR to_regclass('public.report_collection_results') IS NULL
     OR to_regclass('public.report_collection_methods') IS NULL THEN
    RAISE EXCEPTION 'REPORT_OBLIGATIONS_222_REQUIRES_221';
  END IF;
END $$;
