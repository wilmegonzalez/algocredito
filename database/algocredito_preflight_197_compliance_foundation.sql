-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) <> 196
    OR to_regclass('public.compliance_officer_designations') IS NOT NULL
    OR to_regclass('public.compliance_audit_events') IS NOT NULL
    OR to_regclass('public.stored_files') IS NULL THEN
    RAISE EXCEPTION 'COMPLIANCE197_REQUIRES196';
  END IF;
END $$;
