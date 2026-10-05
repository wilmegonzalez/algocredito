-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF to_regclass('public.users') IS NULL OR to_regclass('public.auth_sessions') IS NULL
 OR NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=145) THEN
  RAISE EXCEPTION 'FALLO 146: se requiere identidad global y schema145';
 END IF;
END $$;
