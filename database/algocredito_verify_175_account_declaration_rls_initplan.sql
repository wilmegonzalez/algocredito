-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<175 THEN RAISE EXCEPTION 'Missing175'; END IF;
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='public'
   AND tablename IN ('account_type_declarations','account_enablement_documents')
   AND policyname='tenant_isolation' AND qual LIKE '%SELECT%' AND with_check LIKE '%SELECT%')<>2
 THEN RAISE EXCEPTION 'Missing declaration RLS InitPlans'; END IF;
 PERFORM public.customer_accounts_schema_contract_174();
END $$;
