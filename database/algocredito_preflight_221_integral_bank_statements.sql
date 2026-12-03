-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) NOT IN (220, 221)
     OR to_regclass('public.bank_statement_imports') IS NULL
     OR to_regclass('public.accounting_bank_reconciliations') IS NULL THEN
    RAISE EXCEPTION 'BANK_STATEMENT_221_REQUIRES_220';
  END IF;
END $$;
