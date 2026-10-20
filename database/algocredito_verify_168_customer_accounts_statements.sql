-- verify-mode: read-only
-- Verify 168: estados de cuenta emitidos. Acepta historia real o baseline_v168.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 168 THEN RAISE EXCEPTION 'Missing168'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.customer_account_statements')
                   AND c.relrowsecurity AND c.relforcerowsecurity) THEN
    RAISE EXCEPTION 'Verify 168: customer_account_statements must exist with FORCE RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customer_account_statements'
                   AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'Verify 168: tenant_isolation policy missing';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.customer_account_statements'::regclass AND NOT tgisinternal
        AND tgenabled = 'O' AND tgname IN ('customer_account_statement_guard_168', 'customer_account_statements_immutable_168',
          'customer_account_statements_no_truncate_168')) <> 3 THEN
    RAISE EXCEPTION 'Verify 168: statement guards incomplete';
  END IF;
  IF position('ACCOUNT_STATEMENT_TOTALS_MISMATCH' IN pg_get_functiondef('public.customer_account_statement_guard_168()'::regprocedure)) = 0
     OR position('customer_account_ledger_balance_162' IN pg_get_functiondef('public.customer_account_statement_guard_168()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Verify 168: statement totals must be checked against the subledger';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.customer_account_statement_guard_168()'::regprocedure AND prosecdef) THEN
    RAISE EXCEPTION 'Verify 168: statement guard must run as invoker';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.customer_account_statements'::regclass AND contype = 'u') < 3
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.customer_account_statements'::regclass AND contype = 'c'
                      AND pg_get_constraintdef(oid) LIKE '%opening_balance + total_credits%total_debits%closing_balance%') THEN
    RAISE EXCEPTION 'Verify 168: statement constraints missing';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conname IN ('commercial_numbering_formats_module_check', 'commercial_numbering_issues_module_check')
        AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_STMT%' AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_VOUCHER%'
        AND pg_get_constraintdef(oid) LIKE '%CASH_EGRESS%' AND pg_get_constraintdef(oid) LIKE '%LOANS%') <> 2 THEN
    RAISE EXCEPTION 'Verify 168: numbering modules must keep previous values and add ACCOUNT_STMT';
  END IF;
  -- Documentos únicamente: ninguna operación monetaria nueva y préstamos sin cuentas.
  IF EXISTS (SELECT 1 FROM public.account_movement_types WHERE code NOT IN ('CASH_DEPOSIT','CASH_WITHDRAWAL') AND status = 'ENABLED'
               AND code NOT LIKE 'TEST\_%') THEN
    RAISE EXCEPTION 'Verify 168: unexpected monetary movement type enabled';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements')
               AND column_name = 'account_id') THEN
    RAISE EXCEPTION 'Verify 168: loans must not reference customer accounts';
  END IF;
END $$;
SELECT public.customer_accounts_schema_contract_167();
