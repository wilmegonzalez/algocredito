-- Preflight 168 (solo lectura): estados de cuenta emitidos de cuentas de clientes.
-- Comprueba que la base está en 167 con el subledger y la numeración que 168
-- reutiliza. No repara ni modifica datos.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 167 THEN
    RAISE EXCEPTION 'Preflight 168 requires 167';
  END IF;
  IF to_regclass('public.customer_accounts') IS NULL OR to_regclass('public.customer_account_movements') IS NULL
     OR to_regclass('public.commercial_numbering_formats') IS NULL OR to_regclass('public.commercial_numbering_issues') IS NULL THEN
    RAISE EXCEPTION 'Preflight 168: customer accounts subledger and commercial numbering are required';
  END IF;
  IF to_regprocedure('public.customer_account_ledger_balance_162(uuid,uuid,date)') IS NULL
     OR to_regprocedure('public.customer_accounts_schema_contract_167()') IS NULL THEN
    RAISE EXCEPTION 'Preflight 168: ledger balance (162) and schema contract (167) are required';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conname IN ('commercial_numbering_formats_module_check',
        'commercial_numbering_issues_module_check')) <> 2 THEN
    RAISE EXCEPTION 'Preflight 168: commercial numbering module constraints are missing';
  END IF;
  -- Ningún dato previo usa el módulo nuevo (las tablas de numeración tienen RLS por empresa).
  IF EXISTS (SELECT 1 FROM public.commercial_numbering_formats WHERE module = 'ACCOUNT_STMT')
     OR EXISTS (SELECT 1 FROM public.commercial_numbering_issues WHERE module = 'ACCOUNT_STMT') THEN
    RAISE EXCEPTION 'Preflight 168: ACCOUNT_STMT numbering already in use';
  END IF;
END $$;
