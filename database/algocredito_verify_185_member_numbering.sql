-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=t::regclass AND conname=t||'_module_check'
   AND pg_get_constraintdef(oid) LIKE '%MEMBERS%') THEN RAISE EXCEPTION 'MEMBERS185_REGISTRY_INVALID'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='party_affiliations'::regclass AND tgname='affiliation_reference_guard_185' AND tgenabled='O')
 OR NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='affiliation_registration_key_185'::regclass AND indisunique)
 OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='party_affiliations'::regclass AND relrowsecurity AND relforcerowsecurity)
 THEN RAISE EXCEPTION 'MEMBERS185_INTEGRITY_INVALID'; END IF;
END $$;
