-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=155 AND name='commercial_numbering') THEN
  RAISE EXCEPTION 'Commercial numbering migration is missing'; END IF;
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity)
   OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
    RAISE EXCEPTION 'Commercial numbering RLS missing: %',t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='commercial_numbering_issues'::regclass
 AND tgname='commercial_numbering_issue_immutable_155' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Commercial numbering immutability is missing'; END IF;
END $$;
