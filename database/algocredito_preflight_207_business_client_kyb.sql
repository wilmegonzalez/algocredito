-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 206
     OR to_regclass('public.client_company_relationships') IS NULL
     OR to_regprocedure('public.rls_client_visible_205(uuid,uuid)') IS NULL
     OR to_regprocedure('public.compliance_screening_actor_199()') IS NULL
     OR to_regprocedure('public.compliance_risk_assessment_guard_198()') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_KYB207_REQUIRES206';
  END IF;
  -- Ninguna verificación anterior puede repetir consulta y cliente: la nueva unicidad la incluye.
  IF EXISTS (SELECT 1 FROM public.compliance_screening_checks GROUP BY tenant_id, request_id, client_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_KYB207_UNEXPECTED_SCREENING_DUPLICATES';
  END IF;
END $$;
