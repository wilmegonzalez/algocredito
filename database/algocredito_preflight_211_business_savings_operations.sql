-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  -- 211 se apoya en K5-A (210) y K4-B (209).
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) < 210
     OR to_regclass('public.business_savings_instruments') IS NULL
     OR to_regprocedure('public.business_savings_signatures_ready_210(public.business_savings_instruments)') IS NULL
     OR to_regprocedure('public.business_kyb_approved_209(uuid,uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'account_parties_company_guard_201') THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS211_REQUIRES210';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 211)
     AND to_regclass('public.business_savings_authorizations') IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS211_INCONSISTENT';
  END IF;
  -- Antes de 211 ninguna empresa puede ser titular de una cuenta.
  IF to_regclass('public.business_savings_authorizations') IS NULL AND EXISTS (SELECT 1 FROM public.customer_account_parties p
       JOIN public.clients c ON (c.tenant_id, c.id) = (p.tenant_id, p.client_id) WHERE c.party_type = 'COMPANY') THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS211_COMPANY_ACCOUNTS_PRESENT';
  END IF;
END $$;
