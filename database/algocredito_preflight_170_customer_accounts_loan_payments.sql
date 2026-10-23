-- Preflight 170 (solo lectura): pagos de préstamos desde cuentas de clientes.
-- Comprueba que la base está en 169 con transferencias, el subledger, las guardas
-- de pasivo y la serie MOV, y que ningún dato previo usa ya el método, el estado
-- de enlace, la operación contable o los tipos de movimiento que 170 introduce.
-- No repara ni modifica datos.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 169 THEN
    RAISE EXCEPTION 'Preflight 170 requires 169';
  END IF;
  IF to_regclass('public.customer_account_movements') IS NULL OR to_regclass('public.customer_account_holds') IS NULL
     OR to_regclass('public.customer_account_transfer_vouchers') IS NULL OR to_regclass('public.payments') IS NULL
     OR to_regclass('public.payment_allocations') IS NULL OR to_regclass('public.payment_receipts') IS NULL THEN
    RAISE EXCEPTION 'Preflight 170: customer accounts subledger, transfers and loan payments are required';
  END IF;
  IF to_regprocedure('public.account_liability_entry_valid_165(uuid,uuid)') IS NULL
     OR to_regprocedure('public.account_liability_controlled_165(uuid,uuid)') IS NULL
     OR to_regprocedure('public.customer_account_movement_guard_162()') IS NULL
     OR to_regprocedure('public.accounting_line_guard_124()') IS NULL
     OR to_regprocedure('public.account_voucher_number_unique_169()') IS NULL
     OR to_regprocedure('public.customer_account_transfer_holder_169(uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Preflight 170: protected guards from 124/162/165/169 are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_event_control_role_valid_120')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_cash_link_status_valid_048')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_movement_types_family_check') THEN
    RAISE EXCEPTION 'Preflight 170: constraints extended by 170 are missing';
  END IF;
  -- Nada previo usa lo que 170 introduce.
  IF EXISTS (SELECT 1 FROM public.payments WHERE method::text = 'CUSTOMER_ACCOUNT' OR cash_link_status = 'ACCOUNT_DEBIT') THEN
    RAISE EXCEPTION 'Preflight 170: account-funded payments already exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.accounting_events WHERE operation_type = 'LOAN_PAYMENT_ACCOUNT'
                                                       OR control_role = 'CUSTOMER_DEPOSITS_LIABILITY') THEN
    RAISE EXCEPTION 'Preflight 170: account payment accounting facts already exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_movement_types WHERE code IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT'))
     OR EXISTS (SELECT 1 FROM public.customer_account_movements WHERE movement_type IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT')) THEN
    RAISE EXCEPTION 'Preflight 170: loan payment movement types already exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.customer_account_holds WHERE source_type = 'customer_account_loan_payment') THEN
    RAISE EXCEPTION 'Preflight 170: loan payment reserves already exist';
  END IF;
END $$;
