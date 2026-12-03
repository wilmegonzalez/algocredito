-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  -- 206 se apoya en el cliente empresa de 201; una base instalada desde un baseline solo registra
  -- baseline_vNNN, así que se exige la versión mínima y la tabla de 201, no la fila de 201.
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 203
     OR to_regclass('public.client_company_documents') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_STRUCTURE206_REQUIRES201';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 206)
     AND to_regclass('public.client_company_relationships') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_STRUCTURE206_INCONSISTENT';
  END IF;
END $$;
