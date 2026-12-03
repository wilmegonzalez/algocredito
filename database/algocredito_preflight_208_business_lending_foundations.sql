-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  -- 208 se apoya en K2 (206) y en las funciones de alcance de 205; un baseline solo registra
  -- baseline_vNNN, así que se exige la versión mínima y los objetos, no las filas del ledger.
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 207
     OR to_regclass('public.client_representation_powers') IS NULL
     OR to_regclass('public.loan_contracts') IS NULL
     OR to_regclass('public.loan_products') IS NULL
     OR to_regprocedure('public.rls_client_visible_205(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_LENDING208_REQUIRES207';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 208)
     AND to_regclass('public.client_business_financial_analyses') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_LENDING208_INCONSISTENT';
  END IF;
END $$;
