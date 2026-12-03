-- verify-mode: read-only
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=210 AND name IN ('business_savings_foundations','baseline_v210'))
 OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.business_savings_product_eligibility'::regclass,
    'public.business_savings_instruments'::regclass,'public.business_savings_signatures'::regclass)
    AND relrowsecurity AND relforcerowsecurity)<>3
 OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
   AND ((tgrelid='public.customer_account_parties'::regclass AND tgname='account_parties_company_guard_201')
     OR (tgrelid='public.party_affiliations'::regclass AND tgname='party_affiliations_company_guard_201')))<>2
 OR position('TG_TABLE_NAME <> ''loans''' IN pg_get_functiondef('public.clients_company_financial_guard_201()'::regprocedure))=0 THEN
   RAISE EXCEPTION 'BUSINESS_SAVINGS_VERIFY_FAILED';
 END IF;
END $$;
