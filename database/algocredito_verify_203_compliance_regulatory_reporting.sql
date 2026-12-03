-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=203)
    OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.compliance_regulatory_reports'::regclass,
      'public.compliance_regulatory_report_events'::regclass) AND relrowsecurity AND relforcerowsecurity)<>2
    OR (SELECT count(*) FROM pg_trigger WHERE tgname='c6_insert' AND tgenabled='O' AND tgrelid IN
      ('public.compliance_regulatory_reports'::regclass,'public.compliance_regulatory_report_events'::regclass))<>2 THEN
   RAISE EXCEPTION 'C6 regulatory reporting or confidentiality controls missing';
 END IF;
END $$;
