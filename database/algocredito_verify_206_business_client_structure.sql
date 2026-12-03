-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 206)
     OR (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
          AND relname IN ('client_related_persons','client_related_entities','client_company_relationships',
                          'client_representation_powers','client_beneficial_owner_determinations')
          AND relrowsecurity AND relforcerowsecurity) <> 5
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = 'company_scope_206') <> 3
     OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('client_related_persons_guard_206',
          'client_related_entities_guard_206','client_company_relationships_guard_206',
          'client_representation_powers_guard_206','client_bo_determinations_guard_206')) <> 5
     OR to_regclass('public.client_company_counterparties_206') IS NULL
     -- El bloqueo financiero de 201 sigue en su sitio.
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
          'account_parties_company_guard_201','party_affiliations_company_guard_201')) <> 3 THEN
    RAISE EXCEPTION 'BUSINESS_CLIENT_STRUCTURE206_VERIFY_FAILED';
  END IF;
END $$;
