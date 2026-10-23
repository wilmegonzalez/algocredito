-- verify-mode: read-only
-- Verify 169: transferencias internas. Acepta historia real o baseline_v169.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 169 THEN RAISE EXCEPTION 'Missing169'; END IF;
  IF (SELECT count(*) FROM public.account_movement_types WHERE code IN ('TRANSFER_IN','TRANSFER_OUT') AND status = 'ENABLED') <> 2 THEN
    RAISE EXCEPTION 'Verify 169: transfer movement types must be enabled';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'customer_account_transfer_guard_169','customer_account_transfers_no_truncate_169',
        'customer_account_transfer_reversal_guard_169','customer_account_transfer_reversals_no_truncate_169',
        'customer_account_transfer_event_169','customer_account_transfer_reversal_event_169',
        'customer_account_transfer_events_immutable_169','customer_account_transfer_events_no_truncate_169',
        'customer_account_transfer_voucher_guard_169','customer_account_transfer_vouchers_immutable_169',
        'customer_account_transfer_vouchers_no_truncate_169','account_product_version_transfer_guard_169')) <> 12 THEN
    RAISE EXCEPTION 'Verify 169: transfer guards incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname LIKE '%\_169' AND prosecdef) THEN
    RAISE EXCEPTION 'Verify 169: transfer guards must run as invoker';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conname IN ('accounting_event_operation_valid_140','accounting_entry_operation_valid_140')
        AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_TRANSFER%' AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_ACCOUNT_WITHDRAWAL%'
        AND pg_get_constraintdef(oid) LIKE '%LOAN_PAYMENT%' AND pg_get_constraintdef(oid) LIKE '%ADOPTION_OPENING%') <> 2
     OR (SELECT count(*) FROM pg_constraint WHERE conname IN ('accounting_event_source_valid_140','accounting_entry_source_valid_140')
        AND pg_get_constraintdef(oid) LIKE '%customer_account_transfer%' AND pg_get_constraintdef(oid) LIKE '%cash_movement%'
        AND pg_get_constraintdef(oid) LIKE '%accounting_adoption%') <> 2 THEN
    RAISE EXCEPTION 'Verify 169: accounting constraints must keep previous values and add the transfer';
  END IF;
  IF position('customer_account_transfers' IN pg_get_functiondef('public.accounting_source_exists_124(uuid,text,uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Verify 169: transfer source existence missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_reversal_reserve_link_165'
                   AND pg_get_constraintdef(oid) LIKE '%account_cash_reversal%' AND pg_get_constraintdef(oid) LIKE '%customer_account_transfer_reversal%') THEN
    RAISE EXCEPTION 'Verify 169: reserve link must keep cash reversal and add transfer reversal';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_product_versions'
        AND column_name IN ('transfers_enabled','max_transfer_per_operation','max_transfer_per_day','transfer_approval_threshold')) <> 4 THEN
    RAISE EXCEPTION 'Verify 169: product transfer policy missing';
  END IF;
END $$;
SELECT public.customer_accounts_schema_contract_169();
