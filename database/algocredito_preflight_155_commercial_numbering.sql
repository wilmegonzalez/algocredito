-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=154) THEN
  RAISE EXCEPTION 'Schema154 is required before commercial numbering';
 END IF;
END $$;
