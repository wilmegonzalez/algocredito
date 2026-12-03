-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=226 AND name='Cash settlement of savings interest')
  OR (SELECT count(*) FROM pg_class c WHERE c.oid IN (
   'public.external_interest_cash_rules_226'::regclass,'public.external_interest_cash_postings_226'::regclass,
   'public.external_interest_return_requests_226'::regclass) AND relrowsecurity AND relforcerowsecurity)<>3
  OR (SELECT count(*) FROM pg_trigger t WHERE t.tgname IN (
   'external_interest_rule_guard_226','external_interest_return_request_guard_226','external_interest_posting_guard_226',
   'external_interest_cash_leg_guard_226','external_interest_denomination_guard_226','external_interest_cash_immutable_226') AND t.tgenabled='O')<>6
  OR (SELECT count(*) FROM pg_trigger t WHERE t.tgname IN (
   'external_interest_complete_226','external_interest_event_complete_226') AND t.tgenabled='O'
     AND t.tgdeferrable AND t.tginitdeferred)<>2
  OR to_regprocedure('public.external_interest_cursor_226(uuid,uuid)') IS NULL THEN
  RAISE EXCEPTION 'EXTERNAL_INTEREST_VERIFY_FAILED_226';
 END IF;
END $$;
