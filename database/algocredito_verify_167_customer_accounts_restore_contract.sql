-- verify-mode: read-only
-- Baselines intentionally carry only baseline_vNNN, not every historical row.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<167 THEN RAISE EXCEPTION 'Missing167'; END IF;
END $$;
SELECT public.customer_accounts_schema_contract_167();
