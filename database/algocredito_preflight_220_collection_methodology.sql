-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (219,220)
    OR to_regclass('public.report_portfolio_captures') IS NULL THEN
    RAISE EXCEPTION 'COLLECTION_METHODOLOGY_220_REQUIRES_219';
  END IF;
END $$;
