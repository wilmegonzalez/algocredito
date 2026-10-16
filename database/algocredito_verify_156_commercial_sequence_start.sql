-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=156 AND name='commercial_sequence_start') THEN
  RAISE EXCEPTION 'Commercial sequence start migration is missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='commercial_numbering_formats'::regclass
   AND conname='commercial_numbering_sequence_start_156' AND convalidated) OR
   NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.commercial_numbering_generation_156') AND indisvalid) THEN
  RAISE EXCEPTION 'Commercial sequence validation/index missing'; END IF;
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) THEN
   RAISE EXCEPTION 'Commercial numbering RLS missing: %',t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
   AND table_name='commercial_numbering_issues' AND column_name='generation' AND data_type='uuid') OR
   NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='commercial_numbering_issues'::regclass
     AND tgname='commercial_numbering_issue_immutable_155' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Commercial sequence generation/history protection missing'; END IF;
END $$;
