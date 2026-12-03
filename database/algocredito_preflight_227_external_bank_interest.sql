-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations) NOT IN (226,227)
 OR to_regprocedure('public.external_interest_cursor_226(uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'BANK_INTEREST_REQUIRES_226'; END IF;
END $$;
