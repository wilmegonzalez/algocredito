-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>192 THEN RAISE EXCEPTION 'BRANCH_TRANSFER193_REQUIRES192'; END IF;
 PERFORM bank_documents_contract_192();
END $$;
