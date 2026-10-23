-- Preflight 171 (solo lectura): débitos automáticos de cuotas desde cuentas.
-- Comprueba que la base está en 170 con pagos de préstamos desde cuentas y que
-- ningún dato previo usa el canal, el origen ni el método de autorización que 171
-- introduce. No repara ni modifica datos.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 170 THEN
    RAISE EXCEPTION 'Preflight 171 requires 170';
  END IF;
  IF to_regclass('public.customer_account_loan_payments') IS NULL OR to_regclass('public.loan_supporting_documents') IS NULL
     OR to_regclass('public.payments') IS NULL THEN
    RAISE EXCEPTION 'Preflight 171: loan payments from customer accounts (170) are required';
  END IF;
  IF to_regprocedure('public.customer_account_loan_payment_guard_170()') IS NULL
     OR to_regprocedure('public.customer_account_loan_payment_actor_check_170(uuid,uuid,uuid,boolean)') IS NULL
     OR to_regprocedure('public.customer_accounts_schema_contract_170()') IS NULL
     OR to_regprocedure('public.account_class_authorized_161(uuid,character varying)') IS NULL THEN
    RAISE EXCEPTION 'Preflight 171: guards from 161/169/170 are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_account_debit_170')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_payment_channel_valid_048')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_account_loan_payments_authorization_method_check') THEN
    RAISE EXCEPTION 'Preflight 171: constraints extended by 171 are missing';
  END IF;
  -- Nada previo usa lo que 171 introduce.
  IF EXISTS (SELECT 1 FROM public.payments WHERE payment_channel = 'AUTO_DEBIT') THEN
    RAISE EXCEPTION 'Preflight 171: automatic debit payments already exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.customer_account_loan_payments WHERE authorization_method NOT IN ('SIGNED_FORM','IN_PERSON_CONFIRMATION')) THEN
    RAISE EXCEPTION 'Preflight 171: unknown authorization methods in account loan payments';
  END IF;
  IF EXISTS (SELECT 1 FROM public.users WHERE id = 'a1710000-0000-4000-8000-000000000171'::uuid) THEN
    RAISE EXCEPTION 'Preflight 171: the technical executor identity is already taken';
  END IF;
END $$;
