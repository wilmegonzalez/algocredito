\set ON_ERROR_STOP on
DO $$ DECLARE t text;BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=165) THEN RAISE EXCEPTION 'Missing165'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_operations','customer_account_operation_events','customer_account_operation_vouchers'] LOOP
 IF NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.'||t) AND c.relrowsecurity AND c.relforcerowsecurity)
 THEN RAISE EXCEPTION 'Missing FORCE RLS: %',t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='account_liability_line_complete_165' AND tgenabled='O' AND tgdeferrable AND tginitdeferred)
 THEN RAISE EXCEPTION 'Missing deferred liability source guard'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('account_operation_complete_165','account_reversal_cash_complete_165',
 'account_reversal_movement_complete_165','account_reversal_event_complete_165','account_reversal_hold_complete_165','account_deposit_approval_complete_165')
 AND tgenabled='O' AND tgdeferrable AND tginitdeferred)<>6 THEN RAISE EXCEPTION 'Incomplete financial guard inventory'; END IF;
 IF position('account_liability_controlled_165' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure))=0
 THEN RAISE EXCEPTION 'Missing liability protection'; END IF;
 IF EXISTS(SELECT 1 FROM public.account_movement_types WHERE code NOT IN ('CASH_DEPOSIT','CASH_WITHDRAWAL') AND status='ENABLED')
 THEN RAISE EXCEPTION 'Unexpected monetary feature enabled'; END IF;
END $$;
