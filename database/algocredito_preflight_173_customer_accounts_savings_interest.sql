-- Preflight 173 (solo lectura): intereses de ahorro.
-- Comprueba que la base está en 172 con sus guardas, que el tipo INTEREST_CREDIT sigue reservado
-- y sin uso, y que nada ocupa lo que 173 introduce (tablas ni el ID del ejecutor técnico).
-- No repara ni modifica datos.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 172 THEN
    RAISE EXCEPTION 'Preflight 173 requires 172';
  END IF;
  IF to_regprocedure('public.customer_accounts_schema_contract_172()') IS NULL
     OR to_regprocedure('public.accounting_line_guard_124()') IS NULL
     OR to_regprocedure('public.account_liability_entry_valid_165(uuid,uuid)') IS NULL
     OR to_regprocedure('public.account_voucher_number_unique_169()') IS NULL
     OR to_regprocedure('public.accounting_source_exists_124(uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.customer_account_loan_payment_actor_check_170(uuid,uuid,uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Preflight 173: guards from 165/169/170/172 are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 173) THEN
    IF (SELECT status FROM public.account_movement_types WHERE code = 'INTEREST_CREDIT') IS DISTINCT FROM 'RESERVED' THEN
      RAISE EXCEPTION 'Preflight 173: INTEREST_CREDIT must still be reserved';
    END IF;
    IF to_regclass('public.account_product_interest_terms') IS NOT NULL
       OR to_regclass('public.customer_account_interest_accruals') IS NOT NULL
       OR to_regclass('public.customer_account_interest_postings') IS NOT NULL THEN
      RAISE EXCEPTION 'Preflight 173: savings interest tables already exist outside the ledger';
    END IF;
    -- Nada puede crear la identidad del ejecutor antes de 173 (lección de 171).
    IF EXISTS (SELECT 1 FROM public.users WHERE id = 'a1730000-0000-4000-8000-000000000173'::uuid
                OR username = 'svc-intereses-173') THEN
      RAISE EXCEPTION 'Preflight 173: the interest executor identity must be free';
    END IF;
  END IF;
END $$;
-- Ningún movimiento de intereses existe sin su acreditación (en empresas con contexto).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 173)
     AND EXISTS (SELECT 1 FROM public.customer_account_movements WHERE movement_type = 'INTEREST_CREDIT') THEN
    RAISE EXCEPTION 'Preflight 173: INTEREST_CREDIT movements exist before 173';
  END IF;
END $$;
