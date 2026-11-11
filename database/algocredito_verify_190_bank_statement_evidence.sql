-- verify-mode: read-only
\set ON_ERROR_STOP on
SELECT public.customer_accounts_schema_contract_190();
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=190) THEN RAISE EXCEPTION 'STATEMENT190_LEDGER'; END IF;
 IF (SELECT count(*) FROM pg_policies WHERE policyname='statement_branch_190' AND permissive='RESTRICTIVE')<>4 THEN RAISE EXCEPTION 'STATEMENT190_BRANCH'; END IF;
END $$;
