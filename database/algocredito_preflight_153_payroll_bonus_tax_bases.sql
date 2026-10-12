-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE current_version integer; BEGIN
 SELECT max(version) INTO current_version FROM schema_migrations;
 IF current_version IS DISTINCT FROM 152 THEN
  RAISE EXCEPTION 'Payroll bonus tax bases require schema 152; found %', current_version;
 END IF;
 IF to_regclass('public.payroll_concepts') IS NULL
  OR to_regclass('public.payroll_item_lines') IS NULL THEN
  RAISE EXCEPTION 'Payroll concepts and item lines must already exist';
 END IF;
 IF EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema='public' AND table_name='payroll_concepts'
     AND column_name='base_include_earning_codes'
 ) OR EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema='public' AND table_name='payroll_item_lines'
     AND column_name='basis_snapshot'
 ) THEN
  RAISE EXCEPTION 'Unregistered payroll bonus tax-base columns require review';
 END IF;
 IF EXISTS (
  SELECT 1 FROM pg_class
   WHERE oid IN ('public.payroll_concepts'::regclass, 'public.payroll_item_lines'::regclass)
     AND (NOT relrowsecurity OR NOT relforcerowsecurity)
 ) THEN
  RAISE EXCEPTION 'Payroll tenant RLS must remain enabled and forced';
 END IF;
END $$;
