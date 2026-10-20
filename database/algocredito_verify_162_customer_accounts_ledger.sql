-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=162 AND name IN ('customer_accounts_ledger','baseline_v162')) THEN
  RAISE EXCEPTION 'Customer accounts ledger migration is missing'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_movements','customer_account_holds','customer_account_hold_events'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
   RAISE EXCEPTION 'RLS missing on %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['account_movement_type_guard_162','account_movement_types_no_truncate_162',
   'customer_account_movement_guard_162','customer_account_movement_consume_162','customer_account_movements_immutable_162',
   'customer_account_movements_no_truncate_162','customer_account_hold_insert_guard_162','customer_account_hold_update_guard_162',
   'customer_account_hold_history_162','customer_account_hold_events_immutable_162','customer_account_holds_no_truncate_162',
   'customer_account_hold_events_no_truncate_162','customer_account_close_guard_162'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname=t AND tgenabled='O') THEN
   RAISE EXCEPTION 'Trigger missing: %', t; END IF;
 END LOOP;
 -- No monetary movement type is operable in 2A and every one needs accounting.
 IF EXISTS(SELECT 1 FROM account_movement_types WHERE code IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN',
      'TRANSFER_OUT','INTEREST_CREDIT','FEE_DEBIT') AND (status <> 'RESERVED' OR NOT requires_accounting_event))
    OR (SELECT count(*) FROM account_movement_types WHERE code IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN',
      'TRANSFER_OUT','INTEREST_CREDIT','FEE_DEBIT')) <> 6 THEN
  RAISE EXCEPTION 'Movement type catalog differs from 162'; END IF;
 -- Balances are derived: no balance column exists on accounts or movements.
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('customer_accounts','customer_account_movements') AND column_name LIKE '%balance%') THEN
  RAISE EXCEPTION 'Stored balance columns are not allowed'; END IF;
 IF to_regprocedure('public.customer_account_ledger_balance_162(uuid,uuid,date)') IS NULL
    OR to_regprocedure('public.customer_account_held_balance_162(uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('public.customer_account_minimum_balance_162(uuid,uuid)') IS NULL
    OR to_regprocedure('public.customer_account_subledger_totals_162(uuid)') IS NULL
    OR to_regprocedure('public.customer_account_holds_expire_162(uuid)') IS NULL THEN
  RAISE EXCEPTION 'Balance functions missing'; END IF;
 -- Derived functions run as the caller (RLS applies); none is SECURITY DEFINER.
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE 'customer_account%\_162' AND prosecdef) THEN
  RAISE EXCEPTION 'Ledger functions must be SECURITY INVOKER'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='customer_account_movements_one_reversal_162')
    OR NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='customer_account_movements_one_consumption_162') THEN
  RAISE EXCEPTION 'Reversal/consumption uniqueness missing'; END IF;
 RAISE NOTICE 'OK 162: customer accounts subledger, derived balances and holds';
END $$;
