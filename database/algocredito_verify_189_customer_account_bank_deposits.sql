-- verify-mode: read-only
\set ON_ERROR_STOP on
SELECT public.customer_accounts_schema_contract_189();
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=189) THEN RAISE EXCEPTION 'BANKDEP189_LEDGER_MISSING'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_account_bank_deposits'
   AND policyname='branch_scope_restriction_189' AND permissive='RESTRICTIVE')
 THEN RAISE EXCEPTION 'BANKDEP189_RLS_INVALID'; END IF;
 IF public.account_bank_ref_norm_189(' ab-12 cd ') IS DISTINCT FROM 'AB12CD' THEN RAISE EXCEPTION 'BANKDEP189_NORMALIZATION_INVALID'; END IF;
END $$;
