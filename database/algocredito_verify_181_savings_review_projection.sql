-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='account_savings_review_events'::regclass AND relrowsecurity AND relforcerowsecurity)
 OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='account_savings_review_events'::regclass AND NOT tgisinternal AND tgenabled='O')<>2
 OR has_function_privilege('public','platform_admin_savings_review_181(uuid,uuid,uuid,integer,text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'SAVINGS_REVIEW_CONTRACT_INVALID';END IF;
END $$;
