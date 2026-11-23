-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>194 THEN RAISE EXCEPTION 'CASH_AUDIT_CLOSURE195_REQUIRES194';END IF;
 PERFORM public.account_holder_branch_transfers_contract_194();
END $$;
