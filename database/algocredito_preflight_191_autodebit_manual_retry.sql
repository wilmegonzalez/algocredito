\set ON_ERROR_STOP on
DO $$ BEGIN IF (SELECT max(version) FROM schema_migrations)<>190 THEN RAISE EXCEPTION 'AUTODEBIT191_REQUIRES190'; END IF; PERFORM customer_accounts_schema_contract_190(); END $$;
