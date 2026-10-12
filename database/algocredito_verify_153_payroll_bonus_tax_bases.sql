-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=153 AND name='payroll_bonus_tax_bases') THEN
  RAISE EXCEPTION 'Payroll bonus tax bases migration is not registered';
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema='public' AND table_name='payroll_concepts'
     AND column_name='base_include_earning_codes' AND data_type='ARRAY'
 ) OR NOT EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema='public' AND table_name='payroll_item_lines'
     AND column_name='basis_snapshot' AND data_type='jsonb'
 ) THEN
  RAISE EXCEPTION 'Payroll bonus configuration or calculation snapshot is missing';
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
   WHERE conrelid='public.payroll_concepts'::regclass
     AND conname='payroll_concepts_base_earnings_153' AND contype='c'
 ) OR NOT EXISTS (
  SELECT 1 FROM pg_constraint
   WHERE conrelid='public.payroll_item_lines'::regclass
     AND conname='payroll_item_lines_basis_snapshot_153' AND contype='c'
 ) THEN
  RAISE EXCEPTION 'Payroll bonus schema constraints are missing';
 END IF;
 IF EXISTS (
  SELECT 1 FROM pg_class
   WHERE oid IN ('public.payroll_concepts'::regclass, 'public.payroll_item_lines'::regclass)
     AND (NOT relrowsecurity OR NOT relforcerowsecurity)
 ) THEN
  RAISE EXCEPTION 'Payroll tenant RLS must remain enabled and forced';
 END IF;
END $$;
