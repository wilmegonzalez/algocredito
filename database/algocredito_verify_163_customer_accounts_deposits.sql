-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=163 AND name IN ('customer_accounts_deposits','baseline_v163')) THEN
  RAISE EXCEPTION 'Customer account deposits migration is missing'; END IF;
 FOREACH t IN ARRAY ARRAY['customer_account_deposits','customer_account_vouchers'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
   RAISE EXCEPTION 'RLS missing on %', t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['customer_account_deposit_guard_163','customer_account_deposits_immutable_163',
   'customer_account_deposits_no_truncate_163','customer_account_voucher_guard_163','customer_account_vouchers_immutable_163',
   'customer_account_vouchers_no_truncate_163','customer_account_deposit_cash_complete_163',
   'customer_account_deposit_credit_complete_163','customer_account_deposit_event_complete_163',
   'customer_account_deposit_voucher_complete_163'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname=t AND tgenabled='O') THEN
   RAISE EXCEPTION 'Trigger missing: %', t; END IF;
 END LOOP;
 -- Completeness triggers are deferred to COMMIT.
 IF (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'customer_account_deposit_%_complete_163'
      AND tgdeferrable AND tginitdeferred) <> 4 THEN
  RAISE EXCEPTION 'Deposit completeness must be checked at COMMIT'; END IF;
 -- Only the cash deposit is operable; every type still requires accounting.
 IF (SELECT string_agg(code||':'||status, ',' ORDER BY code) FROM account_movement_types
      WHERE code IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','INTEREST_CREDIT','FEE_DEBIT'))
    <> 'CASH_DEPOSIT:ENABLED,CASH_WITHDRAWAL:RESERVED,FEE_DEBIT:RESERVED,INTEREST_CREDIT:RESERVED,TRANSFER_IN:RESERVED,TRANSFER_OUT:RESERVED'
    OR EXISTS(SELECT 1 FROM account_movement_types WHERE NOT requires_accounting_event) THEN
  RAISE EXCEPTION 'Movement type catalog differs from 163'; END IF;
 -- Protected constraints keep their names and gained only the new values.
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_type_valid_116' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_DEPOSIT%' AND pg_get_constraintdef(oid) LIKE '%LOAN_DISBURSEMENT%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_source_valid_118' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%customer_account_deposit%' AND pg_get_constraintdef(oid) LIKE '%cash_transfer_return%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_movements_account_deposit_link_163' AND convalidated)
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='cash_denomination_movements_source_valid_118' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_DEPOSIT_CHANGE%' AND pg_get_constraintdef(oid) LIKE '%DIFFERENCE_COMPENSATION%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_event_operation_valid_140' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_DEPOSIT%' AND pg_get_constraintdef(oid) LIKE '%ADOPTION_OPENING%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_entry_operation_valid_140' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_DEPOSIT%' AND pg_get_constraintdef(oid) LIKE '%VAULT_CLOSURE%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_role_code_valid_140' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_DEPOSITS_LIABILITY%' AND pg_get_constraintdef(oid) LIKE '%CHARGED_OFF_RECOVERY_INCOME%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='commercial_numbering_issues_module_check' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_VOUCHER%' AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_INTERNAL%') THEN
  RAISE EXCEPTION 'Protected constraints were not extended as authorized'; END IF;
 -- The source of a deposit's accounting event is its cash movement: the
 -- existing source list and source checks stay unchanged.
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE conname='accounting_event_source_valid_140'
      AND pg_get_constraintdef(oid) LIKE '%customer_account_deposit%') THEN
  RAISE EXCEPTION 'Accounting source list must not change in 163'; END IF;
 -- The liability is never income nor asset.
 IF NOT accounting_role_account_compatible_140('CUSTOMER_DEPOSITS_LIABILITY','LIABILITY','CREDIT')
    OR accounting_role_account_compatible_140('CUSTOMER_DEPOSITS_LIABILITY','INCOME','CREDIT')
    OR accounting_role_account_compatible_140('CUSTOMER_DEPOSITS_LIABILITY','ASSET','DEBIT')
    OR accounting_role_account_compatible_140('CUSTOMER_DEPOSITS_LIABILITY','LIABILITY','DEBIT')
    OR NOT accounting_role_account_compatible_140('CASHIER_CASH_CONTROL','ASSET','DEBIT')
    OR NOT accounting_role_account_compatible_140('INTEREST_INCOME','INCOME','CREDIT') THEN
  RAISE EXCEPTION 'Role compatibility differs from 163'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE 'customer_account_%\_163' AND prosecdef) THEN
  RAISE EXCEPTION 'Deposit functions must be SECURITY INVOKER'; END IF;
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('customer_account_deposits','customer_account_vouchers') AND column_name LIKE '%balance%') THEN
  RAISE EXCEPTION 'Stored balance columns are not allowed'; END IF;
 -- Loans stay independent from customer accounts.
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements') AND column_name='account_id') THEN
  RAISE EXCEPTION 'Loan tables must not reference customer accounts'; END IF;
 RAISE NOTICE 'OK 163: customer account cash deposits integrated with cash, accounting and subledger';
END $$;
