-- verify-mode: read-only
-- Verify 170: pagos de préstamos desde cuentas. Acepta historia real o baseline_v170.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 170 THEN RAISE EXCEPTION 'Missing170'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                  WHERE t.typname = 'payment_method' AND e.enumlabel = 'CUSTOMER_ACCOUNT') THEN
    RAISE EXCEPTION 'Verify 170: payment method CUSTOMER_ACCOUNT missing';
  END IF;
  IF (SELECT count(*) FROM public.account_movement_types
       WHERE code IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT') AND status = 'ENABLED' AND direction = 'DEBIT'
         AND family = 'LOAN' AND requires_accounting_event) <> 2 THEN
    RAISE EXCEPTION 'Verify 170: loan payment movement types must be enabled debits with accounting';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'customer_account_loan_payment_guard_170','customer_account_loan_payments_no_truncate_170',
        'customer_account_loan_payment_event_170','customer_account_loan_payment_events_immutable_170',
        'customer_account_loan_payment_events_no_truncate_170','customer_account_loan_payment_voucher_guard_170',
        'customer_account_loan_payment_vouchers_immutable_170','customer_account_loan_payment_vouchers_no_truncate_170',
        'customer_account_movement_loan_payment_170','account_product_version_loan_payment_guard_170')) <> 10 THEN
    RAISE EXCEPTION 'Verify 170: loan payment guards incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname LIKE '%\_170' AND prosecdef) THEN
    RAISE EXCEPTION 'Verify 170: loan payment guards must run as invoker';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conname IN ('accounting_event_operation_valid_140','accounting_entry_operation_valid_140')
        AND pg_get_constraintdef(oid) LIKE '%LOAN_PAYMENT_ACCOUNT%' AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_TRANSFER%'
        AND pg_get_constraintdef(oid) LIKE '%LOAN_PAYMENT_BANK%' AND pg_get_constraintdef(oid) LIKE '%ADOPTION_OPENING%') <> 2 THEN
    RAISE EXCEPTION 'Verify 170: accounting operations must keep previous values and add the account payment';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_event_control_role_valid_120'
                   AND pg_get_constraintdef(oid) LIKE '%PAYMENT_CASH_CONTROL%' AND pg_get_constraintdef(oid) LIKE '%PAYMENT_CARD_CONTROL%'
                   AND pg_get_constraintdef(oid) LIKE '%PAYMENT_BANK_CONTROL%' AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_DEPOSITS_LIABILITY%') THEN
    RAISE EXCEPTION 'Verify 170: control roles must keep previous values and add the deposits liability';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_cash_link_status_valid_048'
                   AND pg_get_constraintdef(oid) LIKE '%LEGACY_UNLINKED%' AND pg_get_constraintdef(oid) LIKE '%LATE_ADJUSTMENT%'
                   AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_DEBIT%') THEN
    RAISE EXCEPTION 'Verify 170: cash link statuses must keep previous values and add the account debit';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_product_versions'
        AND column_name IN ('loan_payments_enabled','loan_payment_approval_threshold')) <> 2 THEN
    RAISE EXCEPTION 'Verify 170: product loan payment policy missing';
  END IF;
END $$;
SELECT public.customer_accounts_schema_contract_170();
