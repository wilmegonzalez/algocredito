-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  -- 209 se apoya en K4-A (208): sus tablas, la guarda de 208 y los disparadores de 201.
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 208
     OR to_regclass('public.loan_contract_signatures') IS NULL
     OR to_regprocedure('public.business_lending_guard_208()') IS NULL
     OR to_regprocedure('public.clients_company_financial_guard_201()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'loans_company_guard_201' AND tgrelid = 'public.loans'::regclass) THEN
    RAISE EXCEPTION 'BUSINESS_LENDING209_REQUIRES208';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 209)
     AND to_regclass('public.loan_business_gates') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_LENDING209_INCONSISTENT';
  END IF;
  -- Antes de 209 ninguna empresa puede tener préstamos; si los hay, la historia es inconsistente.
  IF to_regclass('public.loan_business_gates') IS NULL AND EXISTS (SELECT 1 FROM public.loans l JOIN public.clients c
       ON c.tenant_id = l.tenant_id AND c.id = l.client_id WHERE c.party_type = 'COMPANY') THEN
    RAISE EXCEPTION 'BUSINESS_LENDING209_COMPANY_LOANS_PRESENT';
  END IF;
END $$;
