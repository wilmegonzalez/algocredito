\set ON_ERROR_STOP on
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=200)
   OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=201)
   OR to_regclass('public.compliance_aml_findings') IS NULL
   OR to_regclass('public.compliance_screening_checks') IS NULL
   OR to_regclass('public.compliance_evidence') IS NULL THEN
   RAISE EXCEPTION 'C5 requires the certified schema 200 with C1–C4 and the preceding K1 upgrade 201';
 END IF;
END $$;
