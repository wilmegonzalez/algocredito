-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=212)
     OR pg_get_functiondef('public.business_savings_guard_read_211()'::regprocedure) NOT LIKE '%current_user%'
     OR pg_get_functiondef('public.business_savings_guard_read_211()'::regprocedure) LIKE '%current_setting%'
     OR (SELECT count(*) FROM pg_proc WHERE oid IN ('public.business_savings_product_company_211(uuid,uuid)'::regprocedure,
                     'public.business_savings_contract_current_211(uuid,uuid)'::regprocedure,
                     'public.business_savings_signers_ok_211(uuid,uuid,text,numeric,text,uuid[])'::regprocedure,
                     'public.business_savings_mandate_ok_211(uuid,uuid,uuid,uuid,numeric,text)'::regprocedure)
         AND prosecdef)<>4
     OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('business_savings_verify_execution_212','business_savings_verify_close_212')
         AND tgdeferrable AND tginitdeferred AND tgenabled='O')<>2
     OR (SELECT count(*) FROM pg_trigger WHERE tgname='a01_business_mobile_read_only_212' AND tgenabled='O')<40 THEN
    RAISE EXCEPTION 'BUSINESS_AUTHORIZATION212_VERIFY_FAILED';
  END IF;
END $$;
