-- verify-mode: read-only
-- Verify174 acepta upgrade real o baseline; sin escritura ni cambios de historia.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<174 THEN RAISE EXCEPTION 'Missing174'; END IF;
END $$;
SELECT public.customer_accounts_schema_contract_174();
