-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF COALESCE((SELECT max(version) FROM public.schema_migrations),0) NOT IN (222,223)
    OR to_regclass('public.background_jobs') IS NULL THEN
    RAISE EXCEPTION 'REPORT_SCHEDULES_223_REQUIRES_222';
  END IF;
END $$;
