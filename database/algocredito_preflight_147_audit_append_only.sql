-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF to_regclass('public.audit_logs') IS NULL OR to_regclass('public.client_lifecycle_tombstones') IS NULL
 OR NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=146) THEN
  RAISE EXCEPTION 'FALLO 147: se requieren audit_logs, client_lifecycle_tombstones y schema146';
 END IF;
END $$;
