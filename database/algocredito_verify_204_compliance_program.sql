-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=204)
   OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.compliance_program_items'::regclass,
       'public.compliance_program_events'::regclass) AND relrowsecurity AND relforcerowsecurity)<>2
   OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='c7_audit'
     AND tgrelid='public.compliance_program_events'::regclass AND tgenabled='O')
   OR NOT EXISTS(SELECT 1 FROM pg_policy WHERE polname='c7_evidence_scope' AND NOT polpermissive)
 THEN RAISE EXCEPTION 'C7 scope, evidence or audit contract missing'; END IF;
END $$;
