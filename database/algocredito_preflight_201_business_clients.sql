-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 200
     OR to_regclass('public.client_company_profiles') IS NOT NULL THEN
    RAISE EXCEPTION 'BUSINESS_CLIENTS201_REQUIRES200';
  END IF;
  -- Ningún cliente existente puede usar RNC: hasta 201 solo había personas.
  IF EXISTS (SELECT 1 FROM public.clients WHERE document_type = 'RNC') THEN
    RAISE EXCEPTION 'BUSINESS_CLIENTS201_UNEXPECTED_RNC_CLIENTS';
  END IF;
END $$;
