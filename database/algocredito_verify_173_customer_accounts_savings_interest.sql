-- verify-mode: read-only
-- Verify 173: intereses de ahorro. Acepta historia real o baseline_v173.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 173 THEN RAISE EXCEPTION 'Missing173'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname LIKE '%\_173' AND prosecdef) THEN
    RAISE EXCEPTION 'Verify 173: savings interest functions must run as invoker';
  END IF;
  IF public.account_interest_executor_173() <> 'a1730000-0000-4000-8000-000000000173'::uuid THEN
    RAISE EXCEPTION 'Verify 173: executor identity changed';
  END IF;
  IF (SELECT status FROM public.account_movement_types WHERE code = 'INTEREST_CREDIT') <> 'ENABLED' THEN
    RAISE EXCEPTION 'Verify 173: INTEREST_CREDIT must be enabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                  WHERE r.relname = 'customer_account_interest_accruals' AND c.contype = 'u'
                    AND pg_get_constraintdef(c.oid) = 'UNIQUE (tenant_id, account_id, period_start)')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                  WHERE r.relname = 'customer_account_interest_postings' AND c.contype = 'u'
                    AND pg_get_constraintdef(c.oid) = 'UNIQUE (tenant_id, account_id, period_start)') THEN
    RAISE EXCEPTION 'Verify 173: one accrual and one posting per account and period start are required';
  END IF;
  IF NOT public.accounting_role_account_compatible_140('CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'EXPENSE', 'DEBIT')
     OR public.accounting_role_account_compatible_140('CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'LIABILITY', 'CREDIT')
     OR NOT public.accounting_role_account_compatible_140('CUSTOMER_SAVINGS_INTEREST_PAYABLE', 'LIABILITY', 'CREDIT')
     OR public.accounting_role_account_compatible_140('CUSTOMER_SAVINGS_INTEREST_PAYABLE', 'EXPENSE', 'DEBIT')
     OR NOT public.accounting_role_account_compatible_140('CUSTOMER_DEPOSITS_LIABILITY', 'LIABILITY', 'CREDIT') THEN
    RAISE EXCEPTION 'Verify 173: interest roles classification changed';
  END IF;
  IF to_regprocedure('public.customer_account_interest_daily_173(uuid,uuid,date,date)') IS NULL
     OR to_regprocedure('public.customer_account_interest_gross_173(uuid,uuid,date,date)') IS NULL THEN
    RAISE EXCEPTION 'Verify 173: interest calculation functions missing';
  END IF;
END $$;
SELECT public.customer_accounts_schema_contract_173();
