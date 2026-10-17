-- Commercial reference metadata only; loan_contracts and historical PDFs unchanged.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE commercial_numbering_formats DROP CONSTRAINT IF EXISTS commercial_numbering_formats_module_check;
ALTER TABLE commercial_numbering_formats ADD CONSTRAINT commercial_numbering_formats_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL'));
ALTER TABLE commercial_numbering_issues DROP CONSTRAINT IF EXISTS commercial_numbering_issues_module_check;
ALTER TABLE commercial_numbering_issues ADD CONSTRAINT commercial_numbering_issues_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL'));
ALTER TABLE commercial_numbering_issues ALTER COLUMN number TYPE varchar(50);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='commercial_numbering_issues'::regclass
   AND conname='commercial_numbering_length_157') THEN
  ALTER TABLE commercial_numbering_issues ADD CONSTRAINT commercial_numbering_length_157
   CHECK(length(number)<=CASE WHEN module='CONTRACTS' THEN 50 ELSE 32 END);
 END IF;
END $$;
INSERT INTO schema_migrations(version,name) VALUES(157,'contract_numbering') ON CONFLICT(version) DO NOTHING;
COMMIT;
