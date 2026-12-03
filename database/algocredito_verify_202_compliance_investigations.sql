\set ON_ERROR_STOP on
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=202 AND name='compliance_investigations')
   OR (SELECT count(*) FROM pg_class WHERE oid IN (
      'public.compliance_investigations'::regclass,'public.compliance_investigation_triage'::regclass,
      'public.compliance_investigation_events'::regclass) AND relrowsecurity AND relforcerowsecurity) <> 3
   OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.compliance_investigation_sources'::regclass AND 'security_invoker=true'=ANY(reloptions))
   OR NOT EXISTS (SELECT FROM pg_policy WHERE polname='c5_file_scope' AND polrelid='public.stored_files'::regclass AND NOT polpermissive)
   OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='c5_evidence_event' AND tgrelid='public.compliance_evidence'::regclass AND tgenabled='O') THEN
   RAISE EXCEPTION 'C5 schema or confidentiality controls missing';
 END IF;
END $$;
