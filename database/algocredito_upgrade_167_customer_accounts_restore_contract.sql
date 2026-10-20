-- Restore compatibility only. Financial operations and historical SQL unchanged.
\set ON_ERROR_STOP on
BEGIN;
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_167() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE t text;BEGIN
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

 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='account_reversal_denominations_complete_165' AND tgenabled='O' AND tgdeferrable AND tginitdeferred)
 THEN RAISE EXCEPTION 'Missing denomination completeness'; END IF;
 IF position('reversal_of IS NOT NULL' IN pg_get_triggerdef((SELECT oid FROM pg_trigger WHERE tgname='account_reversal_movement_complete_165')))=0
 THEN RAISE EXCEPTION 'Missing compensating movement completeness'; END IF;
 IF position('cashOperationCode' IN pg_get_functiondef('public.account_operation_voucher_guard_165()'::regprocedure))=0
 THEN RAISE EXCEPTION 'Missing voucher consistency'; END IF;
END $$;
INSERT INTO schema_migrations(version,name) VALUES(167,'customer_accounts_restore_contract') ON CONFLICT(version) DO NOTHING;
COMMIT;
