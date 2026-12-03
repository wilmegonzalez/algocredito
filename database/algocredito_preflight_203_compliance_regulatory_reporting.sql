-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=202)
    OR to_regclass('public.client_company_profiles') IS NULL
    OR to_regclass('public.compliance_investigation_events') IS NULL
    OR to_regclass('public.compliance_aml_operations') IS NULL THEN
   RAISE EXCEPTION 'C6 requires the consolidated K1/C5 schema 202';
 END IF;
END $$;
