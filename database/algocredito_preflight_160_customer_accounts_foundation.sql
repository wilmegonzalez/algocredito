-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=159) THEN
  RAISE EXCEPTION 'Schema159 is required before customer accounts foundation';
 END IF;
 IF to_regclass('public.clients') IS NULL OR to_regclass('public.client_identity_documents') IS NULL
    OR to_regclass('public.commercial_numbering_formats') IS NULL OR to_regclass('public.branches') IS NULL
    OR to_regprocedure('public.audit_purge_expired_147(uuid)') IS NULL THEN
  RAISE EXCEPTION 'Customer accounts dependencies are missing';
 END IF;
 -- The widened module CHECK must accept every existing format and reservation.
 IF EXISTS(SELECT 1 FROM commercial_numbering_formats WHERE module NOT IN ('LOANS','CONTRACTS','RECEIPTS',
     'EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS','ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT',
     'ACCOUNT_TERM','ACCOUNT_INTERNAL'))
    OR EXISTS(SELECT 1 FROM commercial_numbering_issues WHERE module NOT IN ('LOANS','CONTRACTS','RECEIPTS',
     'EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS','ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT',
     'ACCOUNT_TERM','ACCOUNT_INTERNAL')) THEN
  RAISE EXCEPTION 'Unknown commercial numbering module found';
 END IF;
END $$;
