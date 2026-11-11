-- verify-mode: read-only
\set ON_ERROR_STOP on
SELECT public.customer_accounts_schema_contract_188();
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=188) THEN RAISE EXCEPTION 'FEES188_LEDGER_MISSING'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_account_fee_charges'
   AND policyname='branch_scope_restriction_188' AND permissive='RESTRICTIVE')
 THEN RAISE EXCEPTION 'FEES188_RLS_INVALID'; END IF;
 IF NOT public.accounting_role_account_compatible_140('CUSTOMER_ACCOUNT_FEE_INCOME','INCOME','CREDIT')
 THEN RAISE EXCEPTION 'FEES188_ROLE_INVALID'; END IF;
END $$;
