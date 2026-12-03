-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=203)
  OR to_regclass('public.compliance_policy_versions') IS NULL
  OR to_regclass('public.compliance_regulatory_reports') IS NULL THEN
   RAISE EXCEPTION 'C7 requires the consolidated schema 203';
 END IF;
END $$;
