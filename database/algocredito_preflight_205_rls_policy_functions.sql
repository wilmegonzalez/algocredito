-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  -- 205 reescribe políticas de 198–204: exige que existan sus tablas.
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 204
     OR to_regclass('public.compliance_program_items') IS NULL
     OR to_regclass('public.compliance_regulatory_reports') IS NULL
     OR to_regclass('public.client_company_documents') IS NULL THEN
    RAISE EXCEPTION 'RLS_POLICY_FUNCTIONS205_REQUIRES204';
  END IF;
END $$;
