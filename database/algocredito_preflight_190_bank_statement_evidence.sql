\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>189 THEN RAISE EXCEPTION 'STATEMENT190_REQUIRES189'; END IF;
 PERFORM public.customer_accounts_schema_contract_189();
 IF to_regclass('public.bank_statement_imports') IS NOT NULL THEN RAISE EXCEPTION 'STATEMENT190_UNEXPECTED_TABLE'; END IF;
END $$;
