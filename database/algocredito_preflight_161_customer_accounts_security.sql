-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 -- 161 also repeats safely on a baseline_v161 ledger, which has no 160 row.
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version IN (160,161)) THEN
  RAISE EXCEPTION 'Schema160 is required before customer accounts security';
 END IF;
 IF to_regclass('public.customer_accounts') IS NULL OR to_regclass('public.customer_account_status_events') IS NULL
    OR to_regclass('public.account_regulatory_authorizations') IS NULL OR to_regclass('public.employees') IS NULL
    OR to_regclass('public.memberships') IS NULL
    OR to_regprocedure('public.account_history_append_only_160()') IS NULL
    OR to_regprocedure('public.audit_purge_expired_147(uuid)') IS NULL THEN
  RAISE EXCEPTION 'Customer accounts security dependencies are missing';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='employees'
     AND column_name IN ('user_id','document_type','document_number','issuing_country') HAVING count(*) = 4)
    OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='clients'
     AND column_name='normalized_document_number')
    OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='organizations'
     AND column_name IN ('tax_id','tax_id_type') HAVING count(*) = 2) THEN
  RAISE EXCEPTION 'Identity columns required by customer accounts security are missing';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pgcrypto') AND to_regprocedure('pg_catalog.gen_random_uuid()') IS NULL THEN
  RAISE EXCEPTION 'gen_random_uuid() is required';
 END IF;
END $$;
