-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=164 AND name IN ('customer_accounts_withdrawals','baseline_v164')) THEN
  RAISE EXCEPTION 'Customer account withdrawals migration is missing'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_withdrawals','customer_account_withdrawal_vouchers'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
   RAISE EXCEPTION 'RLS missing on %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['customer_account_withdrawal_insert_guard_164','customer_account_withdrawal_update_guard_164',
   'customer_account_withdrawals_no_truncate_164','customer_account_withdrawal_voucher_guard_164',
   'customer_account_withdrawal_vouchers_immutable_164','customer_account_withdrawal_vouchers_no_truncate_164',
   'customer_account_withdrawal_cash_complete_164','customer_account_withdrawal_debit_complete_164',
   'customer_account_withdrawal_event_complete_164','customer_account_withdrawal_reserve_complete_164',
   'customer_account_withdrawal_voucher_complete_164'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname=t AND tgenabled='O') THEN
   RAISE EXCEPTION 'Trigger missing: %', t; END IF;
 END LOOP;
 -- Completeness triggers are deferred to COMMIT.
 IF (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'customer_account_withdrawal_%_complete_164'
      AND tgdeferrable AND tginitdeferred) <> 5 THEN
  RAISE EXCEPTION 'Withdrawal completeness must be checked at COMMIT'; END IF;
 -- Deposits (163) keep their guards.
 IF (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'customer_account_deposit_%_complete_163'
      AND tgdeferrable AND tginitdeferred) <> 4 THEN
  RAISE EXCEPTION 'Deposit completeness guards changed'; END IF;
 -- Cash deposits and withdrawals are operable; every type still requires accounting.
 IF (SELECT string_agg(code||':'||status, ',' ORDER BY code) FROM account_movement_types
      WHERE code IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','INTEREST_CREDIT','FEE_DEBIT'))
    <> 'CASH_DEPOSIT:ENABLED,CASH_WITHDRAWAL:ENABLED,FEE_DEBIT:RESERVED,INTEREST_CREDIT:RESERVED,TRANSFER_IN:RESERVED,TRANSFER_OUT:RESERVED'
    OR EXISTS(SELECT 1 FROM account_movement_types WHERE NOT requires_accounting_event) THEN
  RAISE EXCEPTION 'Movement type catalog differs from 164'; END IF;
 -- Protected constraints keep their names, their previous values and gained only the new ones.
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_type_valid_116' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_WITHDRAWAL%' AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_DEPOSIT%'
      AND pg_get_constraintdef(oid) LIKE '%LOAN_DISBURSEMENT%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_source_valid_118' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%customer_account_withdrawal%' AND pg_get_constraintdef(oid) LIKE '%customer_account_deposit%'
      AND pg_get_constraintdef(oid) LIKE '%cash_transfer_return%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_account_deposit_link_163' AND convalidated)
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_account_withdrawal_link_164' AND convalidated)
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_denomination_movements_source_valid_118' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_WITHDRAWAL%' AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_DEPOSIT_CHANGE%'
      AND pg_get_constraintdef(oid) LIKE '%DIFFERENCE_COMPENSATION%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_event_operation_valid_140' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_WITHDRAWAL%' AND pg_get_constraintdef(oid) LIKE '%ADOPTION_OPENING%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_entry_operation_valid_140' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_WITHDRAWAL%' AND pg_get_constraintdef(oid) LIKE '%VAULT_CLOSURE%') THEN
  RAISE EXCEPTION 'Protected constraints were not extended as authorized'; END IF;
 -- 164 does not touch the accounting source list, roles nor the controlled-account line guard.
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_event_source_valid_140'
      AND pg_get_constraintdef(oid) LIKE '%customer_account%')
    OR EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_role_code_valid_140'
      AND pg_get_constraintdef(oid) LIKE '%WITHDRAWAL%')
    OR EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_account_controlled_by_valid_120'
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER%')
    OR pg_get_functiondef('public.accounting_line_guard_124'::regproc) LIKE '%CUSTOMER%' THEN
  RAISE EXCEPTION 'Accounting core must not change in 164'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE 'customer_account_withdrawal%\_164' AND prosecdef) THEN
  RAISE EXCEPTION 'Withdrawal functions must be SECURITY INVOKER'; END IF;
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('customer_account_withdrawals','customer_account_withdrawal_vouchers') AND column_name LIKE '%balance%') THEN
  RAISE EXCEPTION 'Stored balance columns are not allowed'; END IF;
 -- Approval segregation lives in the table, not only in the service.
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.customer_account_withdrawals'::regclass
      AND contype='c' AND pg_get_constraintdef(oid) LIKE '%decided_by <> requested_by%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.customer_account_withdrawals'::regclass
      AND contype='c' AND pg_get_constraintdef(oid) LIKE '%decided_by <> executed_by%') THEN
  RAISE EXCEPTION 'Withdrawal segregation constraints are missing'; END IF;
 -- Loans stay independent from customer accounts.
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements') AND column_name='account_id') THEN
  RAISE EXCEPTION 'Loan tables must not reference customer accounts'; END IF;
 RAISE NOTICE 'OK 164: customer account cash withdrawals integrated with cash, accounting, reserves and subledger';
END $$;
