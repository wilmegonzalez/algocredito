-- Preflight 172 (solo lectura): alertas operativas de débitos automáticos.
-- Comprueba que la base está en 171 con débitos automáticos y que nada previo
-- ocupa lo que 172 introduce. No repara ni modifica datos.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 171 THEN
    RAISE EXCEPTION 'Preflight 172 requires 171';
  END IF;
  IF to_regclass('public.customer_account_autodebit_executions') IS NULL
     OR to_regclass('public.customer_account_autodebit_mandates') IS NULL
     OR to_regclass('public.customer_account_autodebit_settings') IS NULL THEN
    RAISE EXCEPTION 'Preflight 172: automatic debits (171) are required';
  END IF;
  IF to_regprocedure('public.customer_accounts_schema_contract_171()') IS NULL
     OR to_regprocedure('public.customer_account_loan_payment_actor_check_170(uuid,uuid,uuid,boolean)') IS NULL
     OR to_regprocedure('public.account_autodebit_executor_171()') IS NULL THEN
    RAISE EXCEPTION 'Preflight 172: guards from 170/171 are required';
  END IF;
  -- Ningún objeto previo con el nombre de los de 172 que no sea el de esta migración.
  IF to_regclass('public.customer_account_autodebit_alerts') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 172) THEN
    RAISE EXCEPTION 'Preflight 172: an autodebit alerts table already exists outside the ledger';
  END IF;
END $$;
