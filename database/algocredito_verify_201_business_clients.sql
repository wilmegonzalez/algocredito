-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) <> 201
     OR to_regclass('public.client_company_profiles') IS NULL
     OR to_regclass('public.client_company_documents') IS NULL
     OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.client_company_profiles'::regclass,
         'public.client_company_documents'::regclass) AND relrowsecurity AND relforcerowsecurity) <> 2
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.clients'::regclass
         AND attname = 'party_type' AND attnotnull AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.clients'::regclass AND conname = 'clients_party_identity_201')
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
         'account_parties_company_guard_201', 'party_affiliations_company_guard_201', 'clients_party_sync_201')) <> 4 THEN
    RAISE EXCEPTION 'BUSINESS_CLIENTS201_VERIFY_FAILED';
  END IF;
END $$;
