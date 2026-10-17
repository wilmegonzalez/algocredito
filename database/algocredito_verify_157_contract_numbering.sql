-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=157 AND name='contract_numbering') THEN
  RAISE EXCEPTION 'Contract numbering migration is missing'; END IF;
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename=t AND schemaname='public' AND policyname='tenant_isolation') OR
     NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.'||t)
       AND conname=t||'_module_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%CONTRACTS%') THEN
   RAISE EXCEPTION 'Contract numbering domain or RLS missing: %',t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
     AND table_name='commercial_numbering_issues' AND column_name='number' AND character_maximum_length=50) OR
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='commercial_numbering_issues'::regclass
     AND conname='commercial_numbering_length_157' AND convalidated) OR
    NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='commercial_numbering_issues'::regclass
     AND tgname='commercial_numbering_issue_immutable_155' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Contract reference limits/history protection missing'; END IF;
END $$;
