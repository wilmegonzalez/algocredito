-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=221)
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.bank_statement_details_221'::regclass
       AND relrowsecurity AND relforcerowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.bank_statement_matches_221'::regclass
       AND relrowsecurity AND relforcerowsecurity)
     OR (SELECT count(*) FROM pg_policy WHERE polrelid='public.bank_statement_matches_221'::regclass)<>2
     OR (SELECT count(*) FROM pg_policy WHERE polrelid='public.bank_statement_details_221'::regclass)<>2
     OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
       AND tgname IN ('bank_statement_detail_guard_221','bank_statement_detail_no_truncate_221',
         'bank_statement_legacy_credit_guard_221','bank_statement_match_guard_221',
         'bank_statement_match_no_truncate_221','accounting_bank_a_statement_guard_221'))<>6 THEN
    RAISE EXCEPTION 'BANK_STATEMENT_221_CONTRACT';
  END IF;
END $$;
