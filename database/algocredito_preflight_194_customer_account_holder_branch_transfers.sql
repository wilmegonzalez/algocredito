-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>193 THEN RAISE EXCEPTION 'HOLDER_BRANCH_TRANSFER194_REQUIRES193';END IF;
 PERFORM public.account_branch_transfers_contract_193();
END $$;
