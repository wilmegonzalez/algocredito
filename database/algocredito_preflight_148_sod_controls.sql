-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF to_regclass('public.loans') IS NULL OR to_regclass('public.accounting_manual_entries') IS NULL
 OR to_regclass('public.audit_logs') IS NULL OR to_regclass('public.accounting_journal_entries') IS NULL
 OR NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=147) THEN
  RAISE EXCEPTION 'FALLO 148: se requieren loans, accounting_manual_entries, accounting_journal_entries, audit_logs y schema147';
 END IF;
END $$;
