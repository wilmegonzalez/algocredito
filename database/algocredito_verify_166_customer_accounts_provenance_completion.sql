\set ON_ERROR_STOP on
\ir algocredito_verify_165_customer_accounts_integrity.sql
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=166) THEN RAISE EXCEPTION 'Missing166'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='account_reversal_denominations_complete_165' AND tgenabled='O' AND tgdeferrable AND tginitdeferred)
 THEN RAISE EXCEPTION 'Missing denomination completeness'; END IF;
 IF position('reversal_of IS NOT NULL' IN pg_get_triggerdef((SELECT oid FROM pg_trigger WHERE tgname='account_reversal_movement_complete_165')))=0
 THEN RAISE EXCEPTION 'Missing compensating movement completeness'; END IF;
 IF position('cashOperationCode' IN pg_get_functiondef('public.account_operation_voucher_guard_165()'::regprocedure))=0
 THEN RAISE EXCEPTION 'Missing voucher consistency'; END IF;
END $$;
