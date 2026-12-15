-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) < 236 THEN
    RAISE EXCEPTION 'MIGRATION_237_REQUIRES_236';
  END IF;
END $$;
