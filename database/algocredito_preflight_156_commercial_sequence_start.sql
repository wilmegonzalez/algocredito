-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=155) OR
    to_regclass('public.commercial_numbering_formats') IS NULL OR
    to_regclass('public.commercial_numbering_issues') IS NULL THEN
  RAISE EXCEPTION 'Schema155 commercial numbering is required';
 END IF;
END $$;
